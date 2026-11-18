import { defineTool } from './vendor/sdk.mjs';
import type { Context } from './sdk-contract.js';
import type { WorkerClient } from './worker.js';
import type { MemObservation, MemSearchResult, MemSearchRequest } from './types.js';

export interface ToolsConfig {
  timeoutMs: number;
  search?: boolean;
  timeline?: boolean;
  getObservations?: boolean;
  save?: boolean;
  context?: boolean;
}

type Node = Record<string, unknown>;
type Rows = { items: Array<Partial<MemObservation> & Pick<MemObservation, 'id' | 'title'>>; content?: string };
const scalar = (type: string, description?: string): Node => description ? { type, description } : { type };
const record = (properties: Record<string, Node>): Node => ({ additionalProperties: false, properties, type: 'object' });
const list = (items: Node): Node => ({ items, type: 'array' });
const needed = (node: Node): Node => ({ ...node, required: true });
const strings = list(scalar('string'));
const summaryFields: Record<string, Node> = {
  title: needed(scalar('string')), id: needed(scalar('number')),
  narrative: scalar('string'), createdAtEpoch: scalar('number'),
  project: scalar('string'), type: scalar('string'),
};
const detailFields: Record<string, Node> = { ...summaryFields };
for (const key of ['memorySessionId', 'subtitle', 'text', 'createdAt', 'contentHash', 'generatedByModel', 'mergedIntoProject', 'agentType', 'agentId', 'originDeviceId', 'originLocalId', 'syncRev']) {
  detailFields[key] = scalar('string');
}
for (const key of ['promptNumber', 'discoveryTokens', 'relevanceCount', 'syncedAt']) detailFields[key] = scalar('number');
for (const key of ['facts', 'concepts', 'filesRead', 'filesModified']) detailFields[key] = strings;
detailFields.metadata = { additionalProperties: true, type: 'object' };
const rowsSchema = (fields: Record<string, Node>) => record({ content: scalar('string'), items: needed(list(record(fields))) });
const projectParameter = scalar('string', 'Keep records belonging to this project.');
const platformParameter = scalar('string', 'Limit recall to a host platform; leave unset for shared memory.');

function rows(result: MemSearchResult, fields: Record<string, Node>): Rows {
  const items = result.items.map(observation => Object.fromEntries(
    Object.keys(fields).filter(key => observation[key as keyof MemObservation] !== undefined)
      .map(key => [key, structuredClone(observation[key as keyof MemObservation])]),
  ) as Rows['items'][number]);
  return result.content === undefined ? { items } : { items, content: result.content };
}

export function applyMemoryTools(ctx: Context, worker: WorkerClient, config: ToolsConfig): void {
  function mount<T>(name: string, description: string, parameters: Record<string, Node>, schema: Node,
    execute: (args: any, execution: { signal?: AbortSignal }) => Promise<T>, render: (value: T) => string): void {
    ctx.tools.register(defineTool<T>({
      name, parameters, description, execute,
      timeoutMs: config.timeoutMs,
      isConcurrencySafe: () => true,
      output: { schema, render: (_input, value) => [{ text: render(value), type: 'text' }] },
    }));
  }

  if (config.search !== false) mount('mem_search',
    'Find earlier work by topic. Review this compact list before opening individual memories.', {
      query: needed(scalar('string', 'Words describing the work or decision to recall.')),
      project: projectParameter, platformSource: platformParameter,
      limit: scalar('integer', 'Upper bound on returned matches; the worker defaults to 20.'),
      offset: scalar('integer', 'Number of matches already read.'),
      type: scalar('string', 'Record collection: observations, sessions, or prompts.'),
      obsType: scalar('string', 'Observation categories separated by commas.'),
      dateStart: scalar('string', 'Earliest included ISO date.'), dateEnd: scalar('string', 'Latest included ISO date.'),
      orderBy: scalar('string', 'Chronological ordering: date_asc or date_desc.'),
    }, rowsSchema(summaryFields), async (args, execution) => {
      const request = { ...args, query: args.query.trim() };
      if (!['date_asc', 'date_desc'].includes(request.orderBy)) delete request.orderBy;
      return rows(await worker.search(request as MemSearchRequest, execution.signal), summaryFields);
    }, formatQueryOutput);

  if (config.timeline !== false) mount('mem_timeline',
    'Read the neighboring memories around a known record or a matching topic.', {
      anchor: scalar('integer', 'Record identifier at the center of the window.'),
      query: scalar('string', 'Topic used to locate the center when its identifier is unknown.'),
      depthBefore: scalar('integer', 'Earlier records to include; defaults to 3.'),
      depthAfter: scalar('integer', 'Later records to include; defaults to 3.'),
      project: projectParameter, platformSource: platformParameter,
    }, rowsSchema(summaryFields), async (args, execution) => rows(await worker.timeline(args, execution.signal), summaryFields), formatQueryOutput);

  if (config.getObservations !== false) mount('mem_get_observations',
    'Open selected memory records with their complete stored details.', {
      ids: { ...needed(list(scalar('integer'))), description: 'Identifiers selected from recall results (at most 100; split larger selections).'  },
      project: projectParameter,
    }, rowsSchema(detailFields), async (args, execution) => {
      if (!args.ids.length) throw new Error('Choose one or more memory identifiers.');
      return rows(await worker.getObservations(args, execution.signal), detailFields);
    }, formatFullOutput);

  const saveFields: Record<string, Node> = {};
  for (const key of ['title', 'project', 'message']) saveFields[key] = needed(scalar('string'));
  saveFields.id = needed(scalar('number'));
  saveFields.success = needed(scalar('boolean'));
  if (config.save !== false) mount('mem_save',
    'Keep a note for future sessions. The supplied text is stored directly.', {
      text: needed(scalar('string', 'The durable note to record.')),
      title: scalar('string', 'Short heading for this note.'),
      project: projectParameter,
      metadata: { type: 'object', additionalProperties: true, description: 'Extra JSON attributes to retain with the note.' },
    }, record(saveFields), (args, execution) => worker.save({ ...args, text: args.text.trim() }, execution.signal),
    value => `Saved observation #${value.id} (${value.title})`);

  if (config.context !== false) mount('mem_context',
    'Read the startup memory briefing prepared by the worker for the requested projects.', {
      projects: needed(scalar('string', 'Comma-separated project ancestry, ending with the active project.')),
      platformSource: platformParameter,
      full: scalar('boolean', 'Include the expanded briefing.'), colors: scalar('boolean', 'Allow ANSI color codes in the briefing.'),
    }, scalar('string'), (args, execution) => {
      if (!args.projects.trim()) throw new Error('Choose a project for the memory briefing.');
      return worker.context(args, execution.signal);
    }, value => value);
}

export function formatQueryOutput(result: Rows): string {
  if (result.content) return result.content;
  if (!result.items.length) return 'No results found.';
  return result.items.map(row => [
    `#${row.id} ${row.title}${row.type === undefined ? '' : ` [${row.type}]`}${row.project === undefined ? '' : ` (${row.project})`}`,
    ...(row.narrative === undefined ? [] : [`  ${row.narrative}`]),
  ].join('\n')).join('\n');
}

export function formatFullOutput(result: Rows): string {
  if (result.content || !result.items.length) return formatQueryOutput(result);
  return result.items.map(row => {
    const lines = [`#${row.id} ${row.title}`];
    for (const [field, value] of Object.entries(row)) {
      if (field === 'id' || field === 'title' || value === undefined) continue;
      lines.push(`${field}: ${typeof value === 'object' ? JSON.stringify(value) : value}`);
    }
    return lines.join('\n');
  }).join('\n\n');
}
