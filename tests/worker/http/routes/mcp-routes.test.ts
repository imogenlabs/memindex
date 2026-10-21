import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import express from 'express';
import type { Server } from 'http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import * as pathsModule from '../../../../src/shared/paths.js';
import { removeTree } from '../../../../src/shared/safe-remove.js';
import { SettingsRoutes } from '../../../../src/services/worker/http/routes/SettingsRoutes.js';

let root: string;
let server: Server;
let endpoint: string;
let packageRootSpy: ReturnType<typeof spyOn>;
const config = JSON.stringify({ mcpServers: { memindex: { command: 'bun', args: ['mcp-server.cjs'] } } });

beforeEach(async () => {
  root = mkdtempSync(join(process.cwd(), '.amem140-mcp-routes-'));
  mkdirSync(join(root, 'plugin'));
  writeFileSync(join(root, 'plugin', '.mcp.json'), config);
  // The actual route renames package files; point only its package lookup at our fixture.
  packageRootSpy = spyOn(pathsModule, 'getPackageRoot').mockReturnValue(root);
  const app = express();
  app.use(express.json());
  new SettingsRoutes({} as any).setupRoutes(app);
  server = await new Promise<Server>(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterEach(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  packageRootSpy?.mockRestore();
  if (root) removeTree(root, process.cwd());
});

function toggle(enabled: unknown) {
  return fetch(`${endpoint}/api/mcp/toggle`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled }),
  });
}

describe('GET /api/mcp/status and POST /api/mcp/toggle', () => {
  it('reports the file state, disables and reenables the real configuration without changing its bytes', async () => {
    const enabledFile = join(root, 'plugin', '.mcp.json');
    const disabledFile = `${enabledFile}.disabled`;
    const initial = await fetch(`${endpoint}/api/mcp/status`);
    expect(initial.status).toBe(200);
    expect(await initial.json()).toEqual({ enabled: true });
    expect(readFileSync(enabledFile, 'utf8')).toBe(config);
    expect(existsSync(disabledFile)).toBe(false);

    const disabled = await toggle(false);
    expect(disabled.status).toBe(200);
    expect(await disabled.json()).toEqual({ success: true, enabled: false });
    expect(existsSync(enabledFile)).toBe(false);
    expect(readFileSync(disabledFile, 'utf8')).toBe(config);
    const status = await fetch(`${endpoint}/api/mcp/status`);
    expect(status.status).toBe(200);
    expect(await status.json()).toEqual({ enabled: false });

    const enabled = await toggle(true);
    expect(enabled.status).toBe(200);
    expect(await enabled.json()).toEqual({ success: true, enabled: true });
    expect(existsSync(disabledFile)).toBe(false);
    expect(readFileSync(enabledFile, 'utf8')).toBe(config);
    const again = await toggle(true);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ success: true, enabled: true });
    expect(readFileSync(enabledFile, 'utf8')).toBe(config);
  });

  it('rejects a non-boolean toggle without renaming the config', async () => {
    const response = await toggle('false');
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: expect.any(String) });
    expect(readFileSync(join(root, 'plugin', '.mcp.json'), 'utf8')).toBe(config);
    expect(existsSync(join(root, 'plugin', '.mcp.json.disabled'))).toBe(false);
  });
});
