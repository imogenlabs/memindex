import { describe, expect, it } from 'bun:test';
import {
  fetchServerContextRows,
  toLocalObservationShape,
  toLocalSummaryShape,
} from '../../src/services/context/ServerContextRows.js';

const base = { id: 'saved-row', kind: 'discovery', content: 'saved context', createdAtEpoch: 1700000000000 };

describe('server context retains the host platform used by prior-reply selection', () => {
  const cases: Array<{ label: string; fields: Record<string, unknown>; fallback: string | undefined; expected: string }> = [
    { label: 'camel-case row platform overrides conflicting metadata and request',
      fields: { platformSource: 'codex', metadata: { platformSource: 'claude' } }, fallback: 'claude', expected: 'codex' },
    { label: 'snake-case row platform overrides conflicting metadata and request',
      fields: { platform_source: 'codex', metadata: { platform_source: 'claude' } }, fallback: 'claude', expected: 'codex' },
    { label: 'metadata platform survives a different request source',
      fields: { metadata: { platformSource: 'codex' } }, fallback: 'claude', expected: 'codex' },
    { label: 'an unscoped request retains the row platform',
      fields: { platformSource: 'codex' }, fallback: undefined, expected: 'codex' },
    { label: 'older server response falls back to the explicit request source',
      fields: {}, fallback: 'claude', expected: 'claude' },
    { label: 'older unscoped response has no invented platform',
      fields: {}, fallback: undefined, expected: '' },
  ];

  for (const { label, fields, fallback, expected } of cases) {
    it(label, () => {
      const row = { ...base, ...fields };
      expect(toLocalObservationShape(row, 'project', fallback).platform_source).toBe(expected);
      expect(toLocalSummaryShape({ ...row, kind: 'summary' }, 'project', fallback).platform_source).toBe(expected);
    });
  }

  it('preserves mixed observation and summary platforms through the native server row fetch', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const runtime = {
      runtime: 'server', projectId: 'owned-project', serverBaseUrl: 'http://memory.example',
      client: {
        contextObservations: async (request: Record<string, unknown>) => {
          calls.push(request);
          return { observations: [
            { ...base, id: 'codex-observation', contentSessionId: 'codex-session',
              platformSource: 'codex', metadata: { platformSource: 'claude' } },
            { ...base, id: 'legacy-observation', contentSessionId: 'claude-session' },
            { ...base, id: 'codex-summary', kind: 'summary', platform_source: 'codex' },
            { ...base, id: 'legacy-summary', kind: 'summary' },
          ] };
        },
      },
    } as unknown as Parameters<typeof fetchServerContextRows>[0];
    const config = {
      totalObservationCount: 10, sessionCount: 10, mainAgentOnly: true, branchMemory: false,
      observationTypes: new Set<string>(), observationConcepts: new Set<string>(),
    } as Parameters<typeof fetchServerContextRows>[1]['config'];

    const result = await fetchServerContextRows(runtime, {
      config, project: 'project', folderProjects: ['project'], platformSource: 'claude',
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ projectId: 'owned-project', platformSource: 'claude' });
    expect(result?.observations.map(row => [row.id, row.content_session_id, row.platform_source])).toEqual([
      ['codex-observation', 'codex-session', 'codex'],
      ['legacy-observation', 'claude-session', 'claude'],
    ]);
    expect(result?.summaries.map(row => [row.id, row.platform_source])).toEqual([
      ['codex-summary', 'codex'], ['legacy-summary', 'claude'],
    ]);
  });
});
