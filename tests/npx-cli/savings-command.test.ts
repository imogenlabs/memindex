import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { createCliFixture } from './data-cli-fixture.js';
import { workerChallengeAnswer } from '../helpers/worker-identity.js';
import { getOrCreateWorkerSecret } from '../../src/shared/worker-auth.js';
import { buildSavingsReport } from '../../src/services/savings/SavingsReport.js';

let fixture: ReturnType<typeof createCliFixture>;
let server: ReturnType<typeof Bun.serve>;
let seen: Array<{ path: string; secret: string | null }>;
let reply: { status: number; body: unknown };

beforeEach(() => {
  seen = [];
  reply = { status: 200, body: buildSavingsReport([], 7) };
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request) {
      const challenge = workerChallengeAnswer(request, fixture.data);
      if (challenge) return challenge;
      const url = new URL(request.url);
      seen.push({ path: url.pathname + url.search, secret: request.headers.get('x-memindex-secret') });
      return Response.json(reply.body, { status: reply.status });
    },
  });
  fixture = createCliFixture();
  getOrCreateWorkerSecret(fixture.data);
});

afterEach(() => {
  server.stop(true);
  fixture.dispose();
});

const run = (args: string[]) => fixture.run(args, { MEMINDEX_WORKER_PORT: String(server.port) });

describe('CLI savings', () => {
  it('asks the worker for the numbers and prints them with the estimate wording', async () => {
    const result = await run(['savings', '--days', '7', '--project', 'shop']);
    expect(result.code).toBe(0);
    expect(seen).toHaveLength(1);
    expect(seen[0].path).toBe('/api/savings?days=7&project=shop');
    expect(seen[0].secret).toMatch(/^[a-f0-9]{64}$/);
    expect(result.stdout).toContain('MemIndex estimated savings, last 7 days');
    expect(result.stdout).toContain('Estimated tokens saved:');
    expect(result.stdout).toContain('How it is worked out:');
    expect(result.stdout).toContain('Estimated savings assume that reading each note replaces repeating the work recorded for it.');
    expect(result.stdout).toContain('Reuse and avoided work are not measured');
    expect(result.stdout).not.toContain('what you saved');
  });

  it('prints the worker answer as JSON with --json', async () => {
    const result = await run(['savings', '--json']);
    expect(result.code).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report.total.tokensSaved).toBe(0);
    expect(report.isEstimate).toBe(true);
    expect(report.explanation).toContain('Estimated savings assume that reading each note replaces repeating the work recorded for it.');
  });

  it('shows the worker complaint and fails when the worker refuses', async () => {
    reply = { status: 400, body: { message: 'days must be a whole number from 1 to 3650' } };
    const result = await run(['savings', '--days', '0']);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('days must be a whole number');
  });
});
