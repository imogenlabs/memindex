import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

const repo = resolve(import.meta.dir, '../..');

async function bundledCli(pkg: string, sourceWorker: boolean): Promise<string> {
  const entry = join(pkg, 'dist/npx-cli/index.js');
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(join(pkg, 'package.json'), '{"type":"module"}');
  if (sourceWorker) {
    // Test both sides of delegation at the same revision, even before the
    // repository's committed plugin bundles have been regenerated.
    const { build } = await import('../helpers/esbuild-build');
    await build({
      entryPoints: [join(repo, 'src/services/worker-service.ts')],
      outfile: join(pkg, 'plugin/scripts/worker-service.cjs'),
      bundle: true, platform: 'node', format: 'cjs',
      external: ['bun:sqlite', 'bun:ffi', 'zod', 'cohere-ai', 'ollama', '@chroma-core/default-embed', 'onnxruntime-node', 'better-auth', 'better-auth/*', '@better-auth/api-key'],
      define: { 'import.meta.url': '__FIXTURE_IMPORT_META_URL__' },
      banner: { js: 'var __FIXTURE_IMPORT_META_URL__ = require("node:url").pathToFileURL(__filename).href;' },
      logLevel: 'silent',
    });
  } else {
    symlinkSync(join(repo, 'plugin'), join(pkg, 'plugin'), 'dir');
  }
  const result = await Bun.build({
    entrypoints: [join(repo, 'src/npx-cli/index.ts')],
    target: 'bun', outdir: dirname(entry), naming: 'index.js', packages: 'external',
  });
  if (!result.success) throw new AggregateError(result.logs, 'CLI fixture build failed');
  symlinkSync(join(repo, 'node_modules'), join(pkg, 'node_modules'), 'dir');
  return entry;
}

export function createCliFixture({ sourceWorker = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'memindex-data-cli-'));
  const home = join(root, 'home');
  const data = join(root, 'data');
  const cwd = join(root, 'project');
  let cli: Promise<string> | undefined;
  for (const dir of [home, data, cwd]) mkdirSync(dir);
  const env: Record<string, string> = {
    PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ''}`,
    NODE_PATH: process.env.NODE_PATH ?? join(repo, 'node_modules'),
    HOME: home, USERPROFILE: home, TMPDIR: root,
    XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local/share'),
    CLAUDE_CONFIG_DIR: join(home, '.claude'), MEMINDEX_DATA_DIR: data,
    MEMINDEX_WORKER_SCRIPT_PATH: sourceWorker
      ? join(root, 'package/plugin/scripts/worker-service.cjs')
      : join(repo, 'plugin/scripts/worker-service.cjs'),
    MEMINDEX_WORKER_HOST: '127.0.0.1', MEMINDEX_WORKER_PORT: '1',
    MEMINDEX_WORKER_AUTOSTART: 'false',
    MEMINDEX_TELEMETRY: '0', DO_NOT_TRACK: '1',
    MSGPACKR_NATIVE_ACCELERATION_DISABLED: 'true', NO_COLOR: '1',
  };
  return {
    root, home, data, cwd, env,
    async run(args: string[], overrides: Record<string, string> = {}) {
      const child = Bun.spawn([process.execPath, await (cli ??= bundledCli(join(root, 'package'), sourceWorker)), ...args], {
        cwd, env: { ...env, ...overrides }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
      });
      const guard = setTimeout(() => child.kill(), 60_000);
      try {
        const [code, stdout, stderr] = await Promise.all([
          child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
        ]);
        return { code, stdout, stderr };
      } finally { clearTimeout(guard); }
    },
    dispose() { removeTree(root, tmpdir()); },
  };
}
