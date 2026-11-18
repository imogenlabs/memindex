import { describe, it, expect, mock, beforeEach, afterEach, spyOn } from 'bun:test';
import type { Request, Response } from 'express';
import { logger } from '../../../../src/utils/logger.js';
import * as observerHealth from '../../../../src/shared/observer-health.js';
import { DataRoutes } from '../../../../src/services/worker/http/routes/DataRoutes.js';
import { getProcessRegistry, waitForSlot } from '../../../../src/supervisor/process-registry.js';
import { guardSharedProcessRegistrySingleton } from '../../../supervisor/process-registry-singleton-guard.js';

let readHealthSpy: ReturnType<typeof spyOn>;
let loggerSpies: ReturnType<typeof spyOn>[] = [];

function createMockReqRes(): {
  req: Partial<Request>;
  res: Partial<Response>;
  jsonSpy: ReturnType<typeof mock>;
  waitForJson: () => Promise<unknown>;
} {
  let resolveJson!: (body: unknown) => void;
  const jsonCalled = new Promise<unknown>(resolve => { resolveJson = resolve; });
  const jsonSpy = mock((body: unknown) => { resolveJson(body); });
  return {
    req: { path: '/api/processing-status', query: {} } as Partial<Request>,
    res: { json: jsonSpy } as unknown as Partial<Response>,
    jsonSpy,
    waitForJson: () => jsonCalled,
  };
}

guardSharedProcessRegistrySingleton('data-routes-processing-status.test.ts');

describe('DataRoutes GET /api/processing-status — parkedSessions (#2756)', () => {
  beforeEach(() => {
    loggerSpies = [
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'debug').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
      spyOn(logger, 'failure').mockImplementation(() => {}),
    ];
    readHealthSpy = spyOn(observerHealth, 'readObserverHealth').mockReturnValue(null);
  });

  afterEach(() => {
    loggerSpies.forEach(spy => spy.mockRestore());
    readHealthSpy.mockRestore();
  });

  it('reports parkedSessions: 0 alongside the existing fields when nothing is parked', async () => {
    const mockSessionManager = {
      isAnySessionProcessing: mock(() => Promise.resolve(false)),
      getTotalActiveWork: mock(() => Promise.resolve(0)),
      getAbandonedStallSessions: () => [],
    };

    const routes = new DataRoutes(
      {} as any,
      {} as any,
      mockSessionManager as any,
      {} as any,
      {} as any,
      Date.now(),
    );

    const { req, res, waitForJson } = createMockReqRes();
    (routes as any).handleGetProcessingStatus(req as Request, res as Response);

    expect(await waitForJson()).toEqual({ isProcessing: false, queueDepth: 0, parkedSessions: 0, lastSuccessfulStoreAt: null, abandonedStallSessions: [] });
  });

  it("exposes the observer's last successful store time from the health ledger (#5374)", async () => {
    readHealthSpy.mockReturnValue({
      consecutiveFailures: 0,
      failingSinceAt: null,
      lastErrorAt: null,
      lastErrorMessage: null,
      lastErrorProvider: null,
      lastSuccessAt: 1_793_895_791_087,
      quotaCooldown: null,
    });
    const mockSessionManager = {
      isAnySessionProcessing: mock(() => Promise.resolve(false)),
      getTotalActiveWork: mock(() => Promise.resolve(0)),
      getAbandonedStallSessions: () => [],
    };

    const routes = new DataRoutes(
      {} as any,
      {} as any,
      mockSessionManager as any,
      {} as any,
      {} as any,
      Date.now(),
    );

    const { req, res, waitForJson } = createMockReqRes();
    (routes as any).handleGetProcessingStatus(req as Request, res as Response);

    expect(await waitForJson()).toEqual({
      isProcessing: false, queueDepth: 0, parkedSessions: 0, abandonedStallSessions: [], lastSuccessfulStoreAt: 1_793_895_791_087,
    });
  });

  it('reports a positive parkedSessions count while a session is parked in waitForSlot, without touching isProcessing/queueDepth', async () => {
    const registry = getProcessRegistry();
    const occupantId = `sdk:processing-status-test:${Math.random().toString(36).slice(2)}`;
    registry.register(occupantId, {
      pid: process.pid,
      type: 'sdk',
      sessionId: 'processing-status-occupant',
      startedAt: new Date().toISOString(),
    });

    const parkedPromise = waitForSlot(1, undefined, 'processing-status-parked-session');

    try {
      const mockSessionManager = {
        isAnySessionProcessing: mock(() => Promise.resolve(true)),
        getTotalActiveWork: mock(() => Promise.resolve(5)),
        getAbandonedStallSessions: () => [{ sessionDbId: 8, pendingCount: 2 }],
      };

      const routes = new DataRoutes(
        {} as any,
        {} as any,
        mockSessionManager as any,
        {} as any,
        {} as any,
        Date.now(),
      );

      const { req, res, waitForJson } = createMockReqRes();
      (routes as any).handleGetProcessingStatus(req as Request, res as Response);

      expect(await waitForJson()).toEqual({ isProcessing: true, queueDepth: 5, parkedSessions: 1, lastSuccessfulStoreAt: null, abandonedStallSessions: [{ sessionDbId: 8, pendingCount: 2 }] });
    } finally {
      registry.unregister(occupantId);
      const reservation = await parkedPromise;
      reservation.release();
    }
  });
});
