import type { CheckedOut } from '@core/sessionsOnThings'
import { serverNamed } from '@shared/githubUrl'
import { barePath } from '@shared/remoteKey'
import { sshSetting } from './gitClues'
import { sshTarget, trimRepoPath } from './gitSshRemotes'
import type { ScriptRunner } from './sessionWorktrees'

const ASKING_GIT_TAKES_AT_MOST_MS = 5_000

// PLATFORM§30
const BRANCH_REMOTE_AND_SSH_SETTINGS_SH = `cd "$1" 2>/dev/null || exit 0
branch=$(git symbolic-ref -q HEAD 2>/dev/null) ||
  branch=$(cat "$(git rev-parse --git-path rebase-merge/head-name)" \\
    "$(git rev-parse --git-path rebase-apply/head-name)" 2>/dev/null)
url=$(git remote get-url origin 2>/dev/null) || url=$(git remote get-url "$(git remote)" 2>/dev/null)
printf '%s\\n' "$branch" "$url"
case $url in
  ssh://*) server=\${url#ssh://}; server=ssh://\${server%%/*} ;;
  *://*) exit 0 ;;
  *:*) server=\${url%%:*} ;;
  *) exit 0 ;;
esac
ssh -G -- "$server" 2>/dev/null || exit 0`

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

const BRANCH_REF = 'refs/heads/'

export async function checkedOutBranchOf(
  dir: string,
  machine: ScriptRunner
): Promise<CheckedOut | null | undefined> {
  const said = await machine.runScript(
    BRANCH_REMOTE_AND_SSH_SETTINGS_SH,
    [barePath(dir)],
    ASKING_GIT_TAKES_AT_MOST_MS
  )
  if (said === null) return undefined
  const [ref, url = '', ...sshG] = said.split('\n')
  const repo = repoOnItsServer(url, sshG.join('\n'))
  return ref.startsWith(BRANCH_REF) && repo ? { repo, name: ref.slice(BRANCH_REF.length) } : null
}
