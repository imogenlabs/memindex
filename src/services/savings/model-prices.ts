// Dollars per million input tokens. The values come from the OpenRouter price
// list the agent-cost-report skill ships (prices_sample.json, fetched
// 2026-09-25). Update both together.
const PRICE_BY_FAMILY: Array<{ family: string; inputPerMillion: number }> = [
  { family: 'fable', inputPerMillion: 10 },
  { family: 'opus', inputPerMillion: 15 },
  { family: 'sonnet', inputPerMillion: 3 },
];

// Used when a note carries no model, or one we have no price for.
export const DEFAULT_MODEL_LABEL = 'Claude Sonnet';
export const DEFAULT_INPUT_PRICE_PER_MILLION = 3;

export interface ModelPrice {
  inputPerMillion: number;
  /** True when the price belongs to the model that did the work, false when it is the default. */
  known: boolean;
}

export function priceForModel(model: string | null | undefined): ModelPrice {
  const name = (model ?? '').toLowerCase();
  const match = PRICE_BY_FAMILY.find(entry => name.includes(entry.family));
  return match
    ? { inputPerMillion: match.inputPerMillion, known: true }
    : { inputPerMillion: DEFAULT_INPUT_PRICE_PER_MILLION, known: false };
}
