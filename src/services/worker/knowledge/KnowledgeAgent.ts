
import { CorpusStore } from './CorpusStore.js';
import { CorpusRenderer } from './CorpusRenderer.js';
import type { CorpusFile, QueryResult } from './types.js';
import { logger } from '../../../utils/logger.js';
import { SettingsDefaultsManager } from '../../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../../shared/paths.js';
import { buildIsolatedEnvWithFreshOAuth } from '../../../shared/EnvManager.js';
import { findClaudeExecutable, isClaudeExecutableUnspawnable } from '../../../shared/find-claude-executable.js';
import { sanitizeEnv } from '../../../supervisor/env-sanitizer.js';
import { resolveTierAlias } from '../model-aliases.js';
import { AppError } from '../../server/ErrorHandler.js';
import { isAuthFailureObserverOutput, isOrgDisabledSubscriptionObserverOutput } from '../../../sdk/output-classifier.js';
import { randomUUID } from 'node:crypto';
import { providerNameFor, type ProviderName } from '../../../shared/note-writer-switches.js';
import type { OpenAICompatibleProvider } from '../OpenAICompatibleProvider.js';
import type { ConversationMessage } from '../../worker-types.js';
import { selectCorpusObservations } from './CorpusSelection.js';

// @ts-ignore - Agent SDK types may not be available
import { query } from '@anthropic-ai/claude-agent-sdk';
import { buildHardenedSdkOptions } from '../../../sdk/hardened-options.js';

const SDK_SESSION_RESUME_FAILURE_PATTERN = /No conversation found with session ID/;
const MAX_API_HISTORY_MESSAGES = 20;

export function isSessionResumeError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return SDK_SESSION_RESUME_FAILURE_PATTERN.test(message);
}

function errorFromUnsuccessfulResult(
  action: 'prime' | 'query',
  resultMessage: { subtype?: string; result?: unknown; errors?: unknown }
): Error {
  const details = resultMessage.subtype === 'success'
    ? (typeof resultMessage.result === 'string' ? resultMessage.result.trim() : '')
    : (Array.isArray(resultMessage.errors)
      ? resultMessage.errors.map((entry) => String(entry).trim()).filter(Boolean).join('; ')
      : '');
  if (isAuthFailureObserverOutput(details)) {
    // A signed-out CLI or a refused key is the user's setup state, not a worker
    // fault: a 4xx keeps it out of the error sink and tells the caller what to fix.
    const remedy = isOrgDisabledSubscriptionObserverOutput(details) ? '' : ' Run /login in Claude Code, then retry.';
    return new AppError(`Knowledge ${action} failed: Claude Code is not authenticated (${details}).${remedy}`, 401, 'CLAUDE_NOT_AUTHENTICATED');
  }
  return new Error(`Knowledge ${action} failed (${resultMessage.subtype})${details ? `: ${details}` : ''}`);
}

/**
 * `findClaudeExecutable`, with its setup failures (no CLI, every CLI too old,
 * a bad CLAUDE_CODE_PATH, the desktop app) as a 424 `AppError`. The user must
 * fix their machine, so the route logs a warning and does not send the error
 * to error tracking. An unspawnable CLI stays a server fault: only a worker
 * restart fixes it.
 */
async function findClaudeExecutableForKnowledge(): Promise<string> {
  try {
    return await findClaudeExecutable('WORKER');
  } catch (error) {
    if (isClaudeExecutableUnspawnable(error) || !(error instanceof Error)) throw error;
    throw new AppError(error.message, 424, 'CLAUDE_CLI_SETUP_REQUIRED');
  }
}

export interface KnowledgeAgentCallOptions {
  abortController?: AbortController;
}

type TextProvider = Pick<OpenAICompatibleProvider<{ apiKey: string; model: string }>, 'queryText'>;
type ApiProviderName = Exclude<ProviderName, 'claude'>;

export class KnowledgeAgent {
  private renderer: CorpusRenderer;

  constructor(
    private corpusStore: CorpusStore,
    private providers: Partial<Record<ApiProviderName, TextProvider>> = {},
  ) {
    this.renderer = new CorpusRenderer();
  }

  async prime(corpus: CorpusFile, callOptions: KnowledgeAgentCallOptions = {}): Promise<string> {
    const renderedCorpus = this.renderer.renderCorpus(corpus);

    const primePrompt = [
      corpus.system_prompt,
      '',
      'Here is your complete knowledge base:',
      '',
      renderedCorpus,
      '',
      'Acknowledge what you\'ve received. Summarize the key themes and topics you can answer questions about.'
    ].join('\n');

    const provider = this.selectedProvider();
    if (provider !== 'claude') {
      await this.apiAnswer(provider, [{ role: 'user', content: primePrompt }], callOptions);
      const sessionId = `api:${provider}:${randomUUID()}`;
      this.corpusStore.write({ ...corpus, session_id: sessionId, api_history: [] });
      corpus.session_id = sessionId;
      corpus.api_history = [];
      return sessionId;
    }

    const claudePath = await findClaudeExecutableForKnowledge();
    const isolatedEnv = sanitizeEnv(await buildIsolatedEnvWithFreshOAuth());

    const queryResult = query({
      prompt: primePrompt,
      options: buildHardenedSdkOptions({
        source: 'KnowledgeAgent',
        project: corpus.name,
        model: this.getModelId(),
        env: isolatedEnv,
        pathToClaudeCodeExecutable: claudePath,
        abortController: callOptions.abortController,
      }),
    });

    let sessionId: string | undefined;
    let successfulResult = false;
    try {
      for await (const msg of queryResult) {
        if (msg.session_id) sessionId = msg.session_id;
        if (msg.type === 'result') {
          successfulResult = msg.is_error !== true && msg.subtype === 'success';
          if (!successfulResult) throw errorFromUnsuccessfulResult('prime', msg);
          logger.info('WORKER', `Knowledge agent primed for corpus "${corpus.name}"`);
        }
      }
    } catch (error) {
      if (callOptions.abortController?.signal.aborted) throw error;
      if (sessionId && successfulResult) {
        if (error instanceof Error) {
          logger.debug('WORKER', `SDK process exited after priming corpus "${corpus.name}" — session captured, continuing`, {}, error);
        } else {
          logger.debug('WORKER', `SDK process exited after priming corpus "${corpus.name}" — session captured, continuing (non-Error thrown)`, { thrownValue: String(error) });
        }
      } else {
        throw error;
      }
    }

    callOptions.abortController?.signal.throwIfAborted();

    if (!successfulResult) {
      throw new Error(`Knowledge prime ended without a successful result for corpus "${corpus.name}"`);
    }
    if (!sessionId) {
      throw new Error(`Failed to capture session_id while priming corpus "${corpus.name}"`);
    }

    corpus.session_id = sessionId;
    corpus.api_history = undefined;
    this.corpusStore.write(corpus);

    return sessionId;
  }

  async query(corpus: CorpusFile, question: string, callOptions: KnowledgeAgentCallOptions = {}): Promise<QueryResult> {
    if (!corpus.session_id) {
      throw new AppError(`Corpus "${corpus.name}" has no session — call prime first`, 409, 'CORPUS_NOT_PRIMED');
    }

    const provider = this.selectedProvider();
    if (provider !== 'claude') {
      const continuing = corpus.session_id.startsWith(`api:${provider}:`);
      const history = continuing ? (corpus.api_history ?? []).slice(-MAX_API_HISTORY_MESSAGES) : [];
      const questionMessage = { role: 'user' as const, content: question };
      const observations = selectCorpusObservations(corpus.observations, question);
      const evidence = { ...corpus, observations, stats: { ...corpus.stats, observation_count: observations.length } };
      const answer = await this.apiAnswer(provider, [
        { role: 'user', content: `${corpus.system_prompt}\n\nHere is the knowledge corpus evidence for this question:\n\n${this.renderer.renderCorpus(evidence)}` },
        ...history,
        questionMessage,
      ], callOptions);
      const sessionId = continuing ? corpus.session_id : `api:${provider}:${randomUUID()}`;
      const apiHistory = [...history, questionMessage, { role: 'assistant' as const, content: answer }].slice(-MAX_API_HISTORY_MESSAGES);
      this.corpusStore.write({ ...corpus, session_id: sessionId, api_history: apiHistory });
      corpus.session_id = sessionId;
      corpus.api_history = apiHistory;
      return { answer, session_id: sessionId };
    }
    if (corpus.session_id.startsWith('api:')) await this.prime(corpus, callOptions);

    try {
      const result = await this.executeQuery(corpus, question, callOptions);
      // The SDK may end quietly after cancellation, including after a success
      // result. Check at the commit boundary before changing the saved session.
      callOptions.abortController?.signal.throwIfAborted();
      if (result.session_id !== corpus.session_id) {
        corpus.session_id = result.session_id;
        this.corpusStore.write(corpus);
      }
      return result;
    } catch (error) {
      if (callOptions.abortController?.signal.aborted) throw error;
      if (!isSessionResumeError(error)) {
        if (error instanceof AppError && error.statusCode < 500) {
          logger.warn('WORKER', `Query rejected for corpus "${corpus.name}"`, {}, error);
        } else if (error instanceof Error) {
          logger.error('WORKER', `Query failed for corpus "${corpus.name}"`, {}, error);
        } else {
          logger.error('WORKER', `Query failed for corpus "${corpus.name}" (non-Error thrown)`, { thrownValue: String(error) });
        }
        throw error;
      }
      logger.info('WORKER', `Session expired for corpus "${corpus.name}", auto-repriming...`);
      await this.prime(corpus, callOptions);
      const refreshedCorpus = this.corpusStore.read(corpus.name);
      if (!refreshedCorpus || !refreshedCorpus.session_id) {
        throw new Error(`Auto-reprime failed for corpus "${corpus.name}"`);
      }
      const result = await this.executeQuery(refreshedCorpus, question, callOptions);
      callOptions.abortController?.signal.throwIfAborted();
      if (result.session_id !== refreshedCorpus.session_id) {
        refreshedCorpus.session_id = result.session_id;
        this.corpusStore.write(refreshedCorpus);
      }
      return result;
    }
  }

  async reprime(corpus: CorpusFile, callOptions: KnowledgeAgentCallOptions = {}): Promise<string> {
    return this.prime(corpus, callOptions);
  }

  private async executeQuery(corpus: CorpusFile, question: string, callOptions: KnowledgeAgentCallOptions): Promise<QueryResult> {
    const claudePath = await findClaudeExecutableForKnowledge();
    const isolatedEnv = sanitizeEnv(await buildIsolatedEnvWithFreshOAuth());

    const queryResult = query({
      prompt: question,
      options: buildHardenedSdkOptions({
        source: 'KnowledgeAgent',
        project: corpus.name,
        model: this.getModelId(),
        env: isolatedEnv,
        pathToClaudeCodeExecutable: claudePath,
        resume: corpus.session_id!,
        abortController: callOptions.abortController,
      }),
    });

    let answer = '';
    let newSessionId = corpus.session_id!;
    let successfulResult = false;
    try {
      for await (const msg of queryResult) {
        if (msg.session_id) newSessionId = msg.session_id;
        if (msg.type === 'result') {
          successfulResult = msg.is_error !== true && msg.subtype === 'success';
          if (!successfulResult) throw errorFromUnsuccessfulResult('query', msg);
        }
        if (msg.type === 'assistant') {
          const text = msg.message.content
            .filter((b: any) => b.type === 'text')
            .map((b: any) => b.text)
            .join('');
          // The SDK emits one assistant message per completed content block.
          // Later text extends the answer; non-text blocks do not erase it.
          answer += text;
        }
      }
    } catch (error) {
      if (callOptions.abortController?.signal.aborted) throw error;
      if (answer && successfulResult) {
        if (error instanceof Error) {
          logger.debug('WORKER', `SDK process exited after query — answer captured, continuing`, {}, error);
        } else {
          logger.debug('WORKER', `SDK process exited after query — answer captured, continuing (non-Error thrown)`, { thrownValue: String(error) });
        }
      } else {
        throw error;
      }
    }

    if (!successfulResult) {
      throw new Error(`Knowledge query ended without a successful result for corpus "${corpus.name}"`);
    }
    return { answer, session_id: newSessionId };
  }

  private getModelId(): string {
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    return resolveTierAlias(settings.MEMINDEX_MODEL, settings);
  }

  private selectedProvider(): ProviderName {
    // Use the note writer's configured choice, without silently falling back
    // to Claude when an API key or endpoint is missing.
    const provider = providerNameFor(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH));
    if (provider === 'claude' || provider === 'gemini' || provider === 'openrouter'
        || provider === 'codex' || provider === 'openai-compatible') return provider;
    throw new Error(`Unknown knowledge provider: ${provider}`);
  }

  private async apiAnswer(provider: ApiProviderName, history: ConversationMessage[], options: KnowledgeAgentCallOptions): Promise<string> {
    const agent = this.providers[provider];
    if (!agent) throw new Error(`Knowledge provider ${provider} is not configured`);
    try {
      const result = await agent.queryText(history, options.abortController?.signal);
      if (!result.content.trim()) throw new Error('No answer received');
      return result.content;
    } catch (error) {
      throw new Error(`Knowledge request through ${provider} failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  }

}
