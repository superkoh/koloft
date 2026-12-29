export interface InboxRepository {
  name: string
  names: string[]
}

export const serverOfRepository = (name: string): string => name.slice(0, name.indexOf('/'))
