import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { treeSitterBinaryName } from "./tree-sitter-bin-name.js";

const _require = typeof __filename !== 'undefined'
  ? createRequire(__filename)
  : createRequire(import.meta.url);

export function resolveTreeSitterBinPath(platform: NodeJS.Platform = process.platform): string {
  const binName = treeSitterBinaryName(platform);

  try {
    const pkgPath = _require.resolve("tree-sitter-cli/package.json");
    const binPath = join(dirname(pkgPath), binName);
    if (existsSync(binPath)) {
      return binPath;
    }
  } catch {
  }

  return binName;
}

const PROBE_TIMEOUT_MS = 3000;
const probeResults = new Map<string, boolean>();

function binaryRuns(binaryPath: string): boolean {
  let key: string;
  try {
    const stat = statSync(binaryPath);
    key = `${binaryPath}:${stat.mtimeMs}:${stat.size}`;
  } catch {
    return false;
  }
  const cached = probeResults.get(key);
  if (cached !== undefined) return cached;
  const result = spawnSync(binaryPath, ['--version'], { timeout: PROBE_TIMEOUT_MS, stdio: 'ignore', windowsHide: true });
  const runs = !result.error && result.status === 0;
  probeResults.set(key, runs);
  return runs;
}

export function isTreeSitterCliAvailable(
  resolvedBinPath: string = resolveTreeSitterBinPath(),
  searchPath: string = process.env.PATH ?? '',
): boolean {
  if (isAbsolute(resolvedBinPath)) return existsSync(resolvedBinPath) && binaryRuns(resolvedBinPath);
  return searchPath
    .split(delimiter)
    .filter(directory => directory !== '')
    .map(directory => join(directory, resolvedBinPath))
    .some(candidate => existsSync(candidate) && binaryRuns(candidate));
}

export function isExecutableFile(filePath: string): boolean {
  if (process.platform === "win32") return true;
  try { accessSync(filePath, constants.X_OK); return true; } catch { return false; }
}
