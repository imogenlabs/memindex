import { expect, mock, test } from 'bun:test';
import { SearchRoutes } from '../../../../src/services/worker/http/routes/SearchRoutes.js';
import { HOOK_TIMEOUTS } from '../../../../src/shared/hook-constants.js';

test('semantic context accepts the full supported session-init budget', async () => {
  let handlers: any[] = [];
  const search = mock(async () => ({ observations: [] }));
  new SearchRoutes({ search } as any).setupRoutes({
    use() {}, get() {}, post(path: string, ...chain: any[]) {
      if (path === '/api/context/semantic') handlers = chain;
    },
  } as any);
  const req = { body: { q: 'Find prior memories about the current project', budgetMs: HOOK_TIMEOUTS.SESSION_INIT_REQUEST_MAX }, query: {}, get: () => undefined };
  const res = { status: mock(() => res), json: mock(() => {}) };
  await new Promise<void>((resolve, reject) => {
    handlers[0](req, res, (error: unknown) => error ? reject(error) : resolve());
    if (res.status.mock.calls.length) resolve();
  });
  expect(res.status).not.toHaveBeenCalled();
  await handlers[1](req, res);
  expect(search).toHaveBeenCalledTimes(1);
});
