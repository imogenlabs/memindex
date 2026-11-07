import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';

const indexSource = readFileSync(join(__dirname, '..', 'src', 'npx-cli', 'index.ts'), 'utf-8');
const serverSource = readFileSync(join(__dirname, '..', 'src', 'npx-cli', 'commands', 'server.ts'), 'utf-8');
const workerServiceSource = readFileSync(join(__dirname, '..', 'src', 'services', 'worker-service.ts'), 'utf-8');

describe('npx CLI server namespace', () => {
  it('routes the server namespace through the server command module', () => {
    expect(indexSource).toContain("case 'server'");
    expect(indexSource).toContain("await import('./commands/server.js')");
    expect(indexSource).toContain('await runServerCommand(args.slice(1))');
  });

  it('routes worker lifecycle aliases through the server command module', () => {
    expect(indexSource).toContain("case 'worker'");
    expect(indexSource).toContain('runWorkerAliasCommand(args.slice(1))');
    expect(serverSource).toContain('runWorkerLifecycleCommand');
    expect(serverSource).toContain('runStartCommand(extraArgs)');
    expect(serverSource).toContain('runStopCommand(extraArgs)');
    expect(serverSource).toContain('runRestartCommand(extraArgs)');
    expect(serverSource).toContain('runStatusCommand(extraArgs)');
  });

  it('offers only local API key management under the server namespace, and fails nonzero for anything else', () => {
    expect(serverSource).toContain('runServerApiKeyCommand(argv.slice(1))');
    expect(serverSource).toContain("process.exit(1)");
    for (const gone of ['runServerStartCommand', 'runServerStopCommand', 'runServerRestartCommand', 'runServerStatusCommand', 'runServerWorkerStartCommand', "'jobs'", "'keys'", "'logs'", "'doctor'", "'migrate'"]) {
      expect(serverSource).not.toContain(gone);
    }
  });

  it('advertises Codex, grok-bot, and host observer installs in help text', () => {
    expect(indexSource).toContain('claude|codex|gemini|openrouter|host');
    expect(indexSource).toContain('grok-bot');
  });

  it('routes direct mcp and hook commands through the runtime command module', () => {
    expect(indexSource).toContain("case 'mcp'");
    expect(indexSource).toContain('runMcpCommand()');
    expect(indexSource).toContain("case 'hook'");
    expect(indexSource).toContain('runHookCommand(args.slice(1))');
  });

  it('normalizes direct worker-service server invocations', () => {
    expect(workerServiceSource).toContain("rawCommand === 'server'");
    expect(workerServiceSource).toContain("case 'server-api-key'");
    expect(workerServiceSource).toContain('runServerApiKeyCli(commandArgs)');
    expect(workerServiceSource).toContain("case 'server-help'");
    expect(workerServiceSource).toContain("case 'worker-help'");
    expect(workerServiceSource).not.toContain('runServerServiceCli');
    expect(workerServiceSource).not.toContain("case 'server-start'");
    expect(workerServiceSource).not.toContain('command: maybeSubCommand ??');
  });
});
