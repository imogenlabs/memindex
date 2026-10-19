// Public values exchanged by the DeepSeek adapter and the MemIndex worker.
export class MemError extends Error {
  constructor(message: string, public readonly code: string, details?: ErrorOptions) {
    super(message, details)
    this.name = 'MemError'
  }
}

type OptionalStrings<K extends string> = { readonly [P in K]?: string }
type OptionalNumbers<K extends string> = { readonly [P in K]?: number }

export type MemObservation = {
  readonly id: number
  readonly title: string
  readonly metadata?: Readonly<Record<string, unknown>>
  readonly facts?: ReadonlyArray<string>
  readonly concepts?: ReadonlyArray<string>
  readonly filesRead?: ReadonlyArray<string>
  readonly filesModified?: ReadonlyArray<string>
} & OptionalStrings<
  | 'type' | 'project' | 'subtitle' | 'text' | 'narrative'
  | 'memorySessionId' | 'createdAt' | 'contentHash' | 'generatedByModel'
  | 'mergedIntoProject' | 'agentType' | 'agentId' | 'originDeviceId'
  | 'originLocalId' | 'syncRev'
> & OptionalNumbers<'createdAtEpoch' | 'promptNumber' | 'discoveryTokens' | 'relevanceCount' | 'syncedAt'>

export type MemSearchRequest = OptionalStrings<
  'project' | 'platformSource' | 'type' | 'obsType' | 'dateStart' | 'dateEnd'
> & OptionalNumbers<'limit' | 'offset'> & {
  readonly query: string
  readonly orderBy?: 'date_asc' | 'date_desc'
}

export type MemTimelineRequest = OptionalStrings<'query' | 'project' | 'platformSource'> &
  OptionalNumbers<'anchor' | 'depthBefore' | 'depthAfter'>

export type MemSearchResult = {
  readonly items: ReadonlyArray<MemObservation>
  readonly content?: string
}

export type MemGetObservationsRequest = OptionalStrings<'project'> & { readonly ids: ReadonlyArray<number> }

export type MemSaveRequest = OptionalStrings<'title' | 'project'> & {
  readonly text: string
  readonly metadata?: Readonly<Record<string, unknown>>
}

export type MemSaveResult = {
  readonly success: true
  readonly id: number
  readonly title: string
  readonly project: string
  readonly message: string
}

export type MemContextRequest = OptionalStrings<'cwd' | 'projects' | 'platformSource'> & {
  readonly full?: boolean
  readonly colors?: boolean
}

export type MemSessionInitRequest = OptionalStrings<'project' | 'prompt' | 'platformSource' | 'customTitle'> & {
  readonly contentSessionId: string
}

export type MemSessionSummarizeRequest = OptionalStrings<'project' | 'platformSource'> & {
  readonly contentSessionId: string
}
