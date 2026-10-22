'use strict';

const OLD_NAMES = /thedotmack|claude[-_]?mem(?!ory)|claudemem|(?<![A-Za-z0-9])cmem(?![a-z])|alex ?newman|bleed00|dsh-claude/gi;

const ATTRIBUTION_FILES = [
  /^NOTICE$/,
  /^LICENSE$/,
  /(^|\/)NOTICE$/,
  /(^|\/)(THIRD-PARTY-)?LICENSE(\.txt)?$/,
  /^dist\/pi-extension\/UPSTREAM-(LICENSE|NOTICE)\.txt$/,
];

const CODE_FILE = /\.(c?js|mjs|json|py|ts|sh)(\.map)?$/;

const ATTRIBUTION_LINE = /Apache-2\.0/;

const IMPORTER_FILES = /^(src\/services\/import\/old-plugin-location\.ts|plugin\/scripts\/[^/]+\.cjs(\.map)?)$/;

const LEGACY_IDENTIFIERS = [
  { token: /^\/?\.claude-mem$/, code: true, sourceFiles: IMPORTER_FILES,
    reason: 'data folder that `memindex import` reads memory from' },
  { token: /^claude-mem\.db$/, code: true, sourceFiles: IMPORTER_FILES,
    reason: 'database file that `memindex import` reads memory from' },
];

const SOURCE_PATHS = [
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

function isLegacy(file, token) {
  const isCode = CODE_FILE.test(file);
  return LEGACY_IDENTIFIERS.some(({ token: pattern, code, sourceFiles }) =>
    (!code || isCode) && (!sourceFiles || sourceFiles.test(file)) && pattern.test(token));
}

module.exports = {
  OLD_NAMES,
  ATTRIBUTION_FILES,
  ATTRIBUTION_LINE,
  CODE_FILE,
  LEGACY_IDENTIFIERS,
  SOURCE_PATHS,
  surroundingToken,
  isLegacy,
};
