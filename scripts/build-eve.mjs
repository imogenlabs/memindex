#!/usr/bin/env node
// Keep eve and zod external: ordinary MemIndex installs do not need either peer.
import { build } from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';

await mkdir('dist/eve', { recursive: true });
await build({
  entryPoints: ['integrations/eve/provider/src/index.ts'],
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  outfile: 'dist/eve/index.js',
  external: ['eve', 'eve/*', 'zod', 'node:*'],
});
await copyFile('integrations/eve/provider/types/index.d.ts', 'dist/eve/index.d.ts');
console.log('Built eve memory provider and types');
