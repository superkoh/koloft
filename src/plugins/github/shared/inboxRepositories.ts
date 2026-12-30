export interface InboxRepository {
  name: string
  names: string[]
}

export interface CloneThatCannotBeTold {
  place: string
  mayBeOneOf: string[]
}

export interface RepositoriesOfWorkspaces {
  listed: InboxRepository[]
  cannotBeTold: CloneThatCannotBeTold[]
}

export const serverOfRepository = (name: string): string => name.slice(0, name.indexOf('/'))
