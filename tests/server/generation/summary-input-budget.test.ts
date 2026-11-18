import { describe, expect, it } from 'bun:test';
import { capSummaryInput } from '../../../src/server/generation/ProviderObservationGenerator.js';
import { eventBlockBytes } from '../../../src/server/generation/providers/shared/prompt-builder.js';
import type { PostgresAgentEvent } from '../../../src/storage/postgres/agent-events.js';

const budget = () =>
  Number.parseInt(process.env.MEMINDEX_SUMMARY_INPUT_BUDGET_BYTES ?? '', 10) || 600_000;

const eventOf = (id: number, payload: string): PostgresAgentEvent => ({
  id: `evt-${id}`,
  projectId: 'p',
  teamId: 't',
  serverSessionId: 's',
  sourceAdapter: 'hook',
  sourceEventId: null,
  idempotencyKey: `k-${id}`,
  eventType: 'tool_use',
  platformSource: 'claude',
  payload,
  metadata: {},
  occurredAtEpoch: 1_700_000_000_000 + id,
  receivedAtEpoch: 1_700_000_000_000 + id,
  createdAtEpoch: 1_700_000_000_000 + id,
});

const filler = (id: number, bytes: number) => eventOf(id, 'x'.repeat(bytes));
const sizeOf = (list: PostgresAgentEvent[]) =>
  list.reduce<number>((acc, e) => acc + eventBlockBytes(e), 0);

describe('capSummaryInput', () => {
  it('returns every event when the batch fits the budget', () => {
    const events = [filler(1, 10), filler(2, 10), filler(3, 10)];
    expect(capSummaryInput(events)).toEqual(events);
  });

  it('bounds an oversized batch to the byte budget', () => {
    const events = Array.from({ length: 400 }, (_, i) => filler(i, 5_000));
    expect(sizeOf(events)).toBeGreaterThan(budget());

    const capped = capSummaryInput(events);

    expect(capped.length).toBeLessThan(events.length);
    expect(sizeOf(capped)).toBeLessThanOrEqual(budget());
  });

  it('keeps both ends of the session, not just one', () => {
    const events = Array.from({ length: 400 }, (_, i) => filler(i, 5_000));
    const capped = capSummaryInput(events);

    expect(capped[0]?.id).toBe('evt-0');
    expect(capped[capped.length - 1]?.id).toBe('evt-399');
  });

  it('keeps an oversized single event instead of returning nothing', () => {
    const capped = capSummaryInput([filler(1, 700_000)]);
    expect(capped.length).toBe(1);
    expect(sizeOf(capped)).toBeLessThanOrEqual(budget());
  });

  it('measures UTF-8 bytes, not UTF-16 code units', () => {
    const capped = capSummaryInput([eventOf(1, 'é'.repeat(400_000))]);
    expect(sizeOf(capped)).toBeLessThanOrEqual(budget());
  });

  it('counts XML escaping and block overhead, not just the raw payload', () => {
    const events = Array.from({ length: 100 }, (_, i) => eventOf(i, '<'.repeat(3_000)));
    const rawBytes = events.reduce((acc, e) => acc + Buffer.byteLength(e.payload as string), 0);

    expect(rawBytes).toBeLessThan(budget());
    expect(sizeOf(events)).toBeGreaterThan(budget());

    expect(sizeOf(capSummaryInput(events))).toBeLessThanOrEqual(budget());
  });

  it('charges nothing for an event the builder drops', () => {
    expect(eventBlockBytes(eventOf(1, '   '))).toBe(0);
  });

  it('preserves chronological order', () => {
    const events = Array.from({ length: 400 }, (_, i) => filler(i, 5_000));
    const stamps = capSummaryInput(events).map((e) => e.occurredAtEpoch);
    expect(stamps).toEqual([...stamps].sort((a, b) => a - b));
  });
});
