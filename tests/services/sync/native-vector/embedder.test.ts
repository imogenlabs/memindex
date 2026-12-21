import { afterEach, describe, expect, it } from 'bun:test';
import { embedTexts, getMeaningSearchStatus, setExtractorForTesting } from '../../../../src/services/sync/native-vector/embedder.js';
import { EmbedderGoneError } from '../../../../src/services/sync/native-vector/embedder-client.js';
import { embedWords, fakeExtractor } from './fake-extractor.js';

afterEach(() => setExtractorForTesting(undefined));

describe('meaning-search embedder', () => {
  it('never hands the model more than eight notes at once', async () => {
    const extractor = fakeExtractor();
    setExtractorForTesting(extractor);
    const vectors = await embedTexts(Array.from({ length: 100 }, (_, i) => `note number ${i}`));
    expect(vectors).toHaveLength(100);
    expect(Math.max(...extractor.batchSizes)).toBe(8);
    expect(extractor.batchSizes.filter(size => size > 0)).toHaveLength(13);
  });

  it('keeps only the start of a very long note', async () => {
    const extractor = fakeExtractor();
    setExtractorForTesting(extractor);
    await embedTexts(['x'.repeat(50_000)]);
    expect(extractor.seenTexts[0]).toHaveLength(1_200);
  });

  it('returns unit-length vectors', async () => {
    setExtractorForTesting(fakeExtractor());
    const [vector] = (await embedTexts(['some words here']))!;
    expect(Math.hypot(...vector!)).toBeCloseTo(1, 5);
    expect(Array.from(vector!)).toEqual(Array.from(embedWords('some words here')));
    expect(getMeaningSearchStatus()).toMatchObject({ state: 'loaded', modelLoaded: true });
  });

  it('skips a note the model cannot read without losing the rest of its batch', async () => {
    setExtractorForTesting(fakeExtractor({ failOn: text => text.includes('poison') }));
    const vectors = (await embedTexts(['good one', 'poison pill', 'good two']))!;
    expect(vectors.map(vector => vector === null)).toEqual([false, true, false]);
  });

  it('lets only one batch of writes into the model at a time, but answers a search question at once', async () => {
    const inner = fakeExtractor();
    let inModel = 0;
    let mostAtOnce = 0;
    const slow = Object.assign(async (texts: string[], options: Record<string, unknown>) => {
      inModel++;
      mostAtOnce = Math.max(mostAtOnce, inModel);
      await new Promise(resolve => setTimeout(resolve, 20));
      inModel--;
      return inner(texts, options);
    }, { tokenizer: inner.tokenizer });
    setExtractorForTesting(slow);
    await Promise.all([embedTexts(['one']), embedTexts(['two']), embedTexts(['three'])]);
    expect(mostAtOnce).toBe(1);

    const writes = Promise.all([embedTexts(['a']), embedTexts(['b'])]);
    await embedTexts(['question'], { urgent: true });
    expect(mostAtOnce).toBe(2);
    await writes;
  });

  it('does not blame the notes when the model process stops', async () => {
    setExtractorForTesting(Object.assign(async () => { throw new EmbedderGoneError(); }, {}));
    expect(await embedTexts(['good one', 'good two'])).toBeNull();
  });

  it('answers null when the model cannot load', async () => {
    setExtractorForTesting(null);
    expect(await embedTexts(['anything'])).toBeNull();
    expect(getMeaningSearchStatus()).toMatchObject({ state: 'unavailable', modelLoaded: false });
  });
});
