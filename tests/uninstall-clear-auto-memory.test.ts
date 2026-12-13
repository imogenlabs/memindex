import { describe, it, expect, beforeEach, afterEach, spyOn } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { removeFromClaudeSettings } from '../src/npx-cli/commands/uninstall.js';
import { USER_SETTINGS_PATH } from '../src/shared/paths.js';
import { logger } from '../src/utils/logger.js';
import {
  ownsClaudeAutoMemoryOverride,
  recordClaudeAutoMemoryOwnership,
} from '../src/npx-cli/utils/claude-auto-memory.js';

describe('Uninstall: clear Claude Code auto-memory env var', () => {
  describe('removeFromClaudeSettings runtime behavior', () => {
    let tempDir: string;
    let originalConfigDir: string | undefined;
    let settingsPath: string;

    beforeEach(() => {
      tempDir = mkdtempSync(join(tmpdir(), 'memindex-uninstall-auto-memory-'));
      originalConfigDir = process.env.CLAUDE_CONFIG_DIR;
      process.env.CLAUDE_CONFIG_DIR = tempDir;
      settingsPath = join(tempDir, 'settings.json');
    });

    afterEach(() => {
      if (originalConfigDir === undefined) {
        delete process.env.CLAUDE_CONFIG_DIR;
      } else {
        process.env.CLAUDE_CONFIG_DIR = originalConfigDir;
      }
      rmSync(tempDir, { recursive: true, force: true });
      rmSync(USER_SETTINGS_PATH, { force: true });
    });

    it('issue #6710: keeps a "1" the user set before installing memindex', () => {
      writeFileSync(
        settingsPath,
        JSON.stringify({ env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', AWS_REGION: 'us-east-1' } }, null, 2),
      );
      const before = readFileSync(settingsPath, 'utf-8');

      const warnSpy = spyOn(logger, 'warn').mockImplementation(() => {});
      try {
        const notice = removeFromClaudeSettings();

        expect(readFileSync(settingsPath, 'utf-8')).toBe(before);
        // Installs from before the ownership record wrote this key with no
        // record, so leaving it must be visible in the uninstall output and log.
        expect(notice).toBe(
          `Left CLAUDE_CODE_DISABLE_AUTO_MEMORY=1 in ${settingsPath}: memindex has no record of setting it. Delete it to turn Claude Code auto-memory back on.`,
        );
        expect(warnSpy).toHaveBeenCalledTimes(1);
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('issue #6710: removes the value memindex set and forgets the ownership record', () => {
      writeFileSync(settingsPath, JSON.stringify({ env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } }, null, 2));
      recordClaudeAutoMemoryOwnership();
      expect(ownsClaudeAutoMemoryOverride()).toBe(true);

      expect(removeFromClaudeSettings()).toBeUndefined();

      expect(JSON.parse(readFileSync(settingsPath, 'utf-8')).env).toBeUndefined();
      expect(ownsClaudeAutoMemoryOverride()).toBe(false);
    });

    it('issue #6710: leaves the key absent when it was never set', () => {
      writeFileSync(settingsPath, JSON.stringify({ env: { AWS_REGION: 'us-east-1' } }, null, 2));
      const before = readFileSync(settingsPath, 'utf-8');

      expect(removeFromClaudeSettings()).toBeUndefined();

      expect(readFileSync(settingsPath, 'utf-8')).toBe(before);
    });

    it('PR #2630: preserves a pre-existing CLAUDE_CODE_DISABLE_AUTO_MEMORY value that is not "1"', () => {
      writeFileSync(
        settingsPath,
        JSON.stringify({
          env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '0', AWS_REGION: 'us-east-1' },
        }, null, 2),
      );
      const before = readFileSync(settingsPath, 'utf-8');

      removeFromClaudeSettings();

      const after = readFileSync(settingsPath, 'utf-8');
      expect(after).toBe(before);
      const settings = JSON.parse(after);
      expect(settings.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe('0');
      expect(settings.env.AWS_REGION).toBe('us-east-1');
    });

    it('removes CLAUDE_CODE_DISABLE_AUTO_MEMORY from the env block', () => {
      recordClaudeAutoMemoryOwnership();
      writeFileSync(
        settingsPath,
        JSON.stringify({
          env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' },
        }, null, 2),
      );

      removeFromClaudeSettings();

      const settings = JSON.parse(readFileSync(settingsPath, 'utf-8'));
      expect(settings.env?.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBeUndefined();
    });

    it('drops the entire env block when CLAUDE_CODE_DISABLE_AUTO_MEMORY was the only key', () => {
      recordClaudeAutoMemoryOwnership();
      writeFileSync(
        settingsPath,
        JSON.stringify({
          theme: 'dark',
          env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' },
        }, null, 2),
      );

      removeFromClaudeSettings();

      const settings = JSON.parse(readFileSync(settingsPath, 'utf-8'));
      expect(settings.env).toBeUndefined();
      expect(settings.theme).toBe('dark');
    });

    it('preserves other env vars the user added themselves', () => {
      recordClaudeAutoMemoryOwnership();
      writeFileSync(
        settingsPath,
        JSON.stringify({
          env: {
            CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
            ANTHROPIC_AUTH_TOKEN: 'sk-test',
            AWS_REGION: 'us-east-1',
          },
        }, null, 2),
      );

      removeFromClaudeSettings();

      const settings = JSON.parse(readFileSync(settingsPath, 'utf-8'));
      expect(settings.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBeUndefined();
      expect(settings.env.ANTHROPIC_AUTH_TOKEN).toBe('sk-test');
      expect(settings.env.AWS_REGION).toBe('us-east-1');
    });

    it('also removes the plugin registration in enabledPlugins (existing behavior)', () => {
      recordClaudeAutoMemoryOwnership();
      writeFileSync(
        settingsPath,
        JSON.stringify({
          enabledPlugins: { 'memindex@memindex': true, 'other-plugin@vendor': true },
          env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' },
        }, null, 2),
      );

      removeFromClaudeSettings();

      const settings = JSON.parse(readFileSync(settingsPath, 'utf-8'));
      expect(settings.enabledPlugins['memindex@memindex']).toBeUndefined();
      expect(settings.enabledPlugins['other-plugin@vendor']).toBe(true);
      expect(settings.env).toBeUndefined();
    });

    it('is a no-op when neither the plugin nor the env var are present', () => {
      writeFileSync(
        settingsPath,
        JSON.stringify({ theme: 'dark', env: { AWS_REGION: 'us-east-1' } }, null, 2),
      );
      const before = readFileSync(settingsPath, 'utf-8');

      removeFromClaudeSettings();

      const after = readFileSync(settingsPath, 'utf-8');
      expect(after).toBe(before);
    });

    it('does not crash when settings.json is missing', () => {
      expect(existsSync(settingsPath)).toBe(false);
      expect(() => removeFromClaudeSettings()).not.toThrow();
    });

    it('tolerates a malformed (non-object) env value', () => {
      writeFileSync(
        settingsPath,
        JSON.stringify({ env: 'not-an-object', theme: 'dark' }, null, 2),
      );

      expect(() => removeFromClaudeSettings()).not.toThrow();

      const settings = JSON.parse(readFileSync(settingsPath, 'utf-8'));
      expect(settings.theme).toBe('dark');
      expect(settings.env).toBe('not-an-object');
    });

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      'reports ownership-record cleanup failure without throwing when data dir is read-only',
      () => {
        writeFileSync(settingsPath, JSON.stringify({ env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } }, null, 2));
        recordClaudeAutoMemoryOwnership();

        const dataDir = dirname(USER_SETTINGS_PATH);
        const warnSpy = spyOn(logger, 'warn').mockImplementation(() => {});
        chmodSync(dataDir, 0o555);
        try {
          const notice = removeFromClaudeSettings();
          expect(JSON.parse(readFileSync(settingsPath, 'utf-8')).env).toBeUndefined();
          expect(notice).toContain('MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED');
          expect(notice).toContain('MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED_PATHS');
          expect(warnSpy).toHaveBeenCalledTimes(1);
        } finally {
          chmodSync(dataDir, 0o755);
          warnSpy.mockRestore();
        }
      },
    );

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      'does not claim override removal when owned value was changed to 0 and ownership cleanup fails',
      () => {
        writeFileSync(settingsPath, JSON.stringify({ env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '0' } }, null, 2));
        recordClaudeAutoMemoryOwnership();

        const dataDir = dirname(USER_SETTINGS_PATH);
        const warnSpy = spyOn(logger, 'warn').mockImplementation(() => {});
        chmodSync(dataDir, 0o555);
        try {
          const notice = removeFromClaudeSettings();
          expect(JSON.parse(readFileSync(settingsPath, 'utf-8')).env.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe('0');
          expect(notice).not.toContain('Removed CLAUDE_CODE_DISABLE_AUTO_MEMORY');
          expect(notice).toContain('MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED_PATHS');
        } finally {
          chmodSync(dataDir, 0o755);
          warnSpy.mockRestore();
        }
      },
    );
  });
});
