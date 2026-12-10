import { expect, mock, test } from 'bun:test';
import { SearchRoutes } from '../../../../src/services/worker/http/routes/SearchRoutes.js';

test('semantic query parameters recall context when the request has no body', async () => {
  const search = mock(async () => ({ observations: [{ id: 1, title: 'Query memory', narrative: 'Remember this detail' }] }));
  const routes = new SearchRoutes({ search } as any);
  const json = mock(() => {});
  await (routes as any).handleSemanticContext({
    query: { q: 'Find the remembered detail from this project' },
    get: () => undefined,
  }, { json });
  expect(search).toHaveBeenCalledTimes(1);
  expect(json.mock.calls[0][0]).toMatchObject({ count: 1 });
});
