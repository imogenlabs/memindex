import { retainTextHeadTail } from '../../shared/text-truncation.js';
import { OBS_PROMPT_FIELD_MAX_CHARS, stripImagePayloadsFromField } from '../../sdk/prompts.js';
import { CHARS_PER_TOKEN_ESTIMATE } from '../context/types.js';
import { logger } from '../../utils/logger.js';
import { condenseInputMaxTokens, estimateCondenseTokens } from './context-window.js';

export interface CompressedField {
  text: string;
  truncated: boolean;
}

export type FieldCompressor = (
  text: string,
  budgetChars: number,
  signal: AbortSignal,
  deadlineMs: number,
) => Promise<CompressedField | null>;

export const FIELD_OPTIMIZE_TIMEOUT_MS = 180_000;

const FIELD_OPTIMIZE_TARGET_RATIO = 0.8;

export const FIELD_OPTIMIZE_OUTPUT_SAFETY = 0.5;

export function fieldCompressionBudget(maxChars: number, maxOutputTokens?: number): number {
  const budget = Math.floor(maxChars * FIELD_OPTIMIZE_TARGET_RATIO);
  if (!maxOutputTokens) return budget;
  return Math.min(budget, Math.floor(maxOutputTokens * CHARS_PER_TOKEN_ESTIMATE * FIELD_OPTIMIZE_OUTPUT_SAFETY));
}

export function buildFieldCompressionPrompt(text: string, budgetChars: number): string {
  return `Condense the tool payload below to under ${budgetChars} characters.

It is going into an observation record, so preserve everything that carries
signal: file paths, identifiers, commands, counts, error text, status codes, and
any concrete values a later reader would need. Drop repetition, boilerplate and
filler. Keep the original ordering.

Reply with the condensed payload only — no preamble, no commentary, no code
fences.

<payload>
${text}
</payload>`;
}

async function withTimeout<T>(work: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T | null> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(controller.signal),
      new Promise<null>(resolve => {
        timer = setTimeout(() => { controller.abort(); resolve(null); }, ms);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function optimizeField(
  value: unknown,
  compress: FieldCompressor,
  context: { sessionDbId: number; field: string; toolName?: string },
  maxChars: number = OBS_PROMPT_FIELD_MAX_CHARS,
  timeoutMs: number | (() => number) = FIELD_OPTIMIZE_TIMEOUT_MS,
  contextWindowTokens?: number,
  maxOutputTokens?: number | (() => number | undefined),
): Promise<unknown> {
  const raw = JSON.stringify(value, null, 2) ?? '';
  if (raw.length <= maxChars) {
    return value;
  }

  const estimatedTokens = estimateCondenseTokens(raw);
  const maxTokens = condenseInputMaxTokens(contextWindowTokens);
  if (estimatedTokens > maxTokens) {
    logger.warn('SDK', 'Oversized field too large to condense; falling back to truncation', {
      sessionId: context.sessionDbId,
      field: context.field,
      toolName: context.toolName,
      originalChars: raw.length,
      estimatedTokens,
      maxTokens,
    });
    return value;
  }

  const budget = fieldCompressionBudget(maxChars,
    typeof maxOutputTokens === 'function' ? maxOutputTokens() : maxOutputTokens);
  const deadlineMs = typeof timeoutMs === 'function' ? timeoutMs() : timeoutMs;
  let condensed: CompressedField | null = null;
  try {
    condensed = await withTimeout(signal => compress(raw, budget, signal, deadlineMs), deadlineMs);
  } catch (error) {
    logger.warn('SDK', 'Oversized field compression failed; falling back to truncation', {
      sessionId: context.sessionDbId,
      field: context.field,
      toolName: context.toolName,
      originalChars: raw.length,
    }, error instanceof Error ? error : new Error(String(error)));
    return value;
  }

  const trimmed = condensed?.text.trim();
  if (!trimmed || condensed?.truncated) {
    logger.warn('SDK', 'Oversized field compression unusable; falling back to truncation', {
      sessionId: context.sessionDbId,
      field: context.field,
      toolName: context.toolName,
      originalChars: raw.length,
      returnedChars: trimmed?.length ?? 0,
      reason: condensed?.truncated ? 'cut-at-max-tokens' : 'empty-or-timeout',
    });
    return value;
  }

  logger.info('SDK', 'Condensed an oversized observation field to fit', {
    sessionId: context.sessionDbId,
    field: context.field,
    toolName: context.toolName,
    originalChars: raw.length,
    condensedChars: trimmed.length,
  });

  const prefix = `<condensed original_size_chars="${raw.length}" reason="oversize">\n`;
  const suffix = '\n</condensed>';
  const contentBudget = maxChars - prefix.length - suffix.length;
  if (contentBudget <= 0) return value;
  let text = trimmed;
  if (text.length > contentBudget) {
    const marker = '\n[…]\n';
    if (contentBudget <= marker.length) return value;
    const available = contentBudget - marker.length;
    const { head, tail } = retainTextHeadTail(text, Math.ceil(available / 2), Math.floor(available / 2));
    text = head + marker + tail;
  }
  return prefix + text + suffix;
}

function compactEditOutput(fields: { toolInput: unknown; toolOutput: unknown }, maxChars: number): unknown {
  try {
    const input: any = typeof fields.toolInput === 'string' ? JSON.parse(fields.toolInput) : fields.toolInput;
    const output: any = typeof fields.toolOutput === 'string' ? JSON.parse(fields.toolOutput) : fields.toolOutput;
    if (!input || !output || Array.isArray(output) || output.userModified !== false
        || typeof input.file_path !== 'string' || !input.file_path
        || typeof input.old_string !== 'string' || !input.old_string || typeof input.new_string !== 'string'
        || output.filePath !== input.file_path || output.oldString !== input.old_string || output.newString !== input.new_string
        || (output.originalFile !== null && typeof output.originalFile !== 'string')
        // Unknown scalar flags (Claude Code's contentNotInModelContext, staleRecovered) cannot carry source and stay
        // in the view as-is; an unknown string, array or object still keeps the normal path (#5023).
        || Object.entries(output).some(([k, v]) => !['filePath', 'oldString', 'newString', 'originalFile', 'structuredPatch', 'userModified', 'replaceAll'].includes(k)
          && v !== null && typeof v !== 'boolean' && typeof v !== 'number')
        || (input.replace_all !== undefined && typeof input.replace_all !== 'boolean')
        || (output.replaceAll !== undefined && output.replaceAll !== (input.replace_all ?? false))
        || !Array.isArray(output.structuredPatch) || !output.structuredPatch.length) return fields.toolOutput;
    const rawLength = JSON.stringify(fields.toolOutput, null, 2).length;
    if (rawLength <= maxChars) return fields.toolOutput;
    for (const h of output.structuredPatch) {
      if (!h || Object.keys(h).some(k => !['oldStart', 'oldLines', 'newStart', 'newLines', 'lines'].includes(k))
          || !['oldStart', 'oldLines', 'newStart', 'newLines'].every(k => Number.isSafeInteger(h[k]) && h[k] >= 0)
          || !Array.isArray(h.lines) || !h.lines.every((line: unknown) => typeof line === 'string' && (/^[ +\-]/.test(line) || line === '\\ No newline at end of file'))
          || h.lines.filter((l: string) => l[0] === ' ' || l[0] === '-').length !== h.oldLines
          || h.lines.filter((l: string) => l[0] === ' ' || l[0] === '+').length !== h.newLines) return fields.toolOutput;
      const before = h.lines.filter((l: string) => l[0] === ' ' || l[0] === '-').map((l: string) => l.slice(1)).join('\n');
      const after = h.lines.filter((l: string) => l[0] === ' ' || l[0] === '+').map((l: string) => l.slice(1)).join('\n');
      const replaced = input.replace_all ? before.split(input.old_string).join(input.new_string)
        : before.replace(input.old_string, () => input.new_string);
      if (!before.includes(input.old_string) || replaced !== after) return fields.toolOutput;
    }
    const view = { ...output,
      originalFile: output.originalFile === null ? null : `[omitted ${output.originalFile.length} source characters]`,
      structuredPatch: output.structuredPatch.map(({ lines, ...h }: any) => ({ ...h, omitted_lines: lines.length })),
      observer_note: 'Redundant full-source and patch lines omitted; exact native oldString/newString and hunk locations retained. Raw tool payload unchanged.' };
    // A view still over budget (large oldString/newString) goes on to optimizeField, which condenses or
    // truncates it; that is cheaper than sending the raw payload with the whole file along (#5023).
    return view;
  } catch {
    return fields.toolOutput;
  }
}

export async function optimizeObservationFields(
  fields: { toolInput: unknown; toolOutput: unknown },
  compress: FieldCompressor,
  context: { sessionDbId: number; toolName?: string },
  maxChars: number = OBS_PROMPT_FIELD_MAX_CHARS,
  timeoutMs: number | (() => number) = FIELD_OPTIMIZE_TIMEOUT_MS,
  contextWindowTokens?: number,
  maxOutputTokens?: number | (() => number | undefined),
): Promise<{ toolInput: unknown; toolOutput: unknown }> {
  const stripped = {
    toolInput: stripImagePayloadsFromField(fields.toolInput),
    toolOutput: stripImagePayloadsFromField(fields.toolOutput),
  };

  const [toolInput, toolOutput] = await Promise.all([
    optimizeField(stripped.toolInput, compress, { ...context, field: 'parameters' }, maxChars, timeoutMs,
      contextWindowTokens, maxOutputTokens),
    optimizeField(context.toolName === 'Edit' ? compactEditOutput(stripped, maxChars) : stripped.toolOutput,
      compress, { ...context, field: 'outcome' }, maxChars, timeoutMs, contextWindowTokens, maxOutputTokens),
  ]);
  return { toolInput, toolOutput };
}
