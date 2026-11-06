import type { TranscriptImportResult } from '../claude-code-import.js';

// A rough measure, not a quote. The text is about four characters to a token. Each tool use
// or summary also carries the writer's request wording (about 300 tokens, from the size of
// the prompt), each chat sends the writer's standing instructions once (about 3,100 tokens,
// the size of the default mode), and a note comes back at about 400 tokens.
const CHARS_PER_TOKEN = 4;
const REQUEST_TOKENS = 300;
const INSTRUCTION_TOKENS = 3_100;
const OBSERVATION_OUT_TOKENS = 400;
const SUMMARY_OUT_TOKENS = 450;

/** Dollars per million tokens, in then out, for the models we know the price of. */
const PRICES: Array<{ prefix: string; label: string; input: number; output: number }> = [
  { prefix: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', input: 1, output: 5 },
];

export interface WriterEstimate {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  /** null when we do not know this model's price. */
  usd: number | null;
  priceLabel: string | null;
  rates: string | null;
}

export function estimateWriterCost(
  result: Pick<TranscriptImportResult, 'toolUses' | 'summaries' | 'toolChars' | 'summaryChars' | 'sessionsWithWork'>,
  model: string,
): WriterEstimate {
  const inputTokens = Math.round(
    (result.toolChars + result.summaryChars) / CHARS_PER_TOKEN
    + (result.toolUses + result.summaries) * REQUEST_TOKENS
    + result.sessionsWithWork * INSTRUCTION_TOKENS,
  );
  const outputTokens = result.toolUses * OBSERVATION_OUT_TOKENS + result.summaries * SUMMARY_OUT_TOKENS;
  const price = PRICES.find(entry => model.startsWith(entry.prefix));
  return {
    calls: result.toolUses + result.summaries,
    inputTokens,
    outputTokens,
    usd: price ? (inputTokens * price.input + outputTokens * price.output) / 1_000_000 : null,
    priceLabel: price?.label ?? null,
    rates: price ? `$${price.input} in and $${price.output} out per million tokens` : null,
  };
}

const compact = (tokens: number): string => (tokens >= 1_000_000 ? `${(tokens / 1_000_000).toFixed(1)}M` : tokens >= 1_000 ? `${Math.round(tokens / 1_000)}k` : String(tokens));

export function describeEstimate(estimate: WriterEstimate, writer: string): string {
  if (estimate.calls === 0) return 'Nothing for the note writer to do, so nothing to spend.';
  const size = `about ${compact(estimate.inputTokens)} tokens read and ${compact(estimate.outputTokens)} written`;
  if (estimate.usd !== null) {
    const dollars = estimate.usd < 0.01 ? 'under $0.01' : `about $${estimate.usd.toFixed(2)}`;
    return `Estimated note-writing cost: ${dollars} (${size}) at ${estimate.priceLabel} rates, ${estimate.rates}. ${writer}`;
  }
  return `Estimated note-writing work: ${size}. ${writer} Price it with your provider's rates for that model.`;
}
