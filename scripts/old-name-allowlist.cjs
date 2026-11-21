'use strict';

const OLD_NAMES = /thedotmack|claude[-_]?mem(?!ory)|claudemem|tre[-_ ]?mem(?![a-z])|(?<![A-Za-z0-9])cmem(?![a-z])|alex ?newman|bleed00|dsh-claude/gi;

const TICKET_KEYS = /(?<![A-Za-z0-9])(?:AMEM|EOS|INFRA|SITE|HLCE|HLMOB|MOB|EBS|EC|EA|NOVAI|TMPL|KEEN|STICK|NH|AGTPL|MPAC|LMCBD|CCL)-\d+(?![A-Za-z0-9])/g;

const ATTRIBUTION_FILES = [
  /^NOTICE$/,
  /^LICENSE$/,
  /(^|\/)NOTICE$/,
  /(^|\/)(THIRD-PARTY-)?LICENSE(\.txt)?$/,
  /^dist\/pi-extension\/UPSTREAM-(LICENSE|NOTICE)\.txt$/,
];

const CODE_FILE = /\.(c?js|mjs|json|py|ts|sh)(\.map)?$/;

const ATTRIBUTION_LINE = /Apache-2\.0/;

const SOURCE_PATHS = [
  { path: /^scripts\/upstream-watch\.cjs$/,
    reason: 'the read-only upstream watch needs the public source URL and translates source names when comparing Git objects' },
  { path: /^(src\/services\/sync\/CanonicalContent\.ts|tests\/worker\/sync\/canonical-content\.test\.ts|fixtures\/tpuf-content-v2\.json)$/,
    reason: 'a synced note\'s id is derived from a fixed string that every device and the hub already use; changing it would give every note a new id' },
  { path: /^scripts\/(check-old-names|check-release-package|check-shipped-content|old-name-allowlist)\.cjs$/,
    reason: 'the gates and this list spell the names they look for, and their self-tests plant them' },
];

const TOKEN_CHAR = /[A-Za-z0-9_.:/@$-]/;

function surroundingToken(text, start, end) {
  let a = start;
  let b = end;
  while (a > 0 && TOKEN_CHAR.test(text[a - 1])) a -= 1;
  while (b < text.length && TOKEN_CHAR.test(text[b])) b += 1;
  return text.slice(a, b);
}

// Fixed strings every device and the hub already agree on; changing one would
// give every synced note a new id.
const WIRE_TOKENS = new Set(['cmem-doc-id-v1']);

module.exports = {
  OLD_NAMES,
  WIRE_TOKENS,
  TICKET_KEYS,
  ATTRIBUTION_FILES,
  ATTRIBUTION_LINE,
  CODE_FILE,
  SOURCE_PATHS,
  surroundingToken,
};
