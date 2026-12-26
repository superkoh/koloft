import type { CheckedOut } from '@core/sessionsOnThings'
import { barePath } from '@shared/remoteKey'
import { sshTarget, trimRepoPath } from './gitSshRemotes'
import type { ScriptRunner } from './sessionWorktrees'

const ASKING_GIT_TAKES_AT_MOST_MS = 5_000

const SAME_SERVER: Record<string, string> = {
  'www.github.com': 'github.com',
  'ssh.github.com': 'github.com'
}

// PLATFORM§30
const BRANCH_AND_REMOTE_SH = `cd "$1" 2>/dev/null || exit 0
branch=$(git symbolic-ref -q HEAD 2>/dev/null) ||
  branch=$(cat "$(git rev-parse --git-path rebase-merge/head-name)" \\
    "$(git rev-parse --git-path rebase-apply/head-name)" 2>/dev/null)
url=$(git remote get-url origin 2>/dev/null) || url=$(git remote get-url "$(git remote)" 2>/dev/null)
case $url in
  ssh://*) server=\${url#ssh://}; server=\${server%%/*} ;;
  *://*) server= ;;
  *:*) server=\${url%%:*} ;;
  *) server= ;;
esac
server=\${server#*@}
server=\${server%%:*}
case $server in
  '' | *.*) alias_of= ;;
  *) alias_of=$(ssh -G "$server" 2>/dev/null | sed -n 's/^hostname //p') ;;
esac
printf '%s\\n' "$branch" "$url" "$alias_of"`

export function repoOnItsServer(url: string, sshAliasOf = ''): string | null {
  const ssh = sshTarget(url)
  let server: string
  let path: string
  if (ssh) {
    server = sshAliasOf || ssh.dest.slice(ssh.dest.indexOf('@') + 1)
    path = ssh.path
  } else {
    if (!URL.canParse(url)) return null
    const web = new URL(url)
    server = web.host
    path = web.pathname
  }
  server = server.toLowerCase()
  const repo = trimRepoPath(path)
  return server && repo ? `${SAME_SERVER[server] ?? server}/${repo}` : null
}

const BRANCH_REF = 'refs/heads/'

export async function checkedOutBranchOf(
  dir: string,
  machine: ScriptRunner
): Promise<CheckedOut | null | undefined> {
  const said = await machine.runScript(
    BRANCH_AND_REMOTE_SH,
    [barePath(dir)],
    ASKING_GIT_TAKES_AT_MOST_MS
  )
  if (said === null) return undefined
  const [ref = '', url = '', sshAliasOf] = said.split('\n')
  const repo = repoOnItsServer(url, sshAliasOf)
  return ref.startsWith(BRANCH_REF) && repo ? { repo, name: ref.slice(BRANCH_REF.length) } : null
}
