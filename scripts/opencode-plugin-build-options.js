export const OPENCODE_PLUGIN_BUILD_OPTIONS = {
  entryPoints: ['src/integrations/opencode-plugin/index.ts'],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'esm',
  minify: true,
  logLevel: 'error',
  external: [
    'fs', 'fs/promises', 'path', 'os', 'child_process', 'url',
    'crypto', 'http', 'https', 'net', 'stream', 'util', 'events',
  ],
};
