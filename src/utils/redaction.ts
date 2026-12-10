import { existsSync, readFileSync } from 'fs';
import { logger } from './logger.js';
import { SettingsDefaultsManager } from '../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../shared/paths.js';
import { stripUtf8Bom } from '../shared/atomic-json.js';

export interface RedactionPattern {
  name: string;
  regex: RegExp;
  endMarker?: RegExp;
}

export interface RedactionConfig {
  enabled: boolean;
  disabledBuiltinPatterns?: string[];
  customPatterns?: { name: string; regex: string }[];
  logMatches?: boolean;
}

export interface RedactionResult {
  redacted: string;
  counts: Record<string, number>;
  oversize: boolean;
}

const GENERIC_VALUE_CLASS = String.raw`[A-Za-z0-9_.\-+/=~@#$%^*!?]`;
const GENERIC_VALUE = `(?=${GENERIC_VALUE_CLASS}{8})${GENERIC_VALUE_CLASS}*[A-Za-z]${GENERIC_VALUE_CLASS}*`;

function genericBuiltinRegex(lookbehind: string): RegExp {
  return new RegExp(`${lookbehind}${GENERIC_VALUE}`, 'gi');
}

function matchAfterEscapedWhitespace(pattern: RedactionPattern): RedactionPattern {
  // Tool payloads arrive as JSON text: the n in an escaped newline defeats \b.
  const boundary = String.raw`(?:(?<=\\[nrt])|\b)`;
  const source = pattern.regex.source.replace(/(^|\||\(\?:|\(\?<=)\\b/g, `$1${boundary}`);
  return { ...pattern, regex: new RegExp(source, pattern.regex.flags) };
}

const BOUNDED_SPACE = String.raw`\s{0,8}`;
const OPTIONAL_QUOTE = String.raw`\\{0,3}["']?`;
function keyedLookbehind(key: string): string {
  return `(?<=${key}${OPTIONAL_QUOTE}${BOUNDED_SPACE}[=:]${BOUNDED_SPACE}${OPTIONAL_QUOTE})`;
}

// generic_token takes any `*_TOKEN` / `*_SECRET` / `*_API_KEY` key in every
// keyed style. The bare names (`token`, `secret`, `api_key`), the same keys
// GENERIC_TOKEN_KEY pairs in structured payloads, are also ordinary
// identifiers in source code (`const token = getToken();`, `token: TokenType;`),
// so in text they count only in config-shaped positions:
// - a quoted key with a quoted value (`"secret": "…"`, JSON-escaped too);
// - an env/shell or query assignment with no spaces around `=`, at the start
//   or after whitespace, `?` or `&` (`api_key=…`, `export secret=…`,
//   `?token=…`), whose value is not a call (`token=getAuthToken()`);
// - a CLI flag (`--token=…`, `--api-key …`);
// - a yaml line (`token: …` at a line start, raw or JSON-escaped `\n`) whose
//   value runs to the end of the line, which a typed field (`token: T;`) doesn't.
// The worker scans tool output as `JSON.stringify(response)`, so a JSON
// string's own quotes count as the start and end of its text, and escaped
// whitespace (`\n`, `\t`) as whitespace.
const BARE_TOKEN_KEY = String.raw`(?:token|secret|api_key)`;
const ESCAPED_QUOTE = String.raw`\\{0,3}["']`;
const STRING_EDGE = String.raw`(?<!\\)"`;
const ASSIGNMENT_START = String.raw`(?:^|[\s?&]|\\[nrt]|${STRING_EDGE})`;
const LINE_START = String.raw`(?:^|\n|\\n|${STRING_EDGE})[ \t]{0,8}(?:-[ \t]{1,8})?`;
const LINE_END = String.raw`(?:${ESCAPED_QUOTE})?[ \t]{0,8}(?:$|\r?\n|\\{1,3}[rn]|#|${STRING_EDGE})`;
const GENERIC_TOKEN_REGEX = new RegExp([
  `${keyedLookbehind(String.raw`\b\w*_${BARE_TOKEN_KEY}`)}${GENERIC_VALUE}`,
  `(?<=${ESCAPED_QUOTE}${BARE_TOKEN_KEY}${ESCAPED_QUOTE}${BOUNDED_SPACE}:${BOUNDED_SPACE}${ESCAPED_QUOTE})${GENERIC_VALUE}`,
  `(?<=${ASSIGNMENT_START}${BARE_TOKEN_KEY}=${OPTIONAL_QUOTE})${GENERIC_VALUE}(?!\\(|${GENERIC_VALUE_CLASS})`,
  String.raw`(?<=--(?:token|secret|api[-_]key)(?:=|[ \t]{1,8})${OPTIONAL_QUOTE})${GENERIC_VALUE}`,
  `(?<=${LINE_START}${BARE_TOKEN_KEY}:[ \\t]{1,8}${OPTIONAL_QUOTE})${GENERIC_VALUE}(?=${LINE_END})`,
].join('|'), 'gi');

export const BUILTIN_REDACTION_PATTERNS: RedactionPattern[] = [
  { name: 'url_password', regex: /(?<=\b[a-z][a-z0-9+.-]*:\/\/[^\s:\/@'\"<>]*:)(?!(?:\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|<[^\s<>@]+>)@)[^\s\/@'\"<>]+(?=@)/gi },
  { name: 'cookie', regex: /(?<=(?:^|[\r\n])[ \t]*(?:[<>][ \t]*)?(?:set-)?cookie[ \t]*:[ \t]*)(?![ \t])[^\r\n<]{4,}|(?<='(?:set-)?cookie[ \t]*:[ \t]*)(?![ \t])[^'\r\n<]{4,}|(?<="(?:set-)?cookie[ \t]*:[ \t]*)(?![ \t])(?:\\.|[^"\\\r\n<]){4,}|(?<=\b(?:set-)?cookie\\{0,2}["']?\s*:\s*\\{0,2}["']?)(?![ \t])[^\\\r\n"'`<]{4,}/gi },
  { name: 'aws_access_key',  regex: /AKIA[0-9A-Z]{16}/g },
  { name: 'aws_secret_key', regex: new RegExp(`${keyedLookbehind(String.raw`(?:aws_secret_access_key|\bSecretAccessKey)`)}[A-Za-z0-9/+=]{40}`, 'gi') },
  { name: 'github_pat',      regex: /\bgh[oprsu]_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{82}\b/g },
  { name: 'openai_key',      regex: /\bsk-(?!ant-)[A-Za-z0-9_-]{20,}(?!\w)/g },
  { name: 'anthropic_key',   regex: /\bsk-ant-[A-Za-z0-9_-]{20,}(?!\w)/g },
  // Slack bot/user/legacy tokens (`xoxb-`, `xoxp-`, …), refresh tokens from
  // token rotation (`xoxe-`) and app-level Socket Mode tokens (`xapp-`).
  { name: 'slack_token',     regex: /\b(?:xox[abeprs]|xapp)-[A-Za-z0-9-]{10,}(?!\w)/g },
  { name: 'jwt',             regex: /\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?!\w)/g },
  {
    name: 'private_key_pem',
    regex: /-----BEGIN (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g,
    endMarker: /-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g,
  },
  { name: 'stripe_key',      regex: /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{24,}\b/g },
  { name: 'google_api_key',  regex: /\bAIza[0-9A-Za-z_-]{35}(?!\w)/g },
  { name: 'google_oauth_secret', regex: /\bGOCSPX-[A-Za-z0-9_-]{28}(?![\w-])/g },
  { name: 'google_oauth_token',  regex: /\bya29\.(?:c\.)?[0-9A-Za-z_-]{20,}(?![\w-])/g },
  { name: 'databricks_token',    regex: /\bdapi[a-f0-9]{32}(?:-\d)?(?!\w)/g },
  { name: 'vault_token',         regex: /\b(?:hvs\.[\w-]{24,}|hvb\.[\w-]{138,})(?![\w-])/g },
  { name: 'supabase_token',      regex: /\bsbp_[a-f0-9]{40}(?!\w)/g },
  { name: 'sentry_token',        regex: /\b(?:sntryu_[a-f0-9]{64}(?!\w)|sntrys_[A-Za-z0-9+/]{20,}={0,2}_[A-Za-z0-9+/]{43}(?![\w+/]))/g },
  { name: 'linear_key',          regex: /\blin_api_[A-Za-z0-9]{40}(?!\w)/g },
  { name: 'notion_token',        regex: /\b(?:ntn_[A-Za-z0-9]{46}|secret_[A-Za-z0-9]{43})(?!\w)/g },
  { name: 'runcrate_key', regex: /\brc_live_[A-Za-z0-9_-]{24,}(?!\w)/g },
  { name: 'nvidia_key',          regex: /\bnvapi-[A-Za-z0-9_-]{32,}(?![\w-])/g },
  { name: 'perplexity_key',      regex: /\bpplx-[A-Za-z0-9]{32,}(?!\w)/g },
  { name: 'gitlab_token',        regex: /\bgl(?:pat|ptt|rt|dt|cbt|ft|imt|agent|oas|soat)-[A-Za-z0-9_-]{20,}(?![\w-])/g },
  { name: 'huggingface_token',   regex: /\bhf_[A-Za-z0-9]{34,}(?!\w)/g },
  { name: 'npm_token',           regex: /\bnpm_[A-Za-z0-9]{36}(?!\w)/g },
  { name: 'groq_key',            regex: /\bgsk_[A-Za-z0-9]{40,}(?!\w)/g },
  { name: 'xai_key',             regex: /\bxai-[A-Za-z0-9]{40,}(?![\w-])/g },
  { name: 'atlassian_token',     regex: /\bATATT3[A-Za-z0-9_=-]{186}(?![\w=-])/g },
  { name: 'heroku_token',        regex: /\bHRKU-AA[A-Za-z0-9_-]{58}(?![\w-])/g },
  { name: 'grafana_token',       regex: /\b(?:glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}(?!\w)|glc_[A-Za-z0-9+/]{32,400}={0,2}(?![\w+/=]))/g },
  { name: 'postman_token',       regex: /\bPMAK-[a-f0-9]{24}-[a-f0-9]{34}(?!\w)/g },
  { name: 'pulumi_token',        regex: /\bpul-[a-f0-9]{40}(?!\w)/g },
  { name: 'doppler_token',       regex: /\bdp\.(?:pt|st|ct)\.[A-Za-z0-9_-]{43,}(?![\w-])/g },
  { name: 'slack_webhook',       regex: /https:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9\/_-]{20,}/g },
  { name: 'discord_webhook',     regex: /https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d{15,}\/[A-Za-z0-9_-]{40,}/g },
  { name: 'stripe_webhook_secret', regex: /\bwhsec_[A-Za-z0-9]{24,}(?!\w)/g },
  { name: 'pypi_token',          regex: /\bpypi-AgEIcHlwaS5vcmc[A-Za-z0-9_-]{50,}(?![\w-])/g },
  { name: 'sendgrid_key',        regex: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![\w-])/g },
  { name: 'digitalocean_token',  regex: /\bdo[opr]_v1_[a-f0-9]{64}(?!\w)/g },
  { name: 'shopify_token',       regex: /\bshp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}(?!\w)/g },
  { name: 'docker_hub_token',    regex: /\bdckr_pat_[A-Za-z0-9_-]{20,}(?![\w-])/g },
  { name: 'aws_temp_access_key', regex: /\bASIA[0-9A-Z]{16}\b/g },
  { name: 'aws_session_token', regex: new RegExp(`${keyedLookbehind(String.raw`\b(?:aws_(?:session|security)_token|SessionToken)`)}[A-Za-z0-9/+=]{100,}`, 'gi') },
  { name: 'memindex_worker_secret', regex: /(?<=\bworker-secret=|\bX-Memindex-Secret\s*:\s*)[a-f0-9]{64}(?![a-f0-9])/gi },
  { name: 'memindex_key',  regex: new RegExp('\\bmi_[A-Za-z0-9_-]{32,}', 'g') },
  { name: 'generic_password', regex: genericBuiltinRegex(keyedLookbehind(String.raw`\b(?:\w*_?(?:password|passwd)|\w+_pwd)`)) },
  { name: 'generic_token', regex: GENERIC_TOKEN_REGEX },
  { name: 'bearer_token',     regex: genericBuiltinRegex(String.raw`(?<=\bAuthorization\s*:\s*Bearer\s*)`) },
  { name: 'basic_auth',         regex: new RegExp(String.raw`(?<=\bAuthorization\s*:\s*Basic\s+)[A-Za-z0-9+/_-]{8,}={0,2}`, 'gi') },
  { name: 'cli_flag_secret',    regex: new RegExp(String.raw`(?<=(?:^|\s)--(?:auth[-_]?token|access[-_]?token|api[-_]?key|client[-_]?secret|token|password|passwd|secret)(?:=|\s+)["']?)[^\s"'<>$%]{8,}`, 'gi') },
  { name: 'bare_secret', regex: genericBuiltinRegex(keyedLookbehind(String.raw`\b(?:api-key|apikey)`)) },
].map(matchAfterEscapedWhitespace);

const MAX_INPUT_CHARS = 1024 * 1024;
export const OVERSIZE_MARKER = "<redacted type='oversize'/>";

const customPatternCache = new Map<string, RegExp | null>();
const warnedCustomPatterns = new Set<string>();

function warnCustomPatternOnce(key: string, warn: () => void): void {
  if (warnedCustomPatterns.has(key)) return;
  warnedCustomPatterns.add(key);
  warn();
}

function compileCustomPattern(name: string, source: string): RegExp | null {
  const cached = customPatternCache.get(source);
  if (cached !== undefined) return cached;
  let compiled: RegExp | null = null;
  try {
    compiled = new RegExp(source, 'g');
  } catch (error) {
    warnCustomPatternOnce(`invalid\0${source}`, () =>
      logger.warn('REDACT', `custom pattern skipped: invalid regex ("${name}"), so nothing is being redacted for it`, { name },
        error instanceof Error ? error : new Error(String(error))));
  }
  customPatternCache.set(source, compiled);
  return compiled;
}

function endOfLastMatch(text: string, marker: RegExp): number {
  let end = 0;
  marker.lastIndex = 0;
  for (const match of text.matchAll(marker)) end = match.index + match[0].length;
  return end;
}

export function redactSensitive(input: string, config: RedactionConfig): RedactionResult {
  if (!config.enabled || input.length === 0) {
    return { redacted: input, counts: {}, oversize: false };
  }

  if (input.length > MAX_INPUT_CHARS) {
    logger.warn('REDACT', 'field exceeds the 1M-char redaction cap; replaced by an oversize marker', undefined, {
      inputLength: input.length,
    });
    return { redacted: OVERSIZE_MARKER, counts: { oversize: 1 }, oversize: true };
  }

  const disabled = new Set(config.disabledBuiltinPatterns ?? []);
  const counts: Record<string, number> = {};
  let working = input;

  // Decode individual JSON strings to find complete cookies, but replace only
  // their source spans: re-serializing the payload would round large integers.
  if (!disabled.has('cookie') && /cookie/i.test(input)) {
    let isJson = false;
    try { JSON.parse(input); isJson = true; } catch { }
    if (isJson) {
      const marker = "<redacted type='cookie'/>";
      const pattern = BUILTIN_REDACTION_PATTERNS.find(pattern => pattern.name === 'cookie')!.regex;
      const mask = (): string => { counts.cookie = (counts.cookie ?? 0) + 1; return marker; };
      const cookieArrays: boolean[] = [];
      let cookieKey = false;
      working = input.replace(/"(?:\\.|[^"\\])*"|[{}\[\],]/g, (token: string, offset: number) => {
        if (token === '{' || token === '[') {
          cookieArrays.push(token === '[' && (cookieKey || cookieArrays.at(-1) === true));
          cookieKey = false;
          return token;
        }
        if (token === '}' || token === ']') cookieArrays.pop();
        if (token === ',' || token === '}' || token === ']') {
          cookieKey = false;
          return token;
        }
        const decoded: string = JSON.parse(token);
        if (/^\s*:/.test(input.slice(offset + token.length))) {
          cookieKey = /^(?:set-)?cookie$/i.test(decoded);
          return token;
        }
        const isCookie = cookieKey || cookieArrays.at(-1) === true;
        cookieKey = false;
        if (isCookie && decoded.length >= 4) return decoded === marker ? token : '"' + mask() + '"';

        pattern.lastIndex = 0;
        const matches = [...decoded.matchAll(pattern)];
        if (matches.length === 0) return token;

        // Map decoded UTF-16 offsets back to the original JSON escapes, so even
        // escapes outside a header (such as \u0061 or \/) stay byte-for-byte intact.
        const sourceOffsets: number[] = [];
        for (let source = 1; source < token.length - 1;) {
          sourceOffsets.push(source);
          source += token[source] === '\\' ? (token[source + 1] === 'u' ? 6 : 2) : 1;
        }
        sourceOffsets.push(token.length - 1);
        let redacted = token;
        for (const match of matches.reverse()) {
          const start = sourceOffsets[match.index];
          const end = sourceOffsets[match.index + match[0].length];
          redacted = redacted.slice(0, start) + mask() + redacted.slice(end);
        }
        return redacted;
      });
    }
  }

  const compiledCustom: RedactionPattern[] = [];
  for (const cp of config.customPatterns ?? []) {
    if (!cp.name || cp.name.length === 0) {
      warnCustomPatternOnce(`nameless\0${cp.regex}`, () =>
        logger.warn('REDACT', 'custom pattern skipped: missing name, so nothing is being redacted for it', undefined, { pattern: cp }));
      continue;
    }
    const regex = compileCustomPattern(cp.name, cp.regex);
    if (regex) compiledCustom.push({ name: cp.name, regex });
  }

  const allPatterns: RedactionPattern[] = [...compiledCustom, ...BUILTIN_REDACTION_PATTERNS];

  for (const pattern of allPatterns) {
    if (disabled.has(pattern.name)) continue;
    const scope = pattern.endMarker ? endOfLastMatch(working, pattern.endMarker) : working.length;
    if (scope === 0) continue;
    pattern.regex.lastIndex = 0;
    working = working.slice(0, scope).replace(pattern.regex, (match) => {
      // A shell variable reference names a credential; it does not contain it.
      if (pattern.name === 'generic_token' && /^\$[A-Za-z_][A-Za-z0-9_]*$/.test(match)) return match;
      counts[pattern.name] = (counts[pattern.name] ?? 0) + 1;
      return `<redacted type='${pattern.name}'/>`;
    }) + working.slice(scope);
  }

  if (config.logMatches && Object.keys(counts).length > 0) {
    logger.debug('REDACT', 'patterns matched', undefined, { counts });
  }

  return { redacted: working, counts, oversize: false };
}

export const REDACTION_MARKER_HINT =
  `If you see a "<redacted type='...'/>" marker, that field was a recognized secret pattern and was removed before storage. Treat it as a placeholder; do not infer the literal value or copy the marker itself into generated memory content.`;

export function hasRedactionMarker(text: string): boolean {
  return text.includes("<redacted type='") || text.includes('&lt;redacted type=');
}

interface RedactionSettings {
  MEMINDEX_REDACT_ENABLED: string;
  MEMINDEX_REDACT_DISABLED_BUILTINS: string;
  MEMINDEX_REDACT_CUSTOM_PATTERNS: string;
  MEMINDEX_REDACT_LOG_MATCHES: string;
  [key: string]: string;
}

// settings.json is hand-edited JSON, so custom patterns may be saved as a JSON
// array as well as the JSON text of one (an env override is always text).
function safeParseCustomPatterns(raw: unknown): { name: string; regex: string }[] {
  let parsed = raw;
  if (typeof raw === 'string') {
    if (raw.trim() === '') return [];
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      logger.warn('REDACT', 'failed to parse MEMINDEX_REDACT_CUSTOM_PATTERNS as JSON',
        undefined, error instanceof Error ? error : new Error(String(error)));
      return [];
    }
  }
  if (!Array.isArray(parsed)) {
    logger.warn('REDACT', 'MEMINDEX_REDACT_CUSTOM_PATTERNS is not a JSON array, ignoring');
    return [];
  }
  return parsed.filter((p) => p && typeof p.name === 'string' && typeof p.regex === 'string');
}

export function loadRedactionConfig(settings: Partial<RedactionSettings>): RedactionConfig {
  return {
    enabled: (settings.MEMINDEX_REDACT_ENABLED ?? SettingsDefaultsManager.get('MEMINDEX_REDACT_ENABLED')) === 'true',
    disabledBuiltinPatterns: (settings.MEMINDEX_REDACT_DISABLED_BUILTINS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    customPatterns: safeParseCustomPatterns(settings.MEMINDEX_REDACT_CUSTOM_PATTERNS ?? '[]'),
    logMatches: settings.MEMINDEX_REDACT_LOG_MATCHES === 'true',
  };
}

let cachedConfig: RedactionConfig | null = null;
let cacheStamp = 0;
const CACHE_TTL_MS = 5000;
let lastLoadedConfig: RedactionConfig | null = null;
let warnedUnreadableSettings = false;
let redactingLog = false;

const BUILTINS_ONLY: RedactionConfig = { enabled: true, disabledBuiltinPatterns: [], customPatterns: [], logMatches: false };

function readSettingsText(settingsPath: string): string | null {
  if (!existsSync(settingsPath)) return null;
  try {
    return readFileSync(settingsPath, 'utf-8');
  } catch {
    return '';
  }
}

function isUnreadableSettings(text: string | null): text is string {
  if (text === null) return false;
  try {
    const parsed: unknown = JSON.parse(stripUtf8Bom(text));
    return parsed === null || typeof parsed !== 'object' || Array.isArray(parsed);
  } catch {
    return true;
  }
}

function configForUnreadableSettings(settingsPath: string, loaded: RedactionConfig): RedactionConfig {
  if (process.env.MEMINDEX_REDACT_ENABLED === 'false') return loaded;
  if (!warnedUnreadableSettings) {
    warnedUnreadableSettings = true;
    logger.warn('REDACT', 'settings.json could not be read; secret redaction stays on until it is repaired', {
      settingsPath,
      using: lastLoadedConfig?.enabled ? 'the last configuration that loaded' : 'the built-in patterns',
    });
  }
  return lastLoadedConfig?.enabled ? lastLoadedConfig : BUILTINS_ONLY;
}

export function getRedactionConfig(settingsPath: string = USER_SETTINGS_PATH): RedactionConfig {
  const now = Date.now();
  if (cachedConfig && now - cacheStamp < CACHE_TTL_MS) {
    return cachedConfig;
  }
  const wasRedactingLog = redactingLog;
  redactingLog = true;
  try {
    const settings = SettingsDefaultsManager.loadFromFile(settingsPath);
    const loaded = loadRedactionConfig(settings as unknown as Partial<RedactionSettings>);
    const text = readSettingsText(settingsPath);
    if (isUnreadableSettings(text)) {
      cachedConfig = configForUnreadableSettings(settingsPath, loaded);
    } else {
      cachedConfig = loaded;
      lastLoadedConfig = loaded;
    }
    cacheStamp = now;
    return cachedConfig;
  } finally {
    redactingLog = wasRedactingLog;
  }
}

export function redactForLog(text: string): string {
  const builtins = redactSensitive(text, BUILTINS_ONLY).redacted;
  if (redactingLog) return builtins;
  redactingLog = true;
  try {
    const config = existsSync(USER_SETTINGS_PATH) ? getRedactionConfig() : loadRedactionConfig(process.env);
    return redactSensitive(builtins, { ...config, logMatches: false }).redacted;
  } finally {
    redactingLog = false;
  }
}

// The bearer_token text pattern anchors on `Authorization: Bearer …`, so a
// header object like `{"headers": {"Authorization": "Bearer …"}}` needs the
// key paired with the value again. As in text, only the token after `Bearer`
// is replaced: the same spacing is accepted around `Bearer`, and whatever
// follows the token (trailing whitespace included) is kept, unanchored.
const AUTHORIZATION_KEY = /^authorization$/i;
const KEYED_BEARER_VALUE = new RegExp(`^(${BOUNDED_SPACE}Bearer${BOUNDED_SPACE})${GENERIC_VALUE}`, 'i');

function bearerMarkerForKeyedValue(key: string, value: string, config: RedactionConfig): string | null {
  if (config.disabledBuiltinPatterns?.includes('bearer_token')) return null;
  if (!AUTHORIZATION_KEY.test(key)) return null;
  const match = KEYED_BEARER_VALUE.exec(value);
  return match ? `${match[1]}<redacted type='bearer_token'/>${value.slice(match[0].length)}` : null;
}

// The aws_session_token built-in anchors on `SessionToken: …`, so a payload
// like `{"Credentials": {"SessionToken": "…"}}` needs the key paired with the
// value again. Same key names and value floor as the text pattern; it is a
// built-in, so it applies whether or not the generic group is on.
const AWS_SESSION_TOKEN_KEY = /^(?:aws_session_token|SessionToken)$/i;
const WHOLE_AWS_SESSION_TOKEN_VALUE = /^[A-Za-z0-9/+=]{100,}$/;

function awsSessionTokenMarkerForKeyedValue(key: string, value: string, config: RedactionConfig): string | null {
  if (config.disabledBuiltinPatterns?.includes('aws_session_token')) return null;
  if (!AWS_SESSION_TOKEN_KEY.test(key) || !WHOLE_AWS_SESSION_TOKEN_VALUE.test(value)) return null;
  return "<redacted type='aws_session_token'/>";
}

// The same pairing for the secret key of `{"Credentials": {"SecretAccessKey": "…"}}`.
const AWS_SECRET_KEY_KEY = /^(?:aws_secret_access_key|SecretAccessKey)$/i;
const WHOLE_AWS_SECRET_KEY_VALUE = /^[A-Za-z0-9/+=]{40}$/;

function awsSecretKeyMarkerForKeyedValue(key: string, value: string, config: RedactionConfig): string | null {
  if (config.disabledBuiltinPatterns?.includes('aws_secret_key')) return null;
  if (!AWS_SECRET_KEY_KEY.test(key) || !WHOLE_AWS_SECRET_KEY_VALUE.test(value)) return null;
  return "<redacted type='aws_secret_key'/>";
}

const GENERIC_PASSWORD_KEY = /(?:password|passwd)$|\w_pwd$/i;
const GENERIC_TOKEN_KEY = /(?:^|_)(?:secret|token|api_key)$/i;
const WHOLE_GENERIC_VALUE = new RegExp(`^${GENERIC_VALUE_CLASS}{8,}$`);

function genericMarkerForKeyedValue(key: string, value: string, config: RedactionConfig): string | null {
  const name = GENERIC_PASSWORD_KEY.test(key) ? 'generic_password'
    : GENERIC_TOKEN_KEY.test(key) ? 'generic_token' : null;
  if (!name || config.disabledBuiltinPatterns?.includes(name)) return null;
  if (!WHOLE_GENERIC_VALUE.test(value) || !/[A-Za-z]/.test(value)) return null;
  return `<redacted type='${name}'/>`;
}

export function redactJsonStrings<T>(value: T, config: RedactionConfig = getRedactionConfig()): T {
  if (!config.enabled) return value;
  const walk = (node: unknown, key?: string): unknown => {
    if (typeof node === 'string') {
      if (key && /^(?:set-)?cookie$/i.test(key) && node.trim().length >= 4
        && !config.disabledBuiltinPatterns?.includes('cookie')) return "<redacted type='cookie'/>";
      const result = redactSensitive(node, config);
      if (key === undefined || Object.keys(result.counts).length > 0) return result.redacted;
      return awsSessionTokenMarkerForKeyedValue(key, node, config)
        ?? awsSecretKeyMarkerForKeyedValue(key, node, config)
        ?? bearerMarkerForKeyedValue(key, node, config)
        ?? genericMarkerForKeyedValue(key, node, config)
        ?? result.redacted;
    }
    if (Array.isArray(node)) return node.map(child => walk(child, key));
    if (node !== null && typeof node === 'object') {
      return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, walk(child, key)]));
    }
    return node;
  };
  return walk(value) as T;
}

export function _resetRedactionConfigCache(): void {
  customPatternCache.clear();
  warnedCustomPatterns.clear();
  cachedConfig = null;
  cacheStamp = 0;
  lastLoadedConfig = null;
  warnedUnreadableSettings = false;
}
