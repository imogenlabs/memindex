import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';
import { ensureTreeSitterCliBinary } from '../../src/services/smart-file-read/tree-sitter-cli-provision.js';
import { provisionTreeSitterCliForPluginRoot } from '../../src/services/worker/tree-sitter-cli-provisioning.js';
import { provisionTreeSitterCli } from '../../src/npx-cli/install/setup-runtime.js';
import { createInstallSummary } from '../../src/npx-cli/install/error-reporter.js';
import { ErrorSeverity } from '../../src/npx-cli/install/error-taxonomy.js';

describe('existing tree-sitter executable trust', () => {
  let root: string;
  let binary: string;
  let marker: string;
  const replacement = '#!/bin/sh\necho "tree-sitter 0.26.9"\n';
  const replacementPin = () => createHash('sha256').update(replacement).digest('hex');

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'tree-sitter-existing-security-'));
    const cli = join(root, 'node_modules', 'tree-sitter-cli');
    mkdirSync(cli, { recursive: true });
    marker = join(root, 'unverified-executable-ran');
    binary = join(cli, 'tree-sitter');
    writeFileSync(join(cli, 'package.json'), JSON.stringify({ name: 'tree-sitter-cli', version: '0.26.9' }));
    writeFileSync(join(cli, 'install.js'), [
      `const fs = require('fs');`,
      `const target = require('path').join(process.cwd(), 'tree-sitter');`,
      `fs.writeFileSync(target, ${JSON.stringify(replacement)});`,
      `fs.chmodSync(target, 0o755);`,
    ].join('\n'));
    writeFileSync(binary, `#!/bin/sh\ntouch '${marker}'\necho 'tree-sitter 0.26.9'\n`);
    chmodSync(binary, 0o755);
  });

  afterEach(() => removeTree(root, tmpdir()));

  it.skipIf(process.platform === 'win32')('shared provisioner replaces mismatched bytes without executing them', async () => {
    const result = await ensureTreeSitterCliBinary(root, 10_000, replacementPin);
    expect(existsSync(marker)).toBe(false);
    expect(result).toBe('release');
    expect(readFileSync(binary, 'utf8')).toBe(replacement);
  });

  it.skipIf(process.platform === 'win32')('worker does not pre-probe a mismatched executable', async () => {
    const result = await provisionTreeSitterCliForPluginRoot(root, replacementPin);
    expect(existsSync(marker)).toBe(false);
    expect(result).toBe('provisioned');
    expect(readFileSync(binary, 'utf8')).toBe(replacement);
  });

  it.skipIf(process.platform === 'win32')('shared provisioner refuses an existing executable with no pin without running it', async () => {
    let failure: unknown;
    try { await ensureTreeSitterCliBinary(root, 10_000, () => undefined); }
    catch (error) { failure = error; }
    expect(existsSync(marker)).toBe(false);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain('No SHA-256 is pinned');
  });

  it.skipIf(process.platform === 'win32')('installer refuses an unpinned version without probing the executable', async () => {
    writeFileSync(join(root, 'node_modules', 'tree-sitter-cli', 'package.json'), JSON.stringify({ version: '99.99.99' }));
    const summary = createInstallSummary();
    const result = await provisionTreeSitterCli(root, ErrorSeverity.WARN_CONTINUE, summary, 10_000);
    expect(existsSync(marker)).toBe(false);
    expect(result).toBe(false);
    expect(summary.warnings).toHaveLength(1);
  });
});
