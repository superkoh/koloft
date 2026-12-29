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

const REPO_OF_A_FOLDER_SH = `cd "$1" 2>/dev/null || exit 1
says=$(LC_ALL=C git rev-parse --git-dir 2>&1) || case $says in
  *'not a git repository (or any'*) exit 0 ;;
  *) exit 1 ;;
esac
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
