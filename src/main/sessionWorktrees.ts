import fs from 'fs'
import path from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { worktreeRegisteredAt, type GitOut } from '@core/worktree'
import { worktreeHomeOf } from '@shared/cronNames'
import { barePath } from '@shared/remoteKey'
import { SESSION_WORKTREES_FOLDER } from '@shared/worktreeName'
import type { ProjectInfo } from '@shared/types'
import { gitIgnoredAmong } from './gitIgnored'
import { GIT_TIMEOUT_MS } from './gitStatus'
import { GIT_STEP_TIMEOUT_MS } from './gitSteps'
import type { Machine } from './host/machine'
import { projectInfoFor, realpathSafe } from './projectInfo'
import { gaveNoAnswer, machineOutOfReach, problemOf, sshLinkBroke } from './remote/ssh'
import {
  dirExistsSync,
  LinkLostWhileMakingAWorktree,
  MachineOutOfReach,
  worktreeFolderAround,
  worktreeHomeRoot
} from './resumePlan'

const execFileAsync = promisify(execFile)

export type ScriptRunner = Pick<Machine, 'runScript'>

export interface TreeIo {
  git(cwd: string, args: string[]): Promise<string>
  exists(p: string): Promise<boolean>
  real(p: string): string
  keyed(listed: string): string
  machine: Pick<Machine, 'sh' | 'runScript'> | undefined
}

async function git(cwd: string, args: string[]): Promise<string> {
  const result = await execFileAsync('git', ['-C', cwd, ...args], { maxBuffer: 4 * 1024 * 1024 })
  return result.stdout.trimEnd()
}

export const TREE_IO_ON_THIS_MAC: TreeIo = {
  git,
  exists: async (p) => fs.existsSync(p),
  real: (p) => fs.realpathSync(p),
  keyed: (listed) => path.resolve(listed),
  machine: undefined
}

const INCLUDES_NOT_COPIED = '[koloft] could not copy the .worktreeinclude files into'
const COPY_INCLUDES_SH = `root=$1 tree=$2
[ -f "$root/.worktreeinclude" ] || exit 0
git -C "$root" ls-files -z --others --ignored --exclude-from="$root/.worktreeinclude" \\
  -- . ':(exclude)${SESSION_WORKTREES_FOLDER}' |
  git -C "$root" check-ignore -z --stdin |
  xargs -0 sh -c 'root=$1 tree=$2; shift 2
for rel do
  [ -f "$root/$rel" ] && [ ! -L "$root/$rel" ] && [ ! -e "$tree/$rel" ] || continue
  to=$tree/$rel
  { [ -d "\${to%/*}" ] || mkdir -p "\${to%/*}"; } && cp "$root/$rel" "$to" || exit 1
done' sh "$root" "$tree"`

const RM_TRIES_WHILE_A_STOPPED_CHECKOUT_STILL_WRITES = 10
// PLATFORM§30
const IS_NO_WORKTREE_SH = `is_no_worktree() {
  [ -e "$1/.git" ] || return 0
  [ -f "$1/.git" ] || return 1
  gitdir=$(sed -n 's/^gitdir: //p' "$1/.git")
  [ -n "$gitdir" ] && (cd "$1" && [ ! -e "$gitdir" ])
}`
const IS_A_HALF_MADE_WORKTREE_SH = `${IS_NO_WORKTREE_SH}
[ -d "$1" ] && is_no_worktree "$1"`

// PLATFORM§30
function isNoWorktree(tree: string): boolean {
  let dotGit: string
  try {
    dotGit = fs.readFileSync(path.join(tree, '.git'), 'utf8')
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
  }
  const gitdir = /^gitdir: (.+)$/m.exec(dotGit)?.[1]
  return !!gitdir && !fs.existsSync(path.resolve(realpathSafe(tree), gitdir))
}

const NOTHING_CAN_BE_HIDDEN_THERE_SH = `there=$1
while [ ! -e "$there" ]; do there=$(dirname "$there"); done
[ "$there" != "$1" ] && [ -x "$there" ]`
const SAYS_NOTHING_IS_THERE = new Set(['ENOENT', 'ENOTDIR'])

export async function isGone(folder: string, machine?: Pick<Machine, 'sh'>): Promise<boolean> {
  const dir = barePath(folder)
  if (!machine)
    return fs.promises.stat(dir).then(
      () => false,
      (error: NodeJS.ErrnoException) => SAYS_NOTHING_IS_THERE.has(error.code ?? '')
    )
  const r = await machine.sh(NOTHING_CAN_BE_HIDDEN_THERE_SH, [dir], { timeoutMs: GIT_TIMEOUT_MS })
  if (sshLinkBroke(r)) throw new Error(problemOf(r))
  return r.code === 0
}

function isGoneOrItsDotGitIsBroken(tree: string): boolean {
  try {
    fs.accessSync(path.join(tree, '.git'), fs.constants.R_OK)
    return isNoWorktree(tree)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT' || !dirExistsSync(tree)
  }
}

export function projectInfoToCloseOnThisMac(dir: string): ProjectInfo {
  const tree = worktreeFolderAround(dir)
  const root = tree && worktreeHomeRoot(tree)
  if (!root || !dirExistsSync(root) || !isGoneOrItsDotGitIsBroken(tree)) return projectInfoFor(dir)
  return { root, treeRoot: tree, worktreeName: path.basename(tree) }
}

export async function isAHalfMadeWorktree(
  worktreePath: string,
  machine?: Pick<Machine, 'sh'>
): Promise<boolean> {
  const tree = barePath(worktreePath)
  if (!machine) return dirExistsSync(tree) && isNoWorktree(tree)
  const r = await machine.sh(IS_A_HALF_MADE_WORKTREE_SH, [tree], { timeoutMs: GIT_TIMEOUT_MS })
  if (gaveNoAnswer(r)) throw new MachineOutOfReach()
  return r.code === 0
}

// PLATFORM§30
const IS_IT_STILL_REGISTERED_SH = `root=$1
tree=$(cd "$2" && pwd -P) || exit 1
shift 2
common=$(cd "$root" && cd "$(git rev-parse --git-common-dir)" && pwd -P) || exit 1
registered=
for entry in "$common"/worktrees/*; do
  names=$(cd "$entry" 2>/dev/null && cd "$(dirname "$(cat gitdir)")" 2>/dev/null && pwd -P)
  [ "$names" = "$tree" ] && registered=$entry
done`
// PLATFORM§30
const PUT_BACK_THE_MISSING_FILES_SH = `${IS_IT_STILL_REGISTERED_SH}
for commit do :; done
index=$(mktemp -d) || exit 1
trap 'rm -rf "$index"' EXIT
gitdir=\${registered:-$common}
in_tree() { GIT_INDEX_FILE="$index/index" git -C "$tree" --git-dir="$gitdir" --work-tree=. "$@"; }
if [ -n "$registered" ]; then cp "$registered/index" "$index/index"
else in_tree read-tree -m "$commit"; fi || exit 1
still_missing() { in_tree ls-files --deleted; }
missing=$(still_missing) || exit 1
while [ -n "$missing" ]; do
  before=$missing
  said=$(in_tree checkout-index -a -q 2>&1)
  missing=$(still_missing) && [ "$missing" != "$before" ] || { printf '%s' "$said"; exit 1; }
done`
// PLATFORM§30
const REGISTER_THE_WORKTREE_AGAIN_SH = `${IS_IT_STILL_REGISTERED_SH}
beside=$(dirname "$tree")/.koloft-refill/$(basename "$tree")
clear_beside() {
  git -C "$root" worktree remove --force "$beside"
  rm -rf "$beside"
  rmdir "$(dirname "$beside")"
} 2>/dev/null
register() {
  git -C "$root" -c worktree.useRelativePaths=false worktree add --no-checkout "$beside" "$@" &&
    git -C "$tree" --git-dir="$beside/.git" --work-tree=. reset -q &&
    registered=$(git -C "$beside" rev-parse --absolute-git-dir) &&
    printf '%s\\n' "$tree/.git" > "$registered/gitdir" &&
    mv -f "$beside/.git" "$tree/.git"
}
clear_beside
if [ -n "$registered" ]; then
  printf 'gitdir: %s\\n' "$registered" > "$tree/.git"
  exit
fi
dead_link=$(cat "$tree/.git" 2>/dev/null)
rm -f "$tree/.git"
register "$@" && made=0 || made=1
clear_beside
[ $made = 0 ] || [ -z "$dead_link" ] || printf '%s\\n' "$dead_link" > "$tree/.git"
exit $made`

const MADE = 'made'
const THERE = 'there'
const FAILED = 'failed'
// PLATFORM§30
const MAKE_OR_REFILL_THE_WORKTREE_SH = `${IS_NO_WORKTREE_SH}
put_back_the_missing_files() (
${PUT_BACK_THE_MISSING_FILES_SH}
)
register_the_worktree_again() (
${REGISTER_THE_WORKTREE_AGAIN_SH}
)
copy_the_includes() (
[ -n "$copies_includes" ] || exit 0
${COPY_INCLUDES_SH}
)
drop_what_the_stopped_add_left() {
  i=0
  while [ -d "$tree" ] && is_no_worktree "$tree"; do
    [ $i -ge ${RM_TRIES_WHILE_A_STOPPED_CHECKOUT_STILL_WRITES} ] && return
    i=$((i + 1)); rm -rf "$tree" 2>/dev/null || sleep 1
  done
}
root=$1 tree=$2 branch=$3 base=$4 rebuild=$5 copies_includes=$6
if [ -z "$branch" ]; then set -- --detach "$base"
elif [ -n "$rebuild" ] && git -C "$root" show-ref --verify --quiet "refs/heads/$branch"; then set -- "$branch"
else set -- -b "$branch" "$base"; fi
if [ -d "$tree" ]; then
  if [ -z "$rebuild" ] || ! is_no_worktree "$tree"; then echo ${THERE}
  elif said=$(put_back_the_missing_files "$root" "$tree" "$@" 2>&1) && {
    not_copied=$(copy_the_includes "$root" "$tree" 2>&1)
    said=$(register_the_worktree_again "$root" "$tree" "$@" 2>&1)
  }; then printf '${MADE}\\n%s' "$not_copied"
  else printf '${FAILED}\\n%s' "\${said:-The files missing from the worktree could not be put back}"; fi
  exit 0
fi
git -C "$root" worktree remove "$tree" 2>/dev/null
if ! said=$(mkdir -p "$(dirname "$tree")" 2>&1 && mkdir "$tree" 2>&1); then printf '${FAILED}\\n%s' "$said"
elif said=$(git -C "$root" worktree add "$tree" "$@" 2>&1); then
  printf '${MADE}\\n%s' "$(copy_the_includes "$root" "$tree" 2>&1)"
else drop_what_the_stopped_add_left; printf '${FAILED}\\n%s' "$said"; fi`
const CHECKOUT_OF_A_HUGE_REPO_FITS_IN_MS = 5 * GIT_STEP_TIMEOUT_MS
const COPY_OF_HUGE_INCLUDES_FITS_IN_MS = 5 * GIT_STEP_TIMEOUT_MS

export const THIS_MAC: ScriptRunner = {
  runScript: (script, args, timeoutMs) =>
    execFileAsync('sh', ['-c', script, 'sh', ...args], { timeout: timeoutMs }).then(
      (r) => r.stdout,
      () => null
    )
}

const tellingALostLink = (machine: Pick<Machine, 'sh'>): ScriptRunner => ({
  runScript: async (script, args, timeoutMs) => {
    const r = await machine.sh(script, args, { timeoutMs })
    if (machineOutOfReach(r)) throw new LinkLostWhileMakingAWorktree()
    return r.code === 0 ? r.stdout.toString('utf8') : null
  }
})

export async function makeOrRefillWorktree(
  root: string,
  worktreePath: string,
  on: { branch: string | null; base: string; rebuild: boolean },
  machine?: Pick<Machine, 'sh'>
): Promise<typeof MADE | typeof THERE> {
  const answer = await (machine ? tellingALostLink(machine) : THIS_MAC).runScript(
    MAKE_OR_REFILL_THE_WORKTREE_SH,
    [
      barePath(root),
      barePath(worktreePath),
      on.branch ?? '',
      on.base,
      on.rebuild ? '1' : '',
      machine ? '1' : ''
    ],
    CHECKOUT_OF_A_HUGE_REPO_FITS_IN_MS + (machine ? COPY_OF_HUGE_INCLUDES_FITS_IN_MS : 0)
  )
  if (answer === null) throw new Error('No answer came back while the worktree was being made')
  const [outcome, ...rest] = answer.split('\n')
  const why = rest.join('\n').trim()
  if (outcome !== MADE && outcome !== THERE) throw new Error(why)
  if (why) console.error(INCLUDES_NOT_COPIED, worktreePath, why)
  if (outcome === MADE && !machine) await copyWorktreeIncludes(root, worktreePath)
  return outcome
}

const BRANCH_PREFIX = 'worktree-'

async function commitsBeyond(
  git: GitOut,
  root: string,
  tip: string,
  refs: string[]
): Promise<boolean> {
  const missing = ['rev-list', '--ignore-missing', '-n', '1', tip, '--not', ...refs, '--']
  return (await git(root, missing)) !== ''
}

async function branchLeftFor(git: GitOut, root: string, name: string): Promise<string | undefined> {
  const asked = `${BRANCH_PREFIX}${name}`
  const listed = await git(
    root,
    ['for-each-ref', '--ignore-case', '--format=%(refname:lstrip=2)', `refs/heads/${asked}`],
    undefined,
    (_said, noAnswer) => {
      if (noAnswer) throw new MachineOutOfReach()
    }
  )
  const left = (listed ?? '').split('\n')
  return left.find((b) => b === asked) ?? left.find((b) => b.toLowerCase() === asked.toLowerCase())
}

// CC§3 PLATFORM§30
export async function reopenLeftWorktree(
  d: {
    git: GitOut
    dirExists(dir: string): Promise<boolean>
    held(tree: string): boolean
  },
  root: string,
  name: string,
  machine?: Pick<Machine, 'sh' | 'runScript'>
): Promise<{ tree: string; branch: string } | undefined> {
  const { git } = d
  const asked = `${worktreeHomeOf(root)}/${name}`
  const folderAt = async (dir: string): Promise<'gone' | 'half made' | 'there'> => {
    if (!(await d.dirExists(dir))) return 'gone'
    return (await isAHalfMadeWorktree(dir, machine)) ? 'half made' : 'there'
  }
  let folder = await folderAt(asked)
  if (folder === 'there') return undefined
  const ownBranch = await branchLeftFor(git, root, name)
  const tree = ownBranch
    ? `${worktreeHomeOf(root)}/${ownBranch.slice(BRANCH_PREFIX.length)}`
    : asked
  if (tree !== asked) {
    folder = await folderAt(tree)
    if (folder === 'there' || d.held(tree)) return undefined
  }
  const registered = await worktreeRegisteredAt(git, root, tree)
  if (!ownBranch && !registered) return undefined
  if (
    registered?.branch === null &&
    (await commitsBeyond(git, root, registered.head, ['--branches', '--remotes']))
  ) {
    const commit = registered.head.slice(0, 7)
    throw new Error(
      `Worktree ${name} was on commit ${commit}, which no branch holds. Keep it with "git branch <new name> ${commit}" and try again, or pick another name.`
    )
  }
  const checkedOutInRoot = (await git(root, ['symbolic-ref', '-q', 'HEAD']))?.trim()
  const newWorkStartsAt = [checkedOutInRoot ?? [], 'refs/remotes/origin/HEAD'].flat()
  let branch: string | undefined
  for (const left of new Set([registered?.branch, ownBranch])) {
    if (left && (await commitsBeyond(git, root, `refs/heads/${left}`, newWorkStartsAt))) {
      branch = left
      break
    }
  }
  if (registered?.locked) await git(root, ['worktree', 'unlock', barePath(tree)])
  if (!branch) {
    if (registered) await git(root, ['worktree', 'remove', barePath(tree)])
    if (!ownBranch) return undefined
    if (folder === 'gone' && (await git(root, ['branch', '-D', ownBranch])) !== null)
      return undefined
    branch = ownBranch
  }
  await makeOrRefillWorktree(root, tree, { branch, base: branch, rebuild: true }, machine)
  return { tree, branch }
}

// CC§3
export async function copyWorktreeIncludes(
  root: string,
  worktreePath: string,
  machine?: ScriptRunner
): Promise<void> {
  if (machine) {
    if (
      (await machine.runScript(COPY_INCLUDES_SH, [barePath(root), barePath(worktreePath)])) === null
    )
      console.error(INCLUDES_NOT_COPIED, worktreePath)
    return
  }
  try {
    const includeFile = path.join(root, '.worktreeinclude')
    if (!fs.existsSync(includeFile)) return
    const listed = (
      await git(root, ['ls-files', '-z', '--others', '--ignored', `--exclude-from=${includeFile}`])
    )
      .split('\0')
      .filter(Boolean)
    if (!listed.length) return
    for (const rel of await gitIgnoredAmong(root, listed)) {
      const from = path.join(root, rel)
      const to = path.join(worktreePath, rel)
      if (!fs.lstatSync(from).isFile() || fs.existsSync(to)) continue
      await fs.promises.mkdir(path.dirname(to), { recursive: true })
      await fs.promises.copyFile(from, to)
    }
  } catch (error) {
    console.error(INCLUDES_NOT_COPIED, worktreePath, error)
  }
}
