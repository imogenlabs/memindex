// Dollars per million input tokens. The values come from the OpenRouter price
// list the agent-cost-report skill ships (prices_sample.json, fetched
// 2026-09-25). Update both together.
const PRICE_BY_MODEL: Record<string, number> = {
  'fable-5-1': 10,
  'opus-5-5': 15,
  'sonnet-4-5': 3,
};

// Used when a note carries no model, or one we have no price for.
export const DEFAULT_MODEL_LABEL = 'Claude Sonnet';
export const DEFAULT_INPUT_PRICE_PER_MILLION = 3;

export interface ModelPrice {
  inputPerMillion: number;
  /** True when the price belongs to the model that did the work, false when it is the default. */
  known: boolean;
}

// Matches a model by its exact version, so 'claude-opus-5-5-20260101' and
// 'anthropic/claude-opus-5.5' find 'opus-5-5' while 'claude-opus-4-5' does not:
// prices differ between versions of one family.
export function priceForModel(model: string | null | undefined): ModelPrice {
  const name = (model ?? '').toLowerCase().replace(/\./g, '-');
  const match = /(fable|opus|sonnet|haiku)-(\d+)-(\d+)(?!\d)/.exec(name);
  const price = match ? PRICE_BY_MODEL[`${match[1]}-${match[2]}-${match[3]}`] : undefined;
  return price === undefined
    ? { inputPerMillion: DEFAULT_INPUT_PRICE_PER_MILLION, known: false }
    : { inputPerMillion: price, known: true };
}
