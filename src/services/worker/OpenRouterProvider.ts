
import { OBSERVER_REASONING_BUDGET_TOKENS_BY_EFFORT } from './reasoning-budget.js';
import { getCredential } from '../../shared/EnvManager.js';
import { isOpenRouterApiUrl, resolveOpenRouterChatCompletionsUrl } from '../../shared/openrouter-base-url.js';
import { openRouterAttributionHeaders, OPENROUTER_APP_TITLE } from '../../shared/openrouter-attribution.js';
import { describeNetworkFailure, isConnectionRefused, networkFailureSuffix } from '../../shared/network-failure.js';
import { parseOpenRouterExtraBody, withOpenRouterExtraBody } from '../../shared/openrouter-extra-body.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { logger } from '../../utils/logger.js';
import type { ActiveSession, ConversationMessage } from '../worker-types.js';
import { DatabaseManager } from './DatabaseManager.js';
import { SessionManager } from './SessionManager.js';
import { randomUUID } from 'crypto';
import { ClassifiedProviderError, rateLimitUntilNextKey } from './provider-errors.js';
import type { PaidSendBudget } from './paid-send-budget.js';
import { withRetry, parseRetryAfterMs } from './retry.js';
import { REASONING_FIELDS, REASONING_OFF_FIELD, refusalOf, resendOnceIfCutOff, withoutReasoningFields } from './gateway-compat.js';
import { recordObserverFailure } from '../../shared/observer-health.js';
import {
  resolveStreamIdleTimeoutMs,
  STREAMED_REQUEST_FIELDS,
  resolveStreamLiveness,
  sendChatCompletion,
  streamsChatCompletion,
  type ChatCompletionExchange,
  type StreamLiveness,
} from './streamed-chat-completion.js';
import { buildKeyPool, resolvePoolKeys, retryPolicyForPool, withKeyPool } from '../../shared/api-key-pool.js';
import {
  OpenAICompatibleProvider,
  assistantText,
  type ObserverRequestLabel,
  type OpenAIChatMessage as OpenAIMessage,
  type ProviderQueryResult,
} from './OpenAICompatibleProvider.js';
import {
  resolveContextWindowTokens,
  resolveObserverMaxOutputTokens,
  DEFAULT_OBSERVER_MAX_OUTPUT_TOKENS,
} from './context-window.js';
import { isContextOverflowObserverOutput } from '../../sdk/output-classifier.js';
import { namesPeriodRateLimit } from '../../shared/period-rate-limit.js';

interface UpstreamErrorEnvelope {
  code?: unknown;
  message?: unknown;
  metadata?: unknown;
}

function isModerationRefusal(envelope: UpstreamErrorEnvelope | null, lowerBody: string): boolean {
  const metadata = envelope?.metadata;
  if (
    metadata !== null && typeof metadata === 'object'
    && ('flagged_input' in metadata || Array.isArray((metadata as { reasons?: unknown }).reasons))
  ) {
    return true;
  }
  return lowerBody.includes('requires moderation') || lowerBody.includes('input was flagged');
}

function parseUpstreamErrorEnvelope(bodyText: string): UpstreamErrorEnvelope | null {
  if (!bodyText) return null;
  try {
    const parsed: unknown = JSON.parse(bodyText);
    if (parsed && typeof parsed === 'object' && 'error' in parsed) {
      const error = (parsed as { error?: unknown }).error;
      if (error && typeof error === 'object') {
        return error as UpstreamErrorEnvelope;
      }
    }
  } catch {
  }
  return null;
}

/**
 * litellm's words when it could not parse the downstream model's response.
 * The model ran and was billed; only its output was lost.
 */
const UPSTREAM_OUTPUT_FAILURE_MARKERS = ['unable to get json', 'expecting value'];

/**
 * The status to classify by. Once OpenRouter has accepted a request the HTTP
 * status is already 200, so a later failure (a rate limit, an overloaded
 * upstream) arrives as an error envelope in the body whose numeric `error.code`
 * is the real status. A litellm output failure keeps its 200 whatever its code
 * (OpenRouter reports an invalid upstream response as a 502): promoting it to
 * a 5xx would resend it and pay twice.
 */
function effectiveStatus(status: number | undefined, envelope: UpstreamErrorEnvelope | null, lowerBody: string): number | undefined {
  const code = envelope?.code;
  if (UPSTREAM_OUTPUT_FAILURE_MARKERS.some(marker => lowerBody.includes(marker))) return status;
  if (status !== undefined && status >= 200 && status < 300 && typeof code === 'number' && code >= 400 && code < 600) {
    return code;
  }
  return status;
}

const MODEL_UNAVAILABLE_MARKERS = [
  'model has been deprecated',
  'not a valid model id',
  'no endpoints found for',
];

const MODEL_UNAVAILABLE_ACTION =
  'Set MEMINDEX_OPENROUTER_MODEL in ~/.memindex/settings.json to a model your endpoint still serves (on OpenRouter, one from the model list).';

const OPENROUTER_MODEL_LIST_URL = 'https://openrouter.ai/models';

const CONTEXT_OVERFLOW_MARKERS = [
  'context_length_exceeded',
  'exceed_context_size_error',
  'exceeds the available context size',
];

export function isContextOverflowBody(body: string): boolean {
  const lower = body.toLowerCase();
  return CONTEXT_OVERFLOW_MARKERS.some(marker => lower.includes(marker)) || isContextOverflowObserverOutput(body);
}


export function classifyOpenRouterError(input: {
  status?: number;
  bodyText?: string;
  headers?: Headers | { get(name: string): string | null };
  cause: unknown;
  requestId?: string;
  requestUrl?: string;
}): ClassifiedProviderError {
  const body = input.bodyText ?? '';
  const lower = body.toLowerCase();
  const headers = input.headers;
  const retryAfterMs = parseRetryAfterMs(headers?.get('retry-after') ?? null);
  const envelope = parseUpstreamErrorEnvelope(body);
  const status = effectiveStatus(input.status, envelope, lower);

  const upstreamMessage = envelope && typeof envelope.message === 'string' && envelope.message
    ? envelope.message
    : body.substring(0, 300);
  const detail = { ...(input.requestId ? { requestId: input.requestId } : {}) };
  const describe = (cls: string): string =>
    `OpenRouter ${cls}${status !== undefined ? ` (status ${status})` : ''}${upstreamMessage ? `: ${upstreamMessage}` : ''}`;

  if (status === 413 || (status === 400 && isContextOverflowBody(body))) {
    return new ClassifiedProviderError(
      describe('context overflow'),
      { kind: 'context_overflow', cause: input.cause, ...detail },
    );
  }

  if (
    lower.includes('quota exceeded') ||
    lower.includes('insufficient credits') ||
    lower.includes('insufficient_quota') ||
    lower.includes('key limit exceeded') ||
    (lower.includes('limit exceeded') && status !== 429) ||
    (status === 429 && namesPeriodRateLimit(lower)) ||
    lower.includes('negative credit') ||
    status === 402
  ) {
    return new ClassifiedProviderError(
      describe('quota exhausted'),
      { kind: 'quota_exhausted', cause: input.cause, ...detail },
    );
  }

  if (status === 429) {
    return new ClassifiedProviderError(
      describe('rate limit'),
      { kind: 'rate_limit', cause: input.cause, ...detail, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) },
    );
  }

  if (status === 403 && isModerationRefusal(envelope, lower)) {
    return new ClassifiedProviderError(
      describe('moderation refusal'),
      { kind: 'unrecoverable', cause: input.cause, ...detail },
    );
  }

  if (status === 401 || status === 403) {
    return new ClassifiedProviderError(
      describe('auth error'),
      { kind: 'auth_invalid', cause: input.cause, ...detail },
    );
  }

  if (
    (status === 400 || status === 404 || (status === 200 && envelope !== null))
    && MODEL_UNAVAILABLE_MARKERS.some(marker => lower.includes(marker))
  ) {
    return new ClassifiedProviderError(
      describe('model unavailable'),
      {
        kind: 'unrecoverable',
        cause: input.cause,
        code: 'model_unavailable',
        action: MODEL_UNAVAILABLE_ACTION,
        url: OPENROUTER_MODEL_LIST_URL,
        ...detail,
      },
    );
  }

  if (status === 400 || status === 404) {
    return new ClassifiedProviderError(
      describe('bad request'),
      { kind: 'unrecoverable', cause: input.cause, ...detail },
    );
  }

  if (status !== undefined && status >= 500 && status < 600) {
    return new ClassifiedProviderError(
      describe('upstream error'),
      { kind: 'transient', cause: input.cause, ...detail },
    );
  }

  if (status === undefined) {
    const network = describeNetworkFailure(input.cause, input.requestUrl);
    return new ClassifiedProviderError(
      `OpenRouter network error: ${input.cause instanceof Error ? input.cause.message : String(input.cause)}${networkFailureSuffix(network)}`,
      {
        kind: 'transient',
        cause: input.cause,
        ...detail,
        ...(isConnectionRefused(network) ? { paidSendOutcome: 'refused_before_work' as const } : {}),
        ...(network.localNetworkHint ? { action: network.localNetworkHint } : {}),
      },
    );
  }

  if (UPSTREAM_OUTPUT_FAILURE_MARKERS.some(marker => lower.includes(marker))) {
    return new ClassifiedProviderError(
      describe('upstream output failure'),
      { kind: 'unrecoverable', paidSendOutcome: 'output_failure', cause: input.cause, ...detail },
    );
  }

  return new ClassifiedProviderError(
    describe('API error'),
    { kind: 'unrecoverable', cause: input.cause, ...detail },
  );
}

const CHARS_PER_TOKEN_ESTIMATE = 4;

function openRouterRequestId(headers: Headers | undefined): string | undefined {
  return headers?.get('x-request-id') ?? headers?.get('x-openrouter-request-id') ?? undefined;
}

interface OpenRouterResponse {
  model?: string;
  choices?: Array<{
    message?: {
      role?: string;
      content?: string | Array<{ type: string; text?: string }> | null;
      reasoning_content?: string;
      reasoning?: string | null;
      tool_calls?: unknown[];
    };
    finish_reason?: string;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    cost?: number;
    cost_details?: {
      upstream_inference_cost?: number;
    };
  };
  error?: {
    message?: string;
    code?: string;
  };
}

export interface OpenRouterConfig {
  apiKey: string;
  apiKeys: string[];
  model: string;
  fallbackModels: string[];
  apiUrl: string;
  siteUrl?: string;
  appName?: string;
  extraBody?: Record<string, unknown>;
  reasoningEffort?: OpenRouterReasoningEffort;
}

export const OPENROUTER_REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high'] as const;
export type OpenRouterReasoningEffort = typeof OPENROUTER_REASONING_EFFORTS[number];

export function parseOpenRouterReasoningEffort(raw: unknown): OpenRouterReasoningEffort | undefined {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return (OPENROUTER_REASONING_EFFORTS as readonly string[]).includes(value)
    ? value as OpenRouterReasoningEffort
    : undefined;
}

function reasoningControl(effort: OpenRouterReasoningEffort): Record<string, unknown> {
  return effort === 'none' ? { enabled: false } : { max_tokens: OBSERVER_REASONING_BUDGET_TOKENS_BY_EFFORT[effort] };
}

function hasProcessEnvOverride(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(process.env, key);
}

export function normalizeOpenRouterModel(rawModel: unknown): { model: string; fallbackModels: string[] } {
  const parts = (Array.isArray(rawModel) ? rawModel : [rawModel])
    .filter((entry): entry is string => typeof entry === 'string')
    .flatMap(entry => entry.split(/[\s,]+/))
    .map(entry => entry.trim())
    .filter(entry => entry.length > 0);

  const unique = [...new Set(parts)];
  if (unique.length === 0) {
    return {
      model: SettingsDefaultsManager.getAllDefaults().MEMINDEX_OPENROUTER_MODEL,
      fallbackModels: [],
    };
  }
  return { model: unique[0], fallbackModels: unique.slice(1) };
}

declare const __DEFAULT_PACKAGE_VERSION__: string;
const MEMINDEX_VERSION = typeof __DEFAULT_PACKAGE_VERSION__ !== 'undefined' ? __DEFAULT_PACKAGE_VERSION__ : '0.0.0-dev';

function openRouterRequestLabels(label: ObserverRequestLabel): Record<string, unknown> {
  return {
    session_id: label.sessionId,
    trace: {
      ...(label.generationId ? { trace_id: label.generationId } : {}),
      trace_name: 'memindex observer',
      generation_name: label.kind,
      memindex_version: MEMINDEX_VERSION,
    },
  };
}

export function openRouterReasoningBudgetTokens(input: {
  apiUrl: string;
  plainText?: boolean;
  reasoningEffort?: OpenRouterReasoningEffort;
  label?: ObserverRequestLabel;
  forceReasoningOff?: boolean;
}): number {
  if (!isOpenRouterApiUrl(input.apiUrl) || input.plainText || input.forceReasoningOff
    || input.label?.kind === 'field_compression' || !input.reasoningEffort || input.reasoningEffort === 'none') return 0;
  return OBSERVER_REASONING_BUDGET_TOKENS_BY_EFFORT[input.reasoningEffort];
}

export function buildOpenRouterRequestBody(input: {
  model: string;
  fallbackModels: string[];
  messages: OpenAIMessage[];
  apiUrl: string;
  maxOutputTokens?: number;
  extraBody?: Record<string, unknown>;
  reasoningEffort?: OpenRouterReasoningEffort;
  forceReasoningOff?: boolean;
  plainText?: boolean;
  label?: ObserverRequestLabel;
}): Record<string, unknown> {
  const isOpenRouter = isOpenRouterApiUrl(input.apiUrl);
  const useFallbacks = isOpenRouter && input.fallbackModels.length > 0;
  const answerOnly = isOpenRouter && (input.plainText || input.label?.kind === 'field_compression');
  const forceOff = input.forceReasoningOff === true || answerOnly;
  const effort = forceOff ? undefined : input.reasoningEffort;
  const typedReasoning = isOpenRouter && effort !== undefined;
  const extraDecidesReasoning = REASONING_FIELDS.some(field => input.extraBody && field in input.extraBody);
  const reasoningOff = (forceOff || (effort === undefined && !extraDecidesReasoning))
    ? (isOpenRouter ? { reasoning: reasoningControl('none') } : REASONING_OFF_FIELD)
    : {};
  const extraBody = forceOff ? withoutReasoningFields(input.extraBody) : input.extraBody;
  return withOpenRouterExtraBody({
    ...(useFallbacks
      ? { models: [input.model, ...input.fallbackModels] }
      : { model: input.model }),
    messages: input.messages,
    temperature: 0.3,
    max_tokens: (input.maxOutputTokens ?? DEFAULT_OBSERVER_MAX_OUTPUT_TOKENS) + openRouterReasoningBudgetTokens(input),
    ...(streamsChatCompletion(input.apiUrl) ? STREAMED_REQUEST_FIELDS : {}),
    ...(typedReasoning && effort
      ? { reasoning: reasoningControl(effort) }
      : {}),
    ...reasoningOff,
    ...(answerOnly ? { response_format: { type: 'text' } } : {}),
    ...(isOpenRouter ? { usage: { include: true } } : {}),
    ...(input.label && isOpenRouter ? openRouterRequestLabels(input.label) : {}),
  }, typedReasoning ? withoutReasoning(extraBody) : extraBody);
}

function withoutReasoning(extraBody: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!extraBody || !('reasoning' in extraBody)) return extraBody;
  return Object.fromEntries(Object.entries(extraBody).filter(([key]) => key !== 'reasoning'));
}

let lastWarnedExtraBody: string | null = null;

function resolveExtraBody(raw: unknown): Record<string, unknown> | undefined {
  const { extraBody, warning } = parseOpenRouterExtraBody(raw);
  const rawText = typeof raw === 'string' ? raw : JSON.stringify(raw ?? '');
  if (warning && lastWarnedExtraBody !== rawText) {
    lastWarnedExtraBody = rawText;
    logger.warn('SDK', warning);
  }
  return extraBody;
}

export function resolveOpenRouterConfig(
  settingsPath: string = USER_SETTINGS_PATH,
): OpenRouterConfig {
  const settings = SettingsDefaultsManager.loadFromFile(settingsPath);
  const configuredBaseUrl = typeof settings.MEMINDEX_OPENROUTER_BASE_URL === 'string'
    ? settings.MEMINDEX_OPENROUTER_BASE_URL.trim()
    : '';
  const baseUrl = configuredBaseUrl || process.env.OPENROUTER_BASE_URL?.trim() || '';
  const siteUrl = settings.MEMINDEX_OPENROUTER_SITE_URL || '';
  const appName = settings.MEMINDEX_OPENROUTER_APP_NAME || OPENROUTER_APP_TITLE;

  const savedKey = typeof settings.MEMINDEX_OPENROUTER_API_KEY === 'string'
    ? settings.MEMINDEX_OPENROUTER_API_KEY.trim()
    : '';
  const primaryKey = savedKey || getCredential('OPENROUTER_API_KEY') || '';
  const { model, fallbackModels } = normalizeOpenRouterModel(
    settings.MEMINDEX_OPENROUTER_MODEL,
  );
  const apiUrl = resolveOpenRouterChatCompletionsUrl(baseUrl);

  const configuredKeys = buildKeyPool(
    primaryKey,
    hasProcessEnvOverride('MEMINDEX_OPENROUTER_API_KEYS')
      ? process.env.MEMINDEX_OPENROUTER_API_KEYS?.trim() ?? ''
      : settings.MEMINDEX_OPENROUTER_API_KEYS || getCredential('OPENROUTER_API_KEYS') || '',
  );
  const apiKeys = configuredKeys;

  let extraBody = resolveExtraBody(settings.MEMINDEX_OPENROUTER_EXTRA_BODY);
  const rawTemperature: unknown = settings.MEMINDEX_OPENROUTER_TEMPERATURE;
  const temperature = typeof rawTemperature === 'number' ? rawTemperature
    : typeof rawTemperature === 'string' && rawTemperature.trim() !== '' ? Number(rawTemperature)
      : NaN;
  if (Number.isFinite(temperature) && temperature >= 0 && temperature <= 2) {
    extraBody = { ...extraBody, temperature };
  }
  const reasoningEffort = resolveReasoningEffort(settings.MEMINDEX_OPENROUTER_REASONING_EFFORT);
  if (reasoningEffort && extraBody && 'reasoning' in extraBody && !warnedReasoningOverlap) {
    warnedReasoningOverlap = true;
    logger.warn('SDK', 'MEMINDEX_OPENROUTER_REASONING_EFFORT is set, so the reasoning field in MEMINDEX_OPENROUTER_EXTRA_BODY is ignored');
  }

  return {
    apiKey: apiKeys[0] ?? '',
    apiKeys,
    model,
    fallbackModels,
    apiUrl,
    siteUrl,
    appName,
    ...(extraBody ? { extraBody } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
  };
}

let lastWarnedReasoningEffort: string | null = null;

let warnedReasoningOverlap = false;

function resolveReasoningEffort(raw: unknown): OpenRouterReasoningEffort | undefined {
  const effort = parseOpenRouterReasoningEffort(raw);
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!effort && text && lastWarnedReasoningEffort !== text) {
    lastWarnedReasoningEffort = text;
    logger.warn('SDK', `Ignoring MEMINDEX_OPENROUTER_REASONING_EFFORT "${text}": use one of ${OPENROUTER_REASONING_EFFORTS.join(', ')}, or leave it empty`);
  }
  return effort;
}

export class OpenRouterProvider extends OpenAICompatibleProvider<OpenRouterConfig> {
  protected readonly providerName = 'OpenRouter';
  protected readonly syntheticIdPrefix = 'openrouter';
  protected readonly forwardEmptyMessageResponse = true;

  constructor(dbManager: DatabaseManager, sessionManager: SessionManager) {
    super(dbManager, sessionManager);
  }

  protected getConfig(): OpenRouterConfig {
    return resolveOpenRouterConfig();
  }

  protected missingApiKeyError(): Error {
    return new Error('OpenRouter API key not configured. Set MEMINDEX_OPENROUTER_API_KEY in settings or OPENROUTER_API_KEY environment variable.');
  }

  protected prepareSessionExtras(session: ActiveSession, config: OpenRouterConfig): void {
    session.endpointClass = isOpenRouterApiUrl(config.apiUrl) ? 'openrouter' : 'custom';
  }

  protected resolveContextWindow(config: OpenRouterConfig): Promise<number> {
    return resolveContextWindowTokens('openrouter', config.model, config.apiUrl);
  }

  protected estimateTokens(text: string): number {
    return Math.ceil(text.length / CHARS_PER_TOKEN_ESTIMATE);
  }

  protected buildLastUsage(result: ProviderQueryResult): ActiveSession['lastUsage'] {
    if (typeof result.inputTokens !== 'number' || typeof result.outputTokens !== 'number') {
      return null;
    }
    return {
      input: result.inputTokens,
      output: result.outputTokens,
      ...(typeof result.costUsd === 'number' ? { costUsd: result.costUsd } : {}),
    };
  }

  protected async query(
    history: ConversationMessage[],
    config: OpenRouterConfig,
    signal?: AbortSignal,
    perAttemptTimeoutMs?: number,
    paidSendBudget?: PaidSendBudget,
    label?: ObserverRequestLabel,
  ): Promise<ProviderQueryResult> {
    return withKeyPool(
      { poolId: 'openrouter', keys: resolvePoolKeys(config), label: 'OpenRouter', rateLimitUntilNextKey },
      ({ key, poolSize }) => this.queryOpenRouterMultiTurn(
        history, key, poolSize, config.model, config.fallbackModels, config.apiUrl, config.siteUrl, config.appName,
        signal, perAttemptTimeoutMs, config.extraBody, config.reasoningEffort, paidSendBudget, label,
      ),
    );
  }

  protected streamIdleTimeoutMs: number = resolveStreamIdleTimeoutMs(
    SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).MEMINDEX_LLM_STREAM_IDLE_TIMEOUT_MS,
  );

  private requestChatCompletion(
    apiUrl: string,
    apiKey: string,
    model: string,
    fallbackModels: string[],
    messages: OpenAIMessage[],
    siteUrl: string | undefined,
    appName: string | undefined,
    clientAttemptId: string,
    attemptSignal: AbortSignal,
    maxOutputTokens: number,
    liveness: StreamLiveness | null,
    extraBody?: Record<string, unknown>,
    reasoningEffort?: OpenRouterReasoningEffort,
    label?: ObserverRequestLabel,
    forceReasoningOff?: boolean,
  ): Promise<ChatCompletionExchange> {
    return sendChatCompletion({
      url: apiUrl,
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        ...openRouterAttributionHeaders(siteUrl, appName),
        'Content-Type': 'application/json',
        'x-client-request-id': clientAttemptId,
      },
      body: buildOpenRouterRequestBody({ model, fallbackModels, messages, apiUrl, maxOutputTokens, extraBody, reasoningEffort, label, forceReasoningOff }),
      maxOutputTokens: maxOutputTokens + openRouterReasoningBudgetTokens({ apiUrl, reasoningEffort, label, forceReasoningOff }),
      signal: attemptSignal,
      liveness,
      label: 'OpenRouter',
      classify: (input) => {
        const requestId = openRouterRequestId(input.headers);
        return classifyOpenRouterError({ ...input, requestUrl: apiUrl, ...(requestId ? { requestId } : {}) });
      },
    });
  }

  private async queryOpenRouterMultiTurn(
    history: ConversationMessage[],
    apiKey: string,
    poolSize: number,
    model: string,
    fallbackModels: string[],
    apiUrl: string,
    siteUrl?: string,
    appName?: string,
    signal?: AbortSignal,
    perAttemptTimeoutMs?: number,
    extraBody?: Record<string, unknown>,
    reasoningEffort?: OpenRouterReasoningEffort,
    paidSendBudget?: PaidSendBudget,
    label?: ObserverRequestLabel,
  ): Promise<ProviderQueryResult> {
    const messages = this.conversationToOpenAIMessages(history);
    const totalChars = history.reduce((sum, m) => sum + m.content.length, 0);
    const estimatedTokens = this.estimateTokens(messages.map(m => m.content).join(''));
    const maxOutputTokens = resolveObserverMaxOutputTokens();

    logger.debug('SDK', `Querying OpenRouter multi-turn (${model})`, {
      turns: history.length,
      totalChars,
      estimatedTokens,
      maxOutputTokens,
    });

    const clientAttemptId = paidSendBudget?.clientAttemptId ?? randomUUID();
    let finalRequestId: string | undefined;

    const streamed = streamsChatCompletion(apiUrl);
    const liveness = streamed ? resolveStreamLiveness(perAttemptTimeoutMs, this.streamIdleTimeoutMs) : null;
    let forceReasoningOff = false;
    const send = (): Promise<OpenRouterResponse> => withRetry<OpenRouterResponse>(async (attemptSignal) => {
      const exchange = await this.requestChatCompletion(
        apiUrl, apiKey, model, fallbackModels, messages, siteUrl, appName, clientAttemptId, attemptSignal,
        maxOutputTokens, liveness, extraBody, reasoningEffort, label, forceReasoningOff,
      );
      const requestId = openRouterRequestId(exchange.headers);
      finalRequestId = requestId;
      const responseData = exchange.body as OpenRouterResponse;

      if (responseData.error) {
        throw classifyOpenRouterError({
          status: exchange.status,
          bodyText: JSON.stringify(responseData),
          headers: exchange.headers,
          cause: new Error(`OpenRouter API error: ${responseData.error.code} - ${responseData.error.message}`),
          ...(requestId ? { requestId } : {}),
        });
      }

      return responseData;
    }, {
      label: `OpenRouter ${model}`, abortSignal: signal, perAttemptTimeoutMs, paidSendBudget, clientAttemptId,
      ...(streamed ? { attemptDeadlineOwnedByCaller: true, retryBeforeOutput: true } : {}),
      ...(signal ? { maxRetries: 0 } : {}), ...retryPolicyForPool(poolSize),
    });

    const first = await send();
    const data = await resendOnceIfCutOff(first, () => {
      forceReasoningOff = true;
      return send();
    }, 'OpenRouter', signal);

    const choice = data.choices?.[0];
    const message = choice?.message;
    const content = assistantText(message?.content);
    const finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason : undefined;
    if (finishReason === 'length') {
      const reasoningMaxTokens = openRouterReasoningBudgetTokens({ apiUrl, reasoningEffort, label, forceReasoningOff });
      logger.warn('SDK', 'OpenRouter reply was cut off at the output-token limit', {
        model: data.model ?? model,
        requestId: finalRequestId,
        clientAttemptId,
        maxTokens: maxOutputTokens + reasoningMaxTokens,
        answerMaxTokens: maxOutputTokens,
        reasoningMaxTokens,
        outputTokens: data.usage?.completion_tokens,
        contentChars: content.length,
        messagesInContext: history.length,
      });
    }
    const refusal = !content ? refusalOf(data) : undefined;
    if (refusal) {
      logger.warn('SDK', 'OpenRouter model refused to write a note for this batch', { model: data.model ?? model, requestId: finalRequestId, refusal });
      recordObserverFailure('openrouter', { message: `The model refused the request: ${refusal}`, kind: 'model_refusal', code: 'model_refusal' });
      return { content: '', ...(finishReason ? { finishReason } : {}) };
    }
    if (!message || (typeof message.content !== 'string' && !content)) {
      logger.error('SDK', 'Empty response from OpenRouter');
      return { content: '', ...(finishReason ? { finishReason } : {}) };
    }

    if (content.length === 0) {
      logger.debug('SDK', 'OpenRouter returned an empty message', {
        finishReason: choice.finish_reason,
        hasReasoningContent: Boolean(message.reasoning_content),
      });
    }
    const tokensUsed = data.usage?.total_tokens;
    const realInputTokens = data.usage?.prompt_tokens;
    const realOutputTokens = data.usage?.completion_tokens;
    const orCost = typeof data.usage?.cost === 'number' ? data.usage.cost : undefined;
    const upstreamCost = typeof data.usage?.cost_details?.upstream_inference_cost === 'number'
      ? data.usage.cost_details.upstream_inference_cost
      : undefined;
    const costUsd = orCost !== undefined || upstreamCost !== undefined
      ? (orCost ?? 0) + (upstreamCost ?? 0)
      : undefined;
    const servedModel = typeof data.model === 'string' && data.model ? data.model : undefined;

    if (tokensUsed) {
      logger.info('SDK', 'OpenRouter API usage', {
        model: servedModel ?? model,
        inputTokens: realInputTokens || 0,
        outputTokens: realOutputTokens || 0,
        totalTokens: tokensUsed,
        ...(costUsd !== undefined ? { costUSD: costUsd.toFixed(6) } : {}),
        messagesInContext: history.length,
        requestId: finalRequestId,
        clientAttemptId,
      });
    }

    return {
      content, tokensUsed, inputTokens: realInputTokens, outputTokens: realOutputTokens, costUsd, servedModel,
      ...(finishReason ? { finishReason } : {}),
    };
  }

}

export function isOpenRouterAvailable(settingsPath: string = USER_SETTINGS_PATH): boolean {
  return Boolean(resolveOpenRouterConfig(settingsPath).apiKey);
}

export function isOpenRouterSelected(): boolean {
  const settingsPath = USER_SETTINGS_PATH;
  const settings = SettingsDefaultsManager.loadFromFile(settingsPath);
  return settings.MEMINDEX_PROVIDER === 'openrouter';
}
