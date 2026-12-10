import { afterEach, expect, it, spyOn } from 'bun:test';
import { resolve } from 'node:path';
import * as worker from '../../src/shared/worker-utils.js';
import * as runtime from '../../src/npx-cli/install/setup-runtime.js';
import * as spawning from '../../src/shared/spawn.js';
import { runProjectMoveCommand } from '../../src/npx-cli/commands/runtime.js';

const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => { for (const spy of spies.splice(0).reverse()) spy.mockRestore(); });

it('rejects blank plan operands before spawning and resolves valid relative plans', () => {
  spies.push(spyOn(worker, 'resolvePluginRoot').mockReturnValue({ root: resolve('plugin') } as any));
  spies.push(spyOn(runtime, 'getBunPath').mockReturnValue(process.execPath));
  const spawn = spyOn(spawning, 'spawnHidden').mockImplementation(() => ({ on() { return this; } }) as any);
  spies.push(spawn);
  for (const args of [['--plan='], ['--plan', ''], ['--plan=  '], ['--plan', '  ']]) {
    expect(() => runProjectMoveCommand(args)).toThrow('Usage:');
  }
  expect(spawn).not.toHaveBeenCalled();
  runProjectMoveCommand(['--plan', 'relative.json']);
  expect(spawn.mock.calls[0][1]).toContain(resolve('relative.json'));
});
