import { readdirSync, statSync } from 'fs';
import { join } from 'path';

/** Every file under `root` (to `depth` folders down) whose name matches, oldest name first. A folder that cannot be read is skipped. */
export function findFiles(root: string, name: RegExp, depth: number): Array<{ path: string; mtimeMs: number }> {
  const found: Array<{ path: string; mtimeMs: number }> = [];
  const visit = (dir: string, left: number): void => {
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const entry of names) {
      const path = join(dir, entry);
      let stat;
      try {
        stat = statSync(path);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        if (left > 0) visit(path, left - 1);
      } else if (name.test(entry)) {
        found.push({ path, mtimeMs: stat.mtimeMs });
      }
    }
  };
  visit(root, depth);
  return found;
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function parseTime(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Text out of a message body: a string, or a list of blocks with a `text` field. */
export function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map(block => (typeof block === 'string' ? block : isRecord(block) && typeof block.text === 'string' ? block.text : ''))
    .filter(Boolean)
    .join('\n');
}

/** A tool's input or result as the observer should see it: structured data stays structured, anything else becomes text. */
export function asData(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}
