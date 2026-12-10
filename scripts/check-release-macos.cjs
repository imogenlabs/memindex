#!/usr/bin/env node
'use strict';
// npm gets a release only after the macOS tests passed on that exact commit, like CI and
// Windows (scripts/check-release-ci.cjs). macOS runs in its own workflow (macos.yml) so a
// missing GitHub machine never blocks merges, but nothing is published without it.
const { checkRelease } = require('./check-release-ci.cjs');

async function main(env = process.env) {
  if (env.CHECK_COMMIT && env.DRY_RUN !== 'true') throw new Error('Checking a historical commit requires a dry run.');
  const sha = env.CHECK_COMMIT || env.RELEASE_COMMIT;
  const [run] = await checkRelease({
    sha, repo: env.GITHUB_REPOSITORY, token: env.GH_TOKEN, apiUrl: env.GITHUB_API_URL || 'https://api.github.com',
    workflowFiles: ['macos.yml'],
  });
  console.log(`Release macOS gate passed for ${sha}\nmacos.yml: ${run.html_url}`);
}

if (require.main === module) {
  main().catch(error => {
    console.error(`Release macOS gate refused: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { main };
