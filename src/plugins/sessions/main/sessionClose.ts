import path from 'path'
import { barePath, parseRemoteKey } from '@shared/remoteKey'
import { shq } from '@shared/shellQuote'
import { CONNECTION_FULL_NOTICE, type ProjectInfo } from '@shared/types'
import { branchExists, worktreeRegisteredAt, type GitOut, type TidyResult } from '@core/worktree'

export type ClosingTree = ProjectInfo & {
  branches: string[]
  gitFileGone?: true
  folderGone?: true
  headOnNoBranch?: string
}

export type IsGoneOrThrows = (dir: string) => Promise<boolean>

const MOST_COMMITS_LISTED = 20
const DELETING_HUNDREDS_OF_THOUSANDS_OF_IGNORED_FILES_MS = 10 * 60_000

// PLATFORM§30
async function headOfItsOwn(
  git: GitOut,
  info: ProjectInfo
): Promise<{ head: string | null; gitFileGone?: true }> {
  const insideAnotherCheckout = async () =>
    !!(await git(info.treeRoot, ['rev-parse', '--show-prefix']))?.trim()
  const headOf = () => git(info.treeRoot, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
  const [inside, head] = await Promise.all([insideAnotherCheckout(), headOf()])
  if (!inside) return { head }
  await git(info.root, ['worktree', 'repair', barePath(info.treeRoot)])
  if (await insideAnotherCheckout()) return { head: null, gitFileGone: true }
  return { head: await headOf() }
}

async function goneTree(git: GitOut, info: ProjectInfo, named: string): Promise<ClosingTree> {
  let allAnswered = true
  const asked: GitOut = async (...question) => {
    const answer = await git(...question)
    if (answer === null) allAnswered = false
    return answer
  }
  const registered = await worktreeRegisteredAt(asked, info.root, info.treeRoot)
  const listed = await asked(info.root, ['branch', '--list', named, '--format=%(refname:short)'])
  if (!allAnswered) return { ...info, branches: [] }
  const branches = [...new Set([registered?.branch ?? [], listed?.trim() || []].flat())]
  const headOnNoBranch = registered && !registered.branch && registered.head
  return { ...info, branches, folderGone: true, ...(headOnNoBranch && { headOnNoBranch }) }
}

export async function closingTree(
  git: GitOut,
  info: ProjectInfo,
  isGone: IsGoneOrThrows
): Promise<ClosingTree | null> {
  if (!info.worktreeName) return null
  const named = `worktree-${path.basename(info.treeRoot)}`
  if (await isGone(info.treeRoot)) return goneTree(git, info, named)
  const [{ head, gitFileGone }, hasNamed] = await Promise.all([
    headOfItsOwn(git, info),
    branchExists(git, info.root, named)
  ])
  const branches = new Set<string>()
  if (head?.trim()) branches.add(head.trim())
  if (hasNamed) branches.add(named)
  return { ...info, branches: [...branches], ...(gitFileGone && { gitFileGone }) }
}

export type MergedHeads = (dir: string, branch: string) => Promise<string[] | null>

function commitsOnlyOn(
  git: GitOut,
  dir: string,
  tips: string[],
  branches: string[],
  heldElsewhere: string[] = []
) {
  return git(dir, [
    'log',
    '--oneline',
    ...(heldElsewhere.length ? ['--ignore-missing'] : []),
    `--max-count=${MOST_COMMITS_LISTED}`,
    ...tips,
    '--not',
    ...branches.map((b) => `--exclude=${b}`),
    '--branches',
    '--remotes',
    ...heldElsewhere
  ])
}

export function stillOpenIn(title: string, treeRoot: string): string {
  return `The session "${title}" is still open in ${treeRoot}.`
}

export function anotherSessionIn(
  occupantOf: (dir: string) => string | null,
  treeRoot: string
): string[] {
  const occupant = occupantOf(treeRoot)
  return occupant ? [stillOpenIn(occupant, treeRoot)] : []
}

export const GITHUB_NOT_ASKED =
  'Koloft could not ask GitHub whether a merged pull request holds them. If one does, nothing is lost, and pushing would only bring back the branch GitHub deleted.'

export interface WorkLeft {
  head: string
  lines: string[]
  githubNotAsked?: true
}

const headOnly = (head: string): WorkLeft => ({ head, lines: [] })

export function leftText(left: readonly WorkLeft[]): string[] {
  return left.map(({ head, lines, githubNotAsked }) =>
    lines.length
      ? `${head}:\n${lines.join('\n')}${githubNotAsked ? `\n${GITHUB_NOT_ASKED}` : ''}`
      : head
  )
}

function commitsLeft(dir: string, onlyHere: string | null, githubNotAsked = false): WorkLeft[] {
  if (onlyHere === null) return [headOnly(`git could not list the commits in ${dir}.`)]
  if (!onlyHere.trim()) return []
  return [
    {
      head: 'Commits on no other branch and no remote branch',
      lines: onlyHere.trimEnd().split('\n'),
      ...(githubNotAsked && { githubNotAsked: true as const })
    }
  ]
}

// PLATFORM§30 PLATFORM§32
async function commitsNotHeld(
  git: GitOut,
  dir: string,
  tips: string[],
  branches: string[],
  merged?: MergedHeads
): Promise<WorkLeft[]> {
  const onlyHere = await commitsOnlyOn(git, dir, tips, branches)
  if (!onlyHere?.trim() || !merged || !branches.length) return commitsLeft(dir, onlyHere)
  const heads = await Promise.all(branches.map((b) => merged(dir, b)))
  const held = heads.flatMap((h) => h ?? [])
  const rest = held.length ? await commitsOnlyOn(git, dir, tips, branches, held) : onlyHere
  return commitsLeft(dir, rest, heads.includes(null))
}

const DELETED_FROM_THE_FOLDER_ONLY = ' D '
const COULD_NOT_READ = 'git could not read'

export function howToCloseAgain(left: readonly string[]): string {
  return left.some((l) => l.startsWith(COULD_NOT_READ))
    ? 'The folder may still be there, so closing could lose work Koloft cannot see. Tell the owner. Once git can read the folder again, or the owner has removed it, run koloft session close again.'
    : 'Commit and push every change, end any other session in that worktree, then run koloft session close again.'
}

async function whatIsLeftIn(
  git: GitOut,
  tree: ClosingTree,
  merged: MergedHeads | undefined,
  deletedFilesLoseNothing: boolean
): Promise<{ left: WorkLeft[]; onlyDeletedFiles: boolean }> {
  if (tree.gitFileGone)
    return {
      left: [headOnly(`${COULD_NOT_READ} ${tree.treeRoot}: its .git file is gone.`)],
      onlyDeletedFiles: false
    }
  const [status, commits] = await Promise.all([
    git(tree.treeRoot, ['status', '--porcelain=v1', '--untracked-files=all']),
    commitsNotHeld(git, tree.treeRoot, ['HEAD', ...tree.branches], tree.branches, merged)
  ])
  if (status === null)
    return { left: [headOnly(`${COULD_NOT_READ} ${tree.treeRoot}.`)], onlyDeletedFiles: false }
  const changes = status.split('\n').filter(Boolean)
  const onlyDeletedFiles =
    changes.length > 0 && changes.every((l) => l.startsWith(DELETED_FROM_THE_FOLDER_ONLY))
  const lost = changes.length > 0 && !(deletedFilesLoseNothing && onlyDeletedFiles)
  return {
    left: [
      ...(lost ? [{ head: 'Changes not committed', lines: status.trimEnd().split('\n') }] : []),
      ...commits
    ],
    onlyDeletedFiles
  }
}

export async function whatIsLeft(
  git: GitOut,
  tree: ClosingTree,
  merged?: MergedHeads
): Promise<WorkLeft[]> {
  if (tree.folderGone) return []
  return (await whatIsLeftIn(git, tree, merged, false)).left
}

// PLATFORM§30
export async function removeTree(
  git: GitOut,
  tree: ClosingTree,
  force = false
): Promise<string | null> {
  const onItsHost = barePath(tree.treeRoot)
  await git(tree.root, ['worktree', 'unlock', onItsHost])
  let gitSaid = ''
  const removed = await git(
    tree.root,
    ['worktree', 'remove', ...(force ? ['--force'] : []), onItsHost],
    DELETING_HUNDREDS_OF_THOUSANDS_OF_IGNORED_FILES_MS,
    (stderr) => (gitSaid = stderr.trim())
  )
  if (removed === null) return couldNotRemove(tree, onItsHost, gitSaid)
  await deleteBranches(git, tree.root, tree.branches)
  return null
}

const GIT_LET_GO_OF_THE_TREE_BUT_LEFT_FILES = 'failed to delete'

// PLATFORM§30
function couldNotRemove(tree: ClosingTree, onItsHost: string, gitSaid: string): string {
  const said = `git could not remove the worktree ${tree.treeRoot}${gitSaid ? `:\n${gitSaid}` : '.'}`
  if (!gitSaid.includes(GIT_LET_GO_OF_THE_TREE_BUT_LEFT_FILES)) return said
  const host = parseRemoteKey(tree.treeRoot)?.host
  const branches = tree.branches.length
    ? ` && git -C ${shq(barePath(tree.root))} branch -D ${tree.branches.map(shq).join(' ')}`
    : ''
  return `${said}\nTo finish by hand, run${host ? ` on ${host}` : ''}: chmod -R u+w ${shq(onItsHost)} && rm -rf ${shq(onItsHost)}${branches}`
}

async function deleteBranches(git: GitOut, root: string, branches: string[]): Promise<boolean> {
  let deleted = false
  for (const branch of branches)
    if ((await git(root, ['branch', '-D', branch])) !== null) deleted = true
  return deleted
}

const MACHINE_UNREACHABLE = 'machine unreachable'

export function machineUnreachable(why?: string): TidyResult {
  const said = why ? `${MACHINE_UNREACHABLE}: ${why}` : MACHINE_UNREACHABLE
  const kept = why === CONNECTION_FULL_NOTICE ? why : said
  return { removed: false, kept: [kept], unreachable: true }
}

const NOTHING_THERE: TidyResult = { removed: false, kept: [] }
const REMOVED: TidyResult = { removed: true, kept: [] }

export async function commitsOnlyAGoneTreeHolds(
  git: GitOut,
  tree: ClosingTree,
  merged?: MergedHeads
): Promise<string[]> {
  const tips = [tree.headOnNoBranch ?? [], tree.branches].flat()
  return tips.length
    ? leftText(await commitsNotHeld(git, tree.root, tips, tree.branches, merged))
    : []
}

export async function tidyBranchesOfAGoneTree(
  git: GitOut,
  tree: ClosingTree,
  merged?: MergedHeads
): Promise<TidyResult> {
  const kept = await commitsOnlyAGoneTreeHolds(git, tree, merged)
  if (kept.length) return { removed: false, kept }
  if (!tree.branches.length) return NOTHING_THERE
  return (await deleteBranches(git, tree.root, tree.branches))
    ? REMOVED
    : { removed: false, kept: [`git could not delete ${tree.branches.join(', ')}.`] }
}

export async function tidyTree(
  git: GitOut,
  info: ProjectInfo,
  isGone: IsGoneOrThrows,
  merged?: MergedHeads
): Promise<TidyResult> {
  let tree: ClosingTree | null
  try {
    tree = await closingTree(git, info, isGone)
  } catch (error) {
    return machineUnreachable((error as Error).message)
  }
  if (!tree) return NOTHING_THERE
  if (tree.folderGone) return tidyBranchesOfAGoneTree(git, tree, merged)
  const { left, onlyDeletedFiles } = await whatIsLeftIn(git, tree, merged, true)
  const problem = left.length ? null : await removeTree(git, tree, onlyDeletedFiles)
  const kept = problem ? [problem] : leftText(left)
  if (!kept.length) return REMOVED
  const goneSince = kept.some((k) => k.startsWith('git could not'))
    ? await closingTree(git, info, isGone).catch(() => null)
    : null
  if (!goneSince?.folderGone) return { removed: false, kept }
  const nothingWasLeftBeforeAnotherRemovedIt = !!problem
  if (nothingWasLeftBeforeAnotherRemovedIt) return REMOVED
  const tidied = await tidyBranchesOfAGoneTree(git, goneSince, merged)
  return tidied.kept.length ? tidied : REMOVED
}
