import { serverNamed } from '@shared/githubUrl'
import { GITHUB_HOST } from '../../shared/accountLabel'
import type { GithubInboxSettings } from '../../shared/settings'

const REPOSITORY = /^(?:https?:\/\/)?(?:([^/]+)\/)?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/

type Chosen = Pick<GithubInboxSettings, 'repositories' | 'repositoryLists'>

function listed({ repositories, repositoryLists }: Chosen): string[] {
  if (repositories === 'all') return []
  return repositoryLists[repositories].flatMap((line) => {
    const [, server = GITHUB_HOST, name] = REPOSITORY.exec(line.toLowerCase()) ?? []
    return name ? `${serverNamed(server)}/${name}` : []
  })
}

export function isOnAChosenRepository(thingId: string, s: Chosen): boolean {
  const its = thingId.slice(0, thingId.lastIndexOf('#')).toLowerCase()
  return listed(s).includes(its) === (s.repositories === 'only-listed')
}

export interface WhereToSearch {
  everywhere: string | null
  onMine: string | null
}

// PLATFORM§32
export function whereToSearch(s: Chosen, host: string, login: string): WhereToSearch {
  const server = `${serverNamed(host)}/`
  const names = listed(s)
    .filter((repository) => repository.startsWith(server))
    .map((repository) => repository.slice(server.length))
  if (s.repositories !== 'only-listed') {
    const notThese = names.map((name) => ` -repo:${name}`).join('')
    return { everywhere: notThese, onMine: ` user:@me${notThese}` }
  }
  const onlyOn = (some: string[]): string | null =>
    some.length ? some.map((name) => ` repo:${name}`).join('') : null
  return {
    everywhere: onlyOn(names),
    onMine: onlyOn(names.filter((name) => name.startsWith(`${login.toLowerCase()}/`)))
  }
}
