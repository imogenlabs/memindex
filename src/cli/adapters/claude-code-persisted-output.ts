import { readFileSync, realpathSync, statSync } from 'fs';
import { homedir } from 'os';
import path from 'path';
import { OBS_PROMPT_FIELD_MAX_CHARS, OBS_PROMPT_FIELD_TAIL_RATIO } from '../../sdk/prompts.js';
import { retainTextHeadTail } from '../../shared/text-truncation.js';
import { logger } from '../../utils/logger.js';
import { MAX_INPUT_CHARS } from '../../utils/redaction.js';
import { stripMemoryTags, stripTags } from '../../utils/tag-stripping.js';

/**
 * Claude Code cuts a Bash result longer than `bashOutputMaxChars` (30,000 by default), writes the whole output to
 * `<config>/projects/<project>/<session>/tool-results/<id>.txt`, and sends that path as `persistedOutputPath` (#6282).
 * The `stdout` in the hook payload is then only the head of the output, so the last lines, where a test summary or
 * the final error usually is, never reached the observer. This replaces the end of `stdout` with the end of that file
 * and marks the cut with the real size. `stdout` grows only by the two markers, so the stored row and the observer
 * prompt keep their current bounds. The tail is the share of the field the observer prompt keeps from the end.
 *
 * The worker removes private blocks and secrets only after this cut, which can part a block from its closing tag or
 * a key from its BEGIN line. So they are removed from the whole saved output first, and when there were any, the
 * head, the tail and the sizes all come from what is left.
 *
 * The observer prompt keeps the head and the tail of the whole serialized response and drops its middle, which is
 * where the cut point lands. So the note saying Claude Code cut the output, and by how much, opens `stdout`: the
 * prompt always keeps the head of the field. A short marker still sits at the cut point itself.
 */
const TAIL_CHARS = Math.floor(OBS_PROMPT_FIELD_MAX_CHARS * OBS_PROMPT_FIELD_TAIL_RATIO);

/** Only a file Claude Code wrote under its own `projects/.../tool-results/` directory is read. */
function isClaudeToolResult(file: string): boolean {
  const projects = realpathSync(path.join(process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude'), 'projects'));
  const relative = path.relative(projects, file);
  if (relative === '' || path.isAbsolute(relative) || relative.split(path.sep)[0] === '..') return false;
  return path.basename(path.dirname(file)) === 'tool-results';
}

/** How much of a line without a break is left out at a cut. Longer than any single-line key. */
const MAX_PARTED_LINE = 16 * 1024;

/** The BEGIN and END lines of the key block that `at` falls inside, or null. */
function keyBlockOpenAt(text: string, at: number): { begin: string; end: string } | null {
  const beginAt = text.lastIndexOf('-----BEGIN ', at);
  if (beginAt === -1) return null;
  const endAt = text.indexOf('-----END ', beginAt);
  if (endAt < at) return null;
  const line = (from: number) => /^-----(?:BEGIN|END) [^\n-]*-----/.exec(text.slice(from, from + 200))?.[0];
  const begin = line(beginAt);
  const end = line(endAt);
  return begin && end ? { begin: `${begin}\n`, end: `\n${end}` } : null;
}

/**
 * The output without private blocks and secrets, as a start and an end. They are the same text unless the output is
 * over the redaction cap, where redaction would replace all of it with one marker. Then private blocks, which can
 * open anywhere, are still removed from the whole output, and secrets from the first and last half cap. Only those
 * two parts are ever shown, from their outer ends, so a secret parted where they were taken stays out of view.
 */
function cleanOutput(text: string): { start: string; end: string; bytes: number; removed: boolean } {
  const open = text.length > MAX_INPUT_CHARS ? stripTags(text, { redact: false }).stripped : text;
  if (open.length <= MAX_INPUT_CHARS) {
    const cleaned = stripMemoryTags(open);
    return { start: cleaned, end: cleaned, bytes: Buffer.byteLength(cleaned), removed: cleaned !== text.trim() };
  }
  // Leave out the line each cut falls in: half a key there would not be recognized.
  const half = MAX_INPUT_CHARS / 2;
  const lastBreak = open.lastIndexOf('\n', half);
  const nextBreak = open.indexOf('\n', open.length - half);
  const cutStart = open.slice(0, lastBreak > half - MAX_PARTED_LINE ? lastBreak : half - MAX_PARTED_LINE);
  const cutEnd = open.slice(nextBreak !== -1 && nextBreak < open.length - half + MAX_PARTED_LINE
    ? nextBreak + 1 : open.length - half + MAX_PARTED_LINE);
  // A key block is found by its BEGIN and END lines. One that a cut parts gets the missing line back.
  const rawStart = cutStart + (keyBlockOpenAt(open, cutStart.length)?.end ?? '');
  const rawEnd = (keyBlockOpenAt(open, open.length - cutEnd.length)?.begin ?? '') + cutEnd;
  const start = stripMemoryTags(rawStart);
  const end = stripMemoryTags(rawEnd);
  return {
    start,
    end,
    bytes: Buffer.byteLength(open) - Buffer.byteLength(cutStart) - Buffer.byteLength(cutEnd)
      + Buffer.byteLength(start) + Buffer.byteLength(end),
    removed: open !== text.trim() || start !== rawStart.trim() || end !== rawEnd.trim(),
  };
}

export function withPersistedOutputTail(toolResponse: unknown): unknown {
  if (!toolResponse || typeof toolResponse !== 'object' || Array.isArray(toolResponse)) return toolResponse;
  const response = toolResponse as Record<string, unknown>;
  const { stdout, persistedOutputPath } = response;
  if (typeof stdout !== 'string' || typeof persistedOutputPath !== 'string' || persistedOutputPath === '') return toolResponse;
  try {
    const file = realpathSync(persistedOutputPath);
    if (!isClaudeToolResult(file)) return toolResponse;
    const stat = statSync(file);
    if (!stat.isFile() || stat.size <= Buffer.byteLength(stdout)) return toolResponse;
    const bytes = readFileSync(file);
    const { start, end, bytes: cleanedBytes, removed } = cleanOutput(bytes.toString('utf8'));
    // What is left can fit where Claude Code's stdout did, and then nothing has to be cut.
    if (removed && start === end && start.length <= stdout.length) return { ...response, stdout: start };
    // With nothing removed, Claude Code's own head and the file's own bytes are kept as they are.
    const kept = removed ? Buffer.from(end) : bytes;
    const size = removed ? cleanedBytes : bytes.length;
    const keptFrom = size - kept.length;
    const headChars = stdout.length - Math.min(TAIL_CHARS, Math.floor(stdout.length / 2));
    const { head } = retainTextHeadTail(removed ? start : stdout, headChars, 0);
    const headBytes = Buffer.byteLength(head);
    const tailStart = Math.max(headBytes, keptFrom, size - (stdout.length - head.length));
    const buffer = kept.subarray(tailStart - keptFrom);
    // Start the tail on a whole UTF-8 character.
    let skip = 0;
    while (skip < buffer.length && (buffer[skip] & 0xc0) === 0x80) skip++;
    const tail = buffer.toString('utf8', skip);
    const elidedBytes = tailStart + skip - headBytes;
    return {
      ...response,
      stdout: `<harness-cut original_size_bytes="${size}" elided_bytes="${elidedBytes}" kept="head and end" />\n`
        + `${head}\n... <elided bytes="${elidedBytes}" reason="harness-cut" /> ...\n${tail}`,
    };
  } catch (error: unknown) {
    logger.debug('HOOK', 'Persisted tool output unreadable; keeping the cut stdout', {
      error: error instanceof Error ? error.message : String(error),
    });
    return toolResponse;
  }
}
