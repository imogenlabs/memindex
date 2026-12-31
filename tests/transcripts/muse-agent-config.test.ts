import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import {
  buildMemindexWorkerSystemdUnit,
  buildMuseAgentWatch,
  DEFAULT_MUSE_AGENT_IDLE_SPLIT_MINUTES,
  hasMuseAgentSessions,
  installMemindexWorkerSystemdUnit,
  installMuseAgent,
  installMuseAgentIntegration,
  MEMINDEX_WORKER_SYSTEMD_UNIT,
  MUSE_AGENT_SCHEMA,
  refreshMuseAgentSystemdUnit,
  resolveMuseAgentHome,
  resolveSystemdUserUnitPath,
} from '../../src/services/integrations/MuseAgentInstaller.js';
import { loadTranscriptWatchConfig } from '../../src/services/transcripts/config.js';
import { detectInstalledIDEs } from '../../src/npx-cli/commands/ide-detection.js';
import { makeIDETask } from '../../src/npx-cli/commands/install.js';

describe('Muse agent transcript integration', () => {
  let tempRoot: string;

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(tmpdir(), 'muse-agent-config-'));
  });

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it('defines user, assistant, tool_use, and tool_result events and ignores header/developer lines', () => {
    expect(MUSE_AGENT_SCHEMA.name).toBe('muse-agent');
    const actions = MUSE_AGENT_SCHEMA.events.map((e) => e.action);
    expect(actions).toEqual(['user_message', 'assistant_message', 'tool_use', 'tool_result']);

    const toolUse = MUSE_AGENT_SCHEMA.events.find((e) => e.action === 'tool_use');
    expect(toolUse?.fields).toEqual({
      toolId: 'item.call_id',
      toolName: 'item.name',
      toolInput: 'item.arguments',
    });

    const toolResult = MUSE_AGENT_SCHEMA.events.find((e) => e.action === 'tool_result');
    expect(toolResult?.fields).toEqual({
      toolId: 'item.call_id',
      toolUseId: 'item.call_id',
      toolResponse: 'item.output',
    });
  });

  it('builds the expected watch with startAtEnd and default idleSplitMinutes=30', () => {
    const watch = buildMuseAgentWatch('/home/muse');
    expect(watch.name).toBe('muse-agent');
    expect(watch.schema).toBe('muse-agent');
    expect(watch.path).toBe(path.join('/home/muse', 'agents', 'agent-*', 'sessions', '*.jsonl'));
    expect(watch.workspace).toBe('/home/muse');
    expect(watch.project).toBe('muse-agent');
    expect(watch.startAtEnd).toBe(true);
    expect(watch.idleSplitMinutes).toBe(DEFAULT_MUSE_AGENT_IDLE_SPLIT_MINUTES);
    expect(watch.idleSplitMinutes).toBe(30);
  });

  it('honors MUSE_AGENT_HOME when resolving home and detecting sessions', () => {
    const customHome = path.join(tempRoot, 'muse-home');
    const env = { HOME: path.join(tempRoot, 'other-home'), MUSE_AGENT_HOME: customHome };

    expect(resolveMuseAgentHome(env)).toBe(customHome);
    expect(hasMuseAgentSessions(env)).toBe(false);

    const sessionsDir = path.join(customHome, 'agents', 'agent-64e37798-xxxx', 'sessions');
    mkdirSync(sessionsDir, { recursive: true });
    expect(hasMuseAgentSessions(env)).toBe(false);

    writeFileSync(path.join(sessionsDir, '64e37798-xxxx.jsonl'), '{}\n');
    expect(hasMuseAgentSessions(env)).toBe(true);
  });

  it('detectInstalledIDEs reports muse-agent with label "Muse agent" when session logs exist', () => {
    const prevMuseHome = process.env.MUSE_AGENT_HOME;
    try {
      const customHome = path.join(tempRoot, 'detect-home');
      process.env.MUSE_AGENT_HOME = customHome;

      const before = detectInstalledIDEs().find((ide) => ide.id === 'muse-agent');
      expect(before).toEqual({
        id: 'muse-agent',
        label: 'Muse agent',
        detected: false,
        hint: 'transcript watch integration',
      });

      const sessionsDir = path.join(customHome, 'agents', 'agent-64e37798-xxxx', 'sessions');
      mkdirSync(sessionsDir, { recursive: true });
      writeFileSync(path.join(sessionsDir, '64e37798-xxxx.jsonl'), '{}\n');

      const after = detectInstalledIDEs().find((ide) => ide.id === 'muse-agent');
      expect(after?.detected).toBe(true);
      expect(after?.label).toBe('Muse agent');
    } finally {
      if (prevMuseHome === undefined) delete process.env.MUSE_AGENT_HOME;
      else process.env.MUSE_AGENT_HOME = prevMuseHome;
    }
  });

  it('writes an idempotent transcript-watch config that passes loadTranscriptWatchConfig validation', () => {
    const configPath = path.join(tempRoot, 'transcript-watch.json');
    const museHome = path.join(tempRoot, 'muse-vm-home');
    writeFileSync(configPath, JSON.stringify({
      version: 1,
      schemas: { cursor: { name: 'cursor', events: [] } },
      watches: [{ name: 'cursor', path: '/tmp/cursor.jsonl', schema: 'cursor' }],
    }));

    const logSpy = spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(installMuseAgentIntegration({
        configPath,
        museAgentHome: museHome,
        systemd: { platform: 'darwin' },
      })).toBe(0);
      expect(installMuseAgentIntegration({
        configPath,
        museAgentHome: museHome,
        systemd: { platform: 'darwin' },
      })).toBe(0);
    } finally {
      logSpy.mockRestore();
    }

    const loaded = loadTranscriptWatchConfig(configPath);
    expect(loaded.schemas?.cursor?.name).toBe('cursor');
    expect(loaded.schemas?.['muse-agent']?.name).toBe('muse-agent');
    expect(loaded.watches).toHaveLength(2);
    const museWatch = loaded.watches.find((w) => w.name === 'muse-agent');
    expect(museWatch?.path).toBe(path.join(museHome, 'agents', 'agent-*', 'sessions', '*.jsonl'));
    expect(museWatch?.startAtEnd).toBe(true);
    expect(museWatch?.idleSplitMinutes).toBe(30);
  });

  it('rejects invalid idleSplitMinutes in transcript watch config', () => {
    const configPath = path.join(tempRoot, 'bad-config.json');
    writeFileSync(configPath, JSON.stringify({
      version: 1,
      schemas: { 'muse-agent': MUSE_AGENT_SCHEMA },
      watches: [{
        name: 'muse-agent',
        schema: 'muse-agent',
        path: '/tmp/sessions/*.jsonl',
        idleSplitMinutes: 0,
      }],
    }));
    expect(() => loadTranscriptWatchConfig(configPath)).toThrow(/idleSplitMinutes must be a positive number/);
  });

  it('writes and enables memindex-worker.service on Linux and prints unit path and systemctl commands', () => {
    const fakeHome = path.join(tempRoot, 'linux-home');
    const runtimeDir = path.join(tempRoot, 'xdg-runtime');
    mkdirSync(runtimeDir, { recursive: true });
    writeFileSync(path.join(runtimeDir, 'bus'), '');

    const env: NodeJS.ProcessEnv = {
      HOME: fakeHome,
      XDG_RUNTIME_DIR: runtimeDir,
      PATH: '/home/box/.local/bin:/usr/local/bin:/usr/bin',
    };
    const calls: string[][] = [];
    const lingerCalls: string[][] = [];
    const logs: string[] = [];
    const logSpy = spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    });

    try {
      const result = installMemindexWorkerSystemdUnit({
        platform: 'linux',
        env,
        runtimePath: '/usr/local/bin/bun',
        scriptPath: '/opt/memindex/plugin/scripts/worker-service.cjs',
        workingDirectory: path.join(fakeHome, '.memindex'),
        runSystemctl: (args) => {
          calls.push(args);
          return { status: 0, error: undefined, stderr: '' };
        },
        runLoginctl: (args) => {
          lingerCalls.push(args);
          return { status: 0, error: undefined, stderr: '' };
        },
      });

      const expectedUnitPath = resolveSystemdUserUnitPath(env);
      expect(expectedUnitPath).toBe(path.join(fakeHome, '.config', 'systemd', 'user', MEMINDEX_WORKER_SYSTEMD_UNIT));
      expect(result.written).toBe(true);
      expect(result.enabled).toBe(true);
      expect(result.unitPath).toBe(expectedUnitPath);
      expect(existsSync(expectedUnitPath)).toBe(true);

      const unitText = readFileSync(expectedUnitPath, 'utf-8');
      expect(unitText).toContain('Restart=always');
      expect(unitText).toContain('Type=simple');
      expect(unitText).toContain('ExecStart=/usr/local/bin/bun --no-install /opt/memindex/plugin/scripts/worker-service.cjs --daemon');
      expect(unitText).toContain('WantedBy=default.target');
      expect(unitText).toContain('Environment=PATH=/home/box/.local/bin:/usr/local/bin:/usr/bin');
      expect(unitText).toContain('EnvironmentFile=-%h/.memindex/worker.env');
      expect(unitText).toContain(`Environment=MEMINDEX_DATA_DIR=${path.join(fakeHome, '.memindex')}`);
      expect(lingerCalls).toEqual([['enable-linger']]);

      expect(calls).toEqual([
        ['--user', 'daemon-reload'],
        ['--user', 'enable', '--now', MEMINDEX_WORKER_SYSTEMD_UNIT],
      ]);

      const output = logs.join('\n');
      expect(output).toContain(expectedUnitPath);
      expect(output).toContain('systemctl --user daemon-reload');
      expect(output).toContain('systemctl --user enable --now memindex-worker.service');
    } finally {
      logSpy.mockRestore();
    }
  });

  it('writes the watch and the service but turns nothing on when the install must not start the worker', () => {
    const fakeHome = path.join(tempRoot, 'linux-no-start-home');
    const runtimeDir = path.join(tempRoot, 'xdg-runtime-no-start');
    mkdirSync(runtimeDir, { recursive: true });
    writeFileSync(path.join(runtimeDir, 'bus'), '');
    const env: NodeJS.ProcessEnv = { HOME: fakeHome, XDG_RUNTIME_DIR: runtimeDir };
    const ran: string[][] = [];
    const run = (args: string[]) => { ran.push(args); return { status: 0, error: undefined, stderr: '' }; };
    const configPath = path.join(fakeHome, 'transcript-watch.json');
    const logSpy = spyOn(console, 'log').mockImplementation(() => {});
    try {
      const result = installMuseAgent({
        configPath,
        systemd: {
          platform: 'linux', env, startWorker: false, runtimePath: '/usr/local/bin/bun',
          scriptPath: '/opt/memindex/plugin/scripts/worker-service.cjs', workingDirectory: fakeHome,
          runSystemctl: run, runLoginctl: run,
          runCrontab: (() => { throw new Error('crontab must not be touched'); }) as never,
        },
      });
      expect(result.code).toBe(0);
      expect(result.restart?.level).toBe('skipped');
      expect(ran).toEqual([]);
      expect(existsSync(configPath)).toBe(true);
      expect(existsSync(resolveSystemdUserUnitPath(env))).toBe(true);
    } finally { logSpy.mockRestore(); }
  });

  it('writes unit and prints a clear one-line note when systemctl --user is unavailable on Linux', () => {
    const fakeHome = path.join(tempRoot, 'linux-nobus-home');
    const env: NodeJS.ProcessEnv = { HOME: fakeHome };
    const logs: string[] = [];
    const logSpy = spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    });

    try {
      const result = installMemindexWorkerSystemdUnit({
        platform: 'linux',
        env,
        runtimePath: '/usr/local/bin/bun',
        scriptPath: '/opt/memindex/plugin/scripts/worker-service.cjs',
        workingDirectory: path.join(fakeHome, '.memindex'),
      });

      expect(result.written).toBe(true);
      expect(result.enabled).toBe(false);
      expect(result.unitPath && existsSync(result.unitPath)).toBe(true);
      expect(logs.some((line) => line.includes('systemctl --user is unavailable'))).toBe(true);
    } finally {
      logSpy.mockRestore();
    }
  });

  it('quotes paths with spaces and escapes % in systemd ExecStart', () => {
    const unit = buildMemindexWorkerSystemdUnit({
      runtimePath: '/opt/my bun/bin/bun',
      scriptPath: '/opt/mem%index/worker-service.cjs',
      workingDirectory: '/home/user/.memindex',
    });
    expect(unit).toContain('ExecStart="/opt/my bun/bin/bun" --no-install /opt/mem%%index/worker-service.cjs --daemon');
  });

  it('wires muse-agent into makeIDETask for npx memindex install --ide muse-agent', () => {
    const summary = { warnings: [], failedIDEs: [] };
    const task = makeIDETask('muse-agent', summary);
    expect(task).not.toBeNull();
    expect(task?.title).toContain('Muse agent');
  });

  const staleWorker = '/gone/.claude/plugins/cache/memindex/memindex/1.8.2/scripts/worker-service.cjs';
  const newWorker = '/opt/memindex/plugin/scripts/worker-service.cjs';
  const writeUnit = (text: string): { env: NodeJS.ProcessEnv; unitPath: string } => {
    const runtimeDir = path.join(tempRoot, 'run');
    mkdirSync(runtimeDir, { recursive: true });
    writeFileSync(path.join(runtimeDir, 'bus'), '');
    const env: NodeJS.ProcessEnv = { HOME: path.join(tempRoot, 'refresh-home'), XDG_RUNTIME_DIR: runtimeDir };
    const unitPath = resolveSystemdUserUnitPath(env);
    mkdirSync(path.dirname(unitPath), { recursive: true });
    writeFileSync(unitPath, text);
    return { env, unitPath };
  };

  it.each([
    ['spaces around =', `[Service]\nExecStart = /usr/bin/bun "${staleWorker}" --daemon\nRestart=always\n`],
    ['a continued command', `[Service]\nExecStart=/usr/bin/bun --no-install \\\n  ${staleWorker} \\\n  --daemon\nRestart=always\n`],
  ])('refreshes a hand-edited service file with %s', (_name, before) => {
    const { env, unitPath } = writeUnit(before);
    const logSpy = spyOn(console, 'log').mockImplementation(() => {});
    try {
      const result = refreshMuseAgentSystemdUnit({ platform: 'linux', env, scriptPath: newWorker, runSystemctl: () => ({ status: 0, error: undefined, stderr: '' }) });
      expect(result).toEqual({ code: 0, changed: true });
      expect(readFileSync(unitPath, 'utf-8').replace(`"${newWorker}"`, newWorker)).toBe(before.replace(`"${staleWorker}"`, newWorker).replace(staleWorker, newWorker));
    } finally {
      logSpy.mockRestore();
    }
  });

  it('reports a failed systemd reload and leaves the service file for the next update to retry', () => {
    const before = `[Service]\nExecStart=/usr/bin/bun ${staleWorker} --daemon\n`;
    const { env, unitPath } = writeUnit(before);
    const errors: string[] = [];
    const errorSpy = spyOn(console, 'error').mockImplementation((...args: unknown[]) => { errors.push(args.map(String).join(' ')); });
    const logSpy = spyOn(console, 'log').mockImplementation(() => {});
    let status = 1;
    const refresh = () => refreshMuseAgentSystemdUnit({ platform: 'linux', env, scriptPath: newWorker, runSystemctl: () => ({ status, error: undefined, stderr: 'Failed to connect to bus' }) });
    try {
      expect(refresh()).toEqual({ code: 1, changed: false });
      expect(errors.join('\n')).toContain('Failed to connect to bus');
      expect(readFileSync(unitPath, 'utf-8')).toBe(before);
      status = 0;
      expect(refresh()).toEqual({ code: 0, changed: true });
      expect(readFileSync(unitPath, 'utf-8')).toContain(newWorker);
    } finally {
      errorSpy.mockRestore();
      logSpy.mockRestore();
    }
  });

  it('prefers MEMINDEX_WORKER_SCRIPT_PATH over the stable installed worker when both exist', () => {
    const fakeHome = path.join(tempRoot, 'override-home');
    const overrideScript = path.join(tempRoot, 'checkout', 'plugin', 'scripts', 'worker-service.cjs');
    mkdirSync(path.dirname(overrideScript), { recursive: true });
    writeFileSync(overrideScript, '// override\n');
    const env: NodeJS.ProcessEnv = {
      HOME: fakeHome,
      MEMINDEX_WORKER_SCRIPT_PATH: overrideScript,
      MEMINDEX_WORKER_AUTOSTART: 'false',
    };
    const logSpy = spyOn(console, 'log').mockImplementation(() => {});
    try {
      const result = installMemindexWorkerSystemdUnit({
        platform: 'linux',
        env,
        runtimePath: '/usr/local/bin/bun',
        workingDirectory: path.join(fakeHome, '.memindex'),
      });
      expect(result.written).toBe(true);
      expect(result.launch?.scriptPath).toBe(overrideScript);
      expect(readFileSync(result.unitPath!, 'utf-8')).toContain(overrideScript);
    } finally {
      logSpy.mockRestore();
    }
  });
});
