import { buildShellCommand } from './hook-shell-template.js';

interface HookEntry {
  type: string;
  command?: string;
  args?: string[];
  shell?: string;
  [key: string]: unknown;
}

interface HookGroup {
  hooks: HookEntry[];
  [key: string]: unknown;
}

export interface ClaudeHooks {
  hooks: Record<string, HookGroup[]>;
  [key: string]: unknown;
}

interface WindowsHookLaunch {
  nodeExecutable: string;
  launcherPath: string;
}

function scriptArguments(command: string): string[] {
  // Only decode our canonical template. Refuse unfamiliar shell semantics.
  const invocation = command.match(/node ((?:"\$_P\/scripts\/[^"\n]+"|[\w-]+)(?: (?:"\$_P\/scripts\/[^"\n]+"|[\w-]+))*)(?:;|$)/);
  const tokens = invocation?.[1].match(/"[^"]+"|[^\s]+/g);
  if (tokens) {
    const args = tokens.map(token => token.replace(/^"\$_P\/scripts\/(.+)"$/, '$1'));
    const setup = args[0] === 'version-check.js';
    const expected = buildShellCommand({
      host: setup ? 'claude-code-setup' : 'claude-code',
      requireFile: setup ? 'version-check.js' : 'bun-runner.js',
      ...(!setup ? { requireFileSecondary: 'worker-service.cjs', failOpen: true } : {}),
      trailingCommand: ['node', ...tokens],
      notFoundMessage: setup ? 'memindex: version-check.js not found' : 'memindex: plugin scripts not found',
    });
    if (command === expected) return args;
  }
  throw new Error('Unsupported Claude hook command: rebuild or repair from the current package.');
}

/** Adapt an installed copy; the shared Unix manifest remains the canonical input. */
export function transformHooksForWindows(input: ClaudeHooks, launch: WindowsHookLaunch): ClaudeHooks {
  return {
    ...input,
    hooks: Object.fromEntries(Object.entries(input.hooks).map(([event, groups]) => [event, groups.map(group => ({
      ...group,
      hooks: group.hooks.map(hook => {
        if (hook.type !== 'command') return { ...hook };
        const alreadyAdapted = hook.args?.[0]?.match(/(?:^|[\\/])windows-hook-launcher\.cjs$/);
        const args = alreadyAdapted ? hook.args!.slice(1) : scriptArguments(hook.command ?? '');
        const { shell, command, args: previousArgs, ...metadata } = hook;
        return { ...metadata, command: launch.nodeExecutable, args: [launch.launcherPath, ...args] };
      }),
    }))])),
  };
}
