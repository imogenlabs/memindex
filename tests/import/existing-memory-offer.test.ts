import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import {
  existingMemoryOfferStatePath,
  offerExistingMemoryImport,
  type ExistingMemoryOfferOptions,
} from '../../src/npx-cli/install/existing-memory-offer.js';
import { makeTempDir, removeTempDir } from './fixtures.js';
import { OLD_PLUGIN_DB_FILENAME } from '../../src/services/import/old-plugin-location.js';

let root: string;
let oldDataDir: string;
let memindexDataDir: string;

beforeEach(() => {
  root = makeTempDir('memindex-offer-test-');
  oldDataDir = join(root, 'old-plugin');
  memindexDataDir = join(root, 'memindex');
  mkdirSync(memindexDataDir);
});

afterEach(() => {
  removeTempDir(root);
});

function withOldMemory(): void {
  mkdirSync(oldDataDir);
  writeFileSync(join(oldDataDir, OLD_PLUGIN_DB_FILENAME), 'not opened by the offer');
}

function options(overrides: Partial<ExistingMemoryOfferOptions> = {}) {
  const said: string[] = [];
  const opts: ExistingMemoryOfferOptions = {
    oldDataDir,
    memindexDataDir,
    interactive: true,
    confirm: mock(async () => true),
    runImport: mock(() => true),
    say: (message) => said.push(message),
    ...overrides,
  };
  return { opts, said };
}

describe('the installer offers to bring existing memory in, once', () => {
  it('says nothing when there is no old data folder', async () => {
    const { opts } = options();
    expect(await offerExistingMemoryImport(opts)).toBe('not-found');
    expect(opts.confirm).not.toHaveBeenCalled();
    expect(existsSync(existingMemoryOfferStatePath(memindexDataDir))).toBe(false);
  });

  it('asks, runs the import on yes, and does not ask again', async () => {
    withOldMemory();
    const { opts } = options();
    expect(await offerExistingMemoryImport(opts)).toBe('accepted');
    expect(opts.confirm).toHaveBeenCalledTimes(1);
    expect((opts.confirm as any).mock.calls[0][0]).toContain('the memory plugin you used before');
    expect(opts.runImport).toHaveBeenCalledTimes(1);
    expect(JSON.parse(readFileSync(existingMemoryOfferStatePath(memindexDataDir), 'utf8')).answer).toBe('accepted');

    const again = options();
    expect(await offerExistingMemoryImport(again.opts)).toBe('already-offered');
    expect(again.opts.confirm).not.toHaveBeenCalled();
  });

  it('remembers a no, and tells the person the command for later', async () => {
    withOldMemory();
    const { opts, said } = options({ confirm: mock(async () => false) });
    expect(await offerExistingMemoryImport(opts)).toBe('declined');
    expect(opts.runImport).not.toHaveBeenCalled();
    expect(said.join('\n')).toContain('npx memindex import');
    expect(await offerExistingMemoryImport(options().opts)).toBe('already-offered');
  });

  it('prints the command instead of asking when nobody is at the keyboard', async () => {
    withOldMemory();
    const { opts, said } = options({ interactive: false });
    expect(await offerExistingMemoryImport(opts)).toBe('hinted');
    expect(opts.confirm).not.toHaveBeenCalled();
    expect(opts.runImport).not.toHaveBeenCalled();
    expect(said.join('\n')).toContain('npx memindex import');
  });

  it('never offers MemIndex its own folder', async () => {
    withOldMemory();
    const { opts } = options({ memindexDataDir: oldDataDir });
    expect(await offerExistingMemoryImport(opts)).toBe('not-found');
  });

  it('never names another product in what it says', async () => {
    withOldMemory();
    const { opts, said } = options({ confirm: mock(async () => false) });
    await offerExistingMemoryImport(opts);
    const words = [(opts.confirm as any).mock.calls[0][0], ...said].join('\n');
    expect(words).not.toMatch(new RegExp(OLD_PLUGIN_DB_FILENAME.replace(/\.db$/, ''), 'i'));
  });
});
