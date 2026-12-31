// Redaction engine shared by the worker and hosted integrations. No settings or disk access.
interface RedactionDiagnostics {
  warn(...args: any[]): void;
  debug(...args: any[]): void;
}
const silentDiagnostics: RedactionDiagnostics = { warn() {}, debug() {} };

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

export function matchAfterEscapedWhitespace<T extends RedactionPattern>(pattern: T): T {
  // Tool payloads arrive as JSON text: the n in an escaped newline defeats \b.
  const boundary = String.raw`(?:(?<=\\[nrt])|\b)`;
  const source = pattern.regex.source.replace(/(^|\||\(\?:|\(\?<=)\\b/g, `$1${boundary}`);
  return { ...pattern, regex: new RegExp(source, pattern.regex.flags) };
}

// Cookies given to curl as an option: `--cookie`, or `-b` alone or at the end of
// combined flags (`-sSLb`). DevTools' "Copy as cURL" writes them this way. curl
// reads a value without a `=` as a file name, so only `name=value` counts. `-b`
// means other things to other programs, so it has to be in the curl command
// itself: the search back goes over whole quoted strings and stops at an unquoted
// `;`, `|`, `&` or line break. A line break after `\`, `^` (cmd) or a backtick
// (PowerShell) continues the command. In JSON text a line break or tab is an
// escaped pair such as `\t`.
// curl takes what follows the first `b` as the value, so no `b` comes before it.
// Backslash escapes inside a cookie value, excluding line continuations,
// JSON \n/\r/\t escapes, and quote delimiters so JSON strings remain balanced.
const COOKIE_ESCAPE = String.raw`\\(?![\n\r"'\`nrt\\]).|\\{2}(?![\n\r]|\\[nrt])`;
const COOKIE_VALUE_CHAR = String.raw`(?:[^\\\n\r"'\`<]|${COOKIE_ESCAPE})`;
const WHITESPACE_CHAR = String.raw`(?:\s|\\{1,3}[nrt])`;
const FLAG_B = '-[A-Zac-z]{0,8}b';
// A continued line: `\` in sh, `^` in cmd or a backtick in PowerShell before the line break.
const LINE_CONTINUATION = String.raw`(?:\\{1,2}|[\^\`])(?:\r?\n|(?:\\r)?\\n)`;
const OPTION_GAP = String.raw`(?:[ \t]|\\{1,3}t|${LINE_CONTINUATION})`;
// The quote that closes a quoted path to curl (`"/usr/bin/curl" -b …`).
const CURL_PATH_END = String.raw`(?:(?<=[\\/].{4})(?:\.[Ee][Xx][Ee])?\\{0,3}["'](?=${WHITESPACE_CHAR}))?`;
const COMMAND_END = String.raw`(?:(?<![\\^])[;|&]|(?<![\\^\`](?:\\r|\r)?)(?:\\n|\n))`;
// A `'` after a backslash is an escaped one (`'it'\''s'`, `$'it\'s'`), unless
// whitespace follows: then it closes a string that ends in a backslash. Inside
// `$'…'`, bash's string with escapes, one backslash always escapes it. Two are an
// escaped backslash in a command but `\'` in JSON text (`$'users\\' choices'`), so
// there it closes the string only when an option, a quote, a URL or one word and
// then an option (`example.com -b`) follows.
const ESCAPED_SINGLE_QUOTE = String.raw`(?<=\\)'(?!${WHITESPACE_CHAR})`;
const SINGLE_QUOTE = String.raw`(?:(?<!\\)'|(?<=\\)'(?=${WHITESPACE_CHAR}))`;
const NOT_FLAG_B = `(?!${WHITESPACE_CHAR}${FLAG_B})`;
const ESCAPES_STRING_END = String.raw`(?<=\\\\)'(?=${WHITESPACE_CHAR}(?:[-\\$'"]|https?:|[^\s'"\\]+${WHITESPACE_CHAR}-))`;
const ESCAPES_STRING = String.raw`\$'(?:${NOT_FLAG_B}(?:[^']|(?<=\\)(?!${ESCAPES_STRING_END})'))*(?:(?<!\\)'|${ESCAPES_STRING_END})`;
const QUOTED_WORD = String.raw`(?:${ESCAPES_STRING}|(?<!\$)${SINGLE_QUOTE}(?:${NOT_FLAG_B}(?:[^']|${ESCAPED_SINGLE_QUOTE}))*${SINGLE_QUOTE}|"(?:${NOT_FLAG_B}[^"])*")`;
const CURL_WORDS = String.raw`(?:${NOT_FLAG_B}(?!${COMMAND_END})(?:[^'"]|${ESCAPED_SINGLE_QUOTE}|${QUOTED_WORD}))*`;
// The search back passes at most 2 earlier `-b` options: a real command has one, or
// one for a cookie file and one for a cookie. Without a limit, text that repeats
// `-b a=b` is read again from the start for each one; with it, the slowest 1 MB
// input found takes about 1.7 s in JavaScriptCore, the engine Bun uses. That engine
// also gives up on a search back over more than about 65 KB of one command.
const CURL_COOKIE_FLAG = String.raw`\b[Cc][Uu][Rr][Ll]\b${CURL_PATH_END}${CURL_WORDS}(?:${WHITESPACE_CHAR}(?=${FLAG_B})${CURL_WORDS}){0,2}${WHITESPACE_CHAR}${FLAG_B}${OPTION_GAP}{0,8}`;
const COOKIE_LONG_OPTION = String.raw`--cookie(?:=|${OPTION_GAP}{1,8})`;
const COOKIE_OPTION = `(?:${CURL_COOKIE_FLAG}|${COOKIE_LONG_OPTION})`;
// An unquoted value ends where the command does. cmd passes `;` on to curl, so
// `;` belongs to the value while another `name=` follows without a space.
const UNQUOTED_COOKIE_CHAR = String.raw`(?:[^\\\s"'\`<;&|]|${COOKIE_ESCAPE}|(?<=\^)[;&|]|(?:;+[^\s=;&|"'\\<]+)+=)`;
// Each alternative starts with a short check, so the search back runs only right
// after an option.
const CURL_COOKIE_REGEX = new RegExp([
  String.raw`(?<=["'])(?=[^\s=;"'\\<]+=)(?<=${COOKIE_OPTION}[$^]?\\{0,3}["'])${COOKIE_VALUE_CHAR}{4,}`,
  String.raw`(?<=${FLAG_B}${OPTION_GAP}{0,8}|${COOKIE_LONG_OPTION})(?=[^\s=;"'\\<$^])(?<=${COOKIE_OPTION})(?=[^\s=;"'\\<$^]+=)${UNQUOTED_COOKIE_CHAR}{4,}`,
].join('|'), 'g');

const PREFILTER_COOKIE = /cookie/i;
const PREFILTER_CURL_COOKIE = /curl|--cookie/i;
const PREFILTER_AWS_SECRET = /aws_secret_access_key|secretaccesskey/i;
const PREFILTER_AWS_SESSION = /aws_(?:session|security)_token|sessiontoken/i;
const PREFILTER_GITHUB_PAT = /gh[oprsu]_|github_pat_/;
const PREFILTER_GITLAB_TOKEN = /gl(?:pat|dt|rtr?|cbt|jsrt|ptt|ft|imt|agent|wt|soat|ffct|hcat|oas)-/;
const PREFILTER_SLACK_WEBHOOK = /hooks\.slack\.com/;
const PREFILTER_DISCORD_WEBHOOK = /discord(?:app)?\.com/;
const PREFILTER_WORKER_SECRET = /worker-secret=|x-memindex-secret/i;
const PREFILTER_GENERIC_PASSWORD = /passw|_pwd/i;
const PREFILTER_GENERIC_TOKEN = /token|secret|api[_-]key/i;
const PREFILTER_AUTHORIZATION = /authorization/i;
const PREFILTER_BEARER = /bearer/i;
const PREFILTER_BASIC = /basic/i;
const PREFILTER_BARE_SECRET = /api-?key/i;

// Necessary-condition guards for each built-in pattern. Returning false proves
// the full regex cannot match; omitting a key fails safe by always running it.
const REDACTION_PREFILTERS: Record<string, (text: string) => boolean> = {
  url_password: (t) => t.includes('://') && t.includes('@'),
  cookie: (t) => PREFILTER_COOKIE.test(t),
  curl_cookie: (t) => PREFILTER_CURL_COOKIE.test(t),
  aws_access_key: (t) => t.includes('AKIA'),
  aws_secret_key: (t) => PREFILTER_AWS_SECRET.test(t),
  github_pat: (t) => t.includes('_') && PREFILTER_GITHUB_PAT.test(t),
  openai_key: (t) => t.includes('sk-'),
  anthropic_key: (t) => t.includes('sk-ant-'),
  slack_token: (t) => t.includes('xox') || t.includes('xapp-'),
  telegram_bot_token: (t) => t.includes(':A'),
  jwt: (t) => t.includes('eyJ'),
  private_key_pem: (t) => t.includes('PRIVATE KEY'),
  stripe_key: (t) => t.includes('_live_') || t.includes('_test_'),
  google_api_key: (t) => t.includes('AIza'),
  google_oauth_secret: (t) => t.includes('GOCSPX-'),
  google_oauth_token: (t) => t.includes('ya29.'),
  databricks_token: (t) => t.includes('dapi'),
  vault_token: (t) => t.includes('hvs.') || t.includes('hvb.'),
  supabase_token: (t) => t.includes('sbp_') || t.includes('sb_secret_'),
  sentry_token: (t) => t.includes('sntry'),
  linear_key: (t) => t.includes('lin_api_'),
  notion_token: (t) => t.includes('ntn_') || t.includes('secret_'),
  runcrate_key: (t) => t.includes('rc_live_'),
  cloudflare_token: (t) => t.includes('cfk_') || t.includes('cfut_') || t.includes('cfat_'),
  tailscale_key: (t) => t.includes('tskey-'),
  nvidia_key: (t) => t.includes('nvapi-'),
  perplexity_key: (t) => t.includes('pplx-'),
  gitlab_token: (t) => t.includes('gl') && PREFILTER_GITLAB_TOKEN.test(t),
  huggingface_token: (t) => t.includes('hf_'),
  replicate_token: (t) => t.includes('r8_'),
  planetscale_token: (t) => t.includes('pscale_'),
  npm_token: (t) => t.includes('npm_'),
  groq_key: (t) => t.includes('gsk_'),
  xai_key: (t) => t.includes('xai-'),
  atlassian_token: (t) => t.includes('ATATT3'),
  heroku_token: (t) => t.includes('HRKU-AA'),
  grafana_token: (t) => t.includes('glsa_') || t.includes('glc_'),
  postman_token: (t) => t.includes('PMAK-'),
  new_relic_key: (t) => t.includes('NRAK-'),
  figma_token: (t) => t.includes('figd_'),
  airtable_token: (t) => t.includes('pat'),
  pulumi_token: (t) => t.includes('pul-'),
  doppler_token: (t) => t.includes('dp.'),
  slack_webhook: (t) => PREFILTER_SLACK_WEBHOOK.test(t),
  discord_webhook: (t) => PREFILTER_DISCORD_WEBHOOK.test(t),
  stripe_webhook_secret: (t) => t.includes('whsec_'),
  pypi_token: (t) => t.includes('pypi-AgE'),
  rubygems_key: (t) => t.includes('rubygems_'),
  sendgrid_key: (t) => t.includes('SG.'),
  digitalocean_token: (t) => t.includes('_v1_'),
  shopify_token: (t) => t.includes('shp') && t.includes('_'),
  docker_hub_token: (t) => t.includes('dckr_'),
  aws_temp_access_key: (t) => t.includes('ASIA'),
  aws_session_token: (t) => PREFILTER_AWS_SESSION.test(t),
  memindex_worker_secret: (t) => PREFILTER_WORKER_SECRET.test(t),
  memindex_key: (t) => t.includes('mi_'),
  generic_password: (t) => PREFILTER_GENERIC_PASSWORD.test(t),
  generic_token: (t) => PREFILTER_GENERIC_TOKEN.test(t),
  bearer_token: (t) => PREFILTER_AUTHORIZATION.test(t) && PREFILTER_BEARER.test(t),
  basic_auth: (t) => PREFILTER_AUTHORIZATION.test(t) && PREFILTER_BASIC.test(t),
  cli_flag_secret: (t) => t.includes('--'),
  bare_secret: (t) => PREFILTER_BARE_SECRET.test(t),
};

const BOUNDED_SPACE = String.raw`\s{0,8}`;
const OPTIONAL_QUOTE = String.raw`\\{0,3}["']?`;
function keyedLookbehind(key: string): string {
  return `(?<=${key}${OPTIONAL_QUOTE}${BOUNDED_SPACE}[=:]${BOUNDED_SPACE}${OPTIONAL_QUOTE})`;
}

// The AWS key names are also given as an argument with the value after them:
// `aws configure set aws_secret_access_key …`, `setx AWS_SECRET_ACCESS_KEY "…"`,
// `set -gx AWS_SECRET_ACCESS_KEY …` in fish, `ENV AWS_SECRET_ACCESS_KEY …` in a
// Dockerfile, `SetEnvironmentVariable('AWS_SECRET_ACCESS_KEY', '…')`. In JSON
// text a tab between them is the two characters `\t`.
function awsKeyLookbehind(key: string): string {
  return `(?<=${key}${OPTIONAL_QUOTE}(?:${BOUNDED_SPACE}[=:,]${BOUNDED_SPACE}|(?:[ \\t]|\\\\{1,3}t){1,8})${OPTIONAL_QUOTE})`;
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
  { name: 'url_password', regex: /(?<=\b[a-z][a-z0-9+.-]*:\/\/[^\s:\/@'\"<>]*:)(?!(?:\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|<[^\s<>@]+>)@)(?:[^\s\/@'\"<>]+(?:@[^\s\/@?#\\'\"<>]*)*|(?:@[^\s\/@?#\\'\"<>]*)+)(?=@)/gi },
  { name: 'cookie', regex: /(?<=(?:^|[\r\n])[ \t]*(?:[<>][ \t]*)?(?:set-)?cookie[ \t]*:[ \t]*)(?![ \t])[^\r\n<]{4,}|(?<='(?:set-)?cookie[ \t]*:[ \t]*)(?![ \t])[^'\r\n<]{4,}|(?<="(?:set-)?cookie[ \t]*:[ \t]*)(?![ \t])(?:\\.|[^"\\\r\n<]){4,}|(?<=\b(?:set-)?cookie\\{0,2}["']?\s*:\s*\\{0,2}["']?)(?![ \t])[^\\\r\n"'`<]{4,}/gi },
  // Its own pattern because `-b` is case-sensitive: curl's `-B` is `--use-ascii`.
  { name: 'curl_cookie', regex: CURL_COOKIE_REGEX },
  { name: 'aws_access_key',  regex: /AKIA[0-9A-Z]{16}/g },
  { name: 'aws_secret_key', regex: new RegExp(`${awsKeyLookbehind(String.raw`(?:aws_secret_access_key|\bSecretAccessKey)`)}[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=_-]|[.][A-Za-z0-9])`, 'gi') },
  { name: 'github_pat',      regex: /\bgh[oprsu]_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{82}\b/g },
  { name: 'openai_key',      regex: /\bsk-(?!ant-)[A-Za-z0-9_-]{20,}(?!\w)/g },
  { name: 'anthropic_key',   regex: /\bsk-ant-[A-Za-z0-9_-]{20,}(?!\w)/g },
  // Slack bot/user/legacy tokens (`xoxb-`, `xoxp-`, …), refresh tokens from
  // token rotation (`xoxe-`) and app-level Socket Mode tokens (`xapp-`).
  { name: 'slack_token',     regex: /\b(?:xox[abeprs]|xapp)-[A-Za-z0-9-]{10,}(?!\w)/g },
  // Telegram bot tokens (`<bot id>:A` + 34 characters), which
  // TELEGRAM_BOT_TOKEN lines and `api.telegram.org/bot<token>/…`
  // URLs print; the `bot` in the URL is kept.
  { name: 'telegram_bot_token', regex: /(?<=\b|\bbot)[0-9]{6,16}:A[A-Za-z0-9_-]{34}(?![\w-])/g },
  { name: 'jwt',             regex: /\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?!\w)/g },
  // First every key block that ends, together with any cut-off key right before it, so the short
  // last line of the cut one goes too. `endMarker` keeps a text full of BEGIN lines fast.
  {
    name: 'private_key_pem',
    regex: /-----BEGIN (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g,
    endMarker: /-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g,
  },
  // Then a key that was cut before its END line.
  {
    name: 'private_key_pem',
    regex: /-----BEGIN (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----(?:(?:(?!-----BEGIN )[\s\S])*?-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----|(?:(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n)+[A-Za-z-]+: [^\r\n\\]*)*(?:(?:(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n)+[A-Za-z0-9+\/]{60,}={0,2}(?=[\s"'\\]|$))+(?:(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n)+[A-Za-z0-9+\/]{16,}={0,2}(?=[\s"'\\]|$))?|(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n)+[A-Za-z0-9+\/]{16,}={0,2}(?=(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n){0,4}(?:\\{0,3}["']|$))))/g,
  },
  { name: 'stripe_key',      regex: /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{24,}\b/g },
  { name: 'google_api_key',  regex: /\bAIza[0-9A-Za-z_-]{35}(?!\w)/g },
  { name: 'google_oauth_secret', regex: /\bGOCSPX-[A-Za-z0-9_-]{28}(?![\w-])/g },
  { name: 'google_oauth_token',  regex: /\bya29\.(?:c\.)?[0-9A-Za-z_-]{20,}(?![\w-])/g },
  { name: 'databricks_token',    regex: /\bdapi[a-f0-9]{32}(?:-\d)?(?!\w)/g },
  { name: 'vault_token',         regex: /\b(?:hvs\.[\w-]{24,}|hvb\.[\w-]{138,})(?![\w-])/g },
  { name: 'supabase_token',      regex: /\b(?:sbp_[a-f0-9]{40}|sb_secret_[A-Za-z0-9_-]{20,})(?!\w)/g },
  { name: 'sentry_token',        regex: /\b(?:sntryu_[a-f0-9]{64}(?!\w)|sntrys_[A-Za-z0-9+/]{20,}={0,2}_[A-Za-z0-9+/]{43}(?![\w+/]))/g },
  { name: 'linear_key',          regex: /\blin_api_[A-Za-z0-9]{40}(?!\w)/g },
  { name: 'notion_token',        regex: /\b(?:ntn_[A-Za-z0-9]{46}|secret_[A-Za-z0-9]{43})(?!\w)/g },
  { name: 'runcrate_key', regex: /\brc_live_[A-Za-z0-9_-]{24,}(?!\w)/g },
  // Cloudflare global API keys (`cfk_`), user API tokens (`cfut_`) and account
  // API tokens (`cfat_`): 40 characters plus a checksum
  // (https://developers.cloudflare.com/fundamentals/api/get-started/token-formats/),
  // which CLOUDFLARE_API_TOKEN lines and `curl` commands print.
  { name: 'cloudflare_token', regex: /\bcf(?:k|ut|at)_[A-Za-z0-9_-]{40,}(?!\w)/g },
  // Tailscale keys: the type, an id and the secret, as in
  // `tskey-auth-<id>-<secret>`
  // (https://tailscale.com/docs/reference/key-prefixes), which `tailscale up
  // --auth-key=…` commands, TS_AUTHKEY lines and Compose files print.
  { name: 'tailscale_key', regex: /\btskey-[a-z]+-[A-Za-z0-9]{6,}-[A-Za-z0-9]{16,}(?!\w)/g },
  { name: 'nvidia_key',          regex: /\bnvapi-[A-Za-z0-9_-]{32,}(?![\w-])/g },
  { name: 'perplexity_key',      regex: /\bpplx-[A-Za-z0-9]{32,}(?!\w)/g },
  { name: 'gitlab_token',        regex: /\bgl(?:pat|dt|rtr?|cbt|jsrt|ptt|ft|imt|agent|wt|soat|ffct|hcat|oas)-[A-Za-z0-9_-]{20,}(?:\.[A-Za-z0-9_-]+)*(?![\w-])/g },
  { name: 'huggingface_token',   regex: /\bhf_[A-Za-z0-9]{34,}(?!\w)/g },
  // Replicate API tokens (`r8_`, 40 characters in all;
  // https://replicate.com/docs/topics/security/api-tokens), which
  // REPLICATE_API_TOKEN lines and `curl -H "Authorization: …"` commands print.
  { name: 'replicate_token',     regex: /\br8_[A-Za-z0-9_-]{37}(?![\w-])/g },
  // PlanetScale service tokens (`pscale_tkn_`), OAuth tokens (`pscale_oauth_`)
  // and database passwords (`pscale_pw_`), which `pscale … --service-token` and
  // `mysql -p…` commands take as an argument with no key name next to them. mysql
  // wants its password joined to `-p`, where there is no word boundary.
  { name: 'planetscale_token',   regex: /(?<=\b|-p)pscale_(?:tkn|oauth|pw)_[A-Za-z0-9_.=-]{32,}(?!\w)/g },
  { name: 'npm_token',           regex: /\bnpm_[A-Za-z0-9]{36}(?!\w)/g },
  { name: 'groq_key',            regex: /\bgsk_[A-Za-z0-9]{40,}(?!\w)/g },
  { name: 'xai_key',             regex: /\bxai-[A-Za-z0-9]{40,}(?![\w-])/g },
  { name: 'atlassian_token',     regex: /\bATATT3[A-Za-z0-9_=-]{186}(?![\w=-])/g },
  { name: 'heroku_token',        regex: /\bHRKU-AA[A-Za-z0-9_-]{58}(?![\w-])/g },
  { name: 'grafana_token',       regex: /\b(?:glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}(?!\w)|glc_[A-Za-z0-9+/]{32,400}={0,2}(?![\w+/=]))/g },
  { name: 'postman_token',       regex: /\bPMAK-[a-f0-9]{24}-[a-f0-9]{34}(?!\w)/g },
  // New Relic user API keys (`NRAK-` + 27 characters), which `newrelic profile
  // add --apiKey …` and `curl -H 'Api-Key: …'` commands print.
  { name: 'new_relic_key',       regex: /\bNRAK-[A-Za-z0-9]{27}(?!\w)/g },
  // Figma personal access tokens (`figd_` + 40 or more chars), which
  // FIGMA_API_KEY lines, Figma MCP server configs and `X-Figma-Token`
  // headers print.
  { name: 'figma_token',         regex: /\bfigd_[A-Za-z0-9_-]{40,}(?!\w)/g },
  // Airtable personal access tokens (`pat` + 14 alphanumerics + `.` + 64 hex),
  // which AIRTABLE_API_KEY lines and Airtable MCP server configs print.
  { name: 'airtable_token',      regex: /\bpat[A-Za-z0-9]{14}\.[a-f0-9]{64}(?!\w)/g },
  { name: 'pulumi_token',        regex: /\bpul-[a-f0-9]{40}(?!\w)/g },
  { name: 'doppler_token',       regex: /\bdp\.(?:(?:pt|ct|sa|said|scim|audit)\.|st\.(?:[a-z0-9_-]{2,35}\.)?)[A-Za-z0-9]{40,44}(?!\w)/g },
  { name: 'slack_webhook',       regex: /https:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9\/_-]{20,}/g },
  { name: 'discord_webhook',     regex: /https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d{15,}\/[A-Za-z0-9_-]{40,}/g },
  { name: 'stripe_webhook_secret', regex: /\bwhsec_[A-Za-z0-9]{24,}(?!\w)/g },
  { name: 'pypi_token',          regex: /\bpypi-AgEIcHlwaS5vcmc[A-Za-z0-9_-]{50,}(?![\w-])/g },
  // RubyGems API keys (`rubygems_` + 48 hex, as rubygems.org generates them),
  // which GEM_HOST_API_KEY lines and `~/.gem/credentials` dumps print.
  { name: 'rubygems_key',        regex: /\brubygems_[a-f0-9]{48}(?!\w)/g },
  { name: 'sendgrid_key',        regex: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![\w-])/g },
  { name: 'digitalocean_token',  regex: /\bdo[opr]_v1_[a-f0-9]{64}(?!\w)/g },
  { name: 'shopify_token',       regex: /\bshp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}(?!\w)/g },
  { name: 'docker_hub_token',    regex: /\bdckr_[po]at_[A-Za-z0-9_-]{20,}(?![\w-])/g },
  { name: 'aws_temp_access_key', regex: /\bASIA[0-9A-Z]{16}\b/g },
  { name: 'aws_session_token', regex: new RegExp(`${awsKeyLookbehind(String.raw`\b(?:aws_(?:session|security)_token|SessionToken)`)}[A-Za-z0-9/+=]{100,}(?![A-Za-z0-9/+=_-]|[.][A-Za-z0-9])`, 'gi') },
  { name: 'memindex_key',  regex: new RegExp('\\bmi_[A-Za-z0-9_-]{32,}', 'g') },
  { name: 'generic_password', regex: genericBuiltinRegex(keyedLookbehind(String.raw`\b(?:\w*_?(?:password|passwd)|\w+_pwd)`)) },
  { name: 'generic_token', regex: GENERIC_TOKEN_REGEX },
  { name: 'bearer_token',     regex: genericBuiltinRegex(String.raw`(?<=\bAuthorization\s*:\s*Bearer\s*)`) },
  { name: 'basic_auth',         regex: new RegExp(String.raw`(?<=\bAuthorization\s*:\s*Basic\s+)[A-Za-z0-9+/_-]{8,}={0,2}`, 'gi') },
  { name: 'cli_flag_secret',    regex: new RegExp(String.raw`(?<=(?:^|\s)--(?:auth[-_]?token|access[-_]?token|api[-_]?key|client[-_]?secret|token|password|passwd|secret)(?:=|\s+)["']?)[^\s"'<>$%]{8,}`, 'gi') },
  { name: 'bare_secret', regex: genericBuiltinRegex(keyedLookbehind(String.raw`\b(?:api-key|apikey)`)) },
].map(matchAfterEscapedWhitespace);

export const MAX_INPUT_CHARS = 1024 * 1024;
export const OVERSIZE_MARKER = "<redacted type='oversize'/>";

const customPatternCache = new Map<string, RegExp | null>();
const warnedCustomPatterns = new Set<string>();

function warnCustomPatternOnce(key: string, warn: () => void): void {
  if (warnedCustomPatterns.has(key)) return;
  warnedCustomPatterns.add(key);
  warn();
}

function compileCustomPattern(name: string, source: string, diagnostics: RedactionDiagnostics): RegExp | null {
  const cached = customPatternCache.get(source);
  if (cached !== undefined) return cached;
  let compiled: RegExp | null = null;
  try {
    compiled = new RegExp(source, 'g');
  } catch (error) {
    warnCustomPatternOnce(`invalid\0${source}`, () =>
      diagnostics.warn('REDACT', `custom pattern skipped: invalid regex ("${name}"), so nothing is being redacted for it`, { name },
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

export function redactSensitive(
  input: string,
  config: RedactionConfig,
  diagnostics: RedactionDiagnostics = silentDiagnostics,
  builtins: RedactionPattern[] = BUILTIN_REDACTION_PATTERNS,
): RedactionResult {
  if (!config.enabled || input.length === 0) {
    return { redacted: input, counts: {}, oversize: false };
  }

  if (input.length > MAX_INPUT_CHARS) {
    diagnostics.warn('REDACT', 'field exceeds the 1M-char redaction cap; replaced by an oversize marker', undefined, {
      inputLength: input.length,
    });
    return { redacted: OVERSIZE_MARKER, counts: { oversize: 1 }, oversize: true };
  }

  const disabled = config.disabledBuiltinPatterns && config.disabledBuiltinPatterns.length > 0
    ? new Set(config.disabledBuiltinPatterns)
    : null;
  const counts: Record<string, number> = {};
  let working = input;

  // Decode individual JSON strings to find complete cookies, but replace only
  // their source spans: re-serializing the payload would round large integers.
  if (!disabled?.has('cookie') && PREFILTER_COOKIE.test(input)) {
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

  if (config.customPatterns && config.customPatterns.length > 0) {
    for (const cp of config.customPatterns) {
      if (!cp.name || cp.name.length === 0) {
        warnCustomPatternOnce(`nameless\0${cp.regex}`, () =>
          diagnostics.warn('REDACT', 'custom pattern skipped: missing name, so nothing is being redacted for it', undefined, { pattern: cp }));
        continue;
      }
      const regex = compileCustomPattern(cp.name, cp.regex, diagnostics);
      if (!regex || disabled?.has(cp.name)) continue;
      regex.lastIndex = 0;
      working = working.replace(regex, () => {
        counts[cp.name] = (counts[cp.name] ?? 0) + 1;
        return `<redacted type='${cp.name}'/>`;
      });
    }
  }

  for (let i = 0; i < builtins.length; i++) {
    const pattern = builtins[i];
    if (disabled?.has(pattern.name)) continue;
    const prefilter = REDACTION_PREFILTERS[pattern.name];
    if (prefilter && !prefilter(working)) continue;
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
    diagnostics.debug('REDACT', 'patterns matched', undefined, { counts });
  }

  return { redacted: working, counts, oversize: false };
}

export const REDACTION_MARKER_HINT =
  `If you see a "<redacted type='...'/>" marker, that field was a recognized secret pattern and was removed before storage. Treat it as a placeholder; do not infer the literal value or copy the marker itself into generated memory content.`;

export function hasRedactionMarker(text: string): boolean {
  return text.includes("<redacted type='") || text.includes('&lt;redacted type=');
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

export function redactJsonStrings<T>(
  value: T,
  config: RedactionConfig,
  diagnostics: RedactionDiagnostics = silentDiagnostics,
  builtins: RedactionPattern[] = BUILTIN_REDACTION_PATTERNS,
): T {
  if (!config.enabled) return value;
  const walk = (node: unknown, key?: string): unknown => {
    if (typeof node === 'string') {
      if (key && /^(?:set-)?cookie$/i.test(key) && node.trim().length >= 4
        && !config.disabledBuiltinPatterns?.includes('cookie')) return "<redacted type='cookie'/>";
      const result = redactSensitive(node, config, diagnostics, builtins);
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

export function resetRedactionPatternCache(): void {
  customPatternCache.clear();
  warnedCustomPatterns.clear();
}

// Commands that print a credential as a bare value with no key name, so no
// text pattern above can see it: the output of `gh auth token` is just the
// token. When a captured shell command matches, the whole tool response is
// replaced by CREDENTIAL_READER_MARKER (see redactCredentialReaderResponse).
// SEGMENT stays inside one command (`[^|;&\n]`) and is capped, so a long
// command line cannot make the scan expensive.
export const CREDENTIAL_READER_PATTERN_NAME = 'credential_reader_output';
export const CREDENTIAL_READER_MARKER = `<redacted type='${CREDENTIAL_READER_PATTERN_NAME}'/>`;
const SEGMENT = String.raw`[^|;&\n]{0,500}`;
const GAP = String.raw`[ \t]+`;
// Options before the subcommand, each with an optional value: `op --account work read`.
// At most 20, more than any of these programs has: without a limit, a line that
// repeats the program name rescans the rest each time (0.8 s for 120 KB).
const OPTIONS = String.raw`(?:${GAP}-[^\s|;&]+(?:${GAP}[^\s|;&-][^\s|;&]*)?){0,20}`;
/** `program` run by name or path in command position, in any letter case, then `rest`. */
function reader(program: string, rest: string): RegExp {
  return new RegExp(String.raw`^(?:[^\s]*[/\\])?${program}(?:\.exe)?${rest}`, 'i');
}
const CREDENTIAL_READER_COMMANDS: RegExp[] = [
  // `-w` prints only the password, `-g` prints it to stderr.
  reader('security', String.raw`${OPTIONS}${GAP}find-(?:generic|internet)-password\b(?=${SEGMENT}\s-[a-z]*[wg]\b)`),
  reader('gh', String.raw`${OPTIONS}${GAP}auth${GAP}token\b`),
  reader('aws', String.raw`\s${SEGMENT}\bsecretsmanager${GAP}get-secret-value\b`),
  reader('aws', String.raw`\s${SEGMENT}\bssm${GAP}get-parameters?(?:-by-path)?\b(?=${SEGMENT}--with-decryption\b)`),
  // The access key id is no secret and `aws_access_key` covers it.
  reader('aws', String.raw`\s${SEGMENT}\bconfigure${GAP}get\b${SEGMENT}aws_(?:secret_access_key|session_token)\b`),
  reader('aws', String.raw`\s${SEGMENT}\becr(?:-public)?${GAP}get-(?:login-password|authorization-token)\b`),
  reader('aws', String.raw`\s${SEGMENT}\bcodeartifact${GAP}get-authorization-token\b`),
  reader('gcloud', String.raw`\s${SEGMENT}\bsecrets${GAP}versions${GAP}access\b`),
  reader('az', String.raw`\s${SEGMENT}\bkeyvault${GAP}secret${GAP}show\b`),
  reader('op', String.raw`${OPTIONS}${GAP}read\b`),
  reader('bw', String.raw`${OPTIONS}${GAP}get${GAP}(?:item|notes|password|totp)\b`),
  reader('doppler', String.raw`${OPTIONS}${GAP}secrets${GAP}(?:get\b|download\b(?=${SEGMENT}--no-file\b))`),
  reader('secret-tool', String.raw`${GAP}lookup\b`),
  reader('vault', String.raw`${OPTIONS}${GAP}(?:read|kv${OPTIONS}${GAP}get)\b`),
  reader('(?:go|l)?pass', String.raw`${GAP}show\b`),
  // `git credential fill` and a helper's own `get`, such as `git credential-osxkeychain get`.
  reader('git', String.raw`${OPTIONS}${GAP}credential(?:${GAP}fill|-[\w-]+${GAP}get)\b`),
  reader('heroku', String.raw`${GAP}config(?::get)?(?![\w:.-])`),
];

const KUBE_VALUE_FLAGS = new Set([
  '-n', '--namespace', '-l', '--selector', '-o', '--output', '-f', '--filename',
  '-s', '--server', '-k', '--kustomize', '--context', '--cluster', '--user',
  '--kubeconfig', '--token', '--field-selector', '--sort-by', '--template',
  '--chunk-size', '--label-columns', '--output-watch-events', '--raw', '--subresource',
  '--request-timeout',
]);

function isKubeSecretResourceSpec(arg: string): boolean {
  return arg.split(',').some((part) => {
    const kind = part.split('/')[0].split('.')[0].toLowerCase();
    return kind === 'secret' || kind === 'secrets';
  });
}

function isKubeSecretGet(cmd: string): boolean {
  const tokens = cmd.split(' ');
  const bin = executableBasename(tokens[0] ?? '');
  if (bin !== 'kubectl' && bin !== 'oc') return false;
  let i = 1;
  while (i < tokens.length && tokens[i].startsWith('-')) {
    const flag = tokens[i++];
    if (!flag.includes('=') && KUBE_VALUE_FLAGS.has(flag) && i < tokens.length) i++;
  }
  if ((tokens[i] ?? '').toLowerCase() !== 'get') return false;
  i++;
  const positionals: string[] = [];
  let afterDoubleDash = false;
  while (i < tokens.length) {
    const tok = tokens[i++];
    if (!afterDoubleDash && tok === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && tok.startsWith('-')) {
      if (!tok.includes('=') && KUBE_VALUE_FLAGS.has(tok) && i < tokens.length) i++;
      continue;
    }
    positionals.push(tok);
  }
  if (positionals.length === 0) return false;
  if (isKubeSecretResourceSpec(positionals[0])) return true;
  const firstIsTypeName = positionals[0].includes('/');
  for (let p = 1; p < positionals.length; p++) {
    const arg = positionals[p];
    if ((firstIsTypeName || arg.includes('/') || arg.includes(',')) && isKubeSecretResourceSpec(arg)) {
      return true;
    }
  }
  return false;
}

const SHELL_KEYWORDS = new Set([
  'if', 'then', 'elif', 'else', 'fi', 'for', 'in', 'do', 'done',
  'while', 'until', 'case', 'esac', 'select', 'function', 'coproc',
  '{', '}', '!',
]);

const WRAPPER_VALUE_FLAGS: Record<string, Set<string>> = {
  sudo: new Set(['-u', '--user', '-g', '--group', '-C', '-D', '-h', '-p', '-r', '-t', '-T', '-U', '-R']),
  doas: new Set(['-u', '-C']),
  env: new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string', '--block-signal', '--default-signal', '--ignore-signal']),
  nice: new Set(['-n', '--adjustment']),
  timeout: new Set(['-k', '--kill-after', '-s', '--signal']),
  stdbuf: new Set(['-i', '--input', '-o', '--output', '-e', '--error']),
  xargs: new Set(['-a', '--arg-file', '-d', '--delimiter', '-E', '-e', '-I', '-i', '-L', '-l', '-n', '--max-args', '-P', '--max-procs', '-s', '--max-chars']),
  exec: new Set(['-a']),
  runuser: new Set(['-u', '--user', '-g', '--group', '-G', '--supp-group', '-s', '--shell', '-w', '--whitelist-environment']),
  su: new Set(['-c', '--command', '-s', '--shell', '-g', '--group', '-G', '--supp-group', '-w', '--whitelist-environment']),
  ionice: new Set(['-c', '--class', '-n', '--classdata', '-p', '-P', '-u']),
  chrt: new Set(['-p']),
};

const COMMAND_WRAPPERS = new Set([
  'sudo', 'doas', 'env', 'command', 'exec', 'builtin', 'time', 'nohup', 'nice',
  'xargs', 'timeout', 'stdbuf', 'setsid', 'ionice', 'chrt', 'runuser', 'su', 'call', 'start',
]);
const SHELL_EXECUTABLES = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'pwsh', 'powershell', 'cmd']);
const MAX_PARSE_STEPS = 250_000;

interface CommandParseState {
  steps: number;
  unresolved: boolean;
}

function executableBasename(token: string): string {
  const slash = Math.max(token.lastIndexOf('/'), token.lastIndexOf('\\'));
  const base = (slash >= 0 ? token.slice(slash + 1) : token).toLowerCase();
  return base.endsWith('.exe') ? base.slice(0, -4) : base;
}

function tokenizeSegment(segment: string): { tokens: string[]; unclosedQuote: boolean } {
  const tokens: string[] = [];
  let current = '';
  let inToken = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < segment.length && (segment[i + 1] === '"' || segment[i + 1] === '\\')) {
        current += segment[++i];
      } else if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      inToken = true;
    } else if (ch === '\\' && i + 1 < segment.length && !/^[A-Za-z]:\\/.test(current + ch) && !current.includes('\\')) {
      const next = segment[i + 1];
      if (next === ' ' || next === '\t' || next === '"' || next === "'" || next === ';' || next === '|' || next === '&' || (!inToken && /[A-Za-z0-9._-]/.test(next))) {
        current += segment[++i];
        inToken = true;
      } else {
        current += ch;
        inToken = true;
      }
    } else if (ch === ' ' || ch === '\t' || ch === '\r') {
      if (inToken) {
        tokens.push(current);
        current = '';
        inToken = false;
      }
    } else {
      current += ch;
      inToken = true;
    }
  }
  if (inToken) tokens.push(current);
  return { tokens, unclosedQuote: quote !== null };
}

function buildParenMatchMap(line: string, state: CommandParseState): Map<number, number> {
  const matches = new Map<number, number>();
  const stack: Array<{ openIdx: number; outerQuote: '"' | "'" | null }> = [];
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    if (++state.steps > MAX_PARSE_STEPS) {
      state.unresolved = true;
      return matches;
    }
    const ch = line[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === '\\' && i + 1 < line.length) {
      i++;
      continue;
    }
    if (ch === '$' && line[i + 1] === '(') {
      stack.push({ openIdx: i + 1, outerQuote: quote });
      quote = null;
      i++;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === '#' && (i === 0 || /[\s;|&(\n]/.test(line[i - 1]))) {
      while (i < line.length && line[i] !== '\n') i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      stack.push({ openIdx: i, outerQuote: null });
    } else if (ch === ')' && stack.length > 0) {
      const top = stack.pop()!;
      matches.set(top.openIdx, i);
      quote = top.outerQuote;
    }
  }
  return matches;
}

function decodeEncodedPowershell(encoded: string): string | null {
  const cleaned = encoded.trim();
  if (!cleaned || cleaned.includes('$') || !/^[A-Za-z0-9+/=]+$/.test(cleaned)) return null;
  try {
    const decoded = Buffer.from(cleaned, 'base64').toString('utf16le').replace(/\0/g, '').trim();
    return decoded.length > 0 ? decoded : null;
  } catch {
    return null;
  }
}

function segmentInvokesShell(segment: string): boolean {
  const { tokens } = tokenizeSegment(segment);
  for (const tok of tokens) {
    if (SHELL_EXECUTABLES.has(executableBasename(tok))) return true;
  }
  return false;
}

function collectExecutableCommands(
  input: string,
  out: string[],
  state: CommandParseState,
  depth = 0,
): void {
  if (state.unresolved) return;
  if (depth > 4) {
    state.unresolved = true;
    return;
  }
  const line = input.replace(/[\\`^]\r?\n/g, ' ');
  const parenMatches = buildParenMatchMap(line, state);
  if (state.unresolved) return;
  const rawSegments: string[] = [];
  let start = 0;
  let lineStartSegIdx = 0;
  let quote: '"' | "'" | null = null;
  const pendingHeredocs: Array<{ delim: string; stripTabs: boolean; quoted: boolean }> = [];

  for (let i = 0; i < line.length; i++) {
    if (++state.steps > MAX_PARSE_STEPS) {
      state.unresolved = true;
      return;
    }
    const ch = line[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === '\\' && i + 1 < line.length && (quote === '"' || quote === null)) {
      i++;
      continue;
    }
    if (ch === '$' && line[i + 1] === '(') {
      const closeIdx = parenMatches.get(i + 1);
      if (closeIdx !== undefined) {
        collectExecutableCommands(line.slice(i + 2, closeIdx), out, state, depth + 1);
        i = closeIdx;
        continue;
      }
    }
    if (ch === '`') {
      const end = line.indexOf('`', i + 1);
      if (end > i) {
        collectExecutableCommands(line.slice(i + 1, end), out, state, depth + 1);
        i = end;
        continue;
      }
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === '#' && (i === 0 || /[\s;|&(\n]/.test(line[i - 1]))) {
      if (i > start) rawSegments.push(line.slice(start, i));
      while (i < line.length && line[i] !== '\n') i++;
      start = i;
      if (i < line.length && line[i] === '\n') i--;
      continue;
    }
    if (ch === '<' && line[i + 1] === '<' && line[i + 2] !== '<') {
      let k = i + 2;
      let stripTabs = false;
      if (line[k] === '-') {
        stripTabs = true;
        k++;
      }
      while (k < line.length && (line[k] === ' ' || line[k] === '\t')) k++;
      let delim = '';
      let quoted = false;
      while (k < line.length && !/[\s;|&()\n]/.test(line[k])) {
        if (line[k] === "'" || line[k] === '"' || line[k] === '\\') {
          quoted = true;
          if (line[k] === '\\' && k + 1 < line.length) delim += line[++k];
          k++;
        } else {
          delim += line[k++];
        }
      }
      if (delim) {
        pendingHeredocs.push({ delim, stripTabs, quoted });
        i = k - 1;
        continue;
      }
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ';' || ch === '|' || ch === '&' || ch === '\n' || ch === '(' || ch === ')') {
      if (i > start) rawSegments.push(line.slice(start, i));
      start = i + 1;
      if (ch === '\n' && pendingHeredocs.length > 0) {
        const lineSegs = rawSegments.slice(lineStartSegIdx);
        const isShellHeredoc = lineSegs.some(segmentInvokesShell);
        while (pendingHeredocs.length > 0 && start <= line.length) {
          const hd = pendingHeredocs.shift()!;
          const bodyStart = start;
          let cursor = start;
          let bodyEnd = line.length;
          while (cursor <= line.length) {
            const nl = line.indexOf('\n', cursor);
            const endOfLine = nl === -1 ? line.length : nl;
            const rawLine = line.slice(cursor, endOfLine).replace(/\r$/, '');
            const candidate = hd.stripTabs ? rawLine.replace(/^\t+/, '') : rawLine;
            if (candidate === hd.delim) {
              bodyEnd = cursor;
              start = nl === -1 ? line.length : nl + 1;
              break;
            }
            if (nl === -1) {
              bodyEnd = line.length;
              start = line.length;
              break;
            }
            cursor = nl + 1;
          }
          const body = line.slice(bodyStart, bodyEnd);
          if (isShellHeredoc) {
            collectExecutableCommands(body, out, state, depth + 1);
          } else if (!hd.quoted && (body.includes('$(') || body.includes('`'))) {
            // Unquoted non-shell heredoc still executes command substitutions.
            const hdParens = buildParenMatchMap(body, state);
            for (let b = 0; b < body.length && !state.unresolved; b++) {
              if (body[b] === '$' && body[b + 1] === '(') {
                const cIdx = hdParens.get(b + 1);
                if (cIdx !== undefined) {
                  collectExecutableCommands(body.slice(b + 2, cIdx), out, state, depth + 1);
                  b = cIdx;
                }
              } else if (body[b] === '`') {
                const endBt = body.indexOf('`', b + 1);
                if (endBt > b) {
                  collectExecutableCommands(body.slice(b + 1, endBt), out, state, depth + 1);
                  b = endBt;
                }
              }
            }
          }
        }
        i = start - 1;
        lineStartSegIdx = rawSegments.length;
      } else if (ch === '\n') {
        lineStartSegIdx = rawSegments.length;
      }
    }
  }
  if (start < line.length) rawSegments.push(line.slice(start));

  for (const raw of rawSegments) {
    if (state.unresolved) return;
    const { tokens } = tokenizeSegment(raw);
    let idx = 0;
    while (idx < tokens.length) {
      const tok = tokens[idx];
      if (/^[A-Za-z_]\w*=/.test(tok)) {
        idx++;
        continue;
      }
      if (SHELL_KEYWORDS.has(tok.toLowerCase())) {
        // `for <var> in ...` / `case <word> in` / `function <name>` do not hold a command in this segment.
        const kw = tok.toLowerCase();
        if (kw === 'for' || kw === 'case' || kw === 'select' || kw === 'function' || kw === 'in') {
          idx = tokens.length;
          break;
        }
        idx++;
        continue;
      }
      const base = executableBasename(tok);
      if (COMMAND_WRAPPERS.has(base)) {
        idx++;
        const valueFlags = WRAPPER_VALUE_FLAGS[base];
        while (idx < tokens.length) {
          const arg = tokens[idx];
          if (arg === '--') {
            idx++;
            break;
          }
          if (base === 'start' && arg.startsWith('/')) {
            idx++;
            if (arg.toLowerCase() === '/d' && idx < tokens.length) idx++;
            continue;
          }
          if (!arg.startsWith('-')) break;
          idx++;
          if (!arg.includes('=') && valueFlags?.has(arg) && idx < tokens.length) {
            const flagVal = tokens[idx++];
            if ((base === 'env' && (arg === '-S' || arg === '--split-string')) ||
                (base === 'su' && (arg === '-c' || arg === '--command'))) {
              collectExecutableCommands(flagVal, out, state, depth + 1);
            }
          } else if (base === 'env' && /^-(?:S|-split-string=)/.test(arg)) {
            const val = arg.startsWith('-S') ? arg.slice(2) : arg.slice('--split-string='.length);
            if (val) collectExecutableCommands(val, out, state, depth + 1);
          }
        }
        if (base === 'timeout' && idx < tokens.length && !tokens[idx].startsWith('-')) {
          idx++;
        }
        if (base === 'start' && idx < tokens.length && tokens[idx] === '') {
          idx++;
        }
        continue;
      }
      break;
    }
    if (idx >= tokens.length) continue;
    const active = tokens.slice(idx);
    const cmd = executableBasename(active[0]);
    if (cmd.includes('$') || cmd.includes('`')) {
      state.unresolved = true;
      return;
    }
    if (SHELL_EXECUTABLES.has(cmd)) {
      for (let i = 1; i + 1 < active.length; i++) {
        const flag = active[i];
        if (cmd === 'cmd' && /^\/[ck]$/i.test(flag)) {
          collectExecutableCommands(active.slice(i + 1).join(' '), out, state, depth + 1);
          break;
        }
        if ((cmd === 'pwsh' || cmd === 'powershell') && /^(?:-c|-command|\/c)$/i.test(flag)) {
          collectExecutableCommands(active.slice(i + 1).join(' '), out, state, depth + 1);
          break;
        }
        if ((cmd === 'pwsh' || cmd === 'powershell') && /^(?:-e|-ec|-enc|-encodedcommand)$/i.test(flag)) {
          const decoded = decodeEncodedPowershell(active[i + 1]);
          if (decoded) {
            collectExecutableCommands(decoded, out, state, depth + 1);
          } else {
            state.unresolved = true;
          }
          break;
        }
        if (/^(?:-[a-z]*c[a-z]*|\/c|-command)$/i.test(flag)) {
          collectExecutableCommands(active[i + 1], out, state, depth + 1);
          break;
        }
      }
    } else if (cmd === 'eval' && active.length > 1) {
      collectExecutableCommands(active.slice(1).join(' '), out, state, depth + 1);
    }
    out.push(active.map((t) => t.replace(/[\s|;&]/g, '_')).join(' '));
  }
}

/** True when the shell command prints a credential that no text pattern can recognize. */
export function isCredentialReaderCommand(command: string): boolean {
  const commands: string[] = [];
  const state: CommandParseState = { steps: 0, unresolved: false };
  collectExecutableCommands(command, commands, state);
  if (state.unresolved) return true;
  return commands.some((cmd) => isKubeSecretGet(cmd) || CREDENTIAL_READER_COMMANDS.some((pattern) => pattern.test(cmd)));
}

/**
 * The marker standing in for the whole response of a credential-reader
 * command, or null when the command is not one, redaction is off, or the
 * `credential_reader_output` built-in is disabled by name.
 */
export function redactCredentialReaderResponse(command: string, config: RedactionConfig): string | null {
  if (!config.enabled || config.disabledBuiltinPatterns?.includes(CREDENTIAL_READER_PATTERN_NAME)) return null;
  return isCredentialReaderCommand(command) ? CREDENTIAL_READER_MARKER : null;
}

// Hosted clients also redact short assignments. Scan quoted values as a whole,
// including JSON-escaped quote delimiters, before vendor patterns split them.
const CREDENTIAL_ASSIGNMENT = /((?:api[_-]?key|apikey|access[_-]?key|secret[_-]?key|client[_-]?secret|secret|password|passwd|pwd|auth[_-]?token|token|credentials?|private[_-]?key)(?:\\*["'])?[ \t]*[:=][ \t]*)/gi;
export function redactCredentialAssignments(text: string, marker: string): string {
  CREDENTIAL_ASSIGNMENT.lastIndex = 0;
  let out = '';
  let cursor = 0;
  for (;;) {
    const match = CREDENTIAL_ASSIGNMENT.exec(text);
    if (!match) break;
    const start = match.index + match[0].length;
    let quoteAt = start;
    while (text[quoteAt] === '\\') quoteAt += 1;
    const quote = text[quoteAt];
    let end = start;
    let delimiter = '';
    if (quote === '"' || quote === "'") {
      delimiter = text.slice(start, quoteAt + 1);
      end = quoteAt + 1;
      const escapes = quoteAt - start;
      while (end < text.length) {
        const runStart = end;
        while (text[end] === '\\') end += 1;
        const run = end - runStart;
        if (text[end] === quote && run % (2 * (escapes + 1)) === escapes) {
          end += 1;
          break;
        }
        // An escaped quote/backslash in a raw quoted string is part of its value.
        if (end < text.length) end += 1;
      }
      out += text.slice(cursor, start) + delimiter + marker;
      if (text.slice(end - delimiter.length, end) === delimiter) out += delimiter;
    } else {
      while (end < text.length && !'\n\r"\'`,;&'.includes(text[end]!)) end += 1;
      out += text.slice(cursor, start) + (end === start ? '' : marker);
    }
    cursor = end;
    CREDENTIAL_ASSIGNMENT.lastIndex = end;
  }
  return out + text.slice(cursor);
}
