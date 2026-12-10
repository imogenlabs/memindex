#!/usr/bin/env node
'use strict';

const workflows = ['ci.yml', 'windows.yml'];

function requireSuccessfulRun(sha, repo, workflow, runs) {
  const candidates = runs.filter(run =>
    run.head_sha === sha &&
    run.head_repository?.full_name === repo &&
    run.path?.split('@')[0] === `.github/workflows/${workflow}` &&
    ['push', 'workflow_dispatch'].includes(run.event)
  );
  // Do not let an old success hide a newer failed run or an unfinished rerun.
  const latest = candidates.sort((a, b) => b.id - a.id)[0];
  if (!latest) throw new Error(`${workflow}: no push or dispatch run for commit ${sha}.`);
  if (latest.status !== 'completed' || latest.conclusion !== 'success') {
    throw new Error(`${workflow}: commit ${sha} is ${latest.status}/${latest.conclusion ?? 'pending'} (${latest.html_url}).`);
  }
  return latest;
}

async function checkRelease({ sha, repo, token, apiUrl = 'https://api.github.com', request = fetch, workflowFiles = workflows }) {
  if (!/^[a-f0-9]{40}$/.test(sha ?? '')) throw new Error('Release commit must be a full 40-character commit SHA.');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? '')) throw new Error('A repository in owner/name form is required.');
  if (!token) throw new Error('A GitHub token with Actions read permission is required.');

  const successful = [];
  for (const workflow of workflowFiles) {
    const runs = [];
    let total = 0;
    let page = 1;
    do {
      const url = new URL(`${apiUrl}/repos/${repo}/actions/workflows/${workflow}/runs`);
      url.search = new URLSearchParams({ head_sha: sha, per_page: '100', page: String(page) }).toString();
      // No status filter: a failed or pending newer run must remain visible.
      const response = await request(url.toString(), {
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2026-03-10',
        },
        signal: AbortSignal.timeout(30000),
      });
      if (!response.ok) throw new Error(`${workflow}: GitHub API returned HTTP ${response.status}.`);
      const body = await response.json();
      if (!body || !Number.isInteger(body.total_count) || body.total_count < 0 ||
          !Array.isArray(body.workflow_runs) || body.total_count > 1000 ||
          (body.workflow_runs.length === 0 && runs.length < body.total_count)) {
        throw new Error(`${workflow}: incomplete or invalid GitHub API response.`);
      }
      total = body.total_count;
      runs.push(...body.workflow_runs);
      page += 1;
      if (page > 11) throw new Error(`${workflow}: GitHub API pagination did not finish.`);
    } while (runs.length < total);
    successful.push(requireSuccessfulRun(sha, repo, workflow, runs));
  }
  return successful;
}

async function main(env = process.env) {
  if (env.CHECK_COMMIT && env.DRY_RUN !== 'true') {
    throw new Error('Checking a historical commit requires a dry run.');
  }
  const sha = env.CHECK_COMMIT || env.RELEASE_COMMIT;
  const runs = await checkRelease({
    sha, repo: env.GITHUB_REPOSITORY, token: env.GH_TOKEN, apiUrl: env.GITHUB_API_URL || 'https://api.github.com',
  });
  const lines = runs.map((run, index) => `${workflows[index]}: ${run.html_url}`);
  const summary = `Release CI gate passed for ${sha}\n${lines.join('\n')}\n`;
  console.log(summary.trimEnd());
  if (env.GITHUB_STEP_SUMMARY) require('node:fs').appendFileSync(env.GITHUB_STEP_SUMMARY, `${summary}\n`);
}

if (require.main === module) {
  main().catch(error => {
    console.error(`Release CI gate refused: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { requireSuccessfulRun, checkRelease, main };
