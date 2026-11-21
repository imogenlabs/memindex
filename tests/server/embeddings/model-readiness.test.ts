// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it } from 'bun:test';
import { embedQueryIfAvailable, setTextEmbedderForTesting, type TextEmbedder } from '../../../src/server/embeddings/local-embedder.js';

afterEach(() => setTextEmbedderForTesting(undefined));

async function promptly<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('query waited indefinitely for the model')), 250);
    })]);
  } finally { clearTimeout(timer); }
}

it('falls back while the model loads and uses it after background readiness', async () => {
  let ready!: (embed: TextEmbedder) => void;
  const loading = new Promise<TextEmbedder>(resolve => { ready = resolve; });
  setTextEmbedderForTesting(loading);
  try {
    expect(await promptly(embedQueryIfAvailable('deployment', { waitForModelMs: 10 }))).toBeNull();
  } finally {
    ready(async () => [ [1, 0] ]);
  }
  expect(await embedQueryIfAvailable('deployment', { waitForModelMs: 10 })).toEqual([1, 0]);
});

it('does not impose a model-load deadline on inference once the model is ready', async () => {
  setTextEmbedderForTesting(async () => { await new Promise(resolve => setTimeout(resolve, 20)); return [[0, 1]]; });
  expect(await embedQueryIfAvailable('deployment', { waitForModelMs: 1 })).toEqual([0, 1]);
});
