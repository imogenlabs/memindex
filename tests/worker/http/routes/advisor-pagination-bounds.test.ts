// SPDX-License-Identifier: Apache-2.0

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import type { Server } from 'node:http';
import { AdvisorRoutes } from '../../../../src/services/worker/http/routes/AdvisorRoutes.js';
import { LISTING_OFFSET_CAP_MESSAGE, MAX_LISTING_OFFSET } from '../../../../src/shared/listing-offset-cap.js';

const reads: Array<{ offset: number; limit: number; project?: string; platformSource?: string }> = [];
const store = {
  getAdvisorCalls(offset: number, limit: number, project?: string, platformSource?: string) {
    reads.push({ offset, limit, project, platformSource });
    return { items: [], hasMore: true, offset, limit };
  },
};

let server: Server;
let endpoint: string;

beforeAll(async () => {
  const app = express();
  new AdvisorRoutes({ getSessionStore: () => store } as unknown as ConstructorParameters<typeof AdvisorRoutes>[0]).setupRoutes(app);
  server = await new Promise<Server>((resolve, reject) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    listener.once('error', reject);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing owned listener');
  endpoint = `http://127.0.0.1:${address.port}/api/advisor-calls`;
});

beforeEach(() => { reads.length = 0; });

afterAll(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

describe('advisor listing pagination bounds', () => {
  it('rejects offsets beyond the shared cap before querying storage', async () => {
    const response = await fetch(`${endpoint}?offset=${MAX_LISTING_OFFSET + 1}`);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: LISTING_OFFSET_CAP_MESSAGE });
    expect(reads).toHaveLength(0);
  });

  it('serves the cap boundary and tells the viewer to stop paging', async () => {
    const response = await fetch(`${endpoint}?offset=${MAX_LISTING_OFFSET}&limit=5`);
    expect(response.status).toBe(200);
    expect(reads).toMatchObject([{ offset: MAX_LISTING_OFFSET, limit: 5 }]);
    expect(await response.json()).toMatchObject({
      offset: MAX_LISTING_OFFSET, limit: 5, hasMore: false,
      offsetCapReached: true, maxOffset: MAX_LISTING_OFFSET,
    });
  });

  it('stops when the next page would exceed the cap', async () => {
    const response = await fetch(`${endpoint}?offset=${MAX_LISTING_OFFSET - 2}&limit=5`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ hasMore: false, offsetCapReached: true });
    expect(reads).toMatchObject([{ offset: MAX_LISTING_OFFSET - 2, limit: 5 }]);
  });

  it('normalizes an unrepresentable offset before it reaches storage', async () => {
    const response = await fetch(`${endpoint}?offset=${'9'.repeat(400)}`);
    expect(response.status).toBe(200);
    expect(reads).toMatchObject([{ offset: 0, limit: 20 }]);
  });

  it('retains ordinary pagination and project and platform filters', async () => {
    const response = await fetch(`${endpoint}?offset=20&limit=5&project=shared&platformSource=codex`);
    expect(response.status).toBe(200);
    expect(reads).toEqual([{ offset: 20, limit: 5, project: 'shared', platformSource: 'codex' }]);
    expect(await response.json()).toEqual({ items: [], offset: 20, limit: 5, hasMore: true });
  });

  it('keeps limits bounded and negative offsets at zero', async () => {
    for (const query of ['limit=1000', 'limit=-1&offset=-4']) {
      const response = await fetch(`${endpoint}?${query}`);
      expect(response.status).toBe(200);
      await response.json();
    }
    expect(reads).toMatchObject([{ offset: 0, limit: 100 }, { offset: 0, limit: 1 }]);
  });
});
