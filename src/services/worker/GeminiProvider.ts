
import { DatabaseManager } from './DatabaseManager.js';
import { SessionManager } from './SessionManager.js';
import { logger } from '../../utils/logger.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { describeNetworkFailure, isConnectionRefused } from '../../shared/network-failure.js';
import { getCredential } from '../../shared/EnvManager.js';
import { USER_SETTINGS_PATH, paths } from '../../shared/paths.js';
import { estimateTokens } from '../../shared/timeline-formatting.js';
import type { ActiveSession, ConversationMessage } from '../worker-types.js';
import { randomUUID } from 'crypto';
import { ClassifiedProviderError, rateLimitUntilNextKey, readCappedErrorBody } from './provider-errors.js';
import type { PaidSendBudget } from './paid-send-budget.js';
import { buildKeyPool, resolvePoolKeys, retryPolicyForPool, withKeyPool } from '../../shared/api-key-pool.js';
import { withRetry, parseRetryAfterMs } from './retry.js';
import {
  GEMINI_REGION_REFUSAL_ACTION,
  GEMINI_REGION_REFUSAL_CODE,
  geminiRegionRefusalMessage,
  isGeminiRegionRefusal,
  parseGeminiErrorDetails,
} from '../../shared/gemini-error-details.js';
import { readGeminiAnswerText, type GeminiPart } from '../../shared/gemini-answer-text.js';
import { OpenAICompatibleProvider, type ProviderQueryResult } from './OpenAICompatibleProvider.js';
import { resolveContextWindowTokens, resolveObserverMaxOutputTokens } from './context-window.js';

const GEMINI_API_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

export function classifyGeminiError(input: {
  status?: number;
  bodyText?: string;
  headers?: Headers | { get(name: string): string | null };
  cause: unknown;
  requestId?: string;
}): ClassifiedProviderError {
  const status = input.status;
  const body = input.bodyText ?? '';
  const lower = body.toLowerCase();
  const headers = input.headers;
  const cause = status === undefined
    ? input.cause
    : new Error(`Gemini HTTP error (status ${status}${input.requestId ? `, request ${input.requestId}` : ''})`);

  if (status === 429) {
    const details = parseGeminiErrorDetails(body);
    const retryAfterMs = (headers ? parseRetryAfterMs(headers.get('retry-after')) : undefined)
      ?? details.retryDelayMs;
    if (details.periodQuotaExhausted) {
      return new ClassifiedProviderError(
        `Gemini quota exhausted (status ${status})`,
        { kind: 'quota_exhausted', cause, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) },
      );
    }
    return new ClassifiedProviderError(
      'Gemini rate limit (429)',
      { kind: 'rate_limit', cause, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) },
    );
  }

  if (lower.includes('quota exceeded') || lower.includes('resource_exhausted')) {
    return new ClassifiedProviderError(
      `Gemini quota exhausted${status !== undefined ? ` (status ${status})` : ''}`,
      { kind: 'quota_exhausted', cause },
    );
  }

  if (status !== undefined && isGeminiRegionRefusal(status, body)) {
    return new ClassifiedProviderError(
      geminiRegionRefusalMessage(status),
      { kind: 'auth_invalid', cause, code: GEMINI_REGION_REFUSAL_CODE, action: GEMINI_REGION_REFUSAL_ACTION },
    );
  }

  if (status === 401 || status === 403) {
    if (lower.includes('api key not valid') || lower.includes('api_key_invalid') || lower.includes('api key expired')) {
      return new ClassifiedProviderError(
        `Gemini auth invalid (status ${status})`,
        { kind: 'auth_invalid', cause },
      );
    }
    return new ClassifiedProviderError(
      `Gemini auth error (status ${status})`,
      { kind: 'auth_invalid', cause },
    );
  }

  if (status === 400) {
    const category = categorizeGeminiBadRequest(body);
    if (category === 'api_key') {
      return new ClassifiedProviderError(
        'Gemini auth invalid (status 400)',
        { kind: 'auth_invalid', cause },
      );
    }
    return new ClassifiedProviderError(
      `Gemini bad request: ${category}`,
      { kind: category === 'context_limit' ? 'context_overflow' : 'unrecoverable', cause },
    );
  }

  if (status !== undefined && status >= 500 && status < 600) {
    return new ClassifiedProviderError(
      `Gemini upstream error (status ${status})`,
      { kind: 'transient', cause },
    );
  }

  if (status === undefined) {
    const network = describeNetworkFailure(input.cause);
    return new ClassifiedProviderError(
      `Gemini network error: ${input.cause instanceof Error ? input.cause.message : String(input.cause)}`,
      {
        kind: 'transient',
        cause: input.cause,
        ...(isConnectionRefused(network) ? { paidSendOutcome: 'refused_before_work' as const } : {}),
      },
    );
  }

  return new ClassifiedProviderError(
    `Gemini API error (status ${status})`,
    { kind: 'unrecoverable', cause },
  );
}

export type GeminiModel =
  | 'gemini-flash-latest'
  | 'gemini-flash-lite-latest'
  | 'gemini-3.5-flash'
  | 'gemini-3.1-flash-lite'
  | 'gemini-3-flash-preview';

const GEMINI_RPM_LIMITS: Record<GeminiModel, number> = {
  'gemini-flash-latest': 10,
  'gemini-flash-lite-latest': 15,
  'gemini-3.5-flash': 10,
  'gemini-3.1-flash-lite': 15,
  'gemini-3-flash-preview': 5,
};

let lastRequestTime = 0;
let rateLimitQueue: Promise<void> = Promise.resolve();

const GEMINI_EMPTY_HISTORY_FALLBACK = 'Continue the memory observation request.';

export type GeminiBadRequestCategory =
  | 'role_sequence'
  | 'context_limit'
  | 'model_unsupported'
  | 'api_key'
  | 'unknown_bad_request';

export function categorizeGeminiBadRequest(bodyText: string): GeminiBadRequestCategory {
  const lower = bodyText.toLowerCase();

  if (
    lower.includes('api key not valid') ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key expired') ||
    lower.includes('invalid api key')
  ) {
    return 'api_key';
  }

  if (
    lower.includes('please ensure that multiturn requests alternate') ||
    lower.includes('alternate between user and model') ||
    lower.includes('first content should be with role') ||
    (lower.includes('contents') && lower.includes('role') && (lower.includes('user') || lower.includes('model')))
  ) {
    return 'role_sequence';
  }

  if (
    lower.includes('context limit') ||
    lower.includes('context length') ||
    lower.includes('too many tokens') ||
    lower.includes('input is too long') ||
    lower.includes('prompt is too long') ||
    lower.includes('request payload size exceeds') ||
    (lower.includes('token') && (lower.includes('exceed') || lower.includes('maximum') || lower.includes('limit')))
  ) {
    return 'context_limit';
  }

  if (
    lower.includes('model not found') ||
    lower.includes('model_unsupported') ||
    lower.includes('unsupported model') ||
    lower.includes('not supported for generatecontent') ||
    lower.includes('not supported by this model') ||
    (lower.includes('model') && lower.includes('not supported')) ||
    (lower.includes('models/') && lower.includes('not found'))
  ) {
    return 'model_unsupported';
  }

  return 'unknown_bad_request';
}

async function enforceRateLimitForModel(
  model: GeminiModel,
  rateLimitingEnabled: boolean,
  signal?: AbortSignal,
): Promise<void> {
  if (!rateLimitingEnabled) return;

  const rpm = GEMINI_RPM_LIMITS[model] || 5;
  const minimumDelayMs = Math.ceil(60000 / rpm) + 100;
  const admission = rateLimitQueue.then(async () => {
    signal?.throwIfAborted();
    const waitTime = Math.max(0, lastRequestTime + minimumDelayMs - Date.now());
    if (waitTime > 0) {
      logger.debug('SDK', `Rate limiting: waiting ${waitTime}ms before Gemini request`, { model, rpm });
      await new Promise<void>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const onAbort = () => {
          if (timer !== undefined) clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          reject(signal?.reason ?? new Error('Aborted'));
        };
        const onTimeout = () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        timer = setTimeout(onTimeout, waitTime);
        if (signal?.aborted) onAbort();
      });
    }
    signal?.throwIfAborted();
    lastRequestTime = Date.now();
  });
  rateLimitQueue = admission.catch(() => {});
  await admission;
}

interface GeminiResponse {
  modelVersion?: string;
  candidates?: Array<{
    content?: {
      parts?: GeminiPart[];
    };
    finishReason?: string;
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
    totalTokenCount?: number;
  };
}

interface GeminiContent {
  role: 'user' | 'model';
  parts: Array<{ text: string }>;
}

interface GeminiConfig {
  apiKey: string;
  apiKeys: string[];
  model: GeminiModel;
  rateLimitingEnabled: boolean;
}

export class GeminiProvider extends OpenAICompatibleProvider<GeminiConfig> {
  protected readonly providerName = 'Gemini';
  protected readonly syntheticIdPrefix = 'gemini';
  protected readonly forwardEmptyMessageResponse = false;

  constructor(dbManager: DatabaseManager, sessionManager: SessionManager) {
    super(dbManager, sessionManager);
  }

  protected getConfig(): GeminiConfig {
    return this.getGeminiConfig();
  }

  protected missingApiKeyError(): Error {
    return new Error('Gemini API key not configured. Set MEMINDEX_GEMINI_API_KEY in settings or GEMINI_API_KEY environment variable.');
  }

  protected resolveContextWindow(config: GeminiConfig): Promise<number> {
    return resolveContextWindowTokens('gemini', config.model);
  }

  protected estimateTokens(text: string): number {
    return estimateTokens(text);
  }

  protected buildLastUsage(result: ProviderQueryResult): ActiveSession['lastUsage'] {
    return typeof result.inputTokens === 'number' && typeof result.outputTokens === 'number'
      ? { input: result.inputTokens, output: result.outputTokens }
      : null;
  }

  private conversationToGeminiContents(history: ConversationMessage[]): GeminiContent[] {
    const contents: GeminiContent[] = [];
    let newestNonEmptyContent: string | null = null;

    for (const msg of history) {
      const trimmed = msg.content.trim();
      if (trimmed.length > 0) {
        newestNonEmptyContent = trimmed;
      }
    }

    for (const msg of history) {
      if (!msg.content.trim()) {
        continue;
      }

      const role = msg.role === 'assistant' ? 'model' : 'user';

      if (contents.length === 0 && role === 'model') {
        continue;
      }

      const previous = contents[contents.length - 1];
      if (previous?.role === role) {
        previous.parts[0].text = `${previous.parts[0].text}\n\n${msg.content}`;
      } else {
        contents.push({
          role,
          parts: [{ text: msg.content }]
        });
      }
    }

    if (contents.length === 0) {
      return [{
        role: 'user',
        parts: [{ text: newestNonEmptyContent ?? GEMINI_EMPTY_HISTORY_FALLBACK }]
      }];
    }

    return contents;
  }

  protected async query(
    history: ConversationMessage[],
    config: GeminiConfig,
    signal?: AbortSignal,
    perAttemptTimeoutMs?: number,
    paidSendBudget?: PaidSendBudget,
  ): Promise<ProviderQueryResult> {
    return withKeyPool(
      { poolId: 'gemini', keys: resolvePoolKeys(config), label: 'Gemini', rateLimitUntilNextKey },
      ({ key, poolSize }) => this.queryGeminiMultiTurn(
        history, key, poolSize, config.model, config.rateLimitingEnabled, signal, perAttemptTimeoutMs, paidSendBudget,
      ),
    );
  }

  private fetchGenerateContent(
    url: string,
    apiKey: string,
    contents: GeminiContent[],
    systemInstruction: string | null,
    maxOutputTokens: number,
    clientAttemptId: string,
    attemptSignal: AbortSignal
  ): Promise<Response> {
    return fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
        'x-client-request-id': clientAttemptId,
      },
      body: JSON.stringify({
        ...(systemInstruction ? { systemInstruction: { parts: [{ text: systemInstruction }] } } : {}),
        contents,
        generationConfig: {
          temperature: 0.3,
          maxOutputTokens,
        },
      }),
      signal: attemptSignal,
    });
  }

  private async queryGeminiMultiTurn(
    history: ConversationMessage[],
    apiKey: string,
    poolSize: number,
    model: GeminiModel,
    rateLimitingEnabled: boolean,
    signal?: AbortSignal,
    perAttemptTimeoutMs?: number,
    paidSendBudget?: PaidSendBudget,
  ): Promise<ProviderQueryResult> {
    const { system, turns } = this.anchorFraming(history);
    const contents = this.conversationToGeminiContents(turns);
    const totalChars = history.reduce((sum, m) => sum + m.content.length, 0);
    const maxOutputTokens = resolveObserverMaxOutputTokens();

    logger.debug('SDK', `Querying Gemini multi-turn (${model})`, {
      turns: history.length,
      totalChars,
      maxOutputTokens,
    });

    // The key travels in a header, never the URL: a query string reaches proxy
    // and server access logs, and Google accepts x-goog-api-key (every other
    // provider here already authenticates by header).
    const url = `${GEMINI_API_URL}/${model}:generateContent`;

    await enforceRateLimitForModel(model, rateLimitingEnabled, signal);

    const clientAttemptId = paidSendBudget?.clientAttemptId ?? randomUUID();
    let finalRequestId: string | undefined;

    const data = await withRetry<GeminiResponse>(async (attemptSignal) => {
      let response: Response;
      try {
        response = await this.fetchGenerateContent(url, apiKey, contents, system, maxOutputTokens, clientAttemptId, attemptSignal);
      } catch (networkError: unknown) {
        const err = networkError instanceof Error ? networkError : new Error(String(networkError));
        throw classifyGeminiError({
          cause: err,
        });
      }

      const requestId = response.headers.get('x-goog-request-id') ?? response.headers.get('x-request-id');
      finalRequestId = requestId ?? undefined;

      if (!response.ok) {
        const errorBody = await readCappedErrorBody(response);
        throw classifyGeminiError({
          status: response.status,
          bodyText: errorBody,
          headers: response.headers,
          cause: new Error(`Gemini API error (status ${response.status})`),
          ...(requestId ? { requestId } : {}),
        });
      }

      try {
        return await response.json() as GeminiResponse;
      } catch (bodyError: unknown) {
        throw new ClassifiedProviderError(
          `Gemini response body could not be read: ${bodyError instanceof Error ? bodyError.message : String(bodyError)}`,
          { kind: 'unrecoverable', paidSendOutcome: 'output_failure', cause: bodyError, ...(requestId ? { requestId } : {}) },
        );
      }
    }, {
      label: `Gemini ${model}`, abortSignal: signal, perAttemptTimeoutMs, paidSendBudget, clientAttemptId,
      ...(signal ? { maxRetries: 0 } : {}), ...retryPolicyForPool(poolSize),
    });

    const candidate = data.candidates?.[0];
    const finishReason = typeof candidate?.finishReason === 'string' ? candidate.finishReason : undefined;
    const text = readGeminiAnswerText(candidate?.content?.parts);
    if (finishReason === 'MAX_TOKENS') {
      logger.warn('SDK', 'Gemini reply was cut off at the output-token limit', {
        model,
        requestId: finalRequestId,
        clientAttemptId,
        maxTokens: maxOutputTokens,
        outputTokens: data.usageMetadata?.candidatesTokenCount,
        contentChars: text?.length ?? 0,
        messagesInContext: history.length,
      });
    }

    const tokensUsed = data.usageMetadata?.totalTokenCount;
    const inputTokens = data.usageMetadata?.promptTokenCount;
    const candidateTokens = data.usageMetadata?.candidatesTokenCount;
    const thoughtTokens = data.usageMetadata?.thoughtsTokenCount;
    const outputTokens = candidateTokens === undefined && thoughtTokens === undefined
      ? undefined : (candidateTokens ?? 0) + (thoughtTokens ?? 0);

    if (!text) {
      logger.error('SDK', 'Empty response from Gemini');
      return {
        content: '',
        tokensUsed,
        inputTokens,
        outputTokens,
        ...(finishReason ? { finishReason } : {}),
      };
    }

    logger.debug('SDK', 'Gemini API usage', {
      model,
      inputTokens: inputTokens ?? 0,
      outputTokens: outputTokens ?? 0,
      requestId: finalRequestId,
      clientAttemptId,
    });

    return {
      content: text,
      tokensUsed,
      inputTokens,
      outputTokens,
      ...(typeof data.modelVersion === 'string' && data.modelVersion ? { servedModel: data.modelVersion } : {}),
      ...(finishReason ? { finishReason } : {}),
    };
  }

  private getGeminiConfig(): GeminiConfig {
    const settingsPath = paths.settings();
    const settings = SettingsDefaultsManager.loadFromFile(settingsPath);

    const apiKeys = resolveGeminiKeys(settings);
    const apiKey = apiKeys[0] ?? '';

    const defaultModel: GeminiModel = 'gemini-flash-latest';
    const configuredModel = settings.MEMINDEX_GEMINI_MODEL || defaultModel;
    const validModels: GeminiModel[] = [
      'gemini-flash-latest',
      'gemini-flash-lite-latest',
      'gemini-3.5-flash',
      'gemini-3.1-flash-lite',
      'gemini-3-flash-preview',
    ];

    let model: GeminiModel;
    if (validModels.includes(configuredModel as GeminiModel)) {
      model = configuredModel as GeminiModel;
    } else {
      logger.warn('SDK', `Invalid Gemini model "${configuredModel}", falling back to ${defaultModel}`, {
        configured: configuredModel,
        validModels,
      });
      model = defaultModel;
    }

    const rateLimitingEnabled = settings.MEMINDEX_GEMINI_RATE_LIMITING_ENABLED !== 'false';

    return { apiKey, apiKeys, model, rateLimitingEnabled };
  }
}

function resolveGeminiKeys(settings: ReturnType<typeof SettingsDefaultsManager.loadFromFile>): string[] {
  const primaryKey = settings.MEMINDEX_GEMINI_API_KEY || getCredential('GEMINI_API_KEY') || '';
  return buildKeyPool(
    primaryKey,
    settings.MEMINDEX_GEMINI_API_KEYS || getCredential('GEMINI_API_KEYS') || '',
  );
}

export function isGeminiAvailable(): boolean {
  const settings = SettingsDefaultsManager.loadFromFile(paths.settings());
  return resolveGeminiKeys(settings).length > 0;
}

export function isGeminiSelected(): boolean {
  const settingsPath = paths.settings();
  const settings = SettingsDefaultsManager.loadFromFile(settingsPath);
  return settings.MEMINDEX_PROVIDER === 'gemini';
}
