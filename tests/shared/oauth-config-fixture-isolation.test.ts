// SPDX-License-Identifier: Apache-2.0
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('expired-keychain fixtures ignore an inherited credential directory override', () => {
  const result = spawnSync(process.execPath, ['test', 'tests/shared/oauth-expired-keychain-file-fallback.test.ts'], {
    env: { ...process.env, MEMINDEX_CLAUDE_CONFIG_DIR: join(tmpdir(), 'unused-external-claude-profile') },
    encoding: 'utf8',
  });
  expect(result.status, result.stderr).toBe(0);
});
