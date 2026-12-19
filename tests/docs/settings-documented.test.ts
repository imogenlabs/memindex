import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';

const ROOT = join(import.meta.dir, '..', '..');

function docsText(dir: string): string {
  return readdirSync(dir, { withFileTypes: true }).map(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return docsText(path);
    return /\.mdx?$/.test(entry.name) ? readFileSync(path, 'utf-8') : '';
  }).join('\n');
}

describe('every setting is documented', () => {
  // A setting that ships with no line in docs/ also fails the docs site's check after the release,
  // which holds back the site's update for that release (1.8.11 shipped one that way).
  it('names every default setting somewhere under docs/', () => {
    const docs = docsText(join(ROOT, 'docs'));
    const missing = Object.keys(SettingsDefaultsManager.getAllDefaults()).filter(key => !docs.includes(key));
    expect(missing).toEqual([]);
  });
});
