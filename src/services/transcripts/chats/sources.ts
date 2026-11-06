import { CLAUDE_CONFIG_DIR } from '../../../shared/paths.js';
import { join } from 'path';
import {
  findClaudeCodeSessions,
  readClaudeCodeSession,
  type ClaudeCodeSession,
  type SessionFiles,
} from '../claude-code-transcript.js';
import { CODEX_SESSIONS_DIR, findCodexSessions, readCodexSession } from './codex.js';
import { findGeminiSessions, GEMINI_CHATS_DIR, readGeminiSession } from './gemini.js';

/** One coding agent whose saved chats are files on this machine. */
export interface ChatSource {
  id: string;
  label: string;
  /** The name notes are filed under, as the agent's own hooks would file them. */
  platform: string;
  defaultDir(): string;
  find(dir: string): SessionFiles[];
  read(files: SessionFiles, keepToolAt?: (timestampMs: number | null) => boolean): Promise<ClaudeCodeSession>;
}

export const CLAUDE_CODE_SOURCE: ChatSource = {
  id: 'claude-code',
  label: 'Claude Code',
  platform: 'claude-code',
  defaultDir: () => join(CLAUDE_CONFIG_DIR, 'projects'),
  find: findClaudeCodeSessions,
  read: readClaudeCodeSession,
};

export const CODEX_SOURCE: ChatSource = {
  id: 'codex',
  label: 'Codex CLI',
  platform: 'codex',
  defaultDir: CODEX_SESSIONS_DIR,
  find: findCodexSessions,
  read: readCodexSession,
};

export const GEMINI_SOURCE: ChatSource = {
  id: 'gemini',
  label: 'Gemini CLI',
  platform: 'gemini-cli',
  defaultDir: GEMINI_CHATS_DIR,
  find: findGeminiSessions,
  read: readGeminiSession,
};

export const CHAT_SOURCES: readonly ChatSource[] = [CODEX_SOURCE, GEMINI_SOURCE, CLAUDE_CODE_SOURCE];

const ALIASES: Record<string, string> = { 'codex-cli': 'codex', 'gemini-cli': 'gemini', claude: 'claude-code' };

export function chatSourceFor(name: string): ChatSource | undefined {
  const id = ALIASES[name.trim().toLowerCase()] ?? name.trim().toLowerCase();
  return CHAT_SOURCES.find(source => source.id === id);
}
