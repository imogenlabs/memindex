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
  return `# Upstream watch\n\nUpstream: ${report.from}..${report.to}\n\nMemIndex main: ${report.target}\n\nScope: ${report.paths.join(', ') || 'all paths, including server and Postgres'}\n\n${rows.length} changes. Static evidence only; uncertain fixes need review. Features are listed, never ticketed.\n\n${table(rows)}`;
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
  write(out, 'report.json', report);
  write(out, 'report.md', markdown(report));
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
  await labels(request);
  let issues = await listIssues(request);
  if (!issues.some(issue => issue.body?.includes(STATE_MARKER))) {
    const issue = await request('POST', '/issues', { title: 'Upstream watch checkpoint', body: stateBody({ lastChecked: ledger.baseline }), labels: ['upstream-watch'] });
    issues.push(issue);
  }
  const { state } = checkpoint(issues);
  write(out, 'state.json', state);
  return state;
}
async function publish({ out, request, notify = '', runUrl = '' }) {
  const report = JSON.parse(fs.readFileSync(path.join(out, 'report.json'), 'utf8'));
  if (report.paths.length) throw new Error('Scoped replays cannot advance the daily checkpoint');
  await labels(request);
  const issues = await listIssues(request);
  const { issue, state } = checkpoint(issues);
  if (state.lastChecked === report.to) return; // The successful retry is already delivered.
  if (state.lastChecked !== report.from && state.lastChecked !== report.baseline) throw new Error('Checkpoint changed; scan again before publishing');
  if (notify && !/^[a-z\d](?:[a-z\d-]{0,38})$/i.test(notify)) throw new Error('Notification recipient must be a GitHub login');
  const ensure = async (marker, title, body, issueLabels) => {
    if (issues.some(existing => existing.body?.includes(marker))) return;
    const created = await request('POST', '/issues', { title, body: `${marker}\n\n${body}`, labels: issueLabels });
    issues.push(created);
  };
  const applicable = report.rows.filter(row => row.status === 'applies' && ['security', 'fix', 'perf'].includes(row.kind));
  const reference = runUrl
    ? `Complete report: [report.md and report.json](${runUrl}#artifacts).`
    : 'Complete report: report.md and report.json in the output directory and retained workflow artifacts.';
  // Bound individual rows for both delivery routes; keep full evidence on disk.
  const issueMarkdown = rows => markdown(report, rows.map(row => markdown(report, [row]).length <= 40000 ? row : {
    ...row, title: row.title.slice(0, 2000), reason: row.reason.slice(0, 2000),
    paths: ['Finding shortened for issue delivery; see the complete report.'],
  })) + `\n${reference}\n`;
  // Security gets its own issue before the area report, with one notification line.
  for (const row of applicable.filter(row => row.kind === 'security')) {
    await ensure(`<!-- upstream-security:${row.commit} -->`, `High: upstream security fix ${row.commit.slice(0, 12)}`,
      `${notify ? '@' + notify + ' ' : ''}An upstream security fix needs review on MemIndex main.\n\n${issueMarkdown([row])}`,
      ['upstream-watch', 'security', 'priority: high']);
  }
  const delivered = new Set(issues.flatMap(existing => [...(existing.body || '').matchAll(/<!-- upstream-fix:([0-9a-f]{40,64}) -->/g)].map(match => match[1])));
  const reportBody = rows => `${issueMarkdown(rows)}\n${rows.map(row => `<!-- upstream-fix:${row.commit} -->`).join('\n')}`;
  for (const area of [...new Set(applicable.map(row => row.area))]) {
    const rows = applicable.filter(row => row.area === area && !delivered.has(row.commit));
    if (!rows.length) continue;
    // Bounded pages stay under GitHub's issue-body limit even on the initial audit.
    let pages = [[]];
    for (const row of rows) {
      if (reportBody([...pages.at(-1), row]).length > 50000 && pages.at(-1).length) pages.push([]);
      pages.at(-1).push(row);
    }
    for (let page = 0; page < pages.length; page++) {
      await ensure(`<!-- upstream-report:${area}:${pages[page][0].commit} -->`,
        `Upstream fixes: ${area} (${report.to.slice(0, 12)}, part ${page + 1})`, reportBody(pages[page]), ['upstream-watch']);
    }
  }
  // This is the transaction boundary: failures above leave the previous cursor intact.
  await request('PATCH', `/issues/${issue.number}`, { body: stateBody({ lastChecked: report.to, target: report.target }) });
  write(out, 'delivered.json', { lastChecked: report.to, fixes: applicable.length });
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
      if (out) for (const file of ['report.json', 'report.md', 'next-state.json', 'failure.md']) {
        try { fs.unlinkSync(path.join(out, file)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      const report = scan(options);
      console.log(`${report.rows.length} upstream changes checked; report: ${path.join(out, 'report.md')}`);
      const security = report.rows.filter(row => row.kind === 'security' && row.status === 'applies').length;
      if (security) { console.error(`${security} applicable security fixes require review; report retained for delivery.`); return 2; }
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
