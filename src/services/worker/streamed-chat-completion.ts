import { endpointRejectsTemperature, isTemperatureRejection, rememberEndpointRejectsTemperature } from './reasoning-budget.js';
import { iterateByteStream, readSseEvents } from '../../shared/sse-reader.js';
import { fetchStreamWithIdleTimeout } from '../../shared/worker-utils.js';
import { isMaxCompletionTokensCompatibilityError } from '../../shared/openrouter-token-compatibility.js';
import { ClassifiedProviderError, MAX_ERROR_BODY_BYTES } from './provider-errors.js';
import { MAX_LLM_TIMEOUT_MS } from './retry.js';
import { logger } from '../../utils/logger.js';
import {
  endpointRefusesReasoningFields,
  hasReasoningField,
  isReasoningFieldRefusal,
  isMandatoryReasoningRefusal,
  rememberEndpointRefusesReasoningFields,
  withoutReasoningFields,
} from './gateway-compat.js';

export const DEFAULT_LLM_STREAM_IDLE_TIMEOUT_MS = 90_000;

/**
 * Ceiling on a non-streamed success body. The reply is one chat completion; a
 * real one is far under this, and an endpoint that answers 200 with a huge body
 * must not be buffered whole. The error path already caps at
 * MAX_ERROR_BODY_BYTES, but that is a head-only classifier bound, too small for
 * a real completion, so the success path gets its own, larger cap.
 */
export const MAX_SUCCESS_BODY_BYTES = 32 * 1024 * 1024;

const MIN_LLM_STREAM_IDLE_TIMEOUT_MS = 1_000;

export function resolveStreamIdleTimeoutMs(raw: string | undefined): number {
  const parsed = Number(raw?.trim());
  if (!Number.isInteger(parsed) || parsed < MIN_LLM_STREAM_IDLE_TIMEOUT_MS || parsed > MAX_LLM_TIMEOUT_MS) {
    return DEFAULT_LLM_STREAM_IDLE_TIMEOUT_MS;
  }
  return parsed;
}

export const STREAM_INTERRUPTED_CODE = 'stream_interrupted';

export const STREAMED_REQUEST_FIELDS = { stream: true, stream_options: { include_usage: true } } as const;

const endpointsThatRefuseStreaming = new Set<string>();

const endpointsWarnedForMissingStreamUsage = new Set<string>();

const STREAMING_FIELD_REFUSAL_PATTERN = /\b(stream|stream_options|include_usage)\b/i;

export function isStreamingFieldRefusal(status: number, bodyText: string): boolean {
  return status === 400 && STREAMING_FIELD_REFUSAL_PATTERN.test(bodyText);
}

export function resetStreamingEndpointMemoryForTests(): void {
  endpointsThatRefuseStreaming.clear();
  endpointsWarnedForMissingStreamUsage.clear();
}

export function streamsChatCompletion(apiUrl: string): boolean {
  return !endpointsThatRefuseStreaming.has(apiUrl);
}

function withoutStreamingFields(body: Record<string, unknown>): Record<string, unknown> {
  const { stream: _ignoredStream, stream_options: _ignoredStreamOptions, ...plainBody } = body;
  return plainBody;
}

export interface StreamLiveness {
  idleTimeoutMs: number;
  absoluteCapMs: number;
}

export function resolveStreamLiveness(
  callerDeadlineMs: number | undefined,
  idleTimeoutMs: number = DEFAULT_LLM_STREAM_IDLE_TIMEOUT_MS,
): StreamLiveness {
  return { idleTimeoutMs, absoluteCapMs: callerDeadlineMs ?? MAX_LLM_TIMEOUT_MS };
}

export interface ChatCompletionClassifyInput {
  status?: number;
  bodyText?: string;
  headers?: Headers;
  cause: unknown;
}

export interface ChatCompletionRequest {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  maxOutputTokens: number;
  signal: AbortSignal;
  liveness: StreamLiveness | null;
  label: string;
  classify: (input: ChatCompletionClassifyInput) => ClassifiedProviderError;
}

export interface AssembledChatCompletion {
  id?: string;
  model?: string;
  choices: Array<{
    message: { role: 'assistant'; content: string; refusal?: string };
    finish_reason?: string;
  }>;
  usage?: Record<string, unknown>;
}

export interface ChatCompletionExchange {
  status: number;
  headers: Headers;
  body: Record<string, unknown>;
  streamed: boolean;
}

interface OpenedExchange {
  status: number;
  ok: boolean;
  headers: Headers;
  chunks: AsyncIterable<Uint8Array>;
}

interface StreamChunk {
  id?: unknown;
  model?: unknown;
  usage?: unknown;
  error?: { code?: unknown; message?: unknown } | null;
  choices?: Array<{
    index?: unknown;
    delta?: { content?: unknown; refusal?: unknown; reasoning?: unknown; reasoning_content?: unknown; reasoning_details?: unknown; tool_calls?: unknown } | null;
    finish_reason?: unknown;
  }>;
}

const STREAM_DONE_SENTINEL = '[DONE]';

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

function isEventStream(headers: Headers): boolean {
  return (headers.get('content-type') ?? '').toLowerCase().includes('text/event-stream');
}

function deltaText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((part): part is { type: 'text'; text: string } =>
      part !== null && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string')
    .map(part => part.text)
    .join('');
}

function isNonEmpty(value: unknown): boolean {
  if (typeof value === 'string') return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return value !== null && value !== undefined;
}

function outputFailure(message: string, cause: unknown, code?: string): ClassifiedProviderError {
  return new ClassifiedProviderError(message, {
    kind: 'unrecoverable',
    paidSendOutcome: 'output_failure',
    cause,
    ...(code ? { code } : {}),
  });
}

async function* responseChunks(response: Response): AsyncGenerator<Uint8Array> {
  if (!response.body) return;
  yield* iterateByteStream(response.body);
}

const NEVER_DELIVERED_CODES = new Set([
  'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH',
  'ConnectionRefused', 'FailedToOpenSocket',
]);

export function requestNeverDelivered(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && NEVER_DELIVERED_CODES.has(code)) return true;
    current = current.cause;
  }
  return false;
}

async function openExchange(
  request: ChatCompletionRequest,
  body: Record<string, unknown>,
  streamThisSend: boolean,
): Promise<OpenedExchange> {
  const init: RequestInit = {
    method: 'POST',
    headers: request.headers,
    body: JSON.stringify(body),
    signal: request.signal,
  };
  try {
    if (request.liveness) {
      const liveness = streamThisSend
        ? request.liveness
        : { idleTimeoutMs: request.liveness.absoluteCapMs, absoluteCapMs: request.liveness.absoluteCapMs };
      return await fetchStreamWithIdleTimeout(request.url, init, liveness);
    }
    const response = await globalThis.fetch(request.url, init);
    return { status: response.status, ok: response.ok, headers: response.headers, chunks: responseChunks(response) };
  } catch (networkError: unknown) {
    const classified = request.classify({ cause: asError(networkError) });
    if (requestNeverDelivered(networkError) && !request.signal.aborted) {
      classified.paidSendOutcome = 'refused_before_work';
    } else if (streamThisSend && !request.signal.aborted) {
      classified.failedBeforeOutput = true;
    }
    throw classified;
  }
}

/**
 * Read a non-streamed body, up to `maxBytes`. An error body is a classifier
 * head, so stopping at the cap is expected. A success body is not: the result
 * says `truncated` when the cap stopped it before the stream ended, and the
 * caller refuses that reply instead of parsing a partial JSON document.
 */
async function readBodyText(chunks: AsyncIterable<Uint8Array>, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  const decoder = new TextDecoder();
  let text = '';
  let bytesRead = 0;
  for await (const chunk of chunks) {
    const remainingBytes = maxBytes - bytesRead;
    const part = chunk.byteLength > remainingBytes ? chunk.subarray(0, remainingBytes) : chunk;
    bytesRead += part.byteLength;
    text += decoder.decode(part, { stream: true });
    // Leaving the loop cancels the rest of the body. Only the success path
    // treats `truncated` as a failure (see sendChatCompletion).
    if (bytesRead >= maxBytes) return { text: text + decoder.decode(), truncated: true };
  }
  return { text: text + decoder.decode(), truncated: false };
}

export async function sendChatCompletion(request: ChatCompletionRequest): Promise<ChatCompletionExchange> {
  let sentBody = endpointRefusesReasoningFields(request.url, request.body) ? withoutReasoningFields(request.body) : request.body;
  const model = typeof request.body.model === 'string' ? request.body.model : '';
  const omitTemperature = (): void => {
    const { temperature: _ignoredTemperature, ...remaining } = sentBody;
    sentBody = remaining;
  };
  if (endpointRejectsTemperature(request.url, model)) omitTemperature();
  const bodiesFor = (base: Record<string, unknown>): Array<Record<string, unknown>> => {
    const { max_tokens: _ignoredCap, ...bodyWithoutCap } = base;
    return [
      { ...bodyWithoutCap, max_tokens: request.maxOutputTokens },
      { ...bodyWithoutCap, max_completion_tokens: request.maxOutputTokens },
    ];
  };
  let bodies = bodiesFor(sentBody);
  let streamThisSend = request.liveness !== null && streamsChatCompletion(request.url);

  for (let bodyIndex = 0; bodyIndex < bodies.length; bodyIndex++) {
    const body = streamThisSend ? bodies[bodyIndex] : withoutStreamingFields(bodies[bodyIndex]);
    const opened = await openExchange(request, body, streamThisSend);
    if (opened.ok && isEventStream(opened.headers)) {
      return { status: opened.status, headers: opened.headers, body: { ...await assembleStream(opened, request) }, streamed: true };
    }

    let bodyText: string;
    let successBodyCapped = false;
    try {
      const read = await readBodyText(opened.chunks, opened.ok ? MAX_SUCCESS_BODY_BYTES : MAX_ERROR_BODY_BYTES);
      bodyText = read.text;
      successBodyCapped = opened.ok && read.truncated;
    } catch (readError: unknown) {
      if (request.signal.aborted) throw readError;
      if (!opened.ok) throw request.classify({ status: opened.status, bodyText: '', headers: opened.headers, cause: asError(readError) });
      throw outputFailure(`${request.label} response body could not be read: ${asError(readError).message}`, readError);
    }

    // readBodyText stops at the cap; a success body at or above it is not a real
    // completion, so refuse it as an output failure (the send was billed) rather
    // than let JSON.parse fail on the truncated tail.
    if (successBodyCapped) {
      throw outputFailure(
        `${request.label} response body is too large (over ${MAX_SUCCESS_BODY_BYTES} bytes)`,
        new Error(`body exceeded ${MAX_SUCCESS_BODY_BYTES} bytes`),
      );
    }

    if (streamThisSend && isStreamingFieldRefusal(opened.status, bodyText)) {
      rememberEndpointRefusesStreaming(request, opened.status, bodyText);
      streamThisSend = false;
      bodyIndex--;
      continue;
    }

    if ((opened.status === 400 || opened.status === 422) && 'temperature' in sentBody && isTemperatureRejection(bodyText)) {
      rememberEndpointRejectsTemperature(request.url, model);
      omitTemperature();
      bodies = bodiesFor(sentBody);
      bodyIndex--;
      continue;
    }

    if (!opened.ok && hasReasoningField(sentBody) && isReasoningFieldRefusal(opened.status, bodyText, sentBody)) {
      if (!isMandatoryReasoningRefusal(bodyText)) {
        rememberEndpointRefusesReasoningFields(request.label, request.url, request.body, opened.status, bodyText);
      }
      sentBody = withoutReasoningFields(sentBody);
      bodies = bodiesFor(sentBody);
      bodyIndex--;
      continue;
    }

    const isLastBody = bodyIndex === bodies.length - 1;
    if (!isLastBody && isMaxCompletionTokensCompatibilityError(opened.status, bodyText)) continue;

    if (!opened.ok) {
      throw request.classify({
        status: opened.status,
        bodyText,
        headers: opened.headers,
        cause: new Error(`${request.label} API error: ${opened.status} - ${bodyText}`),
      });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(bodyText);
    } catch (parseError: unknown) {
      throw outputFailure(`${request.label} response body could not be read: ${asError(parseError).message}`, parseError);
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw outputFailure(`${request.label} response body is not a JSON object`, new Error(bodyText.substring(0, 300)));
    }
    return { status: opened.status, headers: opened.headers, body: parsed as Record<string, unknown>, streamed: false };
  }
  throw new Error(`${request.label} request produced no reply`);
}

function rememberEndpointRefusesStreaming(request: ChatCompletionRequest, status: number, bodyText: string): void {
  if (endpointsThatRefuseStreaming.has(request.url)) return;
  endpointsThatRefuseStreaming.add(request.url);
  logger.info('SDK', `${request.label} endpoint refused streamed requests; sending it non-streamed for the rest of this process`, {
    url: request.url,
    status,
    body: bodyText.substring(0, 300),
  });
}

async function assembleStream(opened: OpenedExchange, request: ChatCompletionRequest): Promise<AssembledChatCompletion> {
  let content = '';
  let refusal = '';
  let outputStarted = false;
  let finishReason: string | undefined;
  let usage: Record<string, unknown> | undefined;
  let model: string | undefined;
  let id: string | undefined;
  let sawDone = false;

  try {
    for await (const event of readSseEvents(opened.chunks)) {
      if (event.data === STREAM_DONE_SENTINEL) { sawDone = true; break; }
      if (!event.data) continue;

      let chunk: StreamChunk;
      try {
        chunk = JSON.parse(event.data) as StreamChunk;
      } catch (parseError: unknown) {
        // Same rule as a stream that broke off: before any output the send is
        // ambiguous and may be resent once; after output started it was billed.
        const error = asError(parseError);
        if (outputStarted) {
          throw outputFailure(`${request.label} stream chunk could not be read: ${error.message}`, error, STREAM_INTERRUPTED_CODE);
        }
        throw new ClassifiedProviderError(`${request.label} stream chunk could not be read: ${error.message}`, {
          kind: 'transient',
          failedBeforeOutput: true,
          code: STREAM_INTERRUPTED_CODE,
          cause: error,
        });
      }
      if (chunk === null || typeof chunk !== 'object') continue;

      if (chunk.error) {
        const errorCode = chunk.error.code;
        const errorMessage = chunk.error.message;
        const classified = request.classify({
          status: opened.status,
          bodyText: JSON.stringify({ error: chunk.error }),
          headers: opened.headers,
          cause: new Error(`${request.label} stream error: ${String(errorCode)} - ${String(errorMessage)}`),
        });
        if (!outputStarted) throw classified;
        throw new ClassifiedProviderError(`${classified.message} (after the reply had started)`, {
          kind: 'unrecoverable',
          paidSendOutcome: 'output_failure',
          cause: classified,
          code: classified.code ?? STREAM_INTERRUPTED_CODE,
          ...(classified.requestId ? { requestId: classified.requestId } : {}),
        });
      }

      if (id === undefined && typeof chunk.id === 'string' && chunk.id) id = chunk.id;
      if (model === undefined && typeof chunk.model === 'string' && chunk.model) model = chunk.model;
      if (chunk.usage && typeof chunk.usage === 'object') usage = chunk.usage as Record<string, unknown>;

      const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
      for (const [position, choice] of choices.entries()) {
        if (!choice) continue;
        const delta = choice.delta ?? undefined;
        const text = deltaText(delta?.content);
        if (text || isNonEmpty(delta?.refusal) || isNonEmpty(delta?.reasoning)
          || isNonEmpty(delta?.reasoning_content) || isNonEmpty(delta?.reasoning_details) || isNonEmpty(delta?.tool_calls)) {
          outputStarted = true;
        }
        if (choice.index !== 0 && !(choice.index === undefined && position === 0)) continue;
        content += text;
        if (typeof delta?.refusal === 'string') refusal += delta.refusal;
        if (typeof choice.finish_reason === 'string' && choice.finish_reason) finishReason = choice.finish_reason;
      }
    }
  } catch (streamError: unknown) {
    if (streamError instanceof ClassifiedProviderError) throw streamError;
    if (request.signal.aborted) throw streamError;
    throw transportFailure(streamError, outputStarted, opened, request);
  }

  if (!sawDone && finishReason === undefined) {
    throw transportFailure(new Error('stream ended before the reply finished'), outputStarted, opened, request);
  }

  if (!usage && !endpointsWarnedForMissingStreamUsage.has(request.url)) {
    endpointsWarnedForMissingStreamUsage.add(request.url);
    logger.warn('SDK', `${request.label} streamed reply carried no usage chunk; token counts and cost for this endpoint are not recorded`, {
      url: request.url,
      ...(model ? { model } : {}),
    });
  }

  return {
    ...(id ? { id } : {}),
    ...(model ? { model } : {}),
    choices: [{
      message: { role: 'assistant', content, ...(refusal ? { refusal } : {}) },
      ...(finishReason ? { finish_reason: finishReason } : {}),
    }],
    ...(usage ? { usage } : {}),
  };
}

function transportFailure(
  cause: unknown,
  outputStarted: boolean,
  opened: OpenedExchange,
  request: ChatCompletionRequest,
): ClassifiedProviderError {
  const error = asError(cause);
  if (outputStarted) {
    return outputFailure(`${request.label} stream broke off after the reply had started: ${error.message}`, error, STREAM_INTERRUPTED_CODE);
  }
  const classified = request.classify({ cause: error, headers: opened.headers });
  classified.failedBeforeOutput = true;
  return classified;
}
