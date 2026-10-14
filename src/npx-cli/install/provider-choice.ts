/**
 * What the installer's provider screen offers. Every row is a free, self-hosted
 * way to run memory: your own Claude plan, or your own API key. Kept static so
 * the screen renders before the worker is running, and kept apart from
 * install.ts so a test can read the whole list without starting an install.
 */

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
