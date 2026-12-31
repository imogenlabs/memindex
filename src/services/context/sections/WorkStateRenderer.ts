import type { WorkStateEntry, WorkStateFields, WorkStateValue } from '../../sqlite/work-state.js';
import { describeDuration } from '../../../shared/observer-health.js';
import { relativeTimePlaceholder } from '../../../shared/context-cache.js';
import { redactJsonStrings } from '../../../utils/redaction.js';

export type WorkStateClock = number | 'placeholders';

export const WORK_STATE_SECTION_CHARACTER_LIMIT = 3_000;

const CLOSED_STATUSES = new Set(['done', 'dropped']);

const WORK_STATE_RULE = [
  '# Work state: your to-do lists and working state',
  "Use memindex's work_state_write tool to track all to-do lists and multi-step work. It is your canonical to-do list: use it instead of any built-in to-do tool. Also use it to track the state of anything you need an ongoing understanding of. Whatever is still open is shown here at the start of every session in this project.",
  '- One list per to-do list or tracked thing: work_state_write with list="<name>" and the fields to set',
  '- To-do item: fields {"task": "<name>", "status": "todo" | "doing" | "done" | "dropped", ...any details}',
  '- State: fields {"<key>": <value>} (the latest value of each key wins; null clears a key; "status": "done" closes the list)',
  '- Read every list, closed items included: work_state_read with includeClosed=true',
].join('\n');

export interface FoldedWorkStateList {
  state: WorkStateFields;
  stateUpdatedAtEpoch: number | null;
  tasks: Map<string, { fields: WorkStateFields; updatedAtEpoch: number }>;
}

export function foldWorkStateList(entries: WorkStateEntry[]): FoldedWorkStateList {
  const folded: FoldedWorkStateList = { state: {}, stateUpdatedAtEpoch: null, tasks: new Map() };
  for (const entry of entries) {
    // Rows saved before writes were redacted still hold the text as sent. Read the same way as
    // new ones, a task keeps one name and its secret is not shown.
    const fields = redactJsonStrings(entry.fields);
    const taskName = fields.task;
    if (taskName === undefined || taskName === null || taskName === '') {
      folded.state = { ...folded.state, ...fields };
      folded.stateUpdatedAtEpoch = entry.created_at_epoch;
      continue;
    }
    const taskKey = String(taskName);
    folded.tasks.set(taskKey, {
      fields: { ...folded.tasks.get(taskKey)?.fields, ...fields },
      updatedAtEpoch: entry.created_at_epoch,
    });
  }
  return folded;
}

function isClosed(status: WorkStateValue | undefined): boolean {
  return status !== undefined && status !== null && CLOSED_STATUSES.has(String(status).toLowerCase());
}

function formatFields(fields: WorkStateFields, omittedKeys: string[]): string {
  return Object.entries(fields)
    .filter(([key, value]) => !omittedKeys.includes(key) && value !== null)
    .map(([key, value]) => `${key}=${String(value)}`)
    .join(', ');
}

function updatedAgo(epoch: number, nowEpoch: WorkStateClock): string {
  const duration = nowEpoch === 'placeholders' ? relativeTimePlaceholder(epoch) : describeDuration(nowEpoch - epoch);
  return `updated ${duration} ago`;
}

export function renderWorkStateList(
  listName: string,
  folded: FoldedWorkStateList,
  nowEpoch: WorkStateClock,
  includeClosed: boolean = false,
): string[] {
  const taskLines = [...folded.tasks.entries()]
    .filter(([, task]) => includeClosed || !isClosed(task.fields.status))
    .map(([taskName, task]) => {
      const status = task.fields.status === undefined || task.fields.status === null ? '' : `[${String(task.fields.status)}] `;
      const details = formatFields(task.fields, ['task', 'status']);
      return `  - ${status}${taskName}${details ? ` (${details})` : ''}, ${updatedAgo(task.updatedAtEpoch, nowEpoch)}`;
    });

  const stateFields = formatFields(folded.state, ['task']);
  const showState = stateFields !== '' && (includeClosed || !isClosed(folded.state.status));
  if (!showState && taskLines.length === 0) return [];

  const stateUpdatedAtEpoch = folded.stateUpdatedAtEpoch ?? (nowEpoch === 'placeholders' ? 0 : nowEpoch);
  const header = showState
    ? `- ${listName}: ${stateFields}, ${updatedAgo(stateUpdatedAtEpoch, nowEpoch)}`
    : `- ${listName}`;
  return [header, ...taskLines];
}

export function renderWorkStateLines(entries: WorkStateEntry[], nowEpoch: WorkStateClock, includeClosed: boolean = false): string[] {
  const entriesByList = new Map<string, WorkStateEntry[]>();
  const listProjectCounts = new Map<string, number>();
  for (const entry of entries) {
    const projectKey = (entry.scope_project ?? entry.project).replace(/[A-Z]/g, character => character.toLowerCase());
    const key = JSON.stringify([projectKey, entry.list_name]);
    let listEntries = entriesByList.get(key);
    if (!listEntries) {
      listEntries = [];
      entriesByList.set(key, listEntries);
      listProjectCounts.set(entry.list_name, (listProjectCounts.get(entry.list_name) ?? 0) + 1);
    }
    listEntries.push(entry);
  }
  return [...entriesByList.values()]
    .sort((a, b) => b[b.length - 1].id - a[a.length - 1].id)
    .flatMap(listEntries => {
      const first = listEntries[0];
      const label = (listProjectCounts.get(first.list_name) ?? 0) > 1
        ? `${first.list_name} [${first.scope_project ?? first.project}]`
        : first.list_name;
      return renderWorkStateList(label, foldWorkStateList(listEntries), nowEpoch, includeClosed);
    });
}

export function buildWorkStateContextSection(
  entries: WorkStateEntry[],
  nowEpoch: WorkStateClock,
  characterLimit: number = WORK_STATE_SECTION_CHARACTER_LIMIT,
): string {
  const openLines = renderWorkStateLines(entries, nowEpoch);
  if (openLines.length === 0) {
    return `${WORK_STATE_RULE}\n\nNothing open yet.`;
  }
  return fitWorkStateLines(`${WORK_STATE_RULE}\n\nStill open:`, openLines, characterLimit);
}

export function fitWorkStateLines(heading: string, lines: string[], characterLimit: number): string {
  let text = heading;
  for (let index = 0; index < lines.length; index++) {
    const remaining = lines.length - index;
    const overflowLine = `\n- ...${remaining} more line${remaining === 1 ? '' : 's'}; read them with work_state_read`;
    const candidate = `${text}\n${lines[index]}`;
    const needsOverflowRoom = index < lines.length - 1;
    if (candidate.length + (needsOverflowRoom ? overflowLine.length : 0) > characterLimit) {
      return text + overflowLine;
    }
    text = candidate;
  }
  return text;
}
