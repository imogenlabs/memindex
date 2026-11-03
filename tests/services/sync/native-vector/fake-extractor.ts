import type { Extractor } from '../../../../src/services/sync/native-vector/embedder.js';

const DIMENSIONS = 384;

function hash(word: string): number {
  let value = 2166136261;
  for (let i = 0; i < word.length; i++) value = Math.imul(value ^ word.charCodeAt(i), 16777619) >>> 0;
  return value;
}

export function embedWords(text: string): Float32Array {
  const vector = new Float32Array(DIMENSIONS);
  for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) vector[hash(word) % DIMENSIONS] += 1;
  const length = Math.hypot(...vector) || 1;
  return vector.map(value => value / length);
}

export interface FakeExtractor extends Extractor {
  batchSizes: number[];
  seenTexts: string[];
}

export function fakeExtractor(options: { failOn?: (text: string) => boolean } = {}): FakeExtractor {
  const batchSizes: number[] = [];
  const seenTexts: string[] = [];
  const extractor = (async (texts: string[]) => {
    batchSizes.push(texts.length);
    seenTexts.push(...texts);
    if (texts.some(text => options.failOn?.(text))) throw new Error('model failed');
    const data = new Float32Array(texts.length * DIMENSIONS);
    texts.forEach((text, row) => data.set(embedWords(text), row * DIMENSIONS));
    return { data, dims: [texts.length, DIMENSIONS] };
  }) as FakeExtractor;
  extractor.tokenizer = { model_max_length: 512 };
  extractor.batchSizes = batchSizes;
  extractor.seenTexts = seenTexts;
  return extractor;
}
