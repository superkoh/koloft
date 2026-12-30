export const THE_FOLDER_ITSELF = ''

export interface RepositoryInFolder {
  folder: string
  repo: string | null | undefined
  mayBeOneOf?: string[]
}
