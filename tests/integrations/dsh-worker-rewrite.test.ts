import { afterEach, describe, expect, it } from 'bun:test'
import { WorkerClient } from '../../src/integrations/dsh-plugin/worker.js'
import { dedupeObservations, dedupeRenderedTable } from '../../src/integrations/dsh-plugin/dedupe.js'
import { answeringWorkerChallenge } from '../helpers/worker-identity.js'

const fetchBeforeTest = globalThis.fetch
afterEach(() => { globalThis.fetch = fetchBeforeTest })

describe('DSH worker request boundaries', () => {
  it('reports the request deadline when the response body stalls', async () => {
    globalThis.fetch = answeringWorkerChallenge(async (_url, options) => ({
      ok: true,
      json: () => new Promise((_resolve, reject) => {
        options!.signal!.addEventListener('abort', () => reject(options!.signal!.reason), { once: true })
      }),
    } as Response)) as typeof fetch
    const client = new WorkerClient({ baseUrl: 'http://127.0.0.1:39999', timeoutMs: 10 })
    await expect(client.search({ query: 'deadline' })).rejects.toMatchObject({ code: 'MEM_TIMEOUT' })
  })

  it('classifies cancellation after dispatch as an aborted request', async () => {
    const caller = new AbortController()
    globalThis.fetch = answeringWorkerChallenge(async (_url, options) => {
      const pending = new Promise<Response>((_resolve, reject) => {
        options!.signal!.addEventListener('abort', () => reject(options!.signal!.reason), { once: true })
      })
      caller.abort()
      return pending
    }) as typeof fetch
    const client = new WorkerClient({ baseUrl: 'http://127.0.0.1:39999', timeoutMs: 1000 })
    await expect(client.context({ projects: 'test' }, caller.signal)).rejects.toMatchObject({ code: 'MEM_ABORTED' })
  })
})

describe('DSH duplicate boundaries', () => {
  it('retains observations whose matching words occupy different fields', () => {
    const rows = [{ id: 1, title: 'checkouts', text: 'distinct' }, { id: 2, title: 'checkouts', narrative: 'distinct' }]
    expect(dedupeObservations(rows).map(row => row.id)).toEqual([1, 2])
  })

  it('retains ordinary markdown rows that are not observation indexes', () => {
    const table = '| A | B | Shared |\n| C | D | Shared |'
    expect(dedupeRenderedTable(table)).toBe(table)
  })
})
