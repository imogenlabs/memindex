export const PROVIDER_PROMPT_MESSAGE = 'Select Provider:\n================';

export type PromptProvider = 'claude' | 'gemini' | 'openrouter';

export interface ProviderOption {
  value: PromptProvider;
  label: string;
}

export function buildProviderOptions(): ProviderOption[] {
  return [
    { value: 'claude', label: 'Use your Anthropic Max Plan (uses plan tokens for observations)' },
    { value: 'gemini', label: 'Google Gemini (your own API key)' },
    { value: 'openrouter', label: 'OpenRouter (your own API key)' },
  ];
}
