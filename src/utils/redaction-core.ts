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
  validate?: (match: string, input: string, index: number) => boolean;
}

function isBase64UserPass(value: string): boolean {
  if (value.length < 8 || value.length % 4 !== 0) return false;
  try {
    return /^[\x21-\x7e]+:[\x20-\x7e]+$/.test(atob(value));
  } catch {
    return false;
  }
}

const REGISTRY_SCOPED_NPMRC_PREFIX = /\/:_(?:password|auth)\s{0,8}=\s{0,8}(?:\\{0,3}["'])?$/;

function isNpmrcPassword(value: string, input: string, index: number): boolean {
  return /[0-9=]/.test(value)
    || value.length >= 24
    || isBase64UserPass(value)
    || REGISTRY_SCOPED_NPMRC_PREFIX.test(input.slice(Math.max(0, index - 32), index));
}

function isDockerConfigAuth(value: string): boolean {
  return (value.length >= 12 && (/[0-9=]/.test(value) || value.length >= 24)) || isBase64UserPass(value);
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

const GENERIC_VALUE_NON_LETTER = String.raw`[0-9_.\-+/=~@#$%^*!?]`;
const GENERIC_VALUE_CLASS = String.raw`[A-Za-z0-9_.\-+/=~@#$%^*!?]`;
const GENERIC_VALUE = `(?=${GENERIC_VALUE_CLASS}{8})${GENERIC_VALUE_NON_LETTER}*[A-Za-z]${GENERIC_VALUE_CLASS}*`;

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
const COOKIE_VALUE_CHAR = String.raw`[^\\\n\r"'\`<]`;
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
const UNQUOTED_COOKIE_CHAR = String.raw`(?:[^\\\s"'\`<;&|]|(?<=\^)[;&|]|(?:;+[^\s=;&|"'\\<]+)+=)`;
// `\\$` in a value is an escaped character, not its end. `\\n`, `\\r` and `\\t` stay separators: in JSON text they are.
const ESCAPED_COOKIE_CHAR = String.raw`\\{1,2}[^\\\s"'\`<nrt]`;
// Each alternative starts with a short check, so the search back runs only right
// after an option.
const CURL_COOKIE_REGEX = new RegExp([
  String.raw`(?<=["'])(?=[^\s=;"'\\<]+=)(?<=${COOKIE_OPTION}[$^]?\\{0,3}["'])(?:${COOKIE_VALUE_CHAR}|${ESCAPED_COOKIE_CHAR}){4,}`,
  String.raw`(?<=${FLAG_B}${OPTION_GAP}{0,8}|${COOKIE_LONG_OPTION})(?=[^\s=;"'\\<$^])(?<=${COOKIE_OPTION})(?=[^\s=;"'\\<$^]+=)(?:${UNQUOTED_COOKIE_CHAR}|${ESCAPED_COOKIE_CHAR}){4,}`,
].join('|'), 'g');

const PREFILTER_COOKIE = /cookie/i;
const PREFILTER_CURL_COOKIE = /curl|--cookie/i;
const PREFILTER_AWS_SECRET = /aws_secret_access_key|secretaccesskey/i;
const PREFILTER_AWS_SESSION = /aws_(?:session|security)_token|sessiontoken/i;
const PREFILTER_AZURE_KEY = /accountkey|sharedaccesskey/i;
const PREFILTER_GITHUB_PAT = /gh[oprsu]_|github_pat_/;
const PREFILTER_GITLAB_TOKEN = /gl(?:pat|dt|rtr?|cbt|jsrt|ptt|ft|imt|agent|wt|soat|ffct|hcat|oas)-/;
const PREFILTER_INFISICAL = /st\.[0-9a-f]{8}-[0-9a-f]{4}-/;
const PREFILTER_SLACK_WEBHOOK = /hooks\.slack\.com/;
const PREFILTER_DISCORD_WEBHOOK = /discord(?:app)?\.com/;
const PREFILTER_WORKER_SECRET = /worker-secret=|x-memindex-secret/i;
const PREFILTER_GENERIC_PASSWORD = /passw|_pwd/i;
const PREFILTER_GENERIC_TOKEN = /token|secret|api[_-]?key/i;
const PREFILTER_AUTHORIZATION = /authorization/i;
const PREFILTER_BEARER = /bearer/i;
const PREFILTER_BASIC = /basic/i;
const PREFILTER_BARE_SECRET = /api-?key/i;
const PREFILTER_RESEND = /re_[1-9A-HJ-NP-Za-km-z]{8}_/;

// Necessary-condition guards for each built-in pattern. Returning false proves
// the full regex cannot match; omitting a key fails safe by always running it.
const REDACTION_PREFILTERS: Record<string, (text: string) => boolean> = {
  url_password: (t) => t.includes('://') && t.includes('@'),
  cookie: (t) => PREFILTER_COOKIE.test(t),
  curl_cookie: (t) => PREFILTER_CURL_COOKIE.test(t),
  aws_access_key: (t) => t.includes('AKIA'),
  aws_secret_key: (t) => PREFILTER_AWS_SECRET.test(t),
  aws_bedrock_key: (t) => t.includes('ABSK') || t.includes('bedrock-api-key-'),
  azure_connection_key: (t) => PREFILTER_AZURE_KEY.test(t),
  azure_sas_signature: (t) => t.includes('sig='),
  posthog_key: (t) => t.includes('phx_'),
  readme_key: (t) => t.includes('rdme_'),
  azure_client_secret: (t) => t.includes('Q~'),
  github_pat: (t) => t.includes('_') && PREFILTER_GITHUB_PAT.test(t),
  openai_key: (t) => t.includes('sk-'),
  resend_key: (t) => PREFILTER_RESEND.test(t),
  anthropic_key: (t) => t.includes('sk-ant-'),
  slack_token: (t) => t.includes('xox') || t.includes('xapp-'),
  sourcegraph_token: (t) => t.includes('sgp_') || t.includes('slk_'),
  telegram_bot_token: (t) => t.includes(':A'),
  jwt: (t) => t.includes('eyJ'),
  langsmith_key: (t) => t.includes('lsv2_'),
  private_key_pem: (t) => t.includes('PRIVATE KEY'),
  stripe_key: (t) => t.includes('_live_') || t.includes('_test_'),
  square_token: (t) => t.includes('EAAA') || t.includes('sq0'),
  shippo_token: (t) => t.includes('shippo_'),
  google_api_key: (t) => t.includes('AIza') || t.includes('AQ.Ab'),
  pinecone_key: (t) => t.includes('pcsk_'),
  google_oauth_secret: (t) => t.includes('GOCSPX-'),
  duffel_token: (t) => t.includes('duffel_'),
  mapbox_token: (t) => t.includes('sk.eyJ') || t.includes('tk.eyJ'),
  mailgun_key: (t) => t.includes('key-'),
  google_oauth_token: (t) => t.includes('ya29.'),
  databricks_token: (t) => t.includes('dapi'),
  openshift_token: (t) => t.includes('sha256~'),
  clojars_token: (t) => t.includes('CLOJARS_'),
  vault_token: (t) => t.includes('hvs.') || t.includes('hvb.'),
  private_key_base64: (t) => t.includes('LS0tLS1CRUdJTi'),
  terraform_cloud_token: (t) => t.includes('.atlasv1.'),
  supabase_token: (t) => t.includes('sbp_') || t.includes('sb_secret_'),
  sentry_token: (t) => t.includes('sntry'),
  linear_key: (t) => t.includes('lin_api_'),
  notion_token: (t) => t.includes('ntn_') || t.includes('secret_'),
  buildkite_token: (t) => t.includes('bkua_'),
  runcrate_key: (t) => t.includes('rc_live_'),
  infracost_key: (t) => t.includes('ico-'),
  cloudflare_token: (t) => t.includes('cfk_') || t.includes('cfut_') || t.includes('cfat_'),
  netlify_token: (t) => t.includes('nfp_') || t.includes('nfc_') || t.includes('nfo_'),
  vercel_token: (t) => t.includes('vc') && t.includes('_'),
  tailscale_key: (t) => t.includes('tskey-'),
  fly_token: (t) => t.includes('fo1_') || t.includes('fm1') || t.includes('fm2_'),
  nvidia_key: (t) => t.includes('nvapi-'),
  perplexity_key: (t) => t.includes('pplx-'),
  together_key: (t) => t.includes('tgp_v1_'),
  jina_key: (t) => t.includes('jina_'),
  cursor_key: (t) => t.includes('key_'),
  voyage_key: (t) => t.includes('pa-'),
  wandb_key: (t) => t.includes('wandb_v1_'),
  neon_api_key: (t) => t.includes('napi_'),
  gitlab_token: (t) => t.includes('gl') && PREFILTER_GITLAB_TOKEN.test(t),
  huggingface_token: (t) => t.includes('hf_'),
  replicate_token: (t) => t.includes('r8_'),
  apify_token: (t) => t.includes('apify_api_'),
  planetscale_token: (t) => t.includes('pscale_'),
  contentful_token: (t) => t.includes('CFPAT-'),
  npm_token: (t) => t.includes('npm_'),
  npmrc_auth_token: (t) => t.includes(':_authToken'),
  npmrc_password: (t) => t.includes('_password') || t.includes('_auth'),
  onepassword_token: (t) => t.includes('ops_eyJ') || t.includes('A3-'),
  groq_key: (t) => t.includes('gsk_'),
  xai_key: (t) => t.includes('xai-'),
  atlassian_token: (t) => t.includes('ATATT3'),
  bitbucket_token: (t) => t.includes('ATCTT3') || t.includes('ATBB'),
  elevenlabs_key: (t) => t.includes('sk_'),
  fireworks_key: (t) => t.includes('fw_'),
  tavily_key: (t) => t.includes('tvly-'),
  firecrawl_key: (t) => t.includes('fc-'),
  hubspot_token: (t) => t.includes('pat-'),
  vercel_blob_token: (t) => t.includes('vercel_blob_rw_'),
  dropbox_token: (t) => t.includes('sl.'),
  typeform_token: (t) => t.includes('tfp_'),
  jfrog_token: (t) => t.includes('AKCp') || t.includes('cmVmdGtu'),
  mailchimp_key: (t) => t.includes('-us'),
  heroku_token: (t) => t.includes('HRKU-AA'),
  prefect_key: (t) => t.includes('pnu_'),
  grafana_token: (t) => t.includes('glsa_') || t.includes('glc_'),
  postman_token: (t) => t.includes('PMAK-'),
  sonar_token: (t) => t.includes('sqa_') || t.includes('sqp_') || t.includes('squ_') || t.includes('sqco_'),
  new_relic_key: (t) => t.includes('NRAK-'),
  dynatrace_token: (t) => t.includes('dt0'),
  harness_token: (t) => t.includes('pat.'),
  easypost_key: (t) => t.includes('EZAK') || t.includes('EZTK'),
  flutterwave_key: (t) => t.includes('FLWSECK'),
  figma_token: (t) => t.includes('figd_'),
  airtable_token: (t) => t.includes('pat'),
  scalingo_token: (t) => t.includes('tk-us-'),
  pulumi_token: (t) => t.includes('pul-'),
  infisical_token: (t) => PREFILTER_INFISICAL.test(t),
  doppler_token: (t) => t.includes('dp.'),
  slack_webhook: (t) => PREFILTER_SLACK_WEBHOOK.test(t),
  chat_webhook: (t) => /hooks\.zapier\.com|feishu\.cn|larksuite\.com|chat\.googleapis\.com|oapi\.dingtalk\.com|qyapi\.weixin\.qq\.com/i.test(t),
  discord_webhook: (t) => PREFILTER_DISCORD_WEBHOOK.test(t),
  stripe_webhook_secret: (t) => t.includes('whsec_'),
  pypi_token: (t) => t.includes('pypi-AgE'),
  rubygems_key: (t) => t.includes('rubygems_'),
  crates_io_token: (t) => t.includes('cio'),
  nuget_key: (t) => t.includes('oy2'),
  sendgrid_key: (t) => t.includes('SG.'),
  docker_config_auth: (t) => t.includes('auth'),
  brevo_key: (t) => t.includes('sib-'),
  frameio_token: (t) => t.includes('fio-u-'),
  age_secret_key: (t) => t.includes('AGE-SECRET-KEY-1'),
  digitalocean_token: (t) => t.includes('_v1_'),
  shopify_token: (t) => t.includes('shp') && t.includes('_'),
  circleci_token: (t) => t.includes('CCIPAT_'),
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
  `${keyedLookbehind(String.raw`\b\w*_(?:${BARE_TOKEN_KEY}|apikey)`)}${GENERIC_VALUE}`,
  `(?<=${ESCAPED_QUOTE}${BARE_TOKEN_KEY}${ESCAPED_QUOTE}${BOUNDED_SPACE}:${BOUNDED_SPACE}${ESCAPED_QUOTE})${GENERIC_VALUE}`,
  `(?<=${ASSIGNMENT_START}${BARE_TOKEN_KEY}=${OPTIONAL_QUOTE})${GENERIC_VALUE}(?!\\(|${GENERIC_VALUE_CLASS})`,
  String.raw`(?<=--(?:token|secret|api[-_]key)(?:=|[ \t]{1,8})${OPTIONAL_QUOTE})${GENERIC_VALUE}`,
  `(?<=${LINE_START}${BARE_TOKEN_KEY}:[ \\t]{1,8}${OPTIONAL_QUOTE})${GENERIC_VALUE}(?=${LINE_END})`,
].join('|'), 'gi');
// The same keys in camelCase (`apiKey`, `accessToken`, `clientSecret`), case-sensitive
// so that `csrftoken` or `nosecret` don't count. These names are as common in
// code as in config, so the value has to be a quoted string (`"accessToken": "…"`,
// `apiKey: '…'`, `const clientSecret = "…"`) or an assignment with no spaces
// around `=` whose value is not a call.
const CAMEL_TOKEN_KEY = String.raw`(?<![A-Za-z0-9_])(?:[A-Za-z][A-Za-z0-9]{0,40}(?:Token|Secret|A(?:pi|PI)Key)|api[Kk]ey)`;
const GENERIC_CAMEL_TOKEN_REGEX = new RegExp([
  `(?<=${CAMEL_TOKEN_KEY}${OPTIONAL_QUOTE}${BOUNDED_SPACE}[=:]${BOUNDED_SPACE}${ESCAPED_QUOTE})${GENERIC_VALUE}(?=${ESCAPED_QUOTE})`,
  `(?<=${ASSIGNMENT_START}${CAMEL_TOKEN_KEY}=${OPTIONAL_QUOTE})${GENERIC_VALUE}(?!\\(|${GENERIC_VALUE_CLASS})`,
].join('|'), 'g');

// A Cookie/Set-Cookie header value runs to a line end, a quote, a backtick, a
// backslash (an escaped `\n` or `\"` in JSON text) or a `<` (a marker).
// What follows `cookie:` or `cookie =` is often code or prose instead: `const
// cookie = parse(header)`, `"cookie": "^1.0.2"`, `fix the cookie: it expires too
// early`. So the value has to look like a cookie, in one of three ways.
// It starts with a `name=`, after any cookies that have no name (`foo; sid=…`).
// A name can hold one `:` (`koa:sess`). With more, text that repeats `cookie:`
// would be read to its end again from each one.
const COOKIE_NAME_CHAR = String.raw`[^\s=:;,/"'\`\\<>(){}]`;
const COOKIE_NAME = String.raw`(?:${COOKIE_NAME_CHAR}*;[ \t]?)*${COOKIE_NAME_CHAR}+(?::${COOKIE_NAME_CHAR}+)?=`;
// Or it holds an id: 12 or more hex, base64 or URL-encoded characters with a digit
// among them. This finds a value that has no name (`COOKIE=53616c74…` in a .env
// file) or sits in a printed object (`Cookie: {JSESSIONID=…}`). Shorter ones are
// often names in code (`response1`, `Uint8Array`). Only the first 200 characters
// are searched, which keeps text that repeats `cookie:` cheap. That is enough for
// a Roblox cookie, whose id follows a warning of 115 characters.
const COOKIE_ID = String.raw`${COOKIE_VALUE_CHAR}{0,200}?(?<![\w%+/-])(?=[\w%+/-]*\d)[\w%+/-]{12}`;
// Or it is one word assigned without spaces, as in a .env file (`COOKIE=hunter2`,
// `COOKIE="hunter2"`). The word has to end its line or string, so `cookie=header)`
// and `document.cookie=name+value;` are left alone.
const COOKIE_ENV_VALUE = String.raw`(?<=cookie=${OPTIONAL_QUOTE})[\w%/.~|-]{4,}[ \t]*(?:$|[\\\n\r"'\`])`;
const COOKIE_REGEX = new RegExp([
  String.raw`(?<=(?:^|[\r\n])[ \t]*(?:[<>][ \t]*)?(?:set-)?cookie[ \t]*:[ \t]*)(?![ \t])(?=${COOKIE_NAME}|${COOKIE_ID}|[\w%/.~|-]{4,}[ \t]*(?:$|\r?\n))[^\r\n<]{4,}`,
  String.raw`(?<='(?:set-)?cookie[ \t]*:[ \t]*)(?![ \t])(?=${COOKIE_NAME}|${COOKIE_ID})[^'\r\n<]{4,}`,
  String.raw`(?<="(?:set-)?cookie[ \t]*:[ \t]*)(?![ \t])(?=${COOKIE_NAME}|${COOKIE_ID})(?:\\.|[^"\\\r\n<]){4,}`,
  String.raw`(?<=\b(?:set-)?cookie${OPTIONAL_QUOTE}${BOUNDED_SPACE}[=:]${BOUNDED_SPACE}(?:\[${BOUNDED_SPACE})?${OPTIONAL_QUOTE})(?![ \t])(?=${COOKIE_NAME}|${COOKIE_ID}|${COOKIE_ENV_VALUE})${COOKIE_VALUE_CHAR}{4,}`,
].join('|'), 'gi');

function webhookHost(host: string): string {
  const ci = host.replace(/\\.|[a-z]/g, (c) => (c.length === 1 ? `[${c}${c.toUpperCase()}]` : c));
  return String.raw`(?:^|\/\/|@|[^\w.\/@%-])${ci}`;
}

export const BUILTIN_REDACTION_PATTERNS: RedactionPattern[] = [
  { name: 'url_password', regex: /(?<=\b[a-z][a-z0-9+.-]*:\/\/[^\s:\/@'\"<>]*:)(?!(?:\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|<[^\s<>@]+>)@)(?:[^\s\/@'\"<>]+(?:@[^\s\/@?#\\'\"<>]*)*|(?:@[^\s\/@?#\\'\"<>]*)+)(?=@)/gi },
  { name: 'cookie', regex: COOKIE_REGEX },
  // Its own pattern because `-b` is case-sensitive: curl's `-B` is `--use-ascii`.
  { name: 'curl_cookie', regex: CURL_COOKIE_REGEX },
  { name: 'aws_access_key',  regex: /AKIA[0-9A-Z]{16}/g },
  { name: 'aws_secret_key', regex: new RegExp(`${awsKeyLookbehind(String.raw`(?:aws_secret_access_key|\bSecretAccessKey)`)}[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=_-]|[.][A-Za-z0-9])`, 'gi') },
  // Amazon Bedrock API keys: long-term ones (`ABSK` + base64) and short-term ones
  // (`bedrock-api-key-` + a base64 presigned URL for bedrock.amazonaws.com), the
  // formats in Gitleaks, which AWS_BEARER_TOKEN_BEDROCK lines print.
  { name: 'aws_bedrock_key', regex: /\b(?:ABSK[A-Za-z0-9+\/]{109,269}={0,2}|bedrock-api-key-YmVkcm9jay5hbWF6b25hd3MuY29t[A-Za-z0-9+\/=_-]*)(?![\w+\/=-])/g },
  // The key inside an Azure connection string: `AccountKey=…` for Storage and
  // Cosmos DB (64 bytes in base64), `SharedAccessKey=…` for Service Bus, Event
  // Hubs and IoT Hub (32 bytes). The account and endpoint around it stay readable
  // (https://learn.microsoft.com/azure/storage/common/storage-configure-connection-string).
  { name: 'azure_connection_key', regex: new RegExp(`${keyedLookbehind(String.raw`\b(?:AccountKey|SharedAccessKey)`)}(?:[A-Za-z0-9+/]{86}==|[A-Za-z0-9+/]{43}=)(?![A-Za-z0-9+/=])`, 'gi') },
  // The signature of an Azure shared access signature (SAS): `sig=` in a Blob,
  // Queue, Service Bus or Logic Apps URL is a base64 HMAC-SHA256, usually
  // percent-encoded, and anyone holding the URL can use it. The rest of the URL
  // stays readable (https://learn.microsoft.com/azure/storage/common/storage-sas-overview).
  // A Logic Apps or Power Automate trigger URL (what a Teams workflow webhook is)
  // signs with `sv=1.0&sig=` and unpadded base64url.
  { name: 'azure_sas_signature', regex: /(?<=(?:[?&;]|\\{1,3}u0026|[ "']|^)sig=)(?:[A-Za-z0-9+\/]|%2[BbFf]){43}(?:=|%3[Dd])|(?<=(?:[?&]|\\{1,3}u0026|&amp;)sv=1\.0(?:&|\\{1,3}u0026|&amp;)sig=)[A-Za-z0-9_-]{43}(?![\w-])/g },
  // PostHog personal API keys (`phx_` + 43-48 characters, the format TruffleHog's
  // posthog detector matches), which POSTHOG_PERSONAL_API_KEY / POSTHOG_CLI_API_KEY
  // lines, `personalApiKey` SDK options and `Authorization: Bearer` headers print.
  // `phc_` project keys are public and stay readable.
  { name: 'posthog_key',     regex: /\bphx_[A-Za-z0-9_]{43,48}(?!\w)/g },
  // ReadMe API keys (`rdme_` + 70 lowercase letters or digits, the shape in
  // Gitleaks `readme-api-token` and TruffleHog's `readme` detector), which
  // README_API_KEY lines, `rdme … --key` and `curl -u <key>:` commands print.
  { name: 'readme_key',      regex: /\brdme_[a-z0-9]{70}(?!\w)/g },
  // Microsoft Entra ID (Azure AD) client secrets: three characters, a digit, `Q~`
  // and 31-34 more, the format in Gitleaks, which AZURE_CLIENT_SECRET lines and
  // `az ad sp create-for-rbac` print.
  { name: 'azure_client_secret', regex: /(?:(?<=\\[nrt])|(?<![\w~.-]))[A-Za-z0-9_~.]{3}\dQ~[A-Za-z0-9_~.-]{31,34}(?![\w~.-])/g },
  // GitHub tokens. A GitHub App refresh token (`ghr_`) has 76 characters after
  // its prefix in GitHub's documentation, the others 36, so the length is a
  // minimum: with exactly 36 the longer token was stored verbatim.
  { name: 'github_pat',      regex: /\bgh[oprsu]_[A-Za-z0-9]{36,255}\b|\bghs_[A-Za-z0-9._-]{35,}[A-Za-z0-9_-]|\bgithub_pat_[A-Za-z0-9_]{82}\b/g },
  { name: 'openai_key',      regex: /\bsk-(?!ant-)[A-Za-z0-9_-]{20,}(?!\w)/g },
  // Resend API keys (`re_` + 8 base58 characters + `_` + 24, the format
  // TruffleHog's resend detector matches), which RESEND_API_KEY lines,
  // `resend … --api-key` commands, `new Resend('…')` calls and
  // `Authorization: Bearer` headers print.
  { name: 'resend_key',      regex: /\bre_[1-9A-HJ-NP-Za-km-z]{8}_[1-9A-HJ-NP-Za-km-z]{24}(?!\w)/g },
  { name: 'anthropic_key',   regex: /\bsk-ant-[A-Za-z0-9_-]{20,}(?!\w)/g },
  // Slack bot/user/legacy tokens (`xoxb-`, `xoxp-`, …), refresh tokens from
  // token rotation (`xoxe-`) and app-level Socket Mode tokens (`xapp-`).
  { name: 'slack_token',     regex: /\b(?:xox[abceprs]|xapp)-[A-Za-z0-9-]{10,}(?!\w)|\bxoxd-[A-Za-z0-9%+\/=_-]{10,}/g },
  // Sourcegraph access tokens (`sgp_` + 40 hex, optionally with a 16-hex or
  // `local` instance part) and Cody Gateway keys (`slk_` + 64 hex), per Gitleaks
  // and TruffleHog, which SRC_ACCESS_TOKEN lines and `Authorization: token`
  // headers print. Bare 40-hex legacy tokens look like git SHAs and are kept.
  { name: 'sourcegraph_token', regex: /\b(?:sgp_(?:[a-fA-F0-9]{16}|local)_[a-fA-F0-9]{40}|sgp_[a-fA-F0-9]{40}|slk_[a-f0-9]{64})(?!\w)/g },
  // Telegram bot tokens (`<bot id>:A` + 34 characters), which
  // TELEGRAM_BOT_TOKEN lines and `api.telegram.org/bot<token>/…`
  // URLs print; the `bot` in the URL is kept.
  { name: 'telegram_bot_token', regex: /(?<=\b|\bbot)[0-9]{6,16}:A[A-Za-z0-9_-]{34}(?![\w-])/g },
  { name: 'jwt',             regex: /\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?!\w)/g },
  // LangSmith personal access tokens (`lsv2_pt_`) and service keys (`lsv2_sk_`),
  // 32 hex + `_` + 10 hex (the format TruffleHog's langsmith detector matches),
  // which LANGSMITH_API_KEY / LANGCHAIN_API_KEY lines, `--api-key` flags,
  // `Client(api_key=…)` calls and `x-api-key` headers print.
  { name: 'langsmith_key',   regex: /\blsv2_(?:pt|sk)_[a-f0-9]{32}_[a-f0-9]{10}(?!\w)/g },
  // First every key block that ends, together with any cut-off key right before it, so the short
  // last line of the cut one goes too. `endMarker` keeps a text full of BEGIN lines fast.
  {
    name: 'private_key_pem',
    regex: /-----BEGIN (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED (?:SIGSTORE |COSIGN )?)?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED (?:SIGSTORE |COSIGN )?)?PRIVATE KEY(?: BLOCK)?-----/g,
    endMarker: /-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED (?:SIGSTORE |COSIGN )?)?PRIVATE KEY(?: BLOCK)?-----/g,
  },
  // Then a key that was cut before its END line.
  {
    name: 'private_key_pem',
    regex: /-----BEGIN (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED (?:SIGSTORE |COSIGN )?)?PRIVATE KEY(?: BLOCK)?-----(?:(?:(?!-----BEGIN )[\s\S])*?-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED (?:SIGSTORE |COSIGN )?)?PRIVATE KEY(?: BLOCK)?-----|(?:(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n)+[A-Za-z-]+: [^\r\n\\]*)*(?:(?:(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n)+[A-Za-z0-9+\/]{60,}={0,2}(?=[\s"'\\]|$))+(?:(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n)+[A-Za-z0-9+\/]{16,}={0,2}(?=[\s"'\\]|$))?|(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n)+[A-Za-z0-9+\/]{16,}={0,2}(?=(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n){0,4}(?:\\{0,3}["']|$))))/g,
  },
  { name: 'stripe_key',      regex: /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{24,}\b/g },
  // Square access tokens (`EAAA…`, older ones `sq0atp-…`) and OAuth application
  // secrets (`sq0csp-…`, `sandbox-sq0csb-…`), with the lengths Gitleaks and
  // TruffleHog use. `sq0idp-…` application IDs are public and stay. A `+`, `/` or
  // `=` next to an `EAAA…` run means it is part of a longer base64 text.
  { name: 'square_token',    regex: /(?<![+/])\bEAAA[A-Za-z0-9_-]{60}(?![\w+/=-])|\bsq0(?:atp-[A-Za-z0-9_-]{22}|cs[bp]-[A-Za-z0-9_-]{43})(?![\w-])/g },
  // Shippo API tokens (`shippo_live_` / `shippo_test_` + 40 hex, the shape in
  // Gitleaks `shippo-api-token`), which SHIPPO_API_TOKEN lines and
  // `Authorization: ShippoToken` headers print.
  { name: 'shippo_token',    regex: /\bshippo_(?:live|test)_[a-fA-F0-9]{40}(?!\w)/g },
  { name: 'google_api_key',  regex: /\b(?:AIza[0-9A-Za-z_-]{35}|AQ\.Ab[0-9A-Za-z_-]{40,})(?!\w)/g },
  // Pinecone API keys (`pcsk_` + 5-6 characters + `_` + 63, the format
  // TruffleHog's pinecone detector matches), which PINECONE_API_KEY lines,
  // `pc auth configure --api-key` commands, `Pinecone(api_key=…)` calls and
  // `Api-Key` headers print.
  { name: 'pinecone_key',    regex: /\bpcsk_[A-Za-z0-9]{5,6}_[A-Za-z0-9]{63}(?!\w)/g },
  { name: 'google_oauth_secret', regex: /\bGOCSPX-[A-Za-z0-9_-]{28}(?![\w-])/g },
  // Duffel API tokens (`duffel_test_` / `duffel_live_` + 43 characters, the shape
  // in Gitleaks `duffel-api-token`), which DUFFEL_ACCESS_TOKEN lines and
  // `Authorization: Bearer` headers print.
  { name: 'duffel_token',        regex: /\bduffel_(?:test|live)_[A-Za-z0-9_=-]{43}(?![\w=-])/g },
  // Mapbox secret (`sk.`) and temporary (`tk.`) access tokens: a base64url JSON
  // payload starting `eyJ`, a `.`, and a signature. MAPBOX_ACCESS_TOKEN lines,
  // `mapboxgl.accessToken` and `?access_token=` URLs print them. Public `pk.`
  // tokens are meant to ship in browser code, so they stay readable.
  { name: 'mapbox_token',        regex: /\b(?:sk|tk)\.eyJ[A-Za-z0-9_-]{30,}\.[A-Za-z0-9_-]{20,}(?![\w-]|\.[\w-])/g },
  // Mailgun private API keys (`key-` + 32 lowercase hex characters, the shape in
  // Gitleaks `mailgun-private-api-token`), which MAILGUN_API_KEY lines and
  // `curl --user 'api:key-…'` commands print.
  { name: 'mailgun_key',         regex: /\bkey-[0-9a-f]{32}(?![\w-])/g },
  { name: 'google_oauth_token',  regex: /\bya29\.(?:c\.)?[0-9A-Za-z_-]{20,}(?![\w-])/g },
  { name: 'databricks_token',    regex: /\bdapi[a-f0-9]{32}(?:-\d)?(?!\w)/g },
  // OpenShift OAuth access tokens (`sha256~` + 43, the format in Gitleaks), which
  // `oc whoami -t`, `oc login --token=…` and kubeconfig files print.
  { name: 'openshift_token',     regex: /\bsha256~[A-Za-z0-9_-]{43}(?![\w-])/g },
  // Clojars deploy tokens (`CLOJARS_` + 60 alphanumerics, the shape in Gitleaks
  // `clojars-api-token`), which CLOJARS_PASSWORD lines, Leiningen credentials
  // and Maven settings.xml print.
  { name: 'clojars_token',       regex: /\bCLOJARS_[A-Za-z0-9]{60}(?!\w)/g },
  { name: 'vault_token',         regex: /\b(?:hvs\.[\w-]{24,}|hvb\.[\w-]{138,})(?![\w-])/g },
  // A PEM private key in base64, which starts as `-----BEGIN … PRIVATE KEY` encodes:
  // `client-key-data` in a kubeconfig, `tls.key` in a Kubernetes Secret, and keys
  // kept in CI variables. A certificate encodes differently and stays.
  { name: 'private_key_base64', regex: /\bLS0tLS1CRUdJTi(?:BQUklWQVRFIEtF|BSU0EgUFJJVkFURSBL|BFQyBQUklWQVRFIEtF|BEU0EgUFJJVkFURSBL|BPUEVOU1NIIFBSSVZBVEUgS0VZ|BFTkNSWVBURUQgUFJJVkFURSBL|BFTkNSWVBURUQgU0lHU1RPUkUgUFJJVkFURSBL|BFTkNSWVBURUQgQ09TSUdOIFBSSVZBVEUgS0VZ)[A-Za-z0-9+\/]{40,}={0,2}/g },
  // HCP Terraform / Terraform Cloud API tokens (14 characters + `.atlasv1.` + 67,
  // the format TruffleHog's terraformcloudpersonaltoken detector matches), which
  // TF_TOKEN_app_terraform_io lines, `credentials.tfrc.json` dumps, `token = …`
  // CLI config and `Authorization: Bearer` headers print.
  { name: 'terraform_cloud_token', regex: /\b[A-Za-z0-9]{14}\.atlasv1\.[A-Za-z0-9]{67}(?!\w)/g },
  { name: 'supabase_token',      regex: /\b(?:sbp_[a-f0-9]{40}|sb_secret_[A-Za-z0-9_-]{20,})(?!\w)/g },
  { name: 'sentry_token',        regex: /\b(?:sntryu_[a-f0-9]{64}(?!\w)|sntrys_[A-Za-z0-9+/]{20,}={0,2}_[A-Za-z0-9+/]{43}(?![\w+/]))/g },
  { name: 'linear_key',          regex: /\blin_api_[A-Za-z0-9]{40}(?!\w)/g },
  { name: 'notion_token',        regex: /\b(?:ntn_[A-Za-z0-9]{46}|secret_[A-Za-z0-9]{43})(?!\w)/g },
  // Buildkite API access tokens (`bkua_` + 40 characters, the format TruffleHog's
  // buildkite v2 detector matches), which BUILDKITE_API_TOKEN lines,
  // `bk configure … --token` commands, MCP server configs and
  // `Authorization: Bearer` headers print.
  { name: 'buildkite_token',     regex: /\bbkua_[a-z0-9]{40}(?!\w)/g },
  { name: 'runcrate_key', regex: /\brc_live_[A-Za-z0-9_-]{24,}(?!\w)/g },
  // Infracost API keys (`ico-` + 32 alphanumerics, the shape in Gitleaks
  // `infracost-api-token`), which INFRACOST_API_KEY lines, `infracost configure
  // get api_key` and ~/.config/infracost/credentials.yml print.
  { name: 'infracost_key',       regex: /\bico-[A-Za-z0-9]{32}(?![\w-])/g },
  // Cloudflare global API keys (`cfk_`), user API tokens (`cfut_`) and account
  // API tokens (`cfat_`): 40 characters plus a checksum
  // (https://developers.cloudflare.com/fundamentals/api/get-started/token-formats/),
  // which CLOUDFLARE_API_TOKEN lines and `curl` commands print.
  { name: 'cloudflare_token', regex: /\bcf(?:k|ut|at)_[A-Za-z0-9_-]{40,}(?!\w)/g },
  // Netlify personal access, CLI and OAuth tokens (`nfp_`, `nfc_`, `nfo_` + 36
  // characters; https://answers.netlify.com/t/change-to-the-netlify-authentication-token-format/106146),
  // which NETLIFY_AUTH_TOKEN lines and `netlify deploy --auth …` commands print.
  // The digit keeps out long snake_case names such as `nfc_…` kernel functions.
  { name: 'netlify_token', regex: /\bnf[cop]_(?=[A-Za-z_]{0,35}\d)[A-Za-z0-9_]{36}(?!\w)/g },
  // Vercel personal access, integration, app access, app refresh and AI Gateway
  // tokens (`vcp_`, `vci_`, `vca_`, `vcr_`, `vck_`;
  // https://vercel.com/changelog/new-token-formats-and-secret-scanning), which
  // VERCEL_TOKEN lines and `vercel --token …` commands print. Vercel gives no
  // length, so the floor is the 24 characters its tokens without a prefix have.
  { name: 'vercel_token', regex: /\bvc[ipark]_[A-Za-z0-9]{24,}(?!\w)/g },
  // Tailscale keys: the type, an id and the secret, as in
  // `tskey-auth-<id>-<secret>`
  // (https://tailscale.com/docs/reference/key-prefixes), which `tailscale up
  // --auth-key=…` commands, TS_AUTHKEY lines and Compose files print.
  { name: 'tailscale_key', regex: /\btskey-[a-z]+-[A-Za-z0-9]{6,}-[A-Za-z0-9]{16,}(?!\w)/g },
  // Fly.io tokens: the older `fo1_` + 43 characters, and the macaroon tokens that
  // `fly tokens create` and `fly auth token` print, `fm1a_`, `fm1r_` or `fm2_` and
  // 100+ base64 characters, usually after `FlyV1 ` and joined by commas
  // (`FlyV1 fm2_…,fm2_…`). The space after `FlyV1` ends generic_token's value, so a
  // FLY_API_TOKEN line was stored verbatim. Each macaroon is replaced on its own,
  // so `FlyV1` and the commas stay readable.
  { name: 'fly_token',       regex: /\b(?:fo1_[A-Za-z0-9_-]{43}|fm(?:1[ar]|2)_[A-Za-z0-9+\/]{100,}={0,3})(?![A-Za-z0-9+\/=_-])/g },
  { name: 'nvidia_key',          regex: /\bnvapi-[A-Za-z0-9_-]{32,}(?![\w-])/g },
  { name: 'perplexity_key',      regex: /\bpplx-[A-Za-z0-9]{32,}(?!\w)/g },
  // Together AI API keys (`tgp_v1_` + 43), which TOGETHER_API_KEY lines print.
  { name: 'together_key',        regex: /\btgp_v1_[A-Za-z0-9_-]{43}(?![\w-])/g },
  // Jina AI API keys (`jina_` + 60), which JINA_API_KEY lines and MCP configs print.
  { name: 'jina_key',            regex: /\bjina_[A-Za-z0-9]{60}(?!\w)/g },
  // Cursor API keys (`key_` + 64 hex), which CURSOR_API_KEY lines print.
  { name: 'cursor_key',          regex: /\bkey_[0-9a-f]{64}(?!\w)/g },
  // Voyage AI API keys (`pa-` + 43), which VOYAGE_API_KEY lines print. A digit and a
  // capital keep out long kebab-case names.
  { name: 'voyage_key',          regex: /\bpa-(?=[A-Za-z_-]{0,42}\d)(?=[a-z0-9_-]{0,42}[A-Z])[A-Za-z0-9_-]{43}(?![\w-])/g },
  // Weights & Biases API keys (`wandb_v1_` + 40 or more), which WANDB_API_KEY lines
  // and `wandb login` commands print. The older bare 40-hex keys look like git SHAs.
  { name: 'wandb_key',           regex: /\bwandb_v1_[A-Za-z0-9_]{40,200}(?!\w)/g },
  // Neon API keys (`napi_` + 64 characters, the format
  // https://neon.com/docs/manage/api-keys documents), which NEON_API_KEY lines,
  // `neonctl … --api-key`, Neon MCP server configs and `Authorization: Bearer`
  // headers print.
  { name: 'neon_api_key',        regex: /\bnapi_[A-Za-z0-9]{64}(?!\w)/g },
  { name: 'gitlab_token',        regex: /\bgl(?:pat|dt|rtr?|cbt|jsrt|ptt|ft|imt|agent|wt|soat|ffct|hcat|oas)-[A-Za-z0-9_-]{20,}(?:\.[A-Za-z0-9_-]+)*(?![\w-])/g },
  { name: 'huggingface_token',   regex: /\bhf_[A-Za-z0-9]{34,}(?!\w)/g },
  // Replicate API tokens (`r8_`, 40 characters in all;
  // https://replicate.com/docs/topics/security/api-tokens), which
  // REPLICATE_API_TOKEN lines and `curl -H "Authorization: …"` commands print.
  { name: 'replicate_token',     regex: /\br8_[A-Za-z0-9_-]{37}(?![\w-])/g },
  // Apify API tokens (`apify_api_` + 36 alphanumerics, the length TruffleHog
  // uses), which APIFY_TOKEN lines, `apify login -t …`, Apify MCP server
  // configs and `?token=` API URLs print.
  { name: 'apify_token',         regex: /\bapify_api_[A-Za-z0-9]{36}(?!\w)/g },
  // PlanetScale service tokens (`pscale_tkn_`), OAuth tokens (`pscale_oauth_`)
  // and database passwords (`pscale_pw_`), which `pscale … --service-token` and
  // `mysql -p…` commands take as an argument with no key name next to them. mysql
  // wants its password joined to `-p`, where there is no word boundary.
  { name: 'planetscale_token',   regex: /(?<=\b|-p)pscale_(?:tkn|oauth|pw)_[A-Za-z0-9_.=-]{32,}(?!\w)/g },
  // Contentful personal access tokens (`CFPAT-` + 43 characters, the format
  // TruffleHog's contentfulpersonalaccesstoken detector matches), which
  // CONTENTFUL_MANAGEMENT_TOKEN lines, `contentful … --management-token`
  // commands, SDK `accessToken` options and `Authorization: Bearer` headers print.
  { name: 'contentful_token',    regex: /\bCFPAT-[A-Za-z0-9_-]{43}(?![\w-])/g },
  { name: 'npm_token',           regex: /\bnpm_[A-Za-z0-9]{36}(?!\w)/g },
  // The token of a registry line in .npmrc (`//registry.example.com/:_authToken=…`).
  // Tokens npm issued before `npm_` and those of private registries (Verdaccio,
  // Nexus, Azure Artifacts) have no prefix. A `${NPM_TOKEN}` reference stays.
  { name: 'npmrc_auth_token',    regex: /(?<=:_authToken\s{0,8}=\s{0,8}(?:\\{0,3}["'])?)[A-Za-z0-9_.+\/=-]{16,}/g },
  // The other two logins an .npmrc holds (Artifactory, Nexus, Azure Artifacts):
  // `_password=` is the password in base64, `_auth=` is `user:password` in base64.
  // Registry-scoped `/:_` keys and decoded `user:password` values always match;
  // bare `_password=`/`_auth=` still require a digit, `=` or length to skip code.
  { name: 'npmrc_password',      regex: /(?<=(?:^|\\[nr]|\/:|")_(?:password|auth)\s{0,8}=\s{0,8}(?:\\{0,3}["'])?)[A-Za-z0-9+\/]{8,}={0,2}(?=\s*(?:\\|["']|$))/gm, validate: isNpmrcPassword },
  // 1Password service account tokens (`ops_` + base64 JSON, so `ops_eyJ…`) and
  // account Secret Keys (`A3-…`), per Gitleaks `1password-service-account-token`
  // and `1password-secret-key`, which OP_SERVICE_ACCOUNT_TOKEN lines and
  // `op account add --secret-key` print.
  { name: 'onepassword_token',   regex: /\bops_eyJ[A-Za-z0-9+/]{250,}={0,3}(?![\w+/=])|\bA3-[A-Z0-9]{6}-(?:[A-Z0-9]{11}|[A-Z0-9]{6}-[A-Z0-9]{5})-[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}(?![\w-])/g },
  { name: 'groq_key',            regex: /\bgsk_[A-Za-z0-9]{40,}(?!\w)/g },
  { name: 'xai_key',             regex: /\bxai-[A-Za-z0-9]{40,}(?![\w-])/g },
  { name: 'atlassian_token',     regex: /\bATATT3[A-Za-z0-9_=-]{186}(?![\w=-])/g },
  // Bitbucket repository, project and workspace access tokens (`ATCTT3…`) and app
  // passwords (`ATBB` + 32), in the formats TruffleHog and Nosey Parker use.
  { name: 'bitbucket_token',     regex: /\b(?:ATCTT3[A-Za-z0-9_=-]{100,}|ATBB[A-Za-z0-9]{32})(?![\w=-])/g },
  // ElevenLabs API keys (`sk_` + 48 hex, TruffleHog's elevenlabs detector), which
  // ELEVENLABS_API_KEY lines, MCP server configs and `xi-api-key` headers print.
  { name: 'elevenlabs_key',      regex: /\bsk_[a-f0-9]{48}(?!\w)/g },
  // Fireworks AI API keys (`fw_` + 20-40 characters, TruffleHog's fireworks
  // detector), which FIREWORKS_API_KEY lines print.
  { name: 'fireworks_key',       regex: /\bfw_[A-Za-z0-9]{20,40}(?!\w)/g },
  // Tavily API keys (`tvly-`, also `tvly-dev-` and `tvly-prod-`), which
  // TAVILY_API_KEY lines and Tavily MCP server configs print. Tavily documents
  // the prefix but no length; 20 keeps placeholders such as `tvly-YOUR_API_KEY`.
  { name: 'tavily_key',          regex: /\btvly-[A-Za-z0-9_-]{20,}(?!\w)/g },
  // Firecrawl API keys (`fc-` + 32 hex), which FIRECRAWL_API_KEY lines and
  // Firecrawl MCP server configs print.
  { name: 'firecrawl_key',       regex: /\bfc-[a-f0-9]{32}(?![\w-])/g },
  // HubSpot private app access tokens (`pat-na1-` or another region + a UUID,
  // TruffleHog's hubspot detector), which HUBSPOT_ACCESS_TOKEN lines print.
  { name: 'hubspot_token',       regex: /\bpat-(?:na|eu|ap)[0-9]-[A-Za-z0-9]{8}-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}-[A-Za-z0-9]{12}(?![\w-])/g },
  // Vercel Blob read-write tokens (`vercel_blob_rw_` + the store id + `_` + the
  // secret), which BLOB_READ_WRITE_TOKEN lines from `vercel env pull` print.
  { name: 'vercel_blob_token',   regex: /\bvercel_blob_rw_[A-Za-z0-9]+_[A-Za-z0-9]{20,}(?!\w)/g },
  // Dropbox access tokens (`sl.` or `sl.u.` + 130 or more characters,
  // TruffleHog's dropbox detector), which DROPBOX_ACCESS_TOKEN lines print.
  { name: 'dropbox_token',       regex: /\bsl\.(?:u\.)?[A-Za-z0-9_-]{130,}(?!\w)/g },
  // Typeform personal access tokens (`tfp_` + 40-59 characters, TruffleHog's
  // typeform detector), which TYPEFORM_TOKEN lines print.
  { name: 'typeform_token',      regex: /\btfp_[A-Za-z0-9_]{40,59}(?!\w)/g },
  // JFrog Artifactory API keys (`AKCp` + 69) and reference tokens (`cmVmdGtu` +
  // 56), Gitleaks' and TruffleHog's formats, which `jf config` dumps, .npmrc
  // files and `curl -H "X-JFrog-Art-Api: …"` commands print.
  { name: 'jfrog_token',         regex: /\b(?:AKCp[A-Za-z0-9]{69}|cmVmdGtu[A-Za-z0-9]{56})(?!\w)/g },
  // Mailchimp Marketing API keys (32 hex + `-us` + the data center number, the
  // format in Gitleaks and TruffleHog), which MAILCHIMP_API_KEY lines print.
  { name: 'mailchimp_key',       regex: /\b[0-9a-f]{32}-us[0-9]{1,2}(?![\w-])/g },
  { name: 'heroku_token',        regex: /\bHRKU-AA[A-Za-z0-9_-]{58}(?![\w-])/g },
  // Prefect Cloud API keys (`pnu_` + 36 alphanumerics, the format Gitleaks'
  // prefect-api-token rule and TruffleHog's prefect detector match), which
  // PREFECT_API_KEY lines, `prefect cloud login -k` commands, profiles.toml
  // dumps and `Authorization: Bearer` headers print.
  { name: 'prefect_key',         regex: /\bpnu_[A-Za-z0-9]{36}(?!\w)/g },
  { name: 'grafana_token',       regex: /\b(?:glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}(?!\w)|glc_[A-Za-z0-9+/]{32,400}={0,2}(?![\w+/=]))/g },
  { name: 'postman_token',       regex: /\bPMAK-[a-f0-9]{24}-[a-f0-9]{34}(?!\w)/g },
  // SonarQube tokens (`squ_` user, `sqa_` global and `sqp_` project analysis,
  // + 40 hex) and SonarCloud `sqco_` tokens (+ 59 characters), the formats
  // TruffleHog's sonarqube and sonarcloud v2 detectors match, which SONAR_TOKEN
  // lines, `-Dsonar.token=…` scanner flags and `curl -u <token>:` commands print.
  { name: 'sonar_token',         regex: /\b(?:sq[apu]_[0-9a-f]{40}|sqco_[A-Za-z0-9]{59})(?!\w)/g },
  // New Relic user API keys (`NRAK-` + 27 characters), which `newrelic profile
  // add --apiKey …` and `curl -H 'Api-Key: …'` commands print.
  { name: 'new_relic_key',       regex: /\bNRAK-[A-Za-z0-9]{27}(?!\w)/g },
  // Dynatrace API tokens (`dt0c01.` + 24 + `.` + 64, the format Dynatrace documents),
  // which DT_API_TOKEN lines and `Authorization: Api-Token` headers print.
  { name: 'dynatrace_token',     regex: /\bdt0[a-z]\d{2}\.[A-Z0-9]{24}\.[A-Z0-9]{64}(?!\w)/g },
  // Harness personal access tokens, which HARNESS_API_KEY lines and `x-api-key` headers print.
  { name: 'harness_token',       regex: /\bpat\.[A-Za-z0-9_-]{22}\.[0-9a-f]{24}\.[A-Za-z0-9]{20}(?!\w)/g },
  // EasyPost production (`EZAK`) and test (`EZTK`) API keys, which EASYPOST_API_KEY lines print.
  { name: 'easypost_key',        regex: /\bEZ[AT]K[A-Za-z0-9]{54}(?!\w)/g },
  // Flutterwave secret keys (`FLWSECK-…-X`, with `_TEST` in test mode), which
  // FLW_SECRET_KEY lines print. Public `FLWPUBK` keys stay readable.
  { name: 'flutterwave_key',     regex: /\bFLWSECK(?:_TEST)?-[0-9a-z]{32}-X(?!\w)/g },
  // Figma personal access tokens (`figd_` + 40 or more chars), which
  // FIGMA_API_KEY lines, Figma MCP server configs and `X-Figma-Token`
  // headers print.
  { name: 'figma_token',         regex: /\bfigd_[A-Za-z0-9_-]{40,}(?!\w)/g },
  // Airtable personal access tokens (`pat` + 14 alphanumerics + `.` + 64 hex),
  // which AIRTABLE_API_KEY lines and Airtable MCP server configs print.
  { name: 'airtable_token',      regex: /\bpat[A-Za-z0-9]{14}\.[a-f0-9]{64}(?!\w)/g },
  // Scalingo API tokens (`tk-us-` + 48 characters, the shape in Gitleaks
  // `scalingo-api-token`), which SCALINGO_API_TOKEN lines and
  // `scalingo login --api-token` print.
  { name: 'scalingo_token',      regex: /\btk-us-[\w-]{48}(?![\w-])/g },
  { name: 'pulumi_token',        regex: /\bpul-[a-f0-9]{40}(?!\w)/g },
  // Infisical service tokens (`st.` + a UUID + `.` + 32 hex, often followed by
  // another `.` + 32 hex; the format TruffleHog's infisical detector matches),
  // which INFISICAL_TOKEN lines, `infisical run --token=…` commands, SDK configs
  // and `Authorization: Bearer` headers print.
  { name: 'infisical_token',     regex: /\bst\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[0-9a-f]{32}(?:\.[0-9a-f]{32})?(?!\w|\.\w)/g },
  { name: 'doppler_token',       regex: /\bdp\.(?:(?:pt|ct|sa|said|scim|audit)\.|st\.(?:[a-z0-9_-]{2,35}\.)?)[A-Za-z0-9]{40,44}(?!\w)/g },
  { name: 'slack_webhook',       regex: /https:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9\/_-]{20,}/g },
  // Other webhook URLs where whoever holds the URL can post: Zapier, Feishu and
  // Lark bots, Google Chat, DingTalk and WeCom. Only the secret part goes.
  { name: 'chat_webhook',        regex: new RegExp(String.raw`(?<=${webhookHost(String.raw`hooks\.zapier\.com`)}\/hooks\/catch\/[0-9]+\/|${webhookHost(String.raw`open\.(?:feishu\.cn|larksuite\.com)`)}\/open-apis\/bot\/(?:v2\/)?hook\/|${webhookHost(String.raw`chat\.googleapis\.com`)}\/v1\/spaces\/[\w-]+\/messages\?(?:key=[^&\\]{1,80}(?:&|\\{1,3}u0026))?token=|${webhookHost(String.raw`oapi\.dingtalk\.com`)}\/robot\/send\?access_token=|${webhookHost(String.raw`qyapi\.weixin\.qq\.com`)}\/cgi-bin\/webhook\/send\?key=)[A-Za-z0-9_-]{5,}(?:%3[Dd])*`, 'g') },
  { name: 'discord_webhook',     regex: /https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d{15,}\/[A-Za-z0-9_-]{40,}/g },
  { name: 'stripe_webhook_secret', regex: /\bwhsec_[A-Za-z0-9]{24,}(?!\w)/g },
  { name: 'pypi_token',          regex: /\bpypi-AgEIcHlwaS5vcmc[A-Za-z0-9_-]{50,}(?![\w-])/g },
  // RubyGems API keys (`rubygems_` + 48 hex, as rubygems.org generates them),
  // which GEM_HOST_API_KEY lines and `~/.gem/credentials` dumps print.
  { name: 'rubygems_key',        regex: /\brubygems_[a-f0-9]{48}(?!\w)/g },
  // crates.io API tokens (`cio` + 32, from the crates.io source), which `cargo login`
  // and `~/.cargo/credentials.toml` hold. The digit keeps out long words.
  { name: 'crates_io_token',     regex: /\bcio(?=[A-Za-z]{0,31}\d)[A-Za-z0-9]{32}(?!\w)/g },
  // NuGet API keys (`oy2` + 43, the format in Nosey Parker), which `dotnet nuget
  // push --api-key …` prints.
  { name: 'nuget_key',           regex: /\boy2[a-z0-9]{43}(?!\w)/g },
  { name: 'sendgrid_key',        regex: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![\w-])/g },
  // Registry logins in `~/.docker/config.json`: `"auth"` holds `user:password` in
  // base64. A value that decodes to `user:password` always matches; otherwise a
  // digit, `=` or length tells it from words such as `"auth": "serviceAccount"`.
  { name: 'docker_config_auth',  regex: /(?<=\\{0,3}"auth\\{0,3}"\s{0,8}:\s{0,8}\\{0,3}")[A-Za-z0-9+\/]{8,}={0,2}(?=\\{0,3}")/g, validate: isDockerConfigAuth },
  // Brevo (formerly Sendinblue) API keys (`xkeysib-`) and SMTP keys
  // (`xsmtpsib-`), both + 64 hex + `-` + 16 alphanumerics, which BREVO_API_KEY
  // lines, mailer configs and `curl -H 'api-key: …'` commands print.
  { name: 'brevo_key',           regex: /\bx(?:key|smtp)sib-[a-f0-9]{64}-[A-Za-z0-9]{16}(?!\w)/g },
  // Frame.io developer tokens (`fio-u-` + 64 characters, the shape in Gitleaks
  // `frameio-api-token` and TruffleHog's `frameio` detector), which
  // FRAMEIO_TOKEN lines and `Authorization: Bearer` headers print.
  { name: 'frameio_token',       regex: /\bfio-u-[A-Za-z0-9_=-]{64}(?![\w=-])/g },
  // age secret keys (`AGE-SECRET-KEY-1` + 58 Bech32 characters, the shape in
  // Gitleaks `age-secret-key`), which `age-keygen`, `cat keys.txt` and
  // SOPS_AGE_KEY lines print. Public `age1…` recipients are kept.
  { name: 'age_secret_key',      regex: /\bAGE-SECRET-KEY-1[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{58}(?![\w-])/g },
  { name: 'digitalocean_token',  regex: /\bdo[opr]_v1_[a-f0-9]{64}(?!\w)/g },
  { name: 'shopify_token',       regex: /\bshp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}(?!\w)/g },
  // CircleCI personal API tokens (`CCIPAT_` + 22 characters + `_` + 40 hex, the
  // format TruffleHog's circleci v2 detector matches), which CIRCLECI_CLI_TOKEN
  // lines, `circleci setup --no-prompt --host https://circleci.com --token …` commands,
  // MCP server configs and `Circle-Token` headers print.
  { name: 'circleci_token',      regex: /\bCCIPAT_[A-Za-z0-9]{22}_[a-fA-F0-9]{40}(?!\w)/g },
  { name: 'docker_hub_token',    regex: /\bdckr_[po]at_[A-Za-z0-9_-]{20,}(?![\w-])/g },
  { name: 'aws_temp_access_key', regex: /\bASIA[0-9A-Z]{16}\b/g },
  { name: 'aws_session_token', regex: new RegExp(`${awsKeyLookbehind(String.raw`\b(?:aws_(?:session|security)_token|SessionToken)`)}[A-Za-z0-9/+=]{100,}(?![A-Za-z0-9/+=_-]|[.][A-Za-z0-9])`, 'gi') },
  { name: 'memindex_key',  regex: new RegExp('\\bmi_[A-Za-z0-9_-]{32,}', 'g') },
  { name: 'generic_password', regex: genericBuiltinRegex(keyedLookbehind(String.raw`\b(?:\w*_?(?:password|passwd)|\w+_pwd)`)) },
  { name: 'generic_token', regex: GENERIC_TOKEN_REGEX },
  { name: 'generic_token', regex: GENERIC_CAMEL_TOKEN_REGEX },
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

interface CompiledPattern {
  name: string;
  regex: RegExp;
  prefilter?: (text: string) => boolean;
  endMarker?: RegExp;
  validate?: (match: string, input: string, index: number) => boolean;
}

interface MatchSpan {
  start: number;
  end: number;
  name: string;
  priority: number;
}

// Terminal color and erase codes, raw or as JSON.stringify writes them (`\u001b[32m`,
// with more backslashes when JSON is nested).
const REDACTION_MARKER = /<redacted type='[\w-]+'\/>/y;
const COLOR_CODE = /(?:\x1b|(?<!\\)\\+u001[bB])\[[0-9;:]*[mK]/g;

/** True for a match that is only part of a marker an earlier pass wrote, so cleaning twice changes nothing. */
function insideMarker(input: string, start: number, end: number): boolean {
  // Markers are short, so a long text costs no more per match.
  const from = Math.max(0, start - 128);
  const found = input.slice(from, start + 16).lastIndexOf("<redacted type='");
  if (found === -1) return false;
  const open = from + found;
  REDACTION_MARKER.lastIndex = open;
  const marker = REDACTION_MARKER.exec(input);
  return marker !== null && end <= open + marker[0].length && end - start < marker[0].length;
}

/** Every match in `input`, using each pattern's prefilter and endMarker scope. */
function collectSpans(input: string, patterns: readonly CompiledPattern[]): MatchSpan[] {
  const spans: MatchSpan[] = [];
  for (let priority = 0; priority < patterns.length; priority++) {
    const pattern = patterns[priority];
    if (pattern.prefilter && !pattern.prefilter(input)) continue;
    const scope = pattern.endMarker ? endOfLastMatch(input, pattern.endMarker) : input.length;
    if (scope === 0) continue;
    const slice = scope === input.length ? input : input.slice(0, scope);
    for (const match of slice.matchAll(pattern.regex)) {
      if (match[0].length === 0 || insideMarker(input, match.index, match.index + match[0].length)) continue;
      if (pattern.name === 'generic_token' && /^\$[A-Za-z_][A-Za-z0-9_]*$/.test(match[0])) continue;
      if (pattern.validate && !pattern.validate(match[0], slice, match.index)) continue;
      spans.push({ start: match.index, end: match.index + match[0].length, name: pattern.name, priority });
    }
  }
  return spans;
}

/**
 * Matches that color codes hide, at their positions in `input`. A code ends in a
 * letter, so a key printed right after one has no word boundary: match with each
 * code read as `<`, which no key contains. `grep --color=always` also puts codes
 * inside a key or its name: match the text without them too, as it reads on screen.
 */
function collectColoredSpans(input: string, patterns: readonly CompiledPattern[]): MatchSpan[] {
  const separated = input.replace(COLOR_CODE, (code) => '<'.repeat(code.length));
  if (separated === input) return [];
  let visible = '';
  const positions: number[] = [];
  let cursor = 0;
  const keepUntil = (end: number): void => {
    visible += input.slice(cursor, end);
    for (; cursor < end; cursor++) positions.push(cursor);
  };
  for (const code of input.matchAll(COLOR_CODE)) {
    keepUntil(code.index);
    cursor += code[0].length;
  }
  keepUntil(input.length);
  const sepSpans = collectSpans(separated, patterns);
  const visSpans: MatchSpan[] = [];
  // The highest priority (lowest number) that covers each character in the separated view.
  const covered = new Uint16Array(input.length).fill(0xffff);
  for (const span of sepSpans) {
    for (let at = span.start; at < span.end; at++) if (span.priority < covered[at]) covered[at] = span.priority;
  }
  for (const span of collectSpans(visible, patterns)) {
    // Skip a lower-priority visible-view span if every visible character it covers
    // is already covered by strictly higher-priority spans from the separated view
    // (e.g. generic_token bridging two distinct vendor keys separated by color codes).
    let coveredByHigher = true;
    for (let k = span.start; k < span.end; k++) {
      if (covered[positions[k]] >= span.priority) {
        coveredByHigher = false;
        break;
      }
    }
    if (!coveredByHigher) {
      visSpans.push({ ...span, start: positions[span.start], end: positions[span.end - 1] + 1 });
    }
  }
  return [...sepSpans, ...visSpans];
}

/** Write one marker per group of overlapping spans, keeping the text between them. */
function replaceSpans(input: string, spans: MatchSpan[], marker: (name: string) => string): string {
  spans.sort((a, b) => a.start - b.start);
  const merged: MatchSpan[] = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (!last || span.start >= last.end) {
      merged.push({ ...span });
      continue;
    }
    last.end = Math.max(last.end, span.end);
    if (span.priority < last.priority) {
      last.name = span.name;
      last.priority = span.priority;
    }
  }
  const parts: string[] = [];
  let cursor = 0;
  for (const span of merged) {
    parts.push(input.slice(cursor, span.start), marker(span.name));
    cursor = span.end;
  }
  parts.push(input.slice(cursor));
  return parts.join('');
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

  const compiledCustom: CompiledPattern[] = [];
  if (config.customPatterns && config.customPatterns.length > 0) {
    for (const cp of config.customPatterns) {
      if (!cp.name || cp.name.length === 0) {
        warnCustomPatternOnce(`nameless\0${cp.regex}`, () =>
          diagnostics.warn('REDACT', 'custom pattern skipped: missing name, so nothing is being redacted for it', undefined, { pattern: cp }));
        continue;
      }
      const regex = compileCustomPattern(cp.name, cp.regex, diagnostics);
      if (!regex || disabled?.has(cp.name)) continue;
      compiledCustom.push({ name: cp.name, regex });
    }
  }

  const activePatterns: CompiledPattern[] = [
    ...compiledCustom,
    ...builtins
      .filter((pattern) => !disabled?.has(pattern.name))
      .map((pattern) => ({
        name: pattern.name,
        regex: pattern.regex,
        prefilter: REDACTION_PREFILTERS[pattern.name],
        endMarker: pattern.endMarker,
        validate: pattern.validate,
      })),
  ];

  const coloredSpans = collectColoredSpans(working, activePatterns);
  if (coloredSpans.length > 0) {
    const marker = (name: string): string => {
      counts[name] = (counts[name] ?? 0) + 1;
      return `<redacted type='${name}'/>`;
    };
    // Together with the plain matches, so one that only partly overlaps goes whole.
    working = replaceSpans(working, [...collectSpans(working, activePatterns), ...coloredSpans], marker);
  }

  // The replacement above already covered every custom match; again, a pattern could match inside a marker.
  for (const cp of coloredSpans.length > 0 ? [] : compiledCustom) {
    cp.regex.lastIndex = 0;
    working = working.replace(cp.regex, (match: string, ...rest: unknown[]) => {
      const at = rest.find((value): value is number => typeof value === 'number')!;
      if (insideMarker(working, at, at + match.length)) return match;
      counts[cp.name] = (counts[cp.name] ?? 0) + 1;
      return `<redacted type='${cp.name}'/>`;
    });
  }

  for (let i = 0; i < builtins.length; i++) {
    const pattern = builtins[i];
    if (disabled?.has(pattern.name)) continue;
    const prefilter = REDACTION_PREFILTERS[pattern.name];
    if (prefilter && !prefilter(working)) continue;
    const scope = pattern.endMarker ? endOfLastMatch(working, pattern.endMarker) : working.length;
    if (scope === 0) continue;
    pattern.regex.lastIndex = 0;
    const slice = working.slice(0, scope);
    working = slice.replace(pattern.regex, (match: string, ...rest: unknown[]) => {
      // A shell variable reference names a credential; it does not contain it.
      if (pattern.name === 'generic_token' && /^\$[A-Za-z_][A-Za-z0-9_]*$/.test(match)) return match;
      if (pattern.validate) {
        const at = rest.find((value): value is number => typeof value === 'number')!;
        if (!pattern.validate(match, slice, at)) return match;
      }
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
const GENERIC_TOKEN_KEY = /(?:^|_)(?:secret|token|api_?key)$|^xi?-api-key$/i;
// The same names in camelCase (`accessToken`, `clientSecret`, `openaiApiKey`).
// Starts lowercase so PascalCase AWS `SessionToken` stays owned by aws_session_token.
const GENERIC_CAMEL_TOKEN_KEY = /^[a-z][A-Za-z0-9]*(?:Secret|Token|A(?:pi|PI)Key)$/;
const WHOLE_GENERIC_VALUE = new RegExp(`^${GENERIC_VALUE_CLASS}{8,}$`);

function genericMarkerForKeyedValue(key: string, value: string, config: RedactionConfig): string | null {
  const name = GENERIC_PASSWORD_KEY.test(key) ? 'generic_password'
    : GENERIC_TOKEN_KEY.test(key) || GENERIC_CAMEL_TOKEN_KEY.test(key) ? 'generic_token' : null;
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
  // Access keys of storage, Cosmos DB, Redis, Service Bus, … accounts, and the
  // admin password of a container registry.
  reader('az', String.raw`\s${SEGMENT}(?<![\w-])(?:keys${GAP}list|list-keys|show-connection-string|acr${GAP}credential${GAP}show)(?![\w-])`),
  reader('op', String.raw`${OPTIONS}${GAP}read\b`),
  // Without `--reveal` a password field prints as a placeholder.
  reader('op', String.raw`${OPTIONS}${GAP}item${GAP}get\b(?=${SEGMENT}\s--reveal\b)`),
  reader('bw', String.raw`${OPTIONS}${GAP}get${GAP}(?:item|notes|password|totp)\b`),
  reader('doppler', String.raw`${OPTIONS}${GAP}secrets${GAP}(?:get\b|download\b(?=${SEGMENT}--no-file\b))`),
  reader('secret-tool', String.raw`${GAP}lookup\b`),
  reader('vault', String.raw`${OPTIONS}${GAP}(?:read|kv${OPTIONS}${GAP}get)\b`),
  // `config view` prints REDACTED for keys and tokens unless `--raw` is given.
  reader('(?:kubectl|oc)', String.raw`${OPTIONS}${GAP}config${GAP}view\b(?=${SEGMENT}\s--raw\b)`),
  reader('sops', String.raw`(?:\s${SEGMENT})?\s(?:decrypt|--decrypt|-d)(?![\w-])`),
  reader('ansible-vault', String.raw`${GAP}view\b`),
  reader('(?:go|l)?pass', String.raw`${GAP}show\b`),
  // `git credential fill` and a helper's own `get`, such as `git credential-osxkeychain get`.
  reader('git', String.raw`${OPTIONS}${GAP}credential(?:${GAP}fill|-[\w-]+${GAP}get)\b`),
  reader('heroku', String.raw`${GAP}config(?::get)?(?![\w:.-])`),
  // Without a subcommand, `infisical secrets` and `railway variables` list every value.
  reader('infisical', String.raw`${OPTIONS}${GAP}(?:export\b|secrets(?:${GAP}get\b|(?=${OPTIONS}[ \t]*(?:$|[\n|;&>]))))`),
  reader('railway', String.raw`${OPTIONS}${GAP}var(?:s|iables?)?(?:${GAP}(?:list|ls)\b|(?=${OPTIONS}[ \t]*(?:$|[\n|;&>]))(?!${SEGMENT}\s--(?:set|delete)\b))`),
  reader('(?:netlify|ntl)', String.raw`${OPTIONS}${GAP}env:(?:get\b|list\b(?=${SEGMENT}\s--(?:plain|json)\b))`),
  reader('firebase', String.raw`${OPTIONS}${GAP}functions:secrets:access\b`),
  reader('chamber', String.raw`${OPTIONS}${GAP}(?:read|export|env)\b`),
  reader('dotenvx', String.raw`${OPTIONS}${GAP}get\b`),
  reader('pulumi', String.raw`\s(?=${SEGMENT}--show-secrets\b)`),
  reader('(?:keyring|rbw)', String.raw`${OPTIONS}${GAP}get\b`),
  reader('(?:python\\d*(?:\\.\\d+)?|py)', String.raw`${OPTIONS}${GAP}-m${GAP}keyring${OPTIONS}${GAP}get\b`),
];

const CREDENTIAL_READER_PROGRAMS = [
  'security', 'gh', 'aws', 'gcloud', 'az', 'op', 'bw', 'doppler', 'secret-tool', 'vault', 'kubectl', 'sops',
  'ansible-vault', 'pass', 'git', 'heroku',
  'infisical', 'railway', 'netlify', 'ntl', 'firebase', 'chamber', 'dotenvx', 'pulumi', 'keyring', 'rbw',
];

const KUBE_VALUE_FLAGS = new Set([
  '-n', '--namespace', '-l', '--selector', '-o', '--output', '-f', '--filename',
  '-s', '--server', '-k', '--kustomize', '-L', '--label-columns', '-v', '--v',
  '--context', '--cluster', '--user', '--kubeconfig', '--token', '--field-selector',
  '--sort-by', '--template', '--chunk-size', '--raw', '--subresource', '--request-timeout',
]);

function isKubeSecretGet(cmd: string): boolean {
  const tokens = cmd.split(' ');
  const bin = executableBasename(tokens[0] ?? '');
  if (bin !== 'kubectl' && bin !== 'oc') return false;
  let i = 1;
  // Before the verb, whatever follows an option without `=` and is not `get` is that option's value.
  while (i < tokens.length && tokens[i].startsWith('-')) {
    const flag = tokens[i++];
    if (!flag.includes('=') && i < tokens.length && !tokens[i].startsWith('-') && tokens[i].toLowerCase() !== 'get') i++;
  }
  if ((tokens[i] ?? '').toLowerCase() !== 'get') return false;
  let first = true;
  for (i++; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.startsWith('-')) {
      if (!token.includes('=') && KUBE_VALUE_FLAGS.has(token)) i++;
      continue;
    }
    // The first argument names the types; a later one is an object name unless it is `type/name` or a list.
    if ((first || /[/,]/.test(token)) && token.split(',').some((part) => {
      const kind = part.split('/')[0].split('.')[0].toLowerCase();
      return kind === 'secret' || kind === 'secrets';
    })) return true;
    first = false;
  }
  return false;
}

// Programs that run the command given to them.
const COMMAND_WRAPPERS = new Set([
  'sudo', 'doas', 'env', 'command', 'exec', 'builtin', 'time', 'nohup', 'nice', 'ionice', 'xargs', 'timeout', 'gtimeout',
  'watch', 'setsid', 'stdbuf', 'unbuffer', 'caffeinate', 'chronic', 'busybox', 'start', 'parallel',
  'chrt', 'runuser', 'su', 'call',
]);
// Shell words after which a command starts.
const COMMAND_KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '{', '!', 'coproc']);
const POSIX_SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
const WINDOWS_SHELLS = new Set(['pwsh', 'powershell', 'cmd']);
const MAX_COMMAND_DEPTH = 4;
// Stands for a command whose text cannot be read, so it counts as one that prints a credential.
const UNREADABLE_COMMAND = '\0unreadable';
const MAX_WRAPPED_POSITIONS = 12;
const HERE_DOCUMENT = /<<-?[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|(\\?)([\w.-]+))/y;

function executableBasename(token: string): string {
  const slash = Math.max(token.lastIndexOf('/'), token.lastIndexOf('\\'));
  const base = (slash >= 0 ? token.slice(slash + 1) : token).toLowerCase();
  return base.endsWith('.exe') ? base.slice(0, -4) : base;
}

function tokenizeSegment(segment: string): string[] {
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
    if (ch === '\\' && (segment[i + 1] === '"' || segment[i + 1] === "'")) {
      current += segment[++i];
      inToken = true;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      inToken = true;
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
  return tokens;
}

// Programs that only copy or read a here-document's text, and signs that something in the command may run it.
const TEXT_READERS = new Set(['cat', 'tee', 'grep', 'sed', 'awk', 'jq', 'wc', 'git', 'gh']);
const RUNS_A_SCRIPT = /(?:^|[\s;|&(/])(?:(?:ba|z|da|k|fi)?sh|source|\.)(?=\s|$)|(?:^|[\s;|&(])\.{0,2}\/[^\s;|&]*\.sh\b|\s\+x\s/m;

/** The here-document opened at `at`: its end word, whether the shell expands its text, and its length. */
function hereDocumentAt(line: string, at: number): { word: string; expands: boolean; length: number } | null {
  if (line[at + 1] !== '<' || line[at + 2] === '<') return null;
  HERE_DOCUMENT.lastIndex = at;
  const match = HERE_DOCUMENT.exec(line);
  if (!match) return null;
  return { word: match[1] ?? match[2] ?? match[4], expands: match[4] !== undefined && !match[3], length: match[0].length };
}

/** Where the text of a here-document that starts at `from` stops, and where the line after its end word starts. */
function hereDocumentText(line: string, from: number, word: string): { end: number; next: number } {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const end = new RegExp(`^[ \\t]*${escaped}[ \\t\\r]*$`, 'm').exec(line.slice(from));
  return end ? { end: from + end.index, next: from + end.index + end[0].length } : { end: line.length, next: line.length };
}

/** True where `#` starts a comment. */
function startsComment(line: string, at: number): boolean {
  return line[at] === '#' && (at === 0 || /[\s;|&()]/.test(line[at - 1]));
}

/**
 * Where each `$(` closes, found in one pass, so many unfinished ones cost no more than the text is long.
 * It skips comments and here-documents as the reader below does: an apostrophe there opens no string.
 * In a here-document's own text (`expands`), quotes and `#` mean nothing outside a substitution.
 */
function substitutionEnds(line: string, mode: 'shell' | 'cmd' | 'expands'): Map<number, number> {
  const ends = new Map<number, number>();
  const stack: Array<{ open: number; quote: string | null; parens: number }> = [{ open: -1, quote: null, parens: 0 }];
  const documents: string[] = [];
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    const top = stack[stack.length - 1];
    const plain = mode === 'expands' && stack.length === 1;
    if (top.quote === "'") {
      if (ch === "'") top.quote = null;
    } else if (ch === '\\') {
      i++;
    } else if (ch === '$' && line[i + 1] === '(') {
      stack.push({ open: i, quote: null, parens: 0 });
      i++;
    } else if (plain) {
      continue;
    } else if (top.quote === '"') {
      if (ch === '"') top.quote = null;
    } else if (ch === '"' || (ch === "'" && mode !== 'cmd')) {
      top.quote = ch;
    } else if (ch === '(') {
      top.parens++;
    } else if (ch === ')') {
      if (top.parens > 0) top.parens--;
      else if (stack.length > 1) ends.set(stack.pop()!.open, i);
    } else if (mode === 'cmd') {
      continue;
    } else if (startsComment(line, i)) {
      const newline = line.indexOf('\n', i);
      i = (newline === -1 ? line.length : newline) - 1;
    } else if (ch === '<' && line[i + 1] === '<') {
      const opened = hereDocumentAt(line, i);
      if (opened) documents.push(opened.word);
      i += opened ? opened.length - 1 : line[i + 2] === '<' ? 2 : 1;
    } else if (ch === '\n' && documents.length > 0) {
      let next = i + 1;
      while (documents.length > 0) next = hereDocumentText(line, next, documents.shift()!).next;
      i = next - 1;
    }
  }
  return ends;
}

/** The commands a here-document's text runs when the shell expands it. */
function collectSubstitutions(text: string, out: string[], depth: number): void {
  const ends = substitutionEnds(text, 'expands');
  for (let i = 0; i < text.length; i++) {
    const end = text[i] === '`' ? text.indexOf('`', i + 1) : ends.get(i) ?? -1;
    if (text[i] === '\\') i++;
    else if (end > i) {
      collectExecutableCommands(text.slice(i + (text[i] === '`' ? 1 : 2), end), out, depth + 1);
      i = end;
    } else if (text[i] === '`') return;
  }
}

const PS_ASSIGNMENT = /\$[\w:]+\+?=/y;
const ENV_SPLIT_STRING = /^(?:-[A-Za-z0]*S(.*)|--split-string(?:=(.*))?)$/s;
const SU_COMMAND = /^(?:-[a-z]*?c(.*)|--(?:session-)?command(?:=(.*))?)$/s;

/** The command text in PowerShell's `-EncodedCommand` value, or null when it is not readable. */
function decodePowershellCommand(encoded: string): string | null {
  if (!/^[A-Za-z0-9+/]+=*$/.test(encoded)) return null;
  return Buffer.from(encoded, 'base64').toString('utf16le').replace(/\0/g, '').trim() || null;
}

/** PowerShell accepts any shorter form of an option's name. */
function powershellOption(token: string): 'command' | 'encoded' | null {
  const name = /^[-/](\w+)$/.exec(token)?.[1].toLowerCase();
  if (!name) return null;
  if ('command'.startsWith(name)) return 'command';
  return name === 'ec' || 'encodedcommand'.startsWith(name) ? 'encoded' : null;
}

/**
 * The places in one simple command where a program name can stand. Usually one. After a wrapper such as
 * `sudo -u alice`, an option may or may not take the next word as its value, so both readings are kept.
 * Command text given to a wrapper as one argument (`env -S`, `su -c`) goes to `nested`.
 */
function commandPositions(words: string[], nested: string[] = []): string[][] {
  const tokens = [...words];
  let idx = 0;
  for (; idx < tokens.length; idx++) {
    const token = tokens[idx];
    if (/^[A-Za-z_]\w*\+?=/.test(token) || COMMAND_KEYWORDS.has(token)) continue;
    if (token === 'function') { idx++; continue; }
    // PowerShell: `$t = gh auth token`, `$t=gh auth token`.
    if (/^\$[\w:]+$/.test(token) && /^\+?=$/.test(tokens[idx + 1] ?? '')) { idx++; continue; }
    // `$a=$b=gh auth token`: drop every assignment at once, so a long chain costs one pass.
    let assigned = 0;
    PS_ASSIGNMENT.lastIndex = 0;
    while (PS_ASSIGNMENT.test(token)) assigned = PS_ASSIGNMENT.lastIndex;
    if (assigned === 0) break;
    if (assigned < token.length) tokens[idx--] = token.slice(assigned);
  }
  if (idx >= tokens.length) return [];
  let wrapper = executableBasename(tokens[idx]);
  if (!COMMAND_WRAPPERS.has(wrapper)) return [tokens.slice(idx)];
  const positions: string[][] = [];
  // `su` alone is a shell. The first word after `start` may be a window title.
  const enter = (at: number): boolean => {
    if (wrapper === 'su' || wrapper === 'runuser') positions.push(tokens.slice(at));
    return wrapper === 'start';
  };
  let afterOption = enter(idx);
  for (idx++; idx < tokens.length && positions.length < MAX_WRAPPED_POSITIONS; idx++) {
    const token = tokens[idx];
    const option = wrapper === 'env' ? ENV_SPLIT_STRING : wrapper === 'su' || wrapper === 'runuser' ? SU_COMMAND : null;
    const text = option?.exec(token);
    if (text) {
      // `env -S` runs its text together with the words after it.
      const attached = text[1] ?? text[2];
      const from = attached ? idx + 1 : idx + 2;
      nested.push([attached || (tokens[idx + 1] ?? ''), ...(wrapper === 'env' ? tokens.slice(from) : [])].join(' '));
      if (wrapper === 'env') break;
      idx = from - 1;
      afterOption = false;
      continue;
    }
    if (token === '') continue;
    if (token.startsWith('-') || (wrapper === 'start' && token.startsWith('/'))) { afterOption = !token.includes('='); continue; }
    if (/^[A-Za-z_]\w*=/.test(token) || /^\d+(?:\.\d+)?[smhd]?$/.test(token)) { afterOption = false; continue; }
    if (COMMAND_WRAPPERS.has(executableBasename(token))) {
      wrapper = executableBasename(token);
      afterOption = enter(idx);
      continue;
    }
    positions.push(tokens.slice(idx));
    if (!afterOption) break;
    afterOption = false;
  }
  return positions;
}

function collectExecutableCommands(input: string, out: string[], depth = 0, inCmd = false): void {
  if (depth > MAX_COMMAND_DEPTH) {
    // Too deep to follow: take every piece as a command rather than miss one.
    for (const piece of input.split(/[;|&\n()`"']/)) {
      const words = piece.trim().split(/\s+/);
      if (words[0]) out.push(words.join(' '), ...commandPositions(words).map((active) => active.join(' ')));
    }
    return;
  }
  // PowerShell continues a line after a space and a backtick; one after a word closes a substitution.
  const line = input.replace(/(?:[\\^]|(?<=[ \t])`)\r?\n/g, ' ');
  const ends = substitutionEnds(line, inCmd ? 'cmd' : 'shell');
  const rawSegments: string[] = [];
  let start = 0;
  let firstOnLine = 0;
  let quote: '"' | "'" | null = null;
  let quoteStart = 0;
  // The end words of here-documents opened on this line. Their text starts on the next one.
  const hereDocuments: Array<{ word: string; expands: boolean }> = [];
  // A quoted argument is data. But a Windows path ending in `\"` can make the commands after it look quoted.
  const closeQuote = (end: number) => {
    const quoted = line.slice(quoteStart + 1, end);
    const from = quote === '"' ? quoted.search(/\\"[ \t]*[;&|\r\n]/) : -1;
    if (from !== -1) collectExecutableCommands(quoted.slice(from + 2), out, depth + 1, inCmd);
    quote = null;
  };
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote === "'") {
      if (ch === "'") closeQuote(i);
      continue;
    }
    // Outside quotes a backslash also ends Windows paths (`cd C:\; …`), so it never hides a separator.
    if (inCmd ? ch === '^' : ch === '\\' && (quote === '"' || /['"\\`$#]/.test(line[i + 1] ?? ''))) {
      i++;
      continue;
    }
    if (ch === '$' && ends.has(i)) {
      const end = ends.get(i)!;
      collectExecutableCommands(line.slice(i + 2, end), out, depth + 1, inCmd);
      i = end;
      continue;
    }
    if (ch === '`') {
      const end = line.indexOf('`', i + 1);
      if (end > i) {
        collectExecutableCommands(line.slice(i + 1, end), out, depth + 1);
        i = end;
        continue;
      }
    }
    if (quote === '"') {
      if (ch === '"') closeQuote(i);
      continue;
    }
    if (ch === '"' || (ch === "'" && !inCmd)) {
      quote = ch;
      quoteStart = i;
    } else if (ch === '<' && line[i + 1] === '<' && !inCmd) {
      const opened = hereDocumentAt(line, i);
      if (opened) hereDocuments.push(opened);
      i += opened ? opened.length - 1 : line[i + 2] === '<' ? 2 : 1;
    } else if (!inCmd && startsComment(line, i)) {
      // Stop before the newline: it also starts the text of a here-document opened on this line.
      if (i > start) rawSegments.push(line.slice(start, i));
      const newline = line.indexOf('\n', i);
      start = newline === -1 ? line.length : newline;
      i = start - 1;
    } else if (ch === ';' || ch === '|' || ch === '&' || ch === '\n' || ch === '(' || ch === ')') {
      if (i > start) rawSegments.push(line.slice(start, i));
      start = i + 1;
      // A shell may be reading the text of a here-document, so it is searched too, but on its own:
      // an apostrophe in it says nothing about the lines after its end word.
      const programs = ch === '\n' && hereDocuments.length > 0
        ? rawSegments.slice(firstOnLine).flatMap((raw) => commandPositions(tokenizeSegment(raw))).map((active) => executableBasename(active[0]))
        : [];
      const textOnly = programs.length > 0 && programs.every((program) => TEXT_READERS.has(program)) && !RUNS_A_SCRIPT.test(line);
      while (ch === '\n' && hereDocuments.length > 0) {
        const { word, expands } = hereDocuments.shift()!;
        const { end, next } = hereDocumentText(line, start, word);
        const text = line.slice(start, end);
        // Without its end word the text may not be a here-document at all.
        if (!textOnly || end === line.length) collectExecutableCommands(text, out, depth + 1);
        if (expands) collectSubstitutions(text, out, depth);
        start = next;
        i = start - 1;
      }
      if (ch === '\n') firstOnLine = rawSegments.length;
    }
  }
  if (start < line.length) rawSegments.push(line.slice(start));
  // A quote that never closes is not one: read on from it.
  if (quote !== null) collectExecutableCommands(line.slice(quoteStart + 1), out, depth + 1, inCmd);

  for (const raw of rawSegments) {
    const nested: string[] = [];
    const positions = commandPositions(tokenizeSegment(raw), nested);
    for (const text of nested) collectExecutableCommands(text, out, depth + 1);
    for (const active of positions) {
      const cmd = executableBasename(active[0]);
      if (POSIX_SHELLS.has(cmd)) {
        const at = active.findIndex((token, i) => i > 0 && /^-[a-z]*c[a-z]*$/i.test(token));
        if (at > 0 && active[at + 1]) collectExecutableCommands(active[at + 1], out, depth + 1);
      } else if (WINDOWS_SHELLS.has(cmd)) {
        // These take the rest of the line as the command, quoted or not.
        const at = active.findIndex((token, i) => i > 0 && (cmd === 'cmd' ? /^\/[ck]$/i.test(token) : powershellOption(token) !== null));
        if (at > 0 && at + 1 < active.length) {
          const encoded = cmd !== 'cmd' && powershellOption(active[at]) === 'encoded';
          const text = encoded ? decodePowershellCommand(active[at + 1]) : active.slice(at + 1).join(' ');
          if (text === null) out.push(UNREADABLE_COMMAND);
          else collectExecutableCommands(text, out, depth + 1, cmd === 'cmd');
        }
      } else if ((cmd === 'eval' || cmd === 'iex' || cmd === 'invoke-expression') && active.length > 1) {
        collectExecutableCommands(active.slice(1).join(' '), out, depth + 1);
      }
      out.push(active.map((t) => t.replace(/[\s|;&]/g, '_')).join(' '));
    }
  }
}

/** True when the shell command prints a credential that no text pattern can recognize. */
export function isCredentialReaderCommand(command: string): boolean {
  const commands: string[] = [];
  collectExecutableCommands(command, commands);
  const reads = (cmd: string) => isKubeSecretGet(cmd) || CREDENTIAL_READER_COMMANDS.some((pattern) => pattern.test(cmd));
  // `$CMD auth token`: which program runs is unknown, so it counts when any of them would print a credential.
  return commands.some((cmd) => {
    if (cmd === UNREADABLE_COMMAND) return true;
    // PowerShell also writes `$env:CMD` and `${env:CMD}`.
    const variable = /^\$(?:[\w:]+|\{[\w:]+\})(?= )/.exec(cmd);
    return variable ? CREDENTIAL_READER_PROGRAMS.some((program) => reads(program + cmd.slice(variable[0].length))) : reads(cmd);
  });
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
// A color code can hold `;`, which would otherwise end the value before the secret starts.
const COLOR_CODE_HERE = /(?:\x1b|\\+u001[bB])\[[0-9;:]*[mK]/y;
function afterColorCodes(text: string, at: number): number {
  for (;;) {
    COLOR_CODE_HERE.lastIndex = at;
    if (!COLOR_CODE_HERE.test(text)) return at;
    at = COLOR_CODE_HERE.lastIndex;
  }
}
export function redactCredentialAssignments(text: string, marker: string): string {
  CREDENTIAL_ASSIGNMENT.lastIndex = 0;
  let out = '';
  let cursor = 0;
  for (;;) {
    const match = CREDENTIAL_ASSIGNMENT.exec(text);
    if (!match) break;
    const start = afterColorCodes(text, match.index + match[0].length);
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
      while (end < text.length && !'\n\r"\'`,;&'.includes(text[end]!)) end = Math.max(end + 1, afterColorCodes(text, end));
      // `token=abc password="x"`: the next assignment is not part of this value.
      CREDENTIAL_ASSIGNMENT.lastIndex = start;
      const next = CREDENTIAL_ASSIGNMENT.exec(text);
      if (next && next.index > start && next.index < end) {
        end = next.index;
        while (end > start && ' \t'.includes(text[end - 1]!)) end -= 1;
      }
      out += text.slice(cursor, start) + (end === start ? '' : marker);
    }
    cursor = end;
    CREDENTIAL_ASSIGNMENT.lastIndex = end;
  }
  return out + text.slice(cursor);
}
