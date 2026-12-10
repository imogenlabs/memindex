import { expect, test } from 'bun:test';
import { buildDevinHooks, isMemIndexDevinCommand, mergeDevinHooks, removeDevinHooks } from '../../src/services/integrations/DevinHooksInstaller.js';

test('Devin recognizes uppercase Windows Bun names for status, reinstall and uninstall ownership', () => {
  const hooks = buildDevinHooks('C:/Tools/Bun/BUN.EXE', 'C:/MemIndex/scripts/worker-service.cjs', 'C:/MemIndex/scripts/hook-runner.cjs');
  const entries = Object.values(hooks).flatMap(rules => rules.flatMap(rule => rule.hooks));
  expect(entries.every(isMemIndexDevinCommand)).toBe(true);
  expect(mergeDevinHooks(hooks, hooks)).toEqual(hooks);
  expect(removeDevinHooks(hooks)).toEqual({});
  expect(isMemIndexDevinCommand({ type: 'command', command: '"C:/Tools/Bun/BUN.EXE" "C:/MemIndex/scripts/worker-service.cjs" start' })).toBe(false);
});
