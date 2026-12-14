import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';
import {
  forgetClaudeAutoMemoryOwnership,
  ownsClaudeAutoMemoryOverride,
  recordClaudeAutoMemoryOwnership,
} from '../../src/npx-cli/utils/claude-auto-memory.js';

// MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED records that an install wrote
// CLAUDE_CODE_DISABLE_AUTO_MEMORY itself, so uninstall removes only a value it owns.
describe('MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED ownership record', () => {
  let dir: string;
  let settingsPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'memindex-auto-memory-owner-'));
    settingsPath = join(dir, 'settings.json');
  });

  afterEach(() => {
    removeTree(dir, tmpdir());
  });

  it('is not owned when the settings file is missing', () => {
    expect(ownsClaudeAutoMemoryOverride(settingsPath)).toBe(false);
  });

  it('records ownership as the string "true" and keeps other settings', () => {
    writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_WORKER_PORT: '38701' }));
    recordClaudeAutoMemoryOwnership(settingsPath);

    const saved = JSON.parse(readFileSync(settingsPath, 'utf-8'));
    expect(saved.MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED).toBe('true');
    expect(saved.MEMINDEX_WORKER_PORT).toBe('38701');
    expect(ownsClaudeAutoMemoryOverride(settingsPath)).toBe(true);
  });

  it('reads the record from a nested env settings document', () => {
    writeFileSync(settingsPath, JSON.stringify({ env: { MEMINDEX_WORKER_PORT: '38701', MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED: 'true' } }));
    expect(ownsClaudeAutoMemoryOverride(settingsPath)).toBe(true);
  });

  it('does not treat any value other than "true" as ownership', () => {
    writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED: 'false' }));
    expect(ownsClaudeAutoMemoryOverride(settingsPath)).toBe(false);
  });

  it('leaves the override alone when the settings file cannot be read', () => {
    writeFileSync(settingsPath, '{ not json');
    expect(ownsClaudeAutoMemoryOverride(settingsPath)).toBe(false);
  });

  it('forgets the record and nothing else', () => {
    writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_WORKER_PORT: '38701', MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED: 'true' }));
    forgetClaudeAutoMemoryOwnership(settingsPath);

    const saved = JSON.parse(readFileSync(settingsPath, 'utf-8'));
    expect('MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED' in saved).toBe(false);
    expect(saved.MEMINDEX_WORKER_PORT).toBe('38701');
    expect(ownsClaudeAutoMemoryOverride(settingsPath)).toBe(false);
  });

  it('scopes ownership to each resolved Claude settings file', () => {
    const profileA = join(dir, 'claude-a', 'settings.json');
    const profileB = join(dir, 'claude-b', 'settings.json');

    recordClaudeAutoMemoryOwnership(settingsPath, profileA);
    expect(ownsClaudeAutoMemoryOverride(settingsPath, profileA)).toBe(true);
    expect(ownsClaudeAutoMemoryOverride(settingsPath, profileB)).toBe(false);

    forgetClaudeAutoMemoryOwnership(settingsPath, profileB);
    expect(ownsClaudeAutoMemoryOverride(settingsPath, profileA)).toBe(true);

    recordClaudeAutoMemoryOwnership(settingsPath, profileB);
    expect(ownsClaudeAutoMemoryOverride(settingsPath, profileA)).toBe(true);
    expect(ownsClaudeAutoMemoryOverride(settingsPath, profileB)).toBe(true);

    forgetClaudeAutoMemoryOwnership(settingsPath, profileB);
    expect(ownsClaudeAutoMemoryOverride(settingsPath, profileA)).toBe(true);
    expect(ownsClaudeAutoMemoryOverride(settingsPath, profileB)).toBe(false);

    forgetClaudeAutoMemoryOwnership(settingsPath, profileA);
    expect(ownsClaudeAutoMemoryOverride(settingsPath, profileA)).toBe(false);
  });

  it('recognizes a legacy boolean-only record for a custom CLAUDE_CONFIG_DIR when the default profile has no override', () => {
    const customProfile = join(dir, 'custom-claude', 'settings.json');
    const missingDefault = join(dir, 'default-claude', 'settings.json');
    writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED: 'true' }));

    expect(ownsClaudeAutoMemoryOverride(settingsPath, customProfile, missingDefault)).toBe(true);

    forgetClaudeAutoMemoryOwnership(settingsPath, customProfile, missingDefault);
    const saved = JSON.parse(readFileSync(settingsPath, 'utf-8'));
    expect('MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED' in saved).toBe(false);
    expect('MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED_PATHS' in saved).toBe(false);
    expect(ownsClaudeAutoMemoryOverride(settingsPath, customProfile, missingDefault)).toBe(false);
  });

  it('keeps a legacy boolean-only record scoped to the default profile when the default profile holds the override', () => {
    const customProfile = join(dir, 'custom-claude', 'settings.json');
    const defaultProfile = join(dir, 'default-claude', 'settings.json');
    mkdirSync(join(dir, 'default-claude'), { recursive: true });
    writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED: 'true' }));
    writeFileSync(defaultProfile, JSON.stringify({ env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } }));

    expect(ownsClaudeAutoMemoryOverride(settingsPath, defaultProfile, defaultProfile)).toBe(true);
    expect(ownsClaudeAutoMemoryOverride(settingsPath, customProfile, defaultProfile)).toBe(false);
  });

  it('reads a UTF-8 BOM-prefixed default Claude settings.json when preserving legacy ownership', () => {
    const customProfile = join(dir, 'custom-claude', 'settings.json');
    const defaultProfile = join(dir, 'default-claude', 'settings.json');
    mkdirSync(join(dir, 'default-claude'), { recursive: true });
    writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED: 'true' }));
    writeFileSync(defaultProfile, `\uFEFF${JSON.stringify({ env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } })}`);

    expect(ownsClaudeAutoMemoryOverride(settingsPath, customProfile, defaultProfile)).toBe(false);
    recordClaudeAutoMemoryOwnership(settingsPath, customProfile, defaultProfile);
    expect(ownsClaudeAutoMemoryOverride(settingsPath, defaultProfile, defaultProfile)).toBe(true);
    expect(ownsClaudeAutoMemoryOverride(settingsPath, customProfile, defaultProfile)).toBe(true);
  });
});
