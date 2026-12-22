import fs from 'fs'
import path from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { barePath } from '@shared/remoteKey'
import { gitIgnoredAmong } from './gitIgnored'
import { GIT_STEP_TIMEOUT_MS } from './gitSteps'
import { realpathSafe } from './projectInfo'
import { dirExistsSync } from './resumePlan'

const execFileAsync = promisify(execFile)

export interface ScriptRunner {
  runScript(script: string, args: string[], timeoutMs?: number): Promise<string | null>
}

export interface TreeIo {
  git(cwd: string, args: string[]): Promise<string>
  exists(p: string): Promise<boolean>
  real(p: string): string
  keyed(listed: string): string
  machine: ScriptRunner | undefined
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

const COPY_INCLUDES_SH = `root=$1 tree=$2
[ -f "$root/.worktreeinclude" ] || exit 0
git -C "$root" ls-files -z --others --ignored --exclude-from="$root/.worktreeinclude" |
  git -C "$root" check-ignore -z --stdin |
  xargs -0 sh -c 'root=$1 tree=$2; shift 2
for rel do
  [ -f "$root/$rel" ] && [ ! -L "$root/$rel" ] && [ ! -e "$tree/$rel" ] || continue
  mkdir -p "$(dirname "$tree/$rel")" && cp "$root/$rel" "$tree/$rel" || exit 1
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
const DROP_A_HALF_MADE_WORKTREE_SH = `${IS_NO_WORKTREE_SH}
i=0
while [ -d "$1" ] && is_no_worktree "$1"; do
  [ $i -ge ${RM_TRIES_WHILE_A_STOPPED_CHECKOUT_STILL_WRITES} ] && exit 1
  i=$((i + 1)); rm -rf "$1" 2>/dev/null || sleep 1
done`
const GIT_FOUND_THE_PATH_TAKEN = /already exists/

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

export async function isAHalfMadeWorktree(
  worktreePath: string,
  machine?: ScriptRunner
): Promise<boolean> {
  const tree = barePath(worktreePath)
  return machine
    ? (await machine.runScript(IS_A_HALF_MADE_WORKTREE_SH, [tree])) !== null
    : dirExistsSync(tree) && isNoWorktree(tree)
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
  in_tree checkout-index -a -q
  missing=$(still_missing) && [ "$missing" != "$before" ] || exit 1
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

const THIS_MAC: ScriptRunner = {
  runScript: (script, args) =>
    execFileAsync('sh', ['-c', script, 'sh', ...args]).then(
      (r) => r.stdout,
      () => null
    )
}

export async function refillAHalfMadeWorktree(
  root: string,
  worktreePath: string,
  checkedOutAt: string[],
  machine: ScriptRunner = THIS_MAC
): Promise<boolean> {
  const args = [barePath(root), barePath(worktreePath), ...checkedOutAt]
  return (
    (await machine.runScript(PUT_BACK_THE_MISSING_FILES_SH, args, GIT_STEP_TIMEOUT_MS)) !== null &&
    (await machine.runScript(REGISTER_THE_WORKTREE_AGAIN_SH, args, GIT_STEP_TIMEOUT_MS)) !== null
  )
}

export async function dropAHalfMadeWorktree(
  worktreePath: string,
  gitSaid: string,
  machine?: ScriptRunner
): Promise<void> {
  if (GIT_FOUND_THE_PATH_TAKEN.test(gitSaid)) return
  const tree = barePath(worktreePath)
  if (machine) await machine.runScript(DROP_A_HALF_MADE_WORKTREE_SH, [tree])
  else if (isNoWorktree(tree))
    await fs.promises
      .rm(tree, {
        recursive: true,
        force: true,
        maxRetries: RM_TRIES_WHILE_A_STOPPED_CHECKOUT_STILL_WRITES
      })
      .catch(() => {})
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
      console.error('[koloft] could not copy the .worktreeinclude files into', worktreePath)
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
    console.error('[koloft] could not copy the .worktreeinclude files into', worktreePath, error)
  }
}
