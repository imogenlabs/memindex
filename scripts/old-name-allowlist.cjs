'use strict';
// The one list of places the old product names may still appear.
//
// MemIndex started as a fork. Its old names (claude-mem, cmem, the old
// author's GitHub handle and the retired cmem.ai service) must not reach a
// user, except where changing them would break an install that already
// exists or where the text is a record of the past. Every exception lives in
// this file with the reason it stays. Two gates read it:
//   - scripts/check-release-package.cjs, on the packed npm tarball, which
//     allows only LEGACY_IDENTIFIERS and the attribution files;
//   - scripts/check-old-names.cjs, on the source tree, which also skips the
//     SOURCE_PATHS records below and the SOURCE_TOKENS the release never ships.

const OLD_NAMES = /thedotmack|claude[-_]?mem(?!ory)|\bcmem\b/gi;

// Legal attribution. Apache-2.0 section 4(d) requires a redistribution to carry
// the upstream NOTICE text, so these files keep the original name on purpose.
const ATTRIBUTION_FILES = [
  /^NOTICE$/,
  /^LICENSE$/,
  /(^|\/)NOTICE$/,
  /(^|\/)(THIRD-PARTY-)?LICENSE(\.txt)?$/,
  /^dist\/pi-extension\/CLAUDE-MEM-(LICENSE|NOTICE)\.txt$/,
];

const CODE_FILE = /\.(c?js|mjs|json|py|ts|sh)$/;

// A license banner inside a bundle (`/*! ... Apache-2.0 ... */`) is the same
// attribution, carried in the code file it covers.
const ATTRIBUTION_LINE = /Apache-2\.0/;

// Old-name identifiers that stay because changing them would break installs
// that already exist. Each match is widened to its surrounding identifier and
// must equal one of these exactly. `code: true` means the identifier is only
// allowed in code, never in prose a person reads. `sourceFiles`, where given,
// limits it to those files in the source tree (and the committed bundles built
// from them), so a stray user-facing string elsewhere is still caught.
const LEGACY_IDENTIFIERS = [
  { token: /^\$?(?:[A-Za-z_$][\w$]*\.)*CLAUDE_MEM(?:_[A-Z0-9_]*)?(?::-)?$/, code: true,
    reason: 'old environment and settings keys are still read for existing installs; MEMINDEX_* wins' },
  { token: /^\/?\.claude-mem$/, code: true,
    reason: 'data folder of earlier installs, read by migration and `memindex import`' },
  { token: /^claude-mem\.db$/, code: true,
    reason: 'database file of earlier installs, read by migration and `memindex import`' },
  { token: /^claude-mem-context$/, code: true,
    reason: 'context tag written by earlier versions, stripped from transcripts' },
  { token: /^\.cmem-projects\/?$/, code: false,
    reason: 'per-project rules folder that existing users already have on disk' },
  { token: /^cmem\.ai$/, code: true, sourceFiles: /^(src\/shared\/retired-hosted-memory\.ts|plugin\/scripts\/[^/]+\.cjs|plugin\/sqlite\/[^/]+\.js)$/,
    reason: 'retired hosted service: recognised so it can be switched off, never called' },
  { token: /^cmem-observer$/, code: true,
    reason: 'observer id written into rows by earlier versions' },
  { token: /^cmem:mem-search:v2$/, code: true,
    reason: 'hash domain separator: changing it changes every stored document id' },
  { token: /^cmem-doc-id-v1$/, code: true,
    reason: 'hash domain separator: changing it changes every stored document id' },
  { token: /^cmem$/, code: true, sourceFiles: /^(src\/shared\/memory-retrieval-tools\.ts|plugin\/scripts\/[^/]+\.cjs|plugin\/sqlite\/[^/]+\.js)$/,
    reason: 'old MCP server name, still recognised as a memory tool' },
  { token: /^__CLAUDEMEM_CRED_SHIM_ERROR__$/, code: true,
    reason: 'internal marker printed by the Windows credential shim and parsed back' },
  { token: /^CLAUDE-MEM-(LICENSE|NOTICE)\.txt\.?$/, code: true,
    reason: 'file names of the attribution files above' },
];

// Source files the source-tree gate skips. None of them is in the npm package
// or a plugin a user installs; each is a record, a test input, or a server the
// old service still answers for.
const SOURCE_PATHS = [
  { path: /^CHANGELOG\.md$/,
    reason: 'generated release history, including the releases made before the fork' },
  { path: /^plans\//, reason: 'inherited design records, kept private until the folder is removed' },
  { path: /^\.maestro\//, reason: "the old project's issue-triage playbooks, a record" },
  { path: /^\.agent-jobs\//, reason: "the old project's agent run reports, a record" },
  { path: /^(CLAUDE|AGENTS)\.md$/,
    reason: "maintainer instructions for coding agents: they spell the old data folder and keys so agents never touch them; never shipped" },
  { path: /^(\.claude\/plans|\.plan)\//, reason: 'maintainer planning notes from before the fork, a record; never shipped' },
  { path: /^posthog-self-driving-report\.md$/,
    reason: "the old project's analytics setup report from before the fork, a record" },
  { path: /^scripts\/(check-old-names|check-release-package|check-shipped-content|old-name-allowlist)\.cjs$/,
    reason: 'the gates and this list spell the names they look for, and their self-tests plant them' },
  { path: /^docs\/upstream-(prs|issues)\.md$/,
    reason: 'the record of what was taken from upstream, which has to name it' },
  { path: /^tests\//,
    reason: 'tests feed the old names, folders and hosts in to prove existing installs keep working and the retired service is never called' },
  { path: /^(workers\/sync-hub|services\/sync-api)\/test\//,
    reason: 'tests for the sync servers below, which use the hosts those servers are deployed with' },
];

// Identifiers the source-tree gate allows that never ship in the npm package.
const SOURCE_TOKENS = [
  { token: /^https:\/\/cmem\.ai\/api\/(pro\/sync\/verify|internal\/sync\/project)$/,
    reason: 'the sync servers still verify device tokens and project rows against the retired control plane; moving that check to MemIndex hosting is separate work' },
  { token: /^cmem-sync(-api)?$/,
    reason: 'deployed service and function names; renaming them moves the endpoint existing devices call' },
  { token: /^(https?:\/\/[^/]+)?\/functions\/v1\/cmem-sync\/?$/,
    reason: 'the deployed sync function path; renaming it moves the endpoint existing devices call' },
  { token: /^cmem-$/, files: /^fixtures\/tpuf-content-v2\.json$/,
    reason: 'vector-store namespace template in the shared sync contract; renaming it moves every stored document' },
  { token: /^X-CMEM-[A-Za-z-]+:?$/, files: /^cowork\//,
    reason: 'request headers the hosted endpoint spec (cowork/PRO-ENDPOINT-SPEC.md) defines; a server reading them would stop seeing them' },
  { token: /^CLAUDE_MEM_[A-Z0-9_]+:-/, files: /^docker-compose(\.[\w-]+)?\.yml$/,
    reason: 'compose still reads the old variable names as a fallback, so existing .env files keep working' },
  { token: /^CLAUDE-MEM-(LICENSE|NOTICE)\.txt$/, files: /^docs\//,
    reason: 'names of the attribution files the Pi installer writes, as the docs describe them' },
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
  return LEGACY_IDENTIFIERS.some(({ token: pattern, code }) => (!code || isCode) && pattern.test(token));
}

module.exports = {
  OLD_NAMES,
  ATTRIBUTION_FILES,
  ATTRIBUTION_LINE,
  CODE_FILE,
  LEGACY_IDENTIFIERS,
  SOURCE_PATHS,
  SOURCE_TOKENS,
  surroundingToken,
  isLegacy,
};
