import type { RepositoryInFolder } from '@core/repositoryInFolder'
import type { CheckedOut } from '@core/sessionsOnThings'
import { serverNamed } from '@shared/githubUrl'
import { barePath } from '@shared/remoteKey'
import { sshSetting } from './gitClues'
import { sshTarget, trimRepoPath } from './gitSshRemotes'
import type { ScriptRunner } from './sessionWorktrees'
import { parseWorktreeEntries, type WorktreeEntry } from './workspaceOps'

const ASKING_GIT_TAKES_AT_MOST_MS = 5_000
const ASKING_GIT_IN_HUNDREDS_OF_FOLDERS_TAKES_AT_MOST_MS = 20_000

const REPO_AND_SSH_SETTINGS_SH = `url=$(git ls-remote --get-url "$remote" 2>/dev/null)
printf '%s\\n' "$url"
case $url in
  ssh://*) server=\${url#ssh://}; server=ssh://\${server%%/*} ;;
  *://*) exit 0 ;;
  *:*) server=\${url%%:*} ;;
  *) exit 0 ;;
esac
ssh -G -- "$server" 2>/dev/null | sed -n '/^hostname /p'`

const ITS_MAIN_REMOTE_SH = `remote=origin
git remote get-url origin >/dev/null 2>&1 || remote=$(git remote 2>/dev/null)`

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
  ${ITS_MAIN_REMOTE_SH}
  ${REPO_AND_SSH_SETTINGS_SH}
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
${ITS_MAIN_REMOTE_SH}
go_where_it_was_pushed() {
  [ -n "$push" ] && git show-ref -q --verify "refs/remotes/$push/$name" && remote=$push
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
    remote=$follows ;;
  *" refs/heads/$name")
    remote=$follows
    go_where_it_was_pushed ;;
  *)
    theirs=\${merge#refs/heads/}
    go_where_it_was_pushed
    if case $own_push in *:*) [ "$own_push" = "$follows" ] ;; *) false ;; esac || {
      ! git show-ref -q --verify "refs/remotes/$remote/$name" && its_commits_were_pushed_as "$theirs"
    }; then
      name=$theirs
      remote=$follows
    fi ;;
esac
printf '%s\\n' "$name"
${REPO_AND_SSH_SETTINGS_SH}`

export function repoOnItsServer(url: string, sshG = ''): string | null {
  const ssh = sshTarget(url)
  if (!ssh && !URL.canParse(url)) return null
  const { host, pathname } = ssh
    ? {
        host: sshSetting(sshG, 'hostname') ?? ssh.dest.slice(ssh.dest.indexOf('@') + 1),
        pathname: ssh.path
      }
    : new URL(url)
  const repo = trimRepoPath(pathname)
  return host && repo ? `${serverNamed(host)}/${repo}` : null
}

function repoSaidBy([url = '', ...sshG]: string[]): string | null {
  return repoOnItsServer(url, sshG.join('\n'))
}

export async function repositoriesInFolder(
  dir: string,
  machine: ScriptRunner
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
      const repo = isKnown ? repoSaidBy(says.split('\n')) : undefined
      const isNamedAfterIt = !!repo?.toLowerCase().endsWith(`/${folder.toLowerCase()}`)
      const isClone = itIs === A_CLONE
      return { folder, repo, place: Number(!isClone) * 2 + Number(!isNamedAfterIt) }
    })
    .sort((a, b) => a.place - b.place)
    .map(({ folder, repo }) => ({ folder, repo }))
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
  machine: ScriptRunner
): Promise<CheckedOut | null | undefined> {
  const said = await machine.runScript(
    WHERE_ITS_BRANCH_IS_PUSHED_SH,
    [barePath(dir)],
    ASKING_GIT_TAKES_AT_MOST_MS
  )
  if (said === null) return undefined
  const [name, ...itsRepository] = said.split('\n')
  const repo = repoSaidBy(itsRepository)
  return name && repo ? { repo, name } : null
}
