import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { writeWindsurfContextFile } from '../../src/services/integrations/WindsurfHooksInstaller.js';
import { removeTree } from '../../src/shared/safe-remove.js';

describe('Windsurf rules file truncation', () => {
  let workspace: string;

  beforeEach(() => {
    workspace = mkdtempSync(path.join(tmpdir(), 'windsurf-context-'));
  });

  afterEach(() => {
    removeTree(workspace, tmpdir());
  });

  const rulesFile = () => path.join(workspace, '.windsurf', 'rules', 'memindex-context.md');

  const hasLoneSurrogate = (text: string): boolean => {
    for (let index = 0; index < text.length; index++) {
      const unit = text.charCodeAt(index);
      if (unit >= 0xdc00 && unit <= 0xdfff) return true;
      if (unit < 0xd800 || unit > 0xdbff) continue;
      const next = text.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index++;
    }
    return false;
  };

  const hasAstralCodePoint = (text: string): boolean =>
    Array.from(text).some((char) => (char.codePointAt(0) ?? 0) > 0xffff);

  it('never leaves half an emoji at the cut', () => {
    for (const pad of ['', 'a']) {
      writeWindsurfContextFile(workspace, pad + '😀'.repeat(8000));

      const text = readFileSync(rulesFile(), 'utf-8');
      expect(text.length).toBeLessThanOrEqual(6000);
      expect(text).toContain('[Truncated');
      expect(text).not.toContain('\uFFFD');
      expect(hasLoneSurrogate(text)).toBe(false);
      expect(hasAstralCodePoint(text)).toBe(false);
      expect(text).toContain('•'.repeat(100));
      expect(text.endsWith('*[Truncated — use MCP search for full history]*\n')).toBe(true);
    }
  });

  it('writes the type markers as BMP glyphs, like the other auto-loaded writers', () => {
    writeWindsurfContextFile(workspace, '🔴 Fixed X\n🟣 Added Y');

    const text = readFileSync(rulesFile(), 'utf-8');
    expect(text).toContain('● Fixed X');
    expect(text).toContain('◆ Added Y');
    expect(hasAstralCodePoint(text)).toBe(false);
  });

  it('keeps a character that fits the last slot', () => {
    writeWindsurfContextFile(workspace, 'é'.repeat(7000));

    const text = readFileSync(rulesFile(), 'utf-8');
    expect(text.length).toBe(6000);
    expect(hasLoneSurrogate(text)).toBe(false);
  });

  it('leaves a context under the cap untouched, with no note', () => {
    writeWindsurfContextFile(workspace, 'short context');

    const text = readFileSync(rulesFile(), 'utf-8');
    expect(text).toContain('short context');
    expect(text).not.toContain('[Truncated');
  });
});
