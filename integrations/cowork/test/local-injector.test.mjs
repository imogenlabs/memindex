import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import safeRemove from '../../../scripts/safe-remove.cjs';
const { removeTree } = safeRemove;

const hook = fileURLToPath(new URL('../scripts/memindex-hook.mjs', import.meta.url));
const launcher = fileURLToPath(new URL('../../../plugin/scripts/bun-runner.js', import.meta.url));
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const close = server => new Promise(resolve => server.close(resolve));

function runHook(event, input, env) {
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [hook, event], { env, timeout: 15000 }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stderr }));
      else resolve(stdout);
    });
    child.stdin.end(JSON.stringify(input));
  });
}

const cases = [
  { name: 'no local install or worker', worker: 'down', cloud: true },
  { name: 'healthy worker without a local install', worker: 'healthy', cloud: true },
  { name: 'enabled cached plugin with unavailable worker', enabled: true, cache: true, worker: 'down', cloud: true },
  { name: 'cached plugin with no settings and unavailable worker', cache: true, worker: 'down', cloud: true },
  { name: 'enabled cached but unregistered plugin with healthy worker', enabled: true, cache: true, worker: 'healthy', cloud: true },
  { name: 'cached plugin with unhealthy worker', enabled: true, cache: true, worker: 'unhealthy', cloud: true },
  { name: 'orphaned cached plugin left by an uninstall', enabled: true, cache: true, files: true, orphaned: true, worker: 'healthy', cloud: true },
  { name: 'registered plugin disabled in settings with unavailable worker', enabled: false, cache: true, registered: true, worker: 'down', cloud: true },
  { name: 'registered plugin disabled in settings with healthy stale worker', enabled: false, cache: true, registered: true, worker: 'healthy', cloud: true },
  { name: 'registered plugin disabled in BOM-prefixed settings', enabled: false, bom: true, cache: true, registered: true, worker: 'healthy', cloud: true },
  { name: 'enabled registered plugin with healthy worker', enabled: true, cache: true, registered: true, worker: 'healthy', cloud: false },
  { name: 'enabled registered plugin with unavailable worker (cold start)', enabled: true, cache: true, registered: true, worker: 'down', cloud: false },
  { name: 'enabled registered plugin with unhealthy worker', enabled: true, cache: true, registered: true, worker: 'unhealthy', cloud: false },
  { name: 'registered plugin without settings file and unavailable worker', cache: true, registered: true, worker: 'down', cloud: false },
  { name: 'registered plugin with empty settings and healthy worker', settings: {}, cache: true, registered: true, worker: 'healthy', cloud: false },
  { name: 'registered plugin with no plugin entry and healthy worker', settings: {enabledPlugins: {}}, cache: true, registered: true, worker: 'healthy', cloud: false },
  { name: 'registered plugin with malformed settings and unavailable worker', malformedSettings: true, cache: true, registered: true, worker: 'down', cloud: false },
];

for (const scenario of cases) {
  test(`Cowork session and agent context: ${scenario.name}`, async () => {
    const home = mkdtempSync(join(tmpdir(), 'owned-cowork-injector-'));
    const configDir = join(home, 'claude-config');
    mkdirSync(configDir);
    const plugin = join(configDir, 'plugins/cache/memindex/memindex/13.30.0');
    if (scenario.cache) mkdirSync(plugin, { recursive: true });
    if (scenario.files || scenario.registered) {
      mkdirSync(join(plugin, 'hooks'), { recursive: true });
      mkdirSync(join(plugin, 'scripts'), { recursive: true });
      writeFileSync(join(plugin, 'hooks/hooks.json'), '{}');
      writeFileSync(join(plugin, 'scripts/worker-service.cjs'), '// owned injector fixture');
    }
    if (scenario.orphaned) writeFileSync(join(plugin, '.orphaned_at'), String(Date.now()));
    if (scenario.registered) {
      writeFileSync(join(configDir, 'plugins/installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'memindex@memindex': [{ installPath: plugin }] } }));
    }
    if (scenario.settings) writeFileSync(join(configDir, 'settings.json'), JSON.stringify(scenario.settings));
    if (scenario.malformedSettings) writeFileSync(join(configDir, 'settings.json'), '{"enabledPlugins": ');
    if (scenario.enabled !== undefined) {
      writeFileSync(join(configDir, 'settings.json'), (scenario.bom ? '\uFEFF' : '') + JSON.stringify({
        enabledPlugins: { 'memindex@memindex': scenario.enabled },
      }));
    }
    const cloudRequests = [];
    const healthRequests = [];
    const contractErrors = [];
    const cloud = createServer((request, response) => {
      let raw = '';
      request.on('data', data => raw += data);
      request.on('end', () => {
        let body;
        try { body = JSON.parse(raw); } catch {
          contractErrors.push('malformed request JSON');
          response.writeHead(400); response.end('{}'); return;
        }
        const validCommon = request.method === 'POST' && request.headers.authorization === 'Bearer owned-fixture-key' && body?.projectId === 'owned-project-id';
        if (request.url === '/v1/context' && validCommon && (body.query === undefined || typeof body.query === 'string' && body.query.length > 0)) {
          cloudRequests.push({ method: request.method, auth: request.headers.authorization, body });
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ context: 'owned prior memory' }));
        } else if (new URL(request.url, 'http://mock').pathname === '/v1/events' && validCommon && body.sourceType === 'hook'
          && body.eventType === 'session-start' && body.platformSource === 'cowork'
          && body.contentSessionId === 'owned-session'
          && Number.isInteger(body.occurredAtEpoch) && body.occurredAtEpoch >= 0 && body.payload && typeof body.payload === 'object') {
          response.writeHead(202);
          response.end('{}');
        } else {
          contractErrors.push(`${request.method} ${request.url}: ${raw}`);
          response.writeHead(400); response.end('{}');
        }
      });
    });
    const worker = createServer((request, response) => {
      healthRequests.push(request.url);
      response.writeHead(scenario.worker === 'healthy' ? 200 : 503);
      response.end(JSON.stringify({ status: scenario.worker === 'healthy' ? 'ok' : 'unhealthy' }));
    });
    try {
      const cloudPort = await listen(cloud);
      const workerPort = await listen(worker);
      if (scenario.worker === 'down') await close(worker);
      const env = {
        ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: configDir,
        MEMINDEX_DATA_DIR: join(home, '.memindex'), MEMINDEX_WORKER_PORT: String(workerPort),
        MEMINDEX_API_BASE: `http://127.0.0.1:${cloudPort}`, MEMINDEX_API_KEY: 'owned-fixture-key',
        MEMINDEX_PROJECT_ID: 'owned-project-id',
      };
      if (scenario.registered && !scenario.bom) {
        const fixture = join(home, 'owned-injector.cjs');
        writeFileSync(fixture, 'process.stdout.write("owned injector launched")');
        const launched = await new Promise((resolve, reject) => {
          const child = execFile(process.execPath, [launcher, fixture], {
            env: { ...env, BUN: process.execPath, PATH: dirname(process.execPath) }, timeout: 15000,
          }, (error, stdout, stderr) => error ? reject(Object.assign(error, {stderr})) : resolve(stdout));
          child.stdin.end('{}');
        });
        assert.equal(launched, scenario.enabled === false ? '' : 'owned injector launched');
      }
      const input = { session_id: 'owned-session', cwd: '/owned/owned-project' };
      const start = await runHook('context', input, env);
      const agent = await runHook('agent-context', {
        ...input, tool_input: { prompt: 'owned agent task', subagent_type: 'general-purpose' },
      }, env);
      assert.deepEqual(contractErrors, [], 'mock requests must match the hosted API contract');
      assert.equal(cloudRequests.length, scenario.cloud ? 2 : 0);
      assert.deepEqual(healthRequests, [], 'worker health must not decide local-first');
      if (scenario.cloud) {
        assert.ok(cloudRequests.every(request => request.method === 'POST' && request.auth === 'Bearer owned-fixture-key'));
        assert.deepEqual(cloudRequests.map(request => request.body.projectId), ['owned-project-id', 'owned-project-id']);
        assert.equal(cloudRequests[1].body.query, 'owned agent task');
        assert.ok(JSON.parse(start).hookSpecificOutput.additionalContext.includes('owned prior memory'));
        const updated = JSON.parse(agent).hookSpecificOutput.updatedInput;
        assert.ok(updated.prompt.includes('owned prior memory'));
        assert.ok(updated.prompt.endsWith('\n\nowned agent task'));
        assert.equal(updated.subagent_type, 'general-purpose');
      } else {
        assert.equal(start, '');
        assert.equal(agent, '');
      }
    } finally {
      await close(cloud);
      if (worker.listening) await close(worker);
      removeTree(home, tmpdir());
    }
  });
}
