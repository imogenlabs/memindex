import { extractPromptCacheUsage, type OpenAICompatUsagePayload } from './observer-usage.js';
import { getCredential } from '../../shared/EnvManager.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH, paths } from '../../shared/paths.js';
import { resolveOpenRouterChatCompletionsUrl } from '../../shared/openrouter-base-url.js';
import { describeNetworkFailure, isConnectionRefused, networkFailureSuffix } from '../../shared/network-failure.js';
import { resolveOpenAICompatPreset, type OpenAICompatPreset } from '../../shared/openai-compat-presets.js';
import { isLocalEndpointUrl } from '../../shared/local-endpoint-url.js';

export { isLocalEndpointUrl };
import { buildKeyPool, resolvePoolKeys, retryPolicyForPool, withKeyPool } from '../../shared/api-key-pool.js';
import { logger } from '../../utils/logger.js';
import type { ActiveSession, ConversationMessage } from '../worker-types.js';
import { DatabaseManager } from './DatabaseManager.js';
import { SessionManager } from './SessionManager.js';
import { randomUUID } from 'crypto';
import { ClassifiedProviderError, rateLimitUntilNextKey } from './provider-errors.js';
import type { PaidSendBudget } from './paid-send-budget.js';
import { isContextOverflowBody } from './OpenRouterProvider.js';
import { namesPeriodRateLimit } from '../../shared/period-rate-limit.js';
import { withRetry, parseRetryAfterMs } from './retry.js';
import { REASONING_OFF_FIELD, refusalOf, resendOnceIfCutOff } from './gateway-compat.js';
import { recordObserverFailure } from '../../shared/observer-health.js';
import { resolveObserverMaxOutputTokens } from './context-window.js';
import {
  resolveStreamIdleTimeoutMs,
  STREAMED_REQUEST_FIELDS,
  resolveStreamLiveness,
  sendChatCompletion,
  streamsChatCompletion,
  type ChatCompletionExchange,
  type StreamLiveness,
} from './streamed-chat-completion.js';
import {
  OpenAICompatibleProvider,
  assistantText,
  type ObserverRequestLabel,
  type OpenAIChatMessage,
  type ProviderQueryResult,
} from './OpenAICompatibleProvider.js';

const CHARS_PER_TOKEN_ESTIMATE = 4;

interface ChatCompletionResponse {
  model?: string;
  choices?: Array<{
    message?: { role?: string; content?: unknown; refusal?: unknown };
    finish_reason?: string;
  }>;
  usage?: OpenAICompatUsagePayload;
  error?: { message?: string; code?: string | number; type?: string };
}

export interface OpenAICompatConfig {
  apiKey: string;
  apiKeys: string[];
  model: string;
  apiUrl: string;
  preset: OpenAICompatPreset;
  requiresApiKey: boolean;
}

const RATE_LIMIT_ERROR_CODES = new Set([
  'rate_limited',
  'rate_limit',
  'rate_limit_error',
  'rate_limit_exceeded',
  'too_many_requests',
  'requests_rate_limit_exceeded',
  'tokens_rate_limit_exceeded',
]);

const BILLED_OUTPUT_FAILURE_MARKERS = ['unable to get json', 'expecting value'];

interface ErrorEnvelope {
  code?: unknown;
  type?: unknown;
  message?: unknown;
}

function parseErrorEnvelope(bodyText: string): ErrorEnvelope | null {
  if (!bodyText.trimStart().startsWith('{')) return null;
  try {
    const parsed = JSON.parse(bodyText) as { error?: unknown };
    return parsed?.error && typeof parsed.error === 'object' ? parsed.error as ErrorEnvelope : null;
  } catch {
    return null;
  }
}

function structuredErrorMarkers(envelope: ErrorEnvelope | null): string[] {
  if (!envelope) return [];
  return [envelope.code, envelope.type]
    .filter((marker): marker is string | number => typeof marker === 'string' || typeof marker === 'number')
    .map(marker => String(marker).toLowerCase());
}

const SERVER_FAILURE_ERROR_CODES: ReadonlyMap<string, number> = new Map([
  ['bad_gateway', 502],
  ['service_unavailable', 503],
  ['gateway_timeout', 504],
  ['server_error', 500],
  ['internal_server_error', 500],
]);

function textualEnvelopeStatus(envelope: ErrorEnvelope | null): number {
  const message = typeof envelope?.message === 'string' ? envelope.message : '';
  if (BILLED_OUTPUT_FAILURE_MARKERS.some(marker => message.toLowerCase().includes(marker))) return NaN;
  const statuses = [...message.matchAll(/\(HTTP (\d{3})\)/g)].map(match => Number(match[1]));
  const retryable = statuses.find(status => status === 429 || (status >= 500 && status < 600));
  if (retryable !== undefined) return retryable;
  if (statuses.length > 0) return NaN;
  for (const marker of structuredErrorMarkers(envelope)) {
    const status = SERVER_FAILURE_ERROR_CODES.get(marker);
    if (status !== undefined) return status;
  }
  return NaN;
}

function effectiveStatus(status: number | undefined, envelope: ErrorEnvelope | null): number | undefined {
  const code = envelope?.code;
  const numeric = typeof code === 'number' ? code : typeof code === 'string' && /^\d{3}$/.test(code) ? Number(code) : textualEnvelopeStatus(envelope);
  if (status !== undefined && status >= 200 && status < 300 && numeric >= 400 && numeric < 600) {
    return numeric;
  }
  return status;
}

export function classifyOpenAICompatError(input: {
  status?: number;
  bodyText?: string;
  headers?: Headers | { get(name: string): string | null };
  cause: unknown;
  endpointLabel?: string;
  requestUrl?: string;
}): ClassifiedProviderError {
  const body = input.bodyText ?? '';
  const lower = body.toLowerCase();
  const envelope = parseErrorEnvelope(body);
  const status = effectiveStatus(input.status, envelope);
  const retryAfterMs = input.headers ? parseRetryAfterMs(input.headers.get('retry-after')) : undefined;
  const label = input.endpointLabel ?? 'OpenAI-compatible endpoint';
  const excerpt = typeof envelope?.message === 'string' && envelope.message
    ? envelope.message.substring(0, 300)
    : body.substring(0, 300);
  const describe = (cls: string): string =>
    `${label} ${cls}${status !== undefined ? ` (status ${status})` : ''}${excerpt ? `: ${excerpt}` : ''}`;

  if (status === 401 || status === 403) {
    return new ClassifiedProviderError(describe('auth error'), {
      kind: 'auth_invalid',
      cause: input.cause,
      action: 'Check the API key for this endpoint (MEMINDEX_OPENAI_COMPAT_API_KEY).',
    });
  }

  if (status === 413 || (status === 400 && isContextOverflowBody(body))) {
    return new ClassifiedProviderError(describe('context overflow'), {
      kind: 'context_overflow',
      cause: input.cause,
    });
  }

  const rateLimitCoded = structuredErrorMarkers(envelope).some(marker => RATE_LIMIT_ERROR_CODES.has(marker));

  if (
    lower.includes('insufficient_quota')
    || lower.includes('insufficient quota')
    || lower.includes('quota exceeded')
    || lower.includes('exceeded your current quota')
    || lower.includes('insufficient credit')
    || lower.includes('insufficient balance')
    || lower.includes('out of credits')
    || lower.includes('credit limit')
    || (lower.includes('billing') && status !== 429 && !rateLimitCoded)
    || (status === 429 && namesPeriodRateLimit(lower))
    || status === 402
  ) {
    return new ClassifiedProviderError(describe('quota exhausted'), {
      kind: 'quota_exhausted',
      cause: input.cause,
    });
  }

  if (status === 429 || rateLimitCoded) {
    return new ClassifiedProviderError(describe('rate limit'), {
      kind: 'rate_limit',
      cause: input.cause,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    });
  }

  if (status === 404) {
    return new ClassifiedProviderError(describe('not found'), {
      kind: 'unrecoverable',
      cause: input.cause,
      action: 'Verify MEMINDEX_OPENAI_COMPAT_BASE_URL and _MODEL — a 404 here usually means the base URL is wrong or the endpoint does not serve that model.',
    });
  }

  if (status === 400 || status === 422) {
    return new ClassifiedProviderError(describe('bad request'), {
      kind: 'unrecoverable',
      cause: input.cause,
    });
  }

  if (status !== undefined && status >= 500 && status < 600) {
    return new ClassifiedProviderError(describe('upstream error'), {
      kind: 'transient',
      cause: input.cause,
    });
  }

  if (status === undefined) {
    const message = input.cause instanceof Error ? input.cause.message : String(input.cause);
    const network = describeNetworkFailure(input.cause, input.requestUrl);
    return new ClassifiedProviderError(`${label} network error: ${message}${networkFailureSuffix(network)}`, {
      kind: 'transient',
      cause: input.cause,
      ...(isConnectionRefused(network) ? { paidSendOutcome: 'refused_before_work' as const } : {}),
      ...(network.localNetworkHint ? { action: network.localNetworkHint } : {}),
    });
  }

  if (BILLED_OUTPUT_FAILURE_MARKERS.some(marker => lower.includes(marker))) {
    return new ClassifiedProviderError(describe('upstream output failure'), {
      kind: 'unrecoverable',
      paidSendOutcome: 'output_failure',
      cause: input.cause,
    });
  }

  return new ClassifiedProviderError(describe('API error'), {
    kind: 'unrecoverable',
    cause: input.cause,
  });
}

export function stripLeadingThinkBlock(content: string): string {
  return content.replace(/^\s*<think>[\s\S]*?<\/think>\s*/i, '');
}

export function resolveOpenAICompatConfig(
  settingsPath: string = USER_SETTINGS_PATH,
): OpenAICompatConfig {
  const settings = SettingsDefaultsManager.loadFromFile(settingsPath);
  const preset = resolveOpenAICompatPreset(settings.MEMINDEX_OPENAI_COMPAT_PRESET);

  const configuredBaseUrl = (settings.MEMINDEX_OPENAI_COMPAT_BASE_URL ?? '').trim();
  const baseUrl = configuredBaseUrl || preset.baseUrl;
  const apiUrl = baseUrl ? resolveOpenRouterChatCompletionsUrl(baseUrl) : '';

  const configuredModel = (settings.MEMINDEX_OPENAI_COMPAT_MODEL ?? '').trim();
  const model = configuredModel || preset.defaultModel;

  const primaryKey = (settings.MEMINDEX_OPENAI_COMPAT_API_KEY ?? '').trim()
    || getCredential('OPENAI_COMPAT_API_KEY')
    || '';
  const apiKeys = buildKeyPool(
    primaryKey,
    settings.MEMINDEX_OPENAI_COMPAT_API_KEYS || getCredential('OPENAI_COMPAT_API_KEYS') || '',
  );

  const requiresApiKey = configuredBaseUrl
    ? !isLocalEndpointUrl(configuredBaseUrl)
    : preset.requiresApiKey;

  return {
    apiKey: apiKeys[0] ?? '',
    apiKeys,
    requiresApiKey,
    model,
    apiUrl,
    preset,
  };
}

export class OpenAICompatProvider extends OpenAICompatibleProvider<OpenAICompatConfig> {
  protected readonly providerName = 'OpenAI-compatible';
  protected readonly syntheticIdPrefix = 'openai-compat';
  protected readonly forwardEmptyMessageResponse = true;

  constructor(dbManager: DatabaseManager, sessionManager: SessionManager) {
    super(dbManager, sessionManager);
  }

  protected getConfig(): OpenAICompatConfig {
    return resolveOpenAICompatConfig(paths.settings());
  }

  protected missingApiKeyError(): Error {
    const config = this.getConfig();
    if (!config.apiUrl) {
      return new ClassifiedProviderError(
        'No OpenAI-compatible endpoint configured. Set MEMINDEX_OPENAI_COMPAT_PRESET (e.g. nvidia-nim) or MEMINDEX_OPENAI_COMPAT_BASE_URL.',
        { kind: 'setup_required', cause: new Error('missing base URL') },
      );
    }
    if (!config.model) {
      return new ClassifiedProviderError(
        `No model configured for ${config.preset.label}. Set MEMINDEX_OPENAI_COMPAT_MODEL to a model id the endpoint serves.`,
        { kind: 'setup_required', cause: new Error('missing model') },
      );
    }
    return new ClassifiedProviderError(
      `API key not configured for ${config.preset.label}. Set MEMINDEX_OPENAI_COMPAT_API_KEY in settings, or OPENAI_COMPAT_API_KEY in ~/.memindex/.env.`,
      { kind: 'setup_required', cause: new Error('missing api key') },
    );
  }

  protected requiresApiKey(config: OpenAICompatConfig): boolean {
    return config.requiresApiKey;
  }

  protected prepareSessionExtras(session: ActiveSession, _config: OpenAICompatConfig): void {
    session.endpointClass = 'custom';
  }

  protected estimateTokens(text: string): number {
    return Math.ceil(text.length / CHARS_PER_TOKEN_ESTIMATE);
  }

  protected buildLastUsage(result: ProviderQueryResult): ActiveSession['lastUsage'] {
    if (typeof result.inputTokens !== 'number' || typeof result.outputTokens !== 'number') {
      return null;
    }
    return { input: result.inputTokens, output: result.outputTokens };
  }

  protected async query(
    history: ConversationMessage[],
    config: OpenAICompatConfig,
    signal?: AbortSignal,
    perAttemptTimeoutMs?: number,
    paidSendBudget?: PaidSendBudget,
    label?: ObserverRequestLabel,
  ): Promise<ProviderQueryResult> {
    if (!config.apiUrl || !config.model) {
      throw this.missingApiKeyError();
    }
    return withKeyPool(
      { poolId: 'openai-compatible', keys: resolvePoolKeys(config), label: config.preset.label, rateLimitUntilNextKey },
      ({ key, poolSize }) => this.queryChatCompletions(history, key, poolSize, config, signal, perAttemptTimeoutMs, paidSendBudget, label?.sessionId),
    );
  }

  protected streamIdleTimeoutMs: number = resolveStreamIdleTimeoutMs(
    SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).MEMINDEX_LLM_STREAM_IDLE_TIMEOUT_MS,
  );

  private requestChatCompletion(
    config: OpenAICompatConfig,
    apiKey: string,
    messages: OpenAIChatMessage[],
    maxOutputTokens: number,
    clientAttemptId: string,
    attemptSignal: AbortSignal,
    liveness: StreamLiveness | null,
    sessionId: string | undefined,
  ): Promise<ChatCompletionExchange> {
    const label = config.preset.label;
    const sessionHeader = config.preset.sessionHeader;
    return sendChatCompletion({
      url: config.apiUrl,
      headers: {
        'Content-Type': 'application/json',
        'x-client-request-id': clientAttemptId,
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        ...(sessionHeader && sessionId ? { [sessionHeader]: sessionId } : {}),
      },
      body: {
        model: config.model,
        messages,
        temperature: 0.3,
        ...(config.preset.plainBody ? {} : REASONING_OFF_FIELD),
        ...(liveness ? STREAMED_REQUEST_FIELDS : {}),
      },
      maxOutputTokens,
      signal: attemptSignal,
      liveness,
      label,
      classify: (input) => classifyOpenAICompatError({ ...input, endpointLabel: label, requestUrl: config.apiUrl }),
    });
  }

  private async queryChatCompletions(
    history: ConversationMessage[],
    apiKey: string,
    poolSize: number,
    config: OpenAICompatConfig,
    signal?: AbortSignal,
    perAttemptTimeoutMs?: number,
    paidSendBudget?: PaidSendBudget,
    sessionId?: string,
  ): Promise<ProviderQueryResult> {
    const messages = this.conversationToOpenAIMessages(history);
    const label = config.preset.label;
    const clientAttemptId = paidSendBudget?.clientAttemptId ?? randomUUID();
    const maxOutputTokens = resolveObserverMaxOutputTokens();

    logger.debug('SDK', `Querying ${label} multi-turn (${config.model})`, {
      turns: history.length,
      totalChars: history.reduce((sum, m) => sum + m.content.length, 0),
      maxOutputTokens,
    });

    const streamed = streamsChatCompletion(config.apiUrl);
    const liveness = streamed ? resolveStreamLiveness(perAttemptTimeoutMs, this.streamIdleTimeoutMs) : null;
    const send = (): Promise<ChatCompletionResponse> => withRetry<ChatCompletionResponse>(async (attemptSignal) => {
      const exchange = await this.requestChatCompletion(config, apiKey, messages, maxOutputTokens, clientAttemptId, attemptSignal, liveness, sessionId);
      const responseData = exchange.body as ChatCompletionResponse;

      if (responseData.error) {
        throw classifyOpenAICompatError({
          status: exchange.status,
          bodyText: JSON.stringify(responseData),
          headers: exchange.headers,
          cause: new Error(`${label} API error: ${responseData.error.code} - ${responseData.error.message}`),
          endpointLabel: label,
        });
      }

      return responseData;
    }, {
      label: `${label} ${config.model}`,
      abortSignal: signal,
      perAttemptTimeoutMs,
      paidSendBudget,
      clientAttemptId,
      ...(streamed ? { attemptDeadlineOwnedByCaller: true, retryBeforeOutput: true } : {}),
      ...(signal ? { maxRetries: 0 } : {}),
      ...retryPolicyForPool(poolSize),
    });

    const data = await resendOnceIfCutOff(await send(), send, label, signal);

    const choice = data.choices?.[0];
    const content = stripLeadingThinkBlock(assistantText(choice?.message?.content));
    const finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason : undefined;
    if (finishReason === 'length') {
      logger.warn('SDK', `${label} reply was cut off at the output-token limit`, {
        model: config.model,
        maxTokens: maxOutputTokens,
        outputTokens: data.usage?.completion_tokens,
        contentChars: content.length,
        clientAttemptId,
      });
    }
    const refusal = !content ? refusalOf(data) : undefined;
    if (refusal) {
      logger.warn('SDK', `${label} model refused to write a note for this batch`, { model: config.model, refusal });
      recordObserverFailure('openai-compatible', { message: `The model refused the request: ${refusal}`, kind: 'model_refusal', code: 'model_refusal' });
      return { content: '', ...(finishReason ? { finishReason } : {}) };
    }
    if (!content) {
      logger.error('SDK', `Empty response from ${label}`, { model: config.model, finishReason });
    }

    const inputTokens = data.usage?.prompt_tokens;
    const outputTokens = data.usage?.completion_tokens;
    const tokensUsed = data.usage?.total_tokens;
    const { cachedInputTokens, cacheWriteInputTokens, uncachedInputTokens } = extractPromptCacheUsage(data.usage);
    const servedModel = typeof data.model === 'string' && data.model ? data.model : undefined;

    if (tokensUsed) {
      logger.info('SDK', `${label} API usage`, {
        model: servedModel ?? config.model,
        inputTokens: inputTokens ?? 0,
        ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
        ...(cacheWriteInputTokens !== undefined ? { cacheWriteInputTokens } : {}),
        ...(uncachedInputTokens !== undefined ? { uncachedInputTokens } : {}),
        outputTokens: outputTokens ?? 0,
        totalTokens: tokensUsed,
        messagesInContext: history.length,
        clientAttemptId,
      });
    }

    return {
      content,
      ...(tokensUsed !== undefined ? { tokensUsed } : {}),
      ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
      ...(cacheWriteInputTokens !== undefined ? { cacheWriteInputTokens } : {}),
      ...(inputTokens !== undefined ? { inputTokens } : {}),
      ...(outputTokens !== undefined ? { outputTokens } : {}),
      ...(servedModel ? { servedModel } : {}),
      ...(finishReason ? { finishReason } : {}),
    };
  }
}

export function isOpenAICompatAvailable(settingsPath: string = paths.settings()): boolean {
  const config = resolveOpenAICompatConfig(settingsPath);
  if (!config.apiUrl || !config.model) return false;
  if (!config.requiresApiKey) return true;
  return config.apiKeys.length > 0;
}

export function isOpenAICompatSelected(settingsPath: string = paths.settings()): boolean {
  const settings = SettingsDefaultsManager.loadFromFile(settingsPath);
  return settings.MEMINDEX_PROVIDER === 'openai-compatible';
}
