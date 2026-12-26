import type { CheckedOut } from '@core/sessionsOnThings'
import { serverNamed } from '@shared/githubUrl'
import { barePath } from '@shared/remoteKey'
import { sshSetting } from './gitClues'
import { sshTarget, trimRepoPath } from './gitSshRemotes'
import type { ScriptRunner } from './sessionWorktrees'

const ASKING_GIT_TAKES_AT_MOST_MS = 5_000

const REPO_AND_SSH_SETTINGS_SH = `url=$(git ls-remote --get-url "$remote" 2>/dev/null)
printf '%s\\n' "$url"
case $url in
  ssh://*) server=\${url#ssh://}; server=ssh://\${server%%/*} ;;
  *://*) exit 0 ;;
  *:*) server=\${url%%:*} ;;
  *) exit 0 ;;
esac
ssh -G -- "$server" 2>/dev/null || exit 0`

const ITS_MAIN_REMOTE_SH = `remote=origin
git remote get-url origin >/dev/null 2>&1 || remote=$(git remote 2>/dev/null)`

const REPO_OF_A_FOLDER_SH = `cd "$1" 2>/dev/null || exit 0
${ITS_MAIN_REMOTE_SH}
${REPO_AND_SSH_SETTINGS_SH}`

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
remote=\${push:-$remote}
case "$follows $merge" in
  ' '* | '. '* | *' ') ;;
  *' refs/pull/'*/head)
    name=\${merge#refs/pull/}
    name=pr-\${name%/head}
    remote=$follows ;;
  *" refs/heads/$name") remote=\${push:-$follows} ;;
  *)
    theirs=\${merge#refs/heads/}
    made=$(git log -g --format=%gs "refs/heads/$name" 2>/dev/null |
      grep -m 1 -E '^branch: (Created from|Reset to) ')
    case $made in *"$follows/$theirs") made=from-theirs ;; esac
    if [ "$own_push" = "$follows" ] || {
      [ "$made" != from-theirs ] &&
        ! git show-ref -q --verify "refs/remotes/$remote/$name" &&
        [ "$(git symbolic-ref -q "refs/remotes/$follows/HEAD")" != "refs/remotes/$follows/$theirs" ]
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

async function linesFrom(
  script: string,
  dir: string,
  machine: ScriptRunner
): Promise<string[] | undefined> {
  const said = await machine.runScript(script, [barePath(dir)], ASKING_GIT_TAKES_AT_MOST_MS)
  return said === null ? undefined : said.split('\n')
}

export async function repoOfFolder(
  dir: string,
  machine: ScriptRunner
): Promise<string | null | undefined> {
  const said = await linesFrom(REPO_OF_A_FOLDER_SH, dir, machine)
  if (!said) return undefined
  const [url, ...sshG] = said
  return repoOnItsServer(url, sshG.join('\n'))
}

export async function checkedOutBranchOf(
  dir: string,
  machine: ScriptRunner
): Promise<CheckedOut | null | undefined> {
  const said = await linesFrom(WHERE_ITS_BRANCH_IS_PUSHED_SH, dir, machine)
  if (!said) return undefined
  const [name, url = '', ...sshG] = said
  const repo = repoOnItsServer(url, sshG.join('\n'))
  return name && repo ? { repo, name } : null
}
