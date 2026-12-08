import { expect, test } from 'bun:test';
import { accumulateObserverUsage, extractPromptCacheUsage } from '../../src/services/worker/observer-usage.js';

test('cached input is counted separately without inflating discovery input', () => {
  const session = { cumulativeInputTokens: 0, cumulativeOutputTokens: 0, cumulativeCacheReadTokens: 0 };
  accumulateObserverUsage(session as any, { inputTokens: 100, outputTokens: 20, cachedInputTokens: 80 } as any);
  expect(session).toEqual({ cumulativeInputTokens: 100, cumulativeOutputTokens: 20, cumulativeCacheReadTokens: 80 });
});

test('normalizes vendor cache counters without counting mirrors twice', () => {
  expect(extractPromptCacheUsage({ prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 80 }, prompt_cache_hit_tokens: 80 }))
    .toEqual({ cachedInputTokens: 80, uncachedInputTokens: 20 });
  expect(extractPromptCacheUsage({ prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 0 }, prompt_cache_hit_tokens: 70 }))
    .toEqual({ cachedInputTokens: 70, uncachedInputTokens: 30 });
  expect(extractPromptCacheUsage({ opencode: { tokens: { cache_read: 30, cache_write_5m: 10, cache_write_1h: 20 } } }))
    .toEqual({ cachedInputTokens: 30, cacheWriteInputTokens: 30 });
  expect(extractPromptCacheUsage({ cache_read_input_tokens: 12, cache_creation_input_tokens: 4 }))
    .toEqual({ cachedInputTokens: 12, cacheWriteInputTokens: 4 });
  expect(extractPromptCacheUsage({ prompt_tokens: 5, prompt_cache_hit_tokens: NaN, cache_creation_input_tokens: -1 })).toEqual({});
  expect(extractPromptCacheUsage(undefined)).toEqual({});
});
