import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { spawnSync } from 'node:child_process';
import { getMcpServerAbsolutePath, getWorkerServiceAbsolutePath } from '../../src/services/integrations/install-paths.js';
import { writeMcpJsonConfig } from '../../src/services/integrations/McpIntegrations.js';
import { removeTree } from '../../src/shared/safe-remove.js';
const cwd = process.cwd(); const prior = process.env.CLAUDE_PLUGIN_ROOT;
let root: string;
afterEach(() => {process.chdir(cwd); if(prior===undefined)delete process.env.CLAUDE_PLUGIN_ROOT;else process.env.CLAUDE_PLUGIN_ROOT=prior; if(root)removeTree(root,tmpdir());});
describe('installer absolute plugin paths',()=>{
  it('bakes a relative configured root into an MCP config that launches from another directory',()=>{
    root=mkdtempSync(join(tmpdir(),'cm-relative-root-'));mkdirSync(join(root,'owned-plugin','scripts'),{recursive:true});mkdirSync(join(root,'host-cwd'));
    writeFileSync(join(root,'owned-plugin','scripts','mcp-server.cjs'),'process.stdout.write("OWNED MCP RUNNING");');
    writeFileSync(join(root,'owned-plugin','scripts','worker-service.cjs'),'');
    process.chdir(root);process.env.CLAUDE_PLUGIN_ROOT='./owned-plugin';
    const serverPath=getMcpServerAbsolutePath(); const workerPath=getWorkerServiceAbsolutePath();
    const config=join(root,'owned-config.json');writeMcpJsonConfig(config,serverPath!);
    const entry=JSON.parse(readFileSync(config,'utf8')).mcpServers['memindex'];
    const launched=spawnSync(entry.command,entry.args,{cwd:join(root,'host-cwd'),encoding:'utf8'});
    expect(launched.status).toBe(0);expect(launched.stdout).toBe('OWNED MCP RUNNING');
    expect(isAbsolute(serverPath!)).toBe(true);expect(isAbsolute(workerPath!)).toBe(true);
  });

  it.each([
    { name: 'optional-complete', older: ['fixture-library', '@huggingface/transformers'], newer: ['fixture-library'], newest: false },
    { name: 'required-complete', older: ['fixture-library'], newer: [], newest: false },
    { name: 'newest required-complete', older: ['fixture-library'], newer: ['fixture-library'], newest: true },
    { name: 'stable marketplace fallback', older: [], newer: [], newest: false, marketplace: true },
    { name: 'complete marketplace over complete newer', older: ['fixture-library'], newer: ['fixture-library'], newest: false, marketplace: true, marketplaceComplete: true },
  ])('registers scripts from the $name cache', ({ older, newer: newerDependencies, newest, marketplace: marketplaceWins = false, marketplaceComplete = false }) => {
    root = mkdtempSync(join(tmpdir(), 'memindex-installer-worker-path-'));
    const config = join(root, 'claude');
    const marketplace = join(config, 'plugins/marketplaces/memindex');
    const complete = join(config, 'plugins/cache/memindex/memindex/1.7.2');
    const newer = join(config, 'plugins/cache/memindex/memindex/1.7.3');
    for (const folder of [join(marketplace, 'plugin'), complete, newer]) {
      mkdirSync(join(folder, 'scripts'), { recursive: true });
      writeFileSync(join(folder, 'package.json'), JSON.stringify({
        dependencies: { 'fixture-library': '1.0.0' }, optionalDependencies: { '@huggingface/transformers': '1.0.0' },
      }));
      for (const script of ['worker-service.cjs', 'hook-runner.cjs', 'mcp-server.cjs']) writeFileSync(join(folder, 'scripts', script), '');
    }
    writeFileSync(join(marketplace, 'package.json'), '{"version":"1.7.3"}');
    // The marketplace folder keeps its path across releases, so it wins whenever it is complete,
    // and also when no folder is complete (AMEM-435). A cache folder wins only by completeness.
    for (const [folder, dependencies] of [[complete, older], [newer, newerDependencies], [join(marketplace, 'plugin'), marketplaceComplete ? ['fixture-library', '@huggingface/transformers'] : []]] as const) {
      for (const name of dependencies) {
        mkdirSync(join(folder, 'node_modules', name), { recursive: true });
        writeFileSync(join(folder, 'node_modules', name, 'package.json'), '{}');
      }
    }
    const module = new URL('../../src/services/integrations/install-paths.ts', import.meta.url).href;
    const child = spawnSync(process.execPath, ['--eval', `
      const paths = await import(${JSON.stringify(module)});
      console.log(JSON.stringify([paths.getPluginRootAbsolutePath(), paths.getWorkerServiceAbsolutePath(), paths.getHookScriptAbsolutePath(), paths.getMcpServerAbsolutePath()]));
    `], { encoding: 'utf8', timeout: 15_000, cwd: root, env: {
      ...process.env, CLAUDE_CONFIG_DIR: config, CLAUDE_PLUGIN_ROOT: '',
      PLUGIN_ROOT: '', MEMINDEX_DATA_DIR: join(root, 'data'), MEMINDEX_DEV_HOOK_SOURCE: '0', MEMINDEX_WORKER_SCRIPT_PATH: '',
    } });
    expect(child.error).toBeUndefined();
    expect(child.status).toBe(0);
    const selected = marketplaceWins ? join(marketplace, 'plugin') : newest ? newer : complete;
    expect(JSON.parse(child.stdout)).toEqual([
      selected, ...['worker-service.cjs', 'hook-runner.cjs', 'mcp-server.cjs'].map(script => join(selected, 'scripts', script)),
    ]);
  });

  it.each([
    ['CLAUDE_PLUGIN_ROOT', true], ['PLUGIN_ROOT', true],
    ['CLAUDE_PLUGIN_ROOT', false], ['PLUGIN_ROOT', false],
  ] as const)('honors explicit %s even when fallback dependencies are complete (assets present: %s)', (variable, assetsPresent) => {
    root = mkdtempSync(join(tmpdir(), 'memindex-explicit-plugin-root-'));
    const config = join(root, 'claude');
    const fallback = join(config, 'plugins/cache/memindex/memindex/1.7.3');
    const explicit = join(root, 'explicit');
    const scripts = ['worker-service.cjs', 'hook-runner.cjs', 'mcp-server.cjs'];
    for (const folder of [fallback, ...(assetsPresent ? [explicit] : [])]) {
      mkdirSync(join(folder, 'scripts'), { recursive: true });
      for (const script of scripts) writeFileSync(join(folder, 'scripts', script), '');
      writeFileSync(join(folder, 'package.json'), JSON.stringify({
        dependencies: { 'fixture-library': '*' },
      }));
    }
    mkdirSync(join(fallback, 'node_modules', 'fixture-library'), { recursive: true });
    writeFileSync(join(fallback, 'node_modules', 'fixture-library', 'package.json'), '{}');
    const module = new URL('../../src/services/integrations/install-paths.ts', import.meta.url).href;
    const child = spawnSync(process.execPath, ['--eval', `
      const paths = await import(${JSON.stringify(module)});
      console.log(JSON.stringify([paths.getPluginRootAbsolutePath(), paths.getWorkerServiceAbsolutePath(), paths.getHookScriptAbsolutePath(), paths.getMcpServerAbsolutePath()]));
    `], { encoding: 'utf8', timeout: 15_000, cwd: root, env: {
      ...process.env, CLAUDE_CONFIG_DIR: config, CLAUDE_PLUGIN_ROOT: '', PLUGIN_ROOT: '',
      MEMINDEX_DEV_HOOK_SOURCE: '0', MEMINDEX_WORKER_SCRIPT_PATH: '', [variable]: explicit,
    } });
    expect(child.error).toBeUndefined();
    expect(child.status).toBe(0);
    expect(JSON.parse(child.stdout)).toEqual(assetsPresent
      ? [explicit, ...scripts.map(script => join(explicit, 'scripts', script))]
      : [null, null, null, null]);
  });
});
