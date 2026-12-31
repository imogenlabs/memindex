#!/usr/bin/env node
'use strict';

// The server returned to this repository: compare origin/main here, including
// src/server and src/storage/postgres. There is no second cloud repository.
// Never execute upstream code. Only read Git objects; all writes are reports or
// GitHub issues. Uncertain fixes stay applicable for review, not silently skipped.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const UPSTREAM_URL = 'https://github.com/thedotmack/claude-mem';
const STATE_MARKER = '<!-- upstream-watch-state -->';
const HANDLED_FILE = path.join(__dirname, 'upstream-watch-handled.txt');
const normalize = text => text.replace(/CLAUDE_MEM_/g, 'MEMINDEX_').replace(/claude-mem/g, 'memindex');
const cell = text => String(text).replace(/&/g, '&amp;').replace(/\|/g, '&#124;').replace(/[\r\n]/g, ' ').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/@/g, '&#64;');

function git(repo, ...args) {
  return execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'],
  });
}
function resolve(repo, ref) {
  if (!ref || ref.startsWith('-')) throw new Error('A commit or tag is required');
  return git(repo, 'rev-parse', '--verify', `${ref}^{commit}`).trim();
}
function write(out, file, value) {
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, file), typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n');
}
function handledLedger(file = HANDLED_FILE) {
  let baseline;
  const entries = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n').map(line => line.trim())) {
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^(handled through )?([0-9a-f]{7,64})\s+(.+)$/);
    if (!match) throw new Error('Malformed handled ledger entry; expected a hash and disposition');
    if (match[1]) {
      if (baseline) throw new Error('Handled ledger must have only one baseline');
      baseline = match[2];
    } else entries.push({ commit: match[2], reason: match[3] });
  }
  if (!baseline) throw new Error('Handled ledger needs a handled through baseline');
  return { baseline, entries };
}
function securityChangelog(diff) {
  let file = '', securitySection = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ') || line.startsWith('@@')) securitySection = false;
    if (line.startsWith('+++ b/')) { file = line.slice(6); continue; }
    const added = line.startsWith('+') && !line.startsWith('+++');
    if (/^changes\/[^/]+\.security\.md$/i.test(file) && added && line.slice(1).trim()) return true;
    if (!/(^|\/)changelog\.(md|mdx|rst|txt)$/i.test(file) || !/^[+ ]/.test(line)) continue;
    const text = line.slice(1).trim();
    if (/^#{1,6}\s/.test(text)) { securitySection = /^#{1,6}\s+security\b/i.test(text); continue; }
    if (added && text && (securitySection || /^(?:[-*]\s*)?(?:\*\*security\*\*|\[security\]|security:)/i.test(text))) return true;
  }
  return false;
}
function kindOf(message, diff = '') {
  const title = message.split('\n')[0];
  // Maintenance remains report-only even if it bundles old security code or notes.
  if (/^(?:chore|docs?|tests?|style|build|ci|promote|release|changelog)(?:\([^)]*\))?!?:/i.test(title) ||
      /^\w+\((?:docs?|tests?|ci|changelog|release|promote)\)!?:/i.test(title) ||
      /^(?:\w+(?:\([^)]*\))?!?:\s*)?(?:bump\s+(?:the\s+)?version\b|(?:update\s+(?:the\s+)?)?changelog\b|promote\s+v?\d)/i.test(title)) return 'other';
  if (/^feat(?:\([^)]*\))?!?:/i.test(title)) return 'feature';
  if (/\b(?:security|auth|oauth|authentication|authorization|unauthenticated|token|tokens|secret|secrets|credential|credentials|redact|redacted|redaction|private|permission|permissions|injection|traversal|CVE|xss|csrf|ssrf|vulnerability|vulnerabilities|symlink|scrypt|sslmode)\b|\bsandbox[ -]escape\b|\bowner[ -]only\b|\bTLS policy\b|\b(?:API )?key (?:leakage|leak|exposure)\b/i.test(title) || securityChangelog(diff)) return 'security';
  if (/^perf(?:\([^)]*\))?!?:/i.test(title)) return 'perf';
  return 'fix'; // Untyped fixes and refactors must not fall through a title filter.
}
function areaOf(paths) {
  if (paths.some(file => file.startsWith('src/storage/postgres/'))) return 'postgres';
  if (paths.some(file => file.startsWith('src/server/'))) return 'server';
  if (paths.some(file => /auth|security/i.test(file))) return 'security';
  if (paths.some(file => /context|recall|search/i.test(file))) return 'recall';
  if (paths.some(file => /integrations|hooks|cli/i.test(file))) return 'integrations';
  return 'worker';
}
function table(rows) {
  return '| Commit | Title | Kind | Assessment | Paths |\n|---|---|---|---|---|\n' + rows.map(row =>
    `| ${row.commit} | ${cell(row.title)} | ${row.kind} | ${row.status}: ${cell(row.reason)} | ${row.paths.map(cell).join(', ')} |`
  ).join('\n') + '\n';
}
function markdown(report, rows = report.rows) {
  return `# Upstream watch\n\nUpstream: ${report.from}..${report.to}\n\nMemIndex main: ${report.target}\n\nScope: ${report.paths.join(', ') || 'all paths, including server and Postgres'}\n\n${rows.length} changes. Static evidence only; uncertain fixes need review. Features, maintenance, and handled changes are informational digest rows.\n\n${table(rows)}`;
}
function scan(options) {
  const { upstream, target, out } = options;
  if (!upstream || !target || !out) throw new Error('scan requires --upstream, --target and --out');
  const state = options.state ? JSON.parse(fs.readFileSync(options.state, 'utf8')) : null;
  const ledger = handledLedger(options.handled);
  const baseline = options.from || state?.lastChecked || ledger.baseline;
  const from = resolve(upstream, baseline);
  const to = resolve(upstream, options.to || 'HEAD');
  git(upstream, 'merge-base', '--is-ancestor', from, to); // Reject history loss or a reversed window.
  const targetSha = resolve(target, options['target-ref'] || 'origin/main');
  const paths = (options.paths || '').split(',').filter(Boolean);
  if (paths.some(file => file.startsWith('-') || file.startsWith('/') || file.includes('..'))) throw new Error('Paths must be repository-relative prefixes');
  // Path-limited rev-list simplifies away branch changes discarded by a merge.
  const commits = git(upstream, 'rev-list', '--reverse', '--topo-order', `${from}..${to}`).trim().split('\n').filter(Boolean);
  const handledThrough = resolve(upstream, ledger.baseline);
  const handledHistory = new Set(git(upstream, 'rev-list', handledThrough).trim().split('\n'));
  const handled = new Map(ledger.entries.map(entry => [resolve(upstream, entry.commit), entry.reason]));
  const targetFiles = new Set(git(target, 'ls-tree', '-r', '--name-only', targetSha).trim().split('\n'));
  const rows = commits.map(commit => {
    const message = git(upstream, 'show', '-s', '--format=%B', commit).trim();
    // Compare every commit to its first parent, including merge-only resolutions.
    const parent = git(upstream, 'show', '-s', '--format=%P', commit).trim().split(' ')[0];
    const changed = (parent
      ? git(upstream, 'diff', '--no-renames', '--name-only', '-z', parent, commit)
      : git(upstream, 'diff-tree', '--root', '--no-renames', '--no-commit-id', '-r', '--name-only', '-z', commit)).split('\0').filter(Boolean);
    if (paths.length && !changed.some(file => paths.some(prefix => file === prefix || file.startsWith(prefix.replace(/\/+$/, '') + '/')))) return null;
    const diff = parent
      ? git(upstream, 'diff', '--no-ext-diff', '--no-textconv', '--unified=3', parent, commit)
      : git(upstream, 'show', '--format=', '--no-ext-diff', '--no-textconv', '--root', '--unified=3', commit);
    let exact = changed.length > 0;
    let counterpart = false;
    for (const file of changed) {
      const mapped = normalize(file);
      if (targetFiles.has(mapped) || [...targetFiles].some(candidate => candidate.startsWith(path.posix.dirname(mapped) + '/'))) counterpart = true;
      const afterEntry = git(upstream, 'ls-tree', commit, '--', file).trim();
      // A missing deleted path does not prove a renamed counterpart was removed.
      if (!afterEntry) { exact = false; continue; }
      if (!targetFiles.has(mapped)) { exact = false; continue; }
      const targetEntry = git(target, 'ls-tree', targetSha, '--', mapped).trim();
      if (afterEntry.split(' ')[0] !== targetEntry.split(' ')[0]) exact = false;
      if (afterEntry.split(/\s+/)[2] === targetEntry.split(/\s+/)[2]) continue;
      const source = normalize(git(upstream, 'show', `${commit}:${file}`));
      const current = git(target, 'show', `${targetSha}:${mapped}`);
      // Different binary blobs must not compare equal through lossy UTF-8 decoding.
      if (/[\0\uFFFD]/.test(source + current) || source !== current) exact = false;
    }
    // New source files may implement an existing concept under a different name.
    // Never dismiss missing runtime counterparts based on their spelling alone.
    const runtime = changed.some(file => !/^(docs|tests|fixtures)\//.test(file) && !/^[^/]+\.(md|mdx|rst|txt)$/i.test(file));
    const kind = kindOf(message, diff);
    const disposition = handled.get(commit) || (handledHistory.has(commit) ? `reviewed history through ${handledThrough}` : '');
    const status = disposition ? 'handled' : kind === 'other' ? 'does not apply' : exact ? 'already present' : counterpart || runtime ? 'applies' : 'does not apply';
    return { commit, title: message.split('\n')[0], kind, status,
      reason: disposition ? `handled ledger: ${disposition}` : kind === 'other' ? 'maintenance commit; report only' : exact ? 'all translated changed files match main' : status === 'applies' ? 'matching subsystem or uncertain runtime change; review required' : 'no matching non-runtime paths on main',
      paths: changed.map(normalize), area: areaOf(changed.map(normalize)) };
  }).filter(Boolean);
  const report = { version: 1, baseline, handledThrough, from, to, target: targetSha, paths, rows };
  const plan = deliveryPlan(report, new Set(state?.deliveredCommits || []));
  report.delivery = { highSecurity: plan.highSecurity, digestChanges: plan.digestChanges, issues: plan.issues.length };
  write(out, 'report.json', report);
  write(out, 'report.md', markdown(report));
  preflight(out, plan);
  write(out, 'next-state.json', { lastChecked: to, target: targetSha });
  return report;
}

function apiRequest(repository, token, base = 'https://api.github.com') {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository || '')) throw new Error('--repo must be owner/repository');
  if (!token) throw new Error('GH_TOKEN is required for GitHub delivery');
  let lastMutation = 0;
  return async (method, route, body) => {
    const mutates = ['POST', 'PATCH', 'PUT', 'DELETE'].includes(method);
    if (mutates && lastMutation) {
      const pause = Math.max(0, lastMutation + 1000 - Date.now());
      await new Promise(resolve => setTimeout(resolve, pause));
    }
    const response = await fetch(`${base}/repos/${repository}${route}`, {
      method, headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'X-GitHub-Api-Version': '2022-11-28' },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(30000),
    });
    if (mutates) lastMutation = Date.now();
    if (!response.ok) {
      // Do not print response bodies, which may echo credential-bearing input.
      const error = new Error(`GitHub ${method} ${route.split('?')[0]} failed: HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return response.status === 204 ? null : response.json();
  };
}
async function listIssues(request) {
  const issues = [];
  for (let page = 1; ; page++) {
    const batch = await request('GET', `/issues?state=all&labels=upstream-watch&per_page=100&page=${page}`);
    issues.push(...batch.filter(issue => !issue.pull_request));
    if (batch.length < 100) return issues;
  }
}
function checkpoint(issues) {
  const found = issues.filter(issue => issue.body?.includes(STATE_MARKER));
  if (found.length !== 1) throw new Error(`Expected one checkpoint issue, found ${found.length}`);
  const match = found[0].body.match(/```json\s*([\s\S]*?)```/);
  if (!match) throw new Error('Checkpoint issue has no JSON state');
  const state = JSON.parse(match[1]);
  if (!state.lastChecked) throw new Error('Checkpoint issue is missing lastChecked');
  return { issue: found[0], state };
}
function stateBody(state) {
  return `${STATE_MARKER}\n\n# Upstream watch checkpoint\n\nUpdated only after reports and security issues are delivered. Keep this issue and its label.\n\n\`\`\`json\n${JSON.stringify(state, null, 2)}\n\`\`\`\n`;
}
async function labels(request) {
  for (const [name, color] of [['upstream-watch', '1d76db'], ['security', 'b60205'], ['priority: high', 'b60205']]) {
    try { await request('POST', '/labels', { name, color }); }
    catch (error) { if (error.status !== 422) throw error; }
  }
}
async function loadState({ out, request, handled }) {
  const ledger = handledLedger(handled);
  const issues = await listIssues(request);
  // Reading state must not create an issue before the scan's volume preflight.
  const state = issues.some(issue => issue.body?.includes(STATE_MARKER))
    ? checkpoint(issues).state : { lastChecked: ledger.baseline };
  write(out, 'state.json', { ...state, deliveredCommits: [...deliveredCommitIds(issues)] });
  return state;
}
function deliveredCommitIds(issues) {
  return new Set(issues.flatMap(issue => [...(issue.body || '').matchAll(/<!-- upstream-(?:fix|security):([0-9a-f]{40,64}) -->/g)].map(match => match[1])));
}
const ISSUE_LIMIT = 15, BODY_LIMIT = 60000;
function groupedSecurity(report, rows, notify, reference) {
  const issues = [];
  for (let i = 0; i < rows.length; i += 100) {
    const part = rows.slice(i, i + 100);
    issues.push({
      title: `High: ${part.length} upstream security fixes ${report.to.slice(0, 12)}`,
      body: `${notify ? '@' + notify + ' ' : ''}${part.length} upstream security fixes need review on MemIndex main.\n\n| Commit | Title |\n|---|---|\n${
        part.map(row => `| ${row.commit.slice(0, 12)} | ${cell(row.title.slice(0, 200))} |`).join('\n')}\n\n${reference}\n\n${
        part.map(row => `<!-- upstream-security:${row.commit} -->\n<!-- upstream-fix:${row.commit} -->`).join('\n')}`,
      labels: ['upstream-watch', 'security', 'priority: high'],
    });
  }
  return issues;
}
function deliveryPlan(report, delivered = new Set(), notify = '', runUrl = '', newCheckpoint = false) {
  const high = row => row.kind === 'security' && row.status === 'applies';
  const pending = report.rows.filter(row => !delivered.has(row.commit));
  const reference = runUrl
    ? `Complete report: [report.md and report.json](${runUrl}#artifacts).`
    : 'Complete report: report.md and report.json in the output directory and retained workflow artifacts.';
  const issueMarkdown = rows => markdown(report, rows.map(row => Buffer.byteLength(markdown(report, [row])) <= 40000 ? row : {
    ...row, title: row.title.slice(0, 2000), reason: row.reason.slice(0, 2000),
    paths: ['Finding shortened for issue delivery; see the complete report.'],
  })) + `\n${reference}\n`;
  const security = pending.filter(high);
  const digest = pending.filter(row => !high(row));
  // A busy upstream week must never stop delivery: past the issue limit, security fixes share one issue.
  const grouped = security.length + Number(digest.length > 0) + Number(newCheckpoint) > ISSUE_LIMIT;
  const plan = grouped ? groupedSecurity(report, security, notify, reference) : security.map(row => ({
    title: `High: upstream security fix ${row.commit.slice(0, 12)}`,
    body: `<!-- upstream-security:${row.commit} -->\n\n${notify ? '@' + notify + ' ' : ''}An upstream security fix needs review on MemIndex main.\n\n${issueMarkdown([row])}\n<!-- upstream-fix:${row.commit} -->`,
    labels: ['upstream-watch', 'security', 'priority: high'],
  }));
  if (digest.length) {
    const marker = `<!-- upstream-digest:${report.from}:${report.to} -->`;
    const full = `${marker}\n\n${issueMarkdown(digest)}\n${digest.map(row => `<!-- upstream-fix:${row.commit} -->`).join('\n')}`;
    plan.push({
      title: `Upstream digest: ${report.to.slice(0, 12)} (${digest.length} changes)`,
      // The digest is informational, so one too long for an issue keeps its count and points at the report.
      body: Buffer.byteLength(full) <= BODY_LIMIT ? full
        : `${marker}\n\n${digest.length} other upstream changes, too many to list in one issue.\n\n${reference}\n`,
      labels: ['upstream-watch'],
    });
  }
  return { issues: plan, highSecurity: security.length, digestChanges: digest.length };
}
function preflight(out, plan, newCheckpoint = false) {
  const count = plan.issues.length + Number(newCheckpoint);
  const reason = count > ISSUE_LIMIT
    ? `Run would open ${count} issues; limit is ${ISSUE_LIMIT}. Stopped before opening any issues; report retained.`
    : plan.issues.some(issue => Buffer.byteLength(issue.body) > BODY_LIMIT)
      ? 'A security issue or the single digest exceeds the issue-body limit. Stopped before opening any issues; report retained.' : '';
  write(out, 'delivery-plan.json', { highSecurity: plan.highSecurity, digestChanges: plan.digestChanges,
    issues: count, blocked: !!reason, ...(reason ? { reason } : {}) });
  if (reason) throw new Error(reason);
}
async function publish({ out, request, notify = '', runUrl = '' }) {
  const report = JSON.parse(fs.readFileSync(path.join(out, 'report.json'), 'utf8'));
  if (report.paths.length) throw new Error('Scoped replays cannot advance the daily checkpoint');
  const issues = await listIssues(request);
  const { issue, state } = issues.some(issue => issue.body?.includes(STATE_MARKER))
    ? checkpoint(issues) : { issue: null, state: { lastChecked: report.baseline || report.from } };
  if (issue && state.lastChecked === report.to) return;
  if (state.lastChecked !== report.from && state.lastChecked !== report.baseline) throw new Error('Checkpoint changed; scan again before publishing');
  if (notify && !/^[a-z\d](?:[a-z\d-]{0,38})$/i.test(notify)) throw new Error('Notification recipient must be a GitHub login');
  const plan = deliveryPlan(report, deliveredCommitIds(issues), notify, runUrl, !issue);
  preflight(out, plan, !issue);
  await labels(request);
  for (const finding of plan.issues) await request('POST', '/issues', finding);
  // This is the transaction boundary: failures above leave the previous cursor intact.
  const body = stateBody({ lastChecked: report.to, target: report.target });
  if (issue) await request('PATCH', `/issues/${issue.number}`, { body });
  else await request('POST', '/issues', { title: 'Upstream watch checkpoint', body, labels: ['upstream-watch'] });
  const fixes = report.rows.filter(row => row.status === 'applies' && ['security', 'fix', 'perf'].includes(row.kind)).length;
  write(out, 'delivered.json', { lastChecked: report.to, fixes });
}
async function failure({ request, message, runUrl = '' }) {
  await labels(request);
  const issues = await listIssues(request);
  const marker = '<!-- upstream-watch-failure -->';
  const body = `${marker}\n\nUpstream watch failed. The checkpoint was not advanced.\n\n${message}\n\n${runUrl}`;
  const existing = issues.find(issue => issue.state === 'open' && issue.body?.includes(marker));
  if (existing) await request('POST', `/issues/${existing.number}/comments`, { body });
  else await request('POST', '/issues', { title: 'Upstream watch failed', body, labels: ['upstream-watch', 'priority: high'] });
}
async function main(argv) {
  const command = argv.shift();
  const options = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--') || !argv[i + 1]) throw new Error('Options require --name value');
    options[argv[i].slice(2)] = argv[i + 1];
  }
  if (command === 'url') { console.log(UPSTREAM_URL); return 0; }
  const out = options.out;
  try {
    if (command === 'scan') {
      // Remove only our own stale success files before any potentially failing operation.
      if (out) for (const file of ['report.json', 'report.md', 'next-state.json', 'failure.md', 'delivery-plan.json']) {
        try { fs.unlinkSync(path.join(out, file)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      const report = scan(options);
      console.log(`${report.rows.length} upstream changes checked; ${report.delivery.highSecurity} High security; ${report.delivery.digestChanges} digest rows; ${report.delivery.issues} planned issues; report: ${path.join(out, 'report.md')}`);
      if (report.delivery.highSecurity) console.error(`${report.delivery.highSecurity} applicable security fixes require review; report retained for delivery.`);
      return 0;
    }
    const request = apiRequest(options.repo, process.env.GH_TOKEN, process.env.GITHUB_API_URL);
    if (command === 'state') await loadState({ out, request, handled: options.handled });
    else if (command === 'publish') await publish({ out, request, notify: process.env.WATCH_NOTIFY, runUrl: process.env.WATCH_RUN_URL });
    else if (command === 'failure') await failure({ request, message: 'See the workflow logs and retained report artifacts.', runUrl: process.env.WATCH_RUN_URL });
    else throw new Error('Use scan, state, publish, failure or url');
    return 0;
  } catch (error) {
    const message = `Upstream watch failed: ${error.status ? error.message : String(error.message).split('\n')[0]}`;
    console.error(message);
    if (out) write(out, 'failure.md', `${message}\n`);
    return 1;
  }
}
module.exports = { scan, publish, loadState, apiRequest, failure, kindOf, normalize };
if (require.main === module) main(process.argv.slice(2)).then(code => { process.exitCode = code; }).catch(() => {
  console.error('Upstream watch failed: invalid arguments'); process.exitCode = 1;
});
