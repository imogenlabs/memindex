import { logger } from '../utils/logger.js';

export const DEFAULT_OPENROUTER_API_URL = 'https://openrouter.ai/api/v1/chat/completions';

const CHAT_COMPLETIONS_PATH = '/chat/completions';
const HTTP_URL_PROTOCOLS = new Set(['http:', 'https:']);
const TRAILING_SLASHES = /\/+$/;

export function isHttpUrl(value: string): boolean {
  try {
    return HTTP_URL_PROTOCOLS.has(new URL(value).protocol);
  } catch {
    return false;
  }
}

let lastWarnedBaseUrl: string | null = null;

function warnUnusableBaseUrl(value: string): void {
  if (lastWarnedBaseUrl === value) return;
  lastWarnedBaseUrl = value;
  logger.warn('SDK', 'MEMINDEX_OPENROUTER_BASE_URL is not an http(s) URL; requests to it will fail until it is fixed', { baseUrl: value });
}

export function resolveOpenRouterChatCompletionsUrl(baseUrl: string | undefined | null): string {
  const trimmed = (baseUrl ?? '').trim();
  if (!trimmed) {
    return DEFAULT_OPENROUTER_API_URL;
  }

  if (!isHttpUrl(trimmed)) {
    warnUnusableBaseUrl(trimmed);
    const normalized = trimmed.replace(TRAILING_SLASHES, '');
    return normalized.toLowerCase().endsWith(CHAT_COMPLETIONS_PATH)
      ? normalized
      : `${normalized}${CHAT_COMPLETIONS_PATH}`;
  }

  const url = new URL(trimmed);
  const path = url.pathname.replace(TRAILING_SLASHES, '');

  url.pathname = path.toLowerCase().endsWith(CHAT_COMPLETIONS_PATH)
    ? path
    : `${path}${CHAT_COMPLETIONS_PATH}`;

  return url.href;
}

export function isOpenRouterApiUrl(apiUrl: string): boolean {
  try {
    return new URL(apiUrl).hostname.toLowerCase() === 'openrouter.ai';
  } catch {
    return false;
  }
}
