import { existsSync, readFileSync, realpathSync } from 'fs';
import path from 'path';

function inSourceTree(target: string): boolean {
  let current = path.resolve(target);
  for (;;) {
    if (existsSync(path.join(current, 'src/services/worker-service.ts'))) {
      try {
        if (JSON.parse(readFileSync(path.join(current, 'package.json'), 'utf8')).name === 'memindex') return true;
      } catch { /* Not a MemIndex source root. */ }
    }
    // A nested checkout is a separate project, not part of an outer repository.
    if (existsSync(path.join(current, '.git'))) return false;
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

/** Keep generated session context out of MemIndex's own source checkouts. */
export function isMemIndexSourcePath(target: string): boolean {
  // Protect both a source path linking out and a source checkout reached via an alias.
  if (inSourceTree(target)) return true;
  let current = path.resolve(target);
  while (!existsSync(current) && path.dirname(current) !== current) current = path.dirname(current);
  try { return inSourceTree(realpathSync(current)); } catch { return true; }
}
