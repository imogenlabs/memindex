import { existsSync, readFileSync, realpathSync } from 'fs';
import path from 'path';

function inSourceTree(target: string): boolean {
  let current = path.resolve(target);
  for (;;) {
    if (existsSync(path.join(current, 'src/services/worker-service.ts'))) {
      try {
        if (JSON.parse(readFileSync(path.join(current, 'package.json'), 'utf8')).name === 'memindex') return true;
      } catch { }
    }
    if (existsSync(path.join(current, '.git'))) return false;
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

export function isMemIndexSourcePath(target: string): boolean {
  if (inSourceTree(target)) return true;
  let current = path.resolve(target);
  while (!existsSync(current) && path.dirname(current) !== current) current = path.dirname(current);
  try { return inSourceTree(realpathSync(current)); } catch { return true; }
}
