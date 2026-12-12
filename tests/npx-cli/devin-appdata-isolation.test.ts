import { expect, test } from 'bun:test';
import { join } from 'path';
import { fixture } from './devin.test.js';

test('Devin installer fixture gives child commands a disposable APPDATA', () => {
  const f = fixture();
  const result = f.run(['--eval', 'console.log(process.env.APPDATA)']);
  expect(result.status).toBe(0);
  expect(result.stdout.trim()).toBe(join(f.root, 'appdata'));
});
