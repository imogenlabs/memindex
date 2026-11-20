import { assistantText } from '../../../shared/assistant-text.js';
import { resolveOpenRouterChatCompletionsUrl } from '../../../shared/openrouter-base-url.js';
import { openRouterAttributionHeaders, OPENROUTER_APP_URL, OPENROUTER_APP_TITLE } from '../../../shared/openrouter-attribution.js';
import { fetchWithOpenRouterTokenCompatibility } from '../../../shared/openrouter-token-compatibility.js';
import { withOpenRouterExtraBody } from '../../../shared/openrouter-extra-body.js';
import { logger } from '../../../utils/logger.js';
import {
  ServerClassifiedProviderError,
  classifyHttpProviderError,
} from './shared/error-classification.js';
import { buildServerGenerationPrompt } from './shared/prompt-builder.js';
import type {
  ServerGenerationContext,
  ServerGenerationProvider,
  ServerGenerationResult,
  ServerGenerationUsage,
} from './shared/types.js';
import { readCappedErrorBody } from '../../../shared/capped-error-body.js';

export interface OpenRouterObservationProviderOptions {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  maxOutputTokens?: number;
  siteUrl?: string;
  appName?: string;
  extraBody?: Record<string, unknown>;
  fetchImpl?: typeof fetch;
}

export const SERVER_OPENROUTER_DEFAULT_MODEL = 'openai/gpt-6-luna';

const SERVER_OPENROUTER_DEFAULT_MODEL_BODY: Record<string, unknown> = {
  reasoning: { effort: 'low' },
};

interface OpenRouterUsage {
  total_tokens?: number;
  prompt_tokens?: number;
  completion_tokens?: number;
  cost?: number;
  prompt_tokens_details?: { cached_tokens?: number };
  completion_tokens_details?: { reasoning_tokens?: number };
}

interface OpenRouterResponse {
  id?: string;
  choices?: Array<{ message?: { content?: unknown } }>;
  usage?: OpenRouterUsage;
  error?: { code?: string | number; message?: string };
}

export class OpenRouterObservationProvider implements ServerGenerationProvider {
  readonly providerLabel = 'openrouter' as const;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly apiUrl: string;
  private readonly maxOutputTokens: number;
  private readonly siteUrl: string;
  private readonly appName: string;
  private readonly extraBody: Record<string, unknown> | undefined;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenRouterObservationProviderOptions) {
    if (!options.apiKey) {
      throw new ServerClassifiedProviderError('OpenRouter API key not configured', {
        kind: 'auth_invalid',
        cause: new Error('apiKey is required'),
      });
    }
    this.apiKey = options.apiKey;
    this.model = options.model ?? SERVER_OPENROUTER_DEFAULT_MODEL;
    this.apiUrl = resolveOpenRouterChatCompletionsUrl(options.baseUrl);
    this.maxOutputTokens = options.maxOutputTokens ?? 4096;
    this.siteUrl = options.siteUrl ?? OPENROUTER_APP_URL;
    this.appName = options.appName ?? OPENROUTER_APP_TITLE;
    this.extraBody = this.model === SERVER_OPENROUTER_DEFAULT_MODEL
      ? { ...SERVER_OPENROUTER_DEFAULT_MODEL_BODY, ...options.extraBody }
      : options.extraBody;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async generate(
    context: ServerGenerationContext,
    signal?: AbortSignal,
  ): Promise<ServerGenerationResult> {
    const { prompt, skippedAll, noEvents } = buildServerGenerationPrompt(context, { observationStyle: 'grounded' });
    if (noEvents) {
      return {
        rawText: '<skip_summary reason="no_events_loaded" />',
        providerLabel: this.providerLabel,
        modelId: this.model,
      };
    }
    if (skippedAll) {
      return {
        rawText: '<skip_summary reason="all_events_private" />',
        providerLabel: this.providerLabel,
        modelId: this.model,
      };
    }

    let response: Response;
    try {
      response = await this.postChatCompletion(prompt, signal);
    } catch (networkError) {
      const err = networkError instanceof Error ? networkError : new Error(String(networkError));
      throw classifyHttpProviderError({
        cause: err,
        providerLabel: 'OpenRouter',
      });
    }

    if (!response.ok) {
      const bodyText = await safeReadBody(response);
      throw classifyHttpProviderError({
        status: response.status,
        bodyText,
        headers: response.headers,
        cause: new Error(`OpenRouter API error: ${response.status} - ${bodyText}`),
        providerLabel: 'OpenRouter',
      });
    }

    let data: OpenRouterResponse;
    try {
      data = (await response.json()) as OpenRouterResponse;
    } catch (parseError) {
      const err = parseError instanceof Error ? parseError : new Error(String(parseError));
      throw new ServerClassifiedProviderError('OpenRouter returned invalid JSON', {
        kind: 'parse_error',
        cause: err,
      });
    }

    if (data.error) {
      throw classifyHttpProviderError({
        status: response.status,
        bodyText: `${data.error.code ?? ''} ${data.error.message ?? ''}`,
        headers: response.headers,
        cause: new Error(`OpenRouter API error: ${data.error.code} - ${data.error.message}`),
        providerLabel: 'OpenRouter',
      });
    }

    const rawText = assistantText(data.choices?.[0]?.message?.content, '').trim();
    if (!rawText) {
      logger.warn('SDK', 'OpenRouter returned empty content', {
        provider: 'openrouter',
        model: this.model,
      });
    }

    const tokensUsed = tokenTotal(data.usage);
    const usage = readUsage(data);

    return {
      rawText,
      ...(tokensUsed !== undefined ? { tokensUsed } : {}),
      providerLabel: this.providerLabel,
      modelId: this.model,
      ...(usage ? { usage } : {}),
    };
  }

  private postChatCompletion(prompt: string, signal?: AbortSignal): Promise<Response> {
    return fetchWithOpenRouterTokenCompatibility(this.fetchImpl, this.apiUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        ...openRouterAttributionHeaders(this.siteUrl, this.appName),
        'Content-Type': 'application/json',
      },
      signal,
    }, withOpenRouterExtraBody({
      model: this.model,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.3,
      stream: false,
      // Without this OpenRouter reports tokens but not what the call cost.
      usage: { include: true },
    }, this.extraBody), this.maxOutputTokens);
  }
}

const count = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

function tokenTotal(usage: OpenRouterUsage | undefined): number | undefined {
  const total = count(usage?.total_tokens);
  if (total !== undefined) return total;
  const prompt = count(usage?.prompt_tokens);
  const completion = count(usage?.completion_tokens);
  return prompt === undefined && completion === undefined ? undefined : (prompt ?? 0) + (completion ?? 0);
}

function readUsage(data: OpenRouterResponse): ServerGenerationUsage | undefined {
  const u = data.usage;
  const usage: { -readonly [K in keyof ServerGenerationUsage]: ServerGenerationUsage[K] } = {};
  if (typeof data.id === 'string' && data.id) usage.generationId = data.id;
  const costUsd = count(u?.cost);
  if (costUsd !== undefined) usage.costUsd = costUsd;
  const promptTokens = count(u?.prompt_tokens);
  if (promptTokens !== undefined) usage.promptTokens = promptTokens;
  const completionTokens = count(u?.completion_tokens);
  if (completionTokens !== undefined) usage.completionTokens = completionTokens;
  const cachedTokens = count(u?.prompt_tokens_details?.cached_tokens);
  if (cachedTokens !== undefined) usage.cachedTokens = cachedTokens;
  const reasoningTokens = count(u?.completion_tokens_details?.reasoning_tokens);
  if (reasoningTokens !== undefined) usage.reasoningTokens = reasoningTokens;
  return Object.keys(usage).length > 0 ? usage : undefined;
}

async function safeReadBody(response: Response): Promise<string> {
  try {
    return await readCappedErrorBody(response);
  } catch (readError) {
    const err = readError instanceof Error ? readError : new Error(String(readError));
    logger.warn('SDK', 'Failed to read OpenRouter error response body', { provider: 'openrouter' }, err);
    return '';
  }
}
