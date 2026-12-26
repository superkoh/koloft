export interface CheckedOut {
  repo: string
  name: string
}

export interface ThingRef {
  id: string
  branches?: CheckedOut[]
}

export interface SessionsOnThings {
  ready(): boolean
  on(things: ThingRef[]): Promise<Set<string>>
  onChanged(listener: () => void): () => void
}
