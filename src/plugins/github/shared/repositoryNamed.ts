import { serverNamed } from '@shared/githubUrl'
import { GITHUB_HOST } from './accountLabel'

const REPOSITORY = /^(?:https?:\/\/)?(?:([^/]+)\/)?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/

export function repositoryNamed(line: string): string | undefined {
  const [, server = GITHUB_HOST, name] = REPOSITORY.exec(line.toLowerCase()) ?? []
  return name && `${serverNamed(server)}/${name}`
}
