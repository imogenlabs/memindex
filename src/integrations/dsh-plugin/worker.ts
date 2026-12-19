import * as Api from './types.js'
import { dedupeObservations as uniqueObservations, dedupeRenderedTable as uniqueRows } from './dedupe.js'
import { verifiedWorkerAuth, WorkerIdentityError } from '../../shared/worker-auth.js'

export type WorkerLimits = {
  baseUrl: string
  timeoutMs: number
  dedupe?: boolean
}

type QueryValues = Record<string, string | number | boolean | undefined>

function queryString(values: QueryValues, names: Record<string, string> = {}): string {
  const params = new URLSearchParams()
  Object.entries(values).forEach(([key, value]) => {
    if (value !== undefined) params.set(names[key] ?? key, String(value))
  })
  return params.size ? `?${params}` : ''
}

export class WorkerClient {
  constructor(private readonly settings: WorkerLimits) {}

  search(input: Api.MemSearchRequest, cancellation?: AbortSignal): Promise<Api.MemSearchResult> {
    return this.readIndex('/api/search', queryString({ ...input }, { obsType: 'obs_type' }), cancellation)
  }

  timeline(input: Api.MemTimelineRequest, cancellation?: AbortSignal): Promise<Api.MemSearchResult> {
    const suffix = queryString({ ...input }, { depthBefore: 'depth_before', depthAfter: 'depth_after' })
    return this.readIndex('/api/timeline', suffix, cancellation)
  }

  async getObservations(input: Api.MemGetObservationsRequest, cancellation?: AbortSignal): Promise<Api.MemSearchResult> {
    if (!input.ids.length) throw new Api.MemError('Choose at least one memory id.', 'MEM_INVALID_REQUEST')
    const records = await this.exchange('/api/observations/batch', cancellation, input)
    return { items: Array.isArray(records) ? records.map(observation) : [] }
  }

  async save(input: Api.MemSaveRequest, cancellation?: AbortSignal): Promise<Api.MemSaveResult> {
    if (!input.text.trim()) throw new Api.MemError('Enter some memory text.', 'MEM_INVALID_REQUEST')
    return await this.exchange('/api/memory/save', cancellation, input) as Api.MemSaveResult
  }

  async context(input: Api.MemContextRequest, cancellation?: AbortSignal): Promise<string> {
    const projects = input.projects?.trim()
    const cwd = input.cwd?.trim()
    if (!projects && !cwd) throw new Api.MemError('Choose a project or checkout folder.', 'MEM_INVALID_REQUEST')
    const suffix = queryString({ ...input, projects: projects || undefined, cwd: cwd || undefined })
    return await this.exchange(`/api/context/inject${suffix}`, cancellation, undefined, true) as string
  }

  async sessionInit(input: Api.MemSessionInitRequest, cancellation?: AbortSignal): Promise<void> {
    await this.exchange('/api/sessions/init', cancellation, input)
  }

  async sessionSummarize(input: Api.MemSessionSummarizeRequest, cancellation?: AbortSignal): Promise<void> {
    await this.exchange('/api/sessions/summarize', cancellation, input)
  }

  private async readIndex(route: string, suffix: string, cancellation?: AbortSignal): Promise<Api.MemSearchResult> {
    const payload = await this.exchange(`${route}${suffix}`, cancellation)
    const envelope = recordOf(payload)
    const rows = Array.isArray(payload) ? payload : Array.isArray(envelope.items) ? envelope.items : []
    const blocks = Array.isArray(envelope.content) ? envelope.content : []
    const text = blocks.flatMap(block => {
      const data = recordOf(block)
      return data.type === 'text' && typeof data.text === 'string' ? [data.text] : []
    })
    let items = rows.map(observation)
    let content = text.length ? text.join('\n') : undefined
    if (this.settings.dedupe !== false) {
      items = uniqueObservations(items)
      if (content !== undefined) content = uniqueRows(content)
    }
    return content === undefined ? { items } : { items, content }
  }

  private async exchange(route: string, cancellation?: AbortSignal, body?: unknown, plain = false): Promise<unknown> {
    if (cancellation?.aborted) throw new Api.MemError('Memory operation cancelled.', 'MEM_ABORTED')
    const controller = new AbortController()
    const cancel = () => controller.abort(cancellation?.reason)
    cancellation?.addEventListener('abort', cancel, { once: true })
    let expired = false
    const timer = this.settings.timeoutMs > 0 ? setTimeout(() => {
      expired = true
      controller.abort()
    }, this.settings.timeoutMs) : undefined
    try {
      const options: RequestInit = { signal: controller.signal, method: body === undefined ? 'GET' : 'POST' }
      // Bun before 1.4 can resend a POST when a reused socket closes before the reply.
      if (options.method === 'POST') options.keepalive = false
      if (body !== undefined) {
        options.headers = { 'Content-Type': 'application/json' }
        options.body = JSON.stringify(body)
      }
      const url = this.settings.baseUrl.replace(/\/+$/u, '') + route
      const response = await fetch(url, await verifiedWorkerAuth(url, options, { signal: controller.signal }))
      if (!response.ok) {
        const detail = await response.text()
        throw new Api.MemError(`Worker HTTP ${response.status}: ${detail.substring(0, 500)}`, 'MEM_PROVIDER_ERROR')
      }
      if (plain) return await response.text()
      const result: unknown = await response.json()
      const envelope = recordOf(result)
      if (envelope.isError === true) {
        const blocks = Array.isArray(envelope.content) ? envelope.content : []
        const message = blocks.flatMap(block => {
          const item = recordOf(block)
          return item.type === 'text' && typeof item.text === 'string' ? [item.text] : []
        }).join('\n')
        throw new Api.MemError(message.slice(0, 500) || 'memory worker returned an error', 'MEM_PROVIDER_ERROR')
      }
      return result
    } catch (failure) {
      if (expired) throw new Api.MemError(`Memory operation exceeded ${this.settings.timeoutMs} ms.`, 'MEM_TIMEOUT')
      if (cancellation?.aborted) throw new Api.MemError('Memory operation cancelled.', 'MEM_ABORTED')
      if (failure instanceof Api.MemError) throw failure
      if (failure instanceof WorkerIdentityError) throw new Api.MemError(failure.message, 'MEM_PROVIDER_ERROR', { cause: failure })
      const reason = failure instanceof Error ? failure.message : String(failure)
      throw new Api.MemError(`Unable to read the memory worker: ${reason}`, 'MEM_PROVIDER_ERROR', { cause: failure })
    } finally {
      clearTimeout(timer)
      cancellation?.removeEventListener('abort', cancel)
    }
  }
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function decode(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) as unknown } catch { return undefined }
}

const stringFields = {
  memory_session_id: 'memorySessionId', type: 'type', project: 'project', subtitle: 'subtitle',
  text: 'text', narrative: 'narrative', created_at: 'createdAt', content_hash: 'contentHash',
  generated_by_model: 'generatedByModel', merged_into_project: 'mergedIntoProject', agent_type: 'agentType',
  agent_id: 'agentId', origin_device_id: 'originDeviceId', origin_local_id: 'originLocalId', sync_rev: 'syncRev',
} as const
const numberFields = {
  created_at_epoch: 'createdAtEpoch', prompt_number: 'promptNumber', discovery_tokens: 'discoveryTokens',
  relevance_count: 'relevanceCount', synced_at: 'syncedAt',
} as const
const listFields = { facts: 'facts', concepts: 'concepts', files_read: 'filesRead', files_modified: 'filesModified' } as const

function observation(payload: unknown): Api.MemObservation {
  const source = recordOf(payload)
  const numericId = Number(source.id)
  const result: Record<string, unknown> = {
    id: Number.isFinite(numericId) ? numericId : 0,
    title: typeof source.title === 'string' ? source.title : '',
  }
  Object.entries(stringFields).forEach(([column, field]) => {
    if (typeof source[column] === 'string') result[field] = source[column]
  })
  Object.entries(numberFields).forEach(([column, field]) => {
    const value = source[column] ?? source[field]
    if (typeof value === 'number' && Number.isFinite(value)) result[field] = value
  })
  Object.entries(listFields).forEach(([column, field]) => {
    const value = decode(source[column])
    if (Array.isArray(value)) result[field] = value.filter(entry => typeof entry === 'string')
  })
  const metadata = decode(source.metadata)
  if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) result.metadata = metadata
  return result as Api.MemObservation
}
