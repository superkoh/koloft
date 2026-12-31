import type { RepositoryInFolder } from '@core/repositoryInFolder'
import type { CheckedOut } from '@core/sessionsOnThings'
import { isGhPlatform } from '@shared/gitAccountOps'
import { serverNamed } from '@shared/githubUrl'
import { barePath } from '@shared/remoteKey'
import type { GitAccount } from '@shared/types'
import { sshTarget, trimRepoPath } from './gitSshRemotes'
import type { ScriptRunner } from './sessionWorktrees'
import { parseWorktreeEntries, type WorktreeEntry } from './workspaceOps'

const WHAT_THE_ORIGINAL_OF_A_FORK_IS_CALLED = 'upstream'
export type AccountOnAServer = Pick<GitAccount, 'platform' | 'host' | 'login'>

const ASKING_GIT_TAKES_AT_MOST_MS = 5_000
const ASKING_GIT_IN_HUNDREDS_OF_FOLDERS_TAKES_AT_MOST_MS = 20_000

const REMOTES_AND_THEIR_SERVERS_SH = `printf '%s\\n' "$(git config --get remote.pushDefault 2>/dev/null)"
printf '%s\\n' "$remotes" | while IFS= read -r remote; do
  url=$(git ls-remote --get-url "$remote" 2>/dev/null)
  case $url in
    ssh://*) server=\${url#ssh://}; server=ssh://\${server%%/*} ;;
    *://*) server= ;;
    *:*) server=\${url%%:*} ;;
    *) server= ;;
  esac
  [ -z "$server" ] ||
    server=$(ssh -G -- "$server" 2>/dev/null </dev/null | sed -n 's/^hostname //p')
  printf '%s\\t%s\\t%s\\n' "$remote" "$url" "$server"
done`

const ORIGIN_OR_EVERY_REMOTE_SH = `remotes=origin
git config --get remote.origin.url >/dev/null 2>&1 || remotes=$(git remote 2>/dev/null)`

const TOLD = '0'
const NO_REPOSITORY = '2'
const A_CLONE = 'clone'
const A_LINKED_WORKTREE = 'linked'

const REPOSITORIES_IN_A_FOLDER_SH = `cd "$1" 2>/dev/null || exit 1
its_repository() (
  says=$(LC_ALL=C git rev-parse --git-dir 2>&1) || case $says in
    *'not a git repository (or any'*) exit ${NO_REPOSITORY} ;;
    *) exit 1 ;;
  esac
  ${ORIGIN_OR_EVERY_REMOTE_SH}
  ${REMOTES_AND_THEIR_SERVERS_SH}
)
answer() { printf '%s\\0%s\\0%s\\0%s\\0' "$@"; }
says=$(its_repository)
case $? in
  ${TOLD}) answer ${A_CLONE} '' ${TOLD} "$says"; exit 0 ;;
  ${NO_REPOSITORY}) ;;
  *) exit 1 ;;
esac
for inside in */ .[!.]*/; do
  [ -e "./$inside.git" ] || continue
  if [ -d "./$inside.git" ]; then it_is=${A_CLONE}; else it_is=${A_LINKED_WORKTREE}; fi
  says=$(cd "./$inside" && its_repository)
  answer $it_is "\${inside%/}" "$?" "$says"
done
exit 0`

const ITS_REMOTES_SH = `cd "$1" 2>/dev/null || exit 1
${ORIGIN_OR_EVERY_REMOTE_SH}
${REMOTES_AND_THEIR_SERVERS_SH}`

// PLATFORM§30
const WHERE_ITS_BRANCH_IS_PUSHED_SH = `cd "$1" 2>/dev/null || exit 0
ref=$(git symbolic-ref -q HEAD 2>/dev/null) ||
  ref=$(cat "$(git rev-parse --git-path rebase-merge/head-name)" \\
    "$(git rev-parse --git-path rebase-apply/head-name)" 2>/dev/null)
case $ref in
  refs/heads/*) name=\${ref#refs/heads/} ;;
  *) exit 0 ;;
esac
of_branch() { git config --get "branch.$name.$1" 2>/dev/null; }
follows=$(of_branch remote)
merge=$(of_branch merge)
own_push=$(of_branch pushRemote)
push=\${own_push:-$(git config --get remote.pushDefault 2>/dev/null)}
${ORIGIN_OR_EVERY_REMOTE_SH}
go_where_it_was_pushed() {
  [ -n "$push" ] && git show-ref -q --verify "refs/remotes/$push/$name" && remotes=$push
}
its_commits_were_pushed_as() {
  pushed=$(git log -g --format='%H %gs' "refs/remotes/$follows/$1" 2>/dev/null |
    sed -n 's/ update by push$//p')
  [ -n "$pushed" ] && git log -g --format='%H %gs' "refs/heads/$name" 2>/dev/null |
    grep -vE '^[0-9a-f]+ ([bB]ranch: |reset: |(pull|merge).*: Fast-forward$)' | cut -d ' ' -f 1 | grep -qxF -e "$pushed"
}
case "$follows $merge" in
  ' '* | '. '* | *' ') go_where_it_was_pushed ;;
  *' refs/pull/'*/head)
    name=\${merge#refs/pull/}
    name=pr-\${name%/head}
    remotes=$follows ;;
  *" refs/heads/$name")
    remotes=$follows
    go_where_it_was_pushed ;;
  *)
    theirs=\${merge#refs/heads/}
    go_where_it_was_pushed
    if case $own_push in *:*) [ "$own_push" = "$follows" ] ;; *) false ;; esac || {
      ! git show-ref -q --verify "refs/remotes/$remotes/$name" && its_commits_were_pushed_as "$theirs"
    }; then
      name=$theirs
      remotes=$follows
    fi ;;
esac
printf '%s\\n' "$name"
${REMOTES_AND_THEIR_SERVERS_SH}`

// PLATFORM§32
const SLASH_BEFORE_THE_OWNER_IN_AN_SSH_ADDRESS = /^([^/:]+:)\/(?!\/)/

function repoOnItsServer(
  url: string,
  hostname: string,
  accounts: AccountOnAServer[]
): string | null {
  const ssh = sshTarget(url.replace(SLASH_BEFORE_THE_OWNER_IN_AN_SSH_ADDRESS, '$1'))
  if (!ssh && !URL.canParse(url)) return null
  const written = ssh?.dest.slice(ssh.dest.indexOf('@') + 1).toLowerCase()
  const isAServerOfAnAccount = accounts.some(({ host }) => host.toLowerCase() === written)
  const { host, pathname } = ssh
    ? { host: isAServerOfAnAccount ? written : hostname || written, pathname: ssh.path }
    : new URL(url)
  const repo = trimRepoPath(pathname)
  return host && repo ? `${serverNamed(host)}/${repo}` : null
}

const ON_NO_SERVER = ''

interface RemoteOfAClone {
  name: string
  repo: string
}

export interface OwnRemote extends RemoteOfAClone {
  mayBePushedTo: boolean
}

export interface RemotesOfAClone {
  own: OwnRemote | undefined
  repos: string[]
}

function itsOwnRemote(
  remotes: RemoteOfAClone[],
  pushDefault: string,
  accounts: AccountOnAServer[]
): OwnRemote | undefined {
  const isUnder = (places: string[], repo: string): boolean =>
    places.some((place) => repo.toLowerCase().startsWith(`${place.toLowerCase()}/`))
  const onGithub = accounts.filter(({ platform }) => isGhPlatform(platform))
  const myPlaces = onGithub.map(({ host, login }) => `${serverNamed(host)}/${login}`)
  const githubServers = ['github.com', ...onGithub.map(({ host }) => serverNamed(host))]
  const isMine = ({ repo }: RemoteOfAClone): boolean => isUnder(myPlaces, repo)
  const isOnGithub = ({ repo }: RemoteOfAClone): boolean => isUnder(githubServers, repo)
  const isPushedTo = ({ name }: RemoteOfAClone): boolean => name === pushDefault
  const isNotTheOriginal = ({ name }: RemoteOfAClone): boolean =>
    name !== WHAT_THE_ORIGINAL_OF_A_FORK_IS_CALLED
  const known = (its: RemoteOfAClone): OwnRemote => ({
    ...its,
    mayBePushedTo: isMine(its) || isPushedTo(its)
  })
  if (remotes.length < 2) return remotes[0] && known(remotes[0])
  let left = remotes
  for (const fits of [isMine, isOnGithub, isPushedTo, isNotTheOriginal]) {
    const fitting = left.filter(fits)
    if (fitting.length) left = fitting
  }
  const [its] = left
  const isTheOnlyOne = left.every(({ repo }) => repo.toLowerCase() === its.repo.toLowerCase())
  const mayBeCounted = [isMine, isPushedTo, isNotTheOriginal].some((fits) => fits(its))
  return isTheOnlyOne && mayBeCounted ? known(its) : undefined
}

function remotesSaidBy([pushDefault, ...lines]: string[], accounts: AccountOnAServer[]) {
  const remotes = lines.filter(Boolean).map((line) => {
    const [name, url, hostname] = line.split('\t')
    return { name, repo: repoOnItsServer(url, hostname, accounts) ?? ON_NO_SERVER }
  })
  return {
    its: itsOwnRemote(remotes, pushDefault, accounts),
    hasRemotes: remotes.length > 0,
    repos: remotes.flatMap(({ repo }) => repo || [])
  }
}

function repoSaidBy(
  lines: string[],
  accounts: AccountOnAServer[]
): Pick<RepositoryInFolder, 'mayBeOneOf'> & { repo: string | null } {
  const { its, hasRemotes, repos } = remotesSaidBy(lines, accounts)
  if (its || !hasRemotes) return { repo: its?.repo || null }
  return { repo: null, mayBeOneOf: repos }
}

export async function remotesOfAClone(
  dir: string,
  machine: ScriptRunner,
  accounts: AccountOnAServer[]
): Promise<RemotesOfAClone | undefined> {
  const said = await machine.runScript(ITS_REMOTES_SH, [barePath(dir)], ASKING_GIT_TAKES_AT_MOST_MS)
  if (said === null) return undefined
  const { its, repos } = remotesSaidBy(said.split('\n'), accounts)
  return { own: its?.repo ? its : undefined, repos }
}

export async function repositoriesInFolder(
  dir: string,
  machine: ScriptRunner,
  accounts: AccountOnAServer[]
): Promise<RepositoryInFolder[] | undefined> {
  const said = await machine.runScript(
    REPOSITORIES_IN_A_FOLDER_SH,
    [barePath(dir)],
    ASKING_GIT_IN_HUNDREDS_OF_FOLDERS_TAKES_AT_MOST_MS
  )
  if (said === null) return undefined
  const answers = [...said.matchAll(/([^\0]*)\0([^\0]*)\0([^\0]*)\0([^\0]*)\0/g)]
  return answers
    .map(([, itIs, folder, status, says]) => {
      const isKnown = status === TOLD || status === NO_REPOSITORY
      const said = isKnown ? repoSaidBy(says.split('\n'), accounts) : { repo: undefined }
      const isNamedAfterIt = !!said.repo?.toLowerCase().endsWith(`/${folder.toLowerCase()}`)
      const isClone = itIs === A_CLONE
      return { its: { folder, ...said }, place: Number(!isClone) * 2 + Number(!isNamedAfterIt) }
    })
    .sort((a, b) => a.place - b.place)
    .map(({ its }) => its)
}

export async function worktreesOf(
  dir: string,
  machine: ScriptRunner
): Promise<WorktreeEntry[] | undefined> {
  const said = await machine.runScript(
    'cd "$1" && git worktree list --porcelain',
    [barePath(dir)],
    ASKING_GIT_TAKES_AT_MOST_MS
  )
  return said === null ? undefined : parseWorktreeEntries(said)
}

export async function checkedOutBranchOf(
  dir: string,
  machine: ScriptRunner,
  accounts: AccountOnAServer[]
): Promise<CheckedOut | null | undefined> {
  const said = await machine.runScript(
    WHERE_ITS_BRANCH_IS_PUSHED_SH,
    [barePath(dir)],
    ASKING_GIT_TAKES_AT_MOST_MS
  )
  if (said === null) return undefined
  const [name, ...itsRepository] = said.split('\n')
  const { repo } = repoSaidBy(itsRepository, accounts)
  return name && repo ? { repo, name } : null
}
