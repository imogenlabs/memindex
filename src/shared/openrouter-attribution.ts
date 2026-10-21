export const OPENROUTER_APP_URL = 'https://memindex.ai';

export const OPENROUTER_APP_TITLE = 'MemIndex';

export const OPENROUTER_APP_CATEGORIES = 'cli-agent,creative-writing';

export function openRouterAttributionHeaders(
  siteUrl?: string,
  appName?: string
): Record<string, string> {
  return {
    'HTTP-Referer': siteUrl || OPENROUTER_APP_URL,
    'X-OpenRouter-Title': appName || OPENROUTER_APP_TITLE,
    'X-OpenRouter-Categories': OPENROUTER_APP_CATEGORIES,
  };
}
