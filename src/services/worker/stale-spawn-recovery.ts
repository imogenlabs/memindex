import fs from 'fs';
import path from 'path';
import { DATA_DIR } from '../../shared/paths.js';
import { logger } from '../../utils/logger.js';

const SELF_HEAL_STATE_PATH = path.join(DATA_DIR, 'state', 'claude-cli-selfheal.json');
export const SELF_HEAL_WINDOW_MS = 60 * 60_000;
export const SELF_HEAL_MAX_ATTEMPTS = 3;

interface SelfHealState { attempts: number[]; }

function readAttempts(): number[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(SELF_HEAL_STATE_PATH, 'utf8')) as SelfHealState;
    return Array.isArray(parsed?.attempts)
      ? parsed.attempts.filter(n => typeof n === 'number' && Number.isFinite(n))
      : [];
  } catch { return []; }
}
function writeAttempts(attempts: number[]): void {
  const tmp = `${SELF_HEAL_STATE_PATH}.tmp`;
  try {
    fs.mkdirSync(path.dirname(SELF_HEAL_STATE_PATH), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({ attempts }), 'utf-8');
    fs.renameSync(tmp, SELF_HEAL_STATE_PATH);
  } catch (e) {
    logger.warn('WORKER', 'Failed to persist Claude CLI self-heal state', {}, e instanceof Error ? e : new Error(String(e)));
  }
}
function prune(attempts: number[], nowMs: number): number[] {
  return attempts.filter(t => nowMs - t < SELF_HEAL_WINDOW_MS);
}

export function claudeCliSelfHealAttemptsInWindow(nowMs: number = Date.now()): number {
  return prune(readAttempts(), nowMs).length;
}
export function canAttemptClaudeCliSelfHeal(nowMs: number = Date.now()): boolean {
  return claudeCliSelfHealAttemptsInWindow(nowMs) < SELF_HEAL_MAX_ATTEMPTS;
}
export function recordClaudeCliSelfHealAttempt(nowMs: number = Date.now()): number {
  const attempts = prune(readAttempts(), nowMs);
  attempts.push(nowMs);
  writeAttempts(attempts);
  return attempts.length;
}
export function clearClaudeCliSelfHealAttempts(): void {
  try { fs.rmSync(SELF_HEAL_STATE_PATH, { force: true }); } catch { }
}
