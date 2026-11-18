#!/usr/bin/env node
// Builds the hosted server (plugin/scripts/server-service.cjs). The public repo's
// build-hooks.js dropped this target when the server moved out of it, so hosting
// keeps it here, in a file a release never overwrites.
import { build } from 'esbuild';
import fs from 'fs';

const SOURCE = 'src/server/runtime/ServerService.ts';
const OUT = 'plugin/scripts/server-service.cjs';
const version = JSON.parse(fs.readFileSync('package.json', 'utf-8')).version;

await build({
  entryPoints: [SOURCE],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  outfile: OUT,
  minify: true,
  sourcemap: true,
  sourcesContent: false,
  logLevel: 'error',
  external: ['bun:sqlite', 'bun:ffi', 'zod'],
  define: {
    '__DEFAULT_PACKAGE_VERSION__': `"${version}"`,
    '__dirname': '__CM_DIRNAME__',
    '__filename': '__CM_FILENAME__',
  },
  banner: {
    js: [
      '#!/usr/bin/env bun',
      'var __CM_FILENAME__ = typeof __filename !== "undefined" ? __filename : require("node:path").resolve(process.argv[1] || "");',
      'var __CM_DIRNAME__ = typeof __dirname !== "undefined" ? __dirname : require("node:path").dirname(__CM_FILENAME__);',
    ].join('\n'),
  },
});

const built = fs.readFileSync(OUT, 'utf-8');
if (built.length < 100_000 || !built.startsWith('#!/usr/bin/env bun')) {
  console.error(`${OUT} looks wrong (${built.length} bytes)`);
  process.exit(1);
}
fs.chmodSync(OUT, 0o755);
console.log(`✓ server-service built (${(built.length / 1024).toFixed(2)} KB)`);
