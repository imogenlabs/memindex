// SPDX-License-Identifier: Apache-2.0
import { expect, spyOn, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { sendChatCompletion } from '../../src/services/worker/streamed-chat-completion.js';
import { isTemperatureRejection, resetTemperatureRejectionsForTesting } from '../../src/services/worker/reasoning-budget.js';

const request = (temperature: number) => ({
  url: 'https://temperature-body-fixture.example/chat/completions', headers: {},
  body: { model: 'fixture-model', temperature, messages: [] }, maxOutputTokens: 100,
  signal: new AbortController().signal, liveness: null, label: 'fixture',
  classify: ({ bodyText }: { bodyText?: string }) => new Error(bodyText),
});
const accepted = () => Response.json({ choices: [{ message: { role: 'assistant', content: 'accepted' } }] });

test('a temperature range error does not retry or disable valid temperatures for later requests', async () => {
  resetTemperatureRejectionsForTesting();
  const bodies: any[] = [];
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    const body = JSON.parse(String(init?.body)); bodies.push(body);
    return body.temperature === 1.5 ? new Response('temperature must be between 0 and 1', { status: 400 }) : accepted();
  });
  try {
    await expect(sendChatCompletion(request(1.5))).rejects.toThrow('temperature must be between 0 and 1');
    await sendChatCompletion(request(0.5));
    expect(bodies.map(body => body.temperature)).toEqual([1.5, 0.5]);
  } finally { fetchSpy.mockRestore(); resetTemperatureRejectionsForTesting(); }
});

test('retries a JSON error containing an escaped double-quoted temperature name', async () => {
  resetTemperatureRejectionsForTesting();
  const bodies: any[] = [];
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    const body = JSON.parse(String(init?.body)); bodies.push(body);
    return 'temperature' in body
      ? Response.json({ error: { message: 'Unsupported parameter: "temperature" is not supported with this model.' } }, { status: 422 })
      : accepted();
  });
  try {
    expect((await sendChatCompletion(request(0.3))).body.choices).toEqual([{ message: { role: 'assistant', content: 'accepted' } }]);
    expect(bodies.map(body => body.temperature)).toEqual([0.3, undefined]);
  } finally { fetchSpy.mockRestore(); resetTemperatureRejectionsForTesting(); }
});

test('classifies a repetitive error body near the read limit without blocking the worker', () => {
  const result = spawnSync(process.execPath, ['-e', `
    import { isTemperatureRejection } from './src/services/worker/reasoning-budget.ts';
    console.log(isTemperatureRejection('temperature only '.repeat(3800)));
  `], { encoding: 'utf8', timeout: 1500 });
  expect(result.status).toBe(0);
  expect(result.stdout.trim()).toBe('false');
});

test('still recognizes explicit default and fixed-temperature refusals', () => {
  for (const text of ["temperature only supports its default value of 1", "temperature must be 1.0",
    "temperature: only the default (1) value is supported", "fixed temperature",
    "anthropic does not support parameters: ['temperature'], for model=fixture"]) {
    expect(isTemperatureRejection(text)).toBe(true);
  }
});
