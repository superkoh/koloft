export interface CheckedOut {
  repo: string
  name: string
}

export interface ThingRef {
  id: string
  branches?: CheckedOut[]
}

export interface SessionOnIt {
  sessionRef: string
  title: string
  hasNoTitleYet?: true
}

export interface SessionsOnThings {
  ready(): boolean
  on(things: ThingRef[]): Promise<Map<string, SessionOnIt>>
  onChanged(listener: () => void): () => void
}
