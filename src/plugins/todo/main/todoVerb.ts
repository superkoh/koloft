import type { BackendId, McpServer, SessionInfo, SessionRow, WorkspaceRows } from '@shared/types'
import { BACKEND_LABEL, SESSION_BACKENDS } from '@shared/sessionBackend'
import { ageLabel } from '@shared/freshnessOps'
import { basename } from '@shared/preview'
import { isRemoteKey, parseRemoteKey } from '@shared/remoteKey'
import {
  answered,
  cutForATurn,
  EXIT_USAGE,
  refused,
  splitAtDashes,
  type AgentReply,
  type AgentVerb
} from '@core/command'
import type { Commands } from '@core/commands'
import { errorText } from '@core/errorText'
import { mapAtMost } from '@core/mapAtMost'
import { todoNotes, type TodoSettings } from './notes'
import {
  GITHUB_NOT_ASKED,
  placedRows,
  resolveWorkspace,
  workspaceLabel,
  type MergedHeads,
  type PinnedWorkspace,
  type PlacedRow,
  type WorkLeft
} from '@plugins/sessions/api'
import type { TodoPull, TodoPulls } from './pulls'
import { todoMethod } from '../api'
import { INSTRUCTION_FILES } from '@core/agent/registry'

export const TODO_ONLY_FOR_THE_BUTLER =
  'koloft todo: only the butler and the helpers it starts in its own folder can use it.'
const TODO_USAGE =
  'koloft todo: run it alone, or: koloft todo note <workspace> [-- "<note>"] | koloft todo file <workspace> <file>'
const NOTE_USAGE =
  'koloft todo note: give a workspace, and a note after -- to save it, like: koloft todo note koloft -- "To-dos are GitHub issues assigned to me."'
const FILE_USAGE = `koloft todo file: give a workspace and one of the files koloft todo listed for it, like: koloft todo file koloft ${INSTRUCTION_FILES[0]}`

const TODO_FILE = /^todo\b/i
const GIT_LOOKUPS_AT_ONCE = 4

export interface ProjectFile {
  name: string
  path: string
}

export interface TodoVerbDeps {
  allowed(tabId: string): boolean
  sidebar(): WorkspaceRows[]
  pinnedWorkspaces(): Promise<PinnedWorkspace[]>
  sessions(): SessionInfo[]
  asking(tabId: string): boolean
  asleep(sessionId: string): boolean
  endedUnexpectedly(sessionId: string): boolean
  workLeft(row: SessionRow, merged: MergedHeads): Promise<WorkLeft[] | null>
  deleting(row: SessionRow): boolean
  worktrees(workspace: string): Promise<{ dir: string; branch?: string }[]>
  repoOf(workspace: string): Promise<string | null>
  pulls(workspace: string): Promise<TodoPulls | null>
  mergedHeadsByBranch(workspace: string): Promise<Map<string, string[]> | null>
  mergedHeads(dir: string, branch: string): Promise<string[] | null>
  notes(): Record<string, string>
  saveNote(key: string, text: string): void
  projectFiles(workspace: string): Promise<ProjectFile[]>
  readText(path: string): Promise<string>
  servers(): Promise<McpServer[]>
  butlerFolder(): string
  now(): number
}

interface RepoLook {
  repo: string | null
  couldNotAsk?: string
}

interface WorkspaceFacts extends RepoLook {
  path: string
  label: string
  lastUsed: number
  remote: boolean
}

interface Candidate {
  placed: PlacedRow
  busy: boolean
  branch?: string
  check: WorktreeCheck
}

type WorktreeCheck =
  | { state: 'skipped' }
  | { state: 'failed' }
  | { state: 'noWorktree' }
  | { state: 'deleting' }
  | { state: 'checked'; left: WorkLeft[] }

interface PullsOfRepo {
  repo: string
  pulls: TodoPulls
}

const NOTHING_LEFT = 'nothing left in its worktree'
const NO_WORKTREE = 'closing it deletes no worktree'
const COULD_NOT_CHECK = 'Koloft could not check what is left in its worktree'
const DELETING = 'Koloft is deleting its worktree'
const ENDED_UNEXPECTEDLY = 'ended unexpectedly, so its work may be cut off'

type SessionGroup = 'asking' | 'turnDone' | 'asleep' | 'workLeft' | 'closed'

const GROUP_TITLES: Record<SessionGroup, string> = {
  asking: 'Asking the owner a question',
  turnDone: 'Open, finished its turn',
  asleep: 'Open, asleep: its tab is kept but its agent is stopped, so it is not working',
  workLeft: 'Closed, with work left in its worktree, or Koloft could not check it',
  closed:
    'Closed, nothing left in a worktree (ask about these as one batch, together with the open and asleep sessions whose work is done)'
}

type TabState = Pick<TodoVerbDeps, 'asking' | 'asleep'>

function isBusy({ live, row, unseen }: PlacedRow, d: TabState): boolean {
  if (unseen) return unseen.status === 'working'
  if (!live) return row.running && !d.asleep(row.id)
  return live.status === 'working' && !d.asking(live.tabId)
}

function groupOf(c: Candidate, d: TabState): SessionGroup {
  const { live, row, unseen } = c.placed
  if (unseen) return unseen.status === 'approval' ? 'asking' : 'turnDone'
  if (live) return d.asking(live.tabId) || live.status === 'approval' ? 'asking' : 'turnDone'
  if (row.running) return 'asleep'
  const { check } = c
  return check.state === 'failed' || (check.state === 'checked' && check.left.length)
    ? 'workLeft'
    : 'closed'
}

function worktreeFacts(check: WorktreeCheck, group: SessionGroup): string[] {
  const openAndNotAsking = group === 'turnDone' || group === 'asleep'
  if (check.state === 'failed') return [COULD_NOT_CHECK]
  if (check.state === 'deleting') return [DELETING]
  if (check.state === 'noWorktree') return openAndNotAsking ? [NO_WORKTREE] : []
  if (check.state === 'skipped') return []
  if (check.left.length) return [leftSummary(check.left)]
  return openAndNotAsking ? [NOTHING_LEFT] : []
}

async function checkWorktree(
  workLeft: () => Promise<WorkLeft[] | null>,
  deleting: () => boolean
): Promise<WorktreeCheck> {
  if (deleting()) return { state: 'deleting' }
  try {
    const left = await workLeft()
    if (deleting()) return { state: 'deleting' }
    return left ? { state: 'checked', left } : { state: 'noWorktree' }
  } catch {
    return deleting() ? { state: 'deleting' } : { state: 'failed' }
  }
}

function leftSummary(left: WorkLeft[]): string {
  return left
    .map(({ head, lines, githubNotAsked }) => {
      const notAsked = githubNotAsked ? ` (${GITHUB_NOT_ASKED})` : ''
      return lines.length ? `${head}: ${lines.length}${notAsked}` : head
    })
    .join('; ')
}

function pullFacts(p: TodoPull, me: string | null, now: number): string {
  return [
    `#${p.number} "${p.title}"`,
    me && p.author === me ? 'opened by the owner' : `opened by ${p.author || 'someone'}`,
    ...(me && p.reviewers.includes(me) ? ['asks the owner to review'] : []),
    ...(p.draft ? ['draft'] : []),
    `checks: ${p.checks}`,
    `${p.files} file${p.files === 1 ? '' : 's'} changed`,
    `open ${ageLabel(Date.parse(p.openedAt) || now, now).replace(/ ago$/, '')}`,
    ...(p.closes.length ? [`closes ${p.closes.map((n) => `#${n}`).join(', ')}`] : [])
  ].join(' · ')
}

function isOwners(p: TodoPull, me: string | null): boolean {
  return !!me && (p.author === me || p.reviewers.includes(me))
}

function sessionLine(
  c: Candidate,
  group: SessionGroup,
  ended: boolean,
  pulls: string[],
  now: number
): string {
  const { placed } = c
  const { row } = placed
  return [
    `"${placed.title}"`,
    BACKEND_LABEL[row.backendId],
    placed.shownAs,
    parseRemoteKey(placed.workspace)?.host ?? 'local',
    `last active ${ageLabel(row.mtime, now)}`,
    `id: ${row.nativeSessionId ?? row.id}`,
    ...(ended ? [ENDED_UNEXPECTEDLY] : []),
    ...(c.branch ? [`branch: ${c.branch}`] : []),
    ...worktreeFacts(c.check, group),
    ...pulls
  ].join(' · ')
}

function pullKey(repo: string, p: TodoPull): string {
  return `${repo}#${p.number}`
}

function pullSection(
  repos: PullsOfRepo[],
  withSession: Set<string>,
  workingSession: Map<string, string>,
  now: number
): string[] {
  return repos.flatMap(({ repo, pulls }) => {
    if (pulls.state === 'failed')
      return [`${repo}: Koloft could not list its pull requests: ${pulls.why}`]
    const { me, closesUnknown } = pulls
    const owners: string[] = []
    const others: string[] = []
    for (const p of pulls.pulls) {
      const key = pullKey(repo, p)
      if (withSession.has(key)) continue
      const working = workingSession.get(key)
      if (isOwners(p, me))
        owners.push(
          `- ${pullFacts(p, me, now)}${working ? ` · its session "${working}" is working` : ''}`
        )
      else others.push(`#${p.number}`)
    }
    const closing = pulls.pulls.filter((p) => p.closes.length)
    return [
      `${repo} (the owner is ${me ?? 'unknown'} on GitHub here; ${pulls.pulls.length} open):`,
      ...(owners.length
        ? owners
        : ['- none opened by the owner or asking the owner to review, outside a session']),
      ...(others.length
        ? [
            `- other open pull requests, not tied to a session: ${others.join(', ')} (list them with koloft gh pr list --repo ${repo} if the to-do note counts them)`
          ]
        : []),
      closesUnknown
        ? `- which issues a pull request closes: the gh that lists them is too old to tell.`
        : closing.length
          ? `- issues an open pull request says it closes: ${closing.map((p) => `${p.closes.map((n) => `#${n}`).join(', ')} (#${p.number})`).join('; ')}`
          : '- no open pull request says it closes an issue.'
    ]
  })
}

type Notes = Pick<TodoVerbDeps, 'notes' | 'saveNote'>

function moveFolderNoteToRepo(d: Notes, repo: string | null, path: string): void {
  const notes = d.notes()
  const folderNote = notes[path]
  if (!repo || folderNote === undefined || notes[repo] !== undefined) return
  d.saveNote(repo, folderNote)
  d.saveNote(path, '')
}

function lookForRepo(d: TodoVerbDeps, workspace: string): Promise<RepoLook> {
  return d.repoOf(workspace).then(
    (repo) => ({ repo }),
    (error) => ({ repo: null, couldNotAsk: couldNotLook(workspace, error) })
  )
}

async function foldersOf(
  d: TodoVerbDeps,
  repo: string
): Promise<{ folders: string[]; maybeToo: string[] }> {
  const notes = d.notes()
  const withOwnNote = (await d.pinnedWorkspaces()).filter((w) => notes[w.path] !== undefined)
  const looks = await Promise.all(
    withOwnNote.map(async ({ path }) => ({ path, ...(await lookForRepo(d, path)) }))
  )
  return {
    folders: looks.filter((l) => l.repo === repo).map((l) => l.path),
    maybeToo: looks.flatMap(({ path, couldNotAsk }) =>
      couldNotAsk
        ? [
            `${couldNotAsk}, so it does not know whether the note saved for the workspace ${workspaceLabel(path)} is one of this repository too: ${JSON.stringify(notes[path])}`
          ]
        : []
    )
  }
}

function workspaceLine(
  w: WorkspaceFacts,
  notes: Record<string, string>,
  { names, outOfReach }: FilesLook,
  now: number
): string {
  const note = notes[w.repo ?? w.path]
  const olderNote = w.repo && notes[w.path] !== note ? notes[w.path] : undefined
  const used = w.lastUsed ? `last used ${ageLabel(w.lastUsed, now)}` : 'no sessions yet'
  const files = outOfReach ?? names.join(', ')
  if (w.couldNotAsk)
    return [
      basename(w.path),
      w.label,
      used,
      note === undefined
        ? `${w.couldNotAsk}, so it does not know its GitHub repository${w.remote ? ', its to-do note or its files' : ' or its to-do note'}`
        : `${w.couldNotAsk}, so it does not know its GitHub repository, whose own to-do note, if there is one, counts instead of this one saved for the folder: ${JSON.stringify(note)}`,
      ...(files ? [`files: ${files}`] : [])
    ].join(' · ')
  return [
    basename(w.path),
    w.label,
    w.repo ? `GitHub ${w.repo}` : 'no GitHub repository',
    used,
    note === undefined
      ? 'no to-do note yet'
      : `to-do note${w.repo ? ` (for every workspace of ${w.repo})` : ''}: ${JSON.stringify(note)}`,
    ...(olderNote === undefined
      ? []
      : [
          `an older note of this folder alone, which does not count (ask the owner what to keep of it, then save the to-do note again, changed or not, which removes this older one): ${JSON.stringify(olderNote)}`
        ]),
    ...(files ? [`files: ${files}`] : [])
  ].join(' · ')
}

interface FilesLook {
  names: string[]
  outOfReach?: string
}

function isProjectFile(name: string): boolean {
  return INSTRUCTION_FILES.includes(name) || TODO_FILE.test(name)
}

async function listedFiles(d: TodoVerbDeps, workspace: string): Promise<ProjectFile[]> {
  return (await d.projectFiles(workspace)).filter((f) => isProjectFile(f.name))
}

function couldNotLook(workspace: string, error: unknown): string {
  const machine = parseRemoteKey(workspace)?.host
  return `Koloft could not ${machine ? `reach ${machine} to ` : ''}look (${errorText(error)})`
}

async function pullsOfRepos(d: TodoVerbDeps, workspaces: WorkspaceFacts[]): Promise<PullsOfRepo[]> {
  const repos = [...new Set(workspaces.flatMap((w) => (w.repo ? [w.repo] : [])))]
  const pulled = await Promise.all(
    repos.map(async (repo) => {
      const ws =
        workspaces.find((w) => w.repo === repo && !w.remote) ??
        workspaces.find((w) => w.repo === repo)
      const pulls = ws ? await d.pulls(ws.path).catch(() => null) : null
      return pulls && { repo, pulls }
    })
  )
  return pulled.filter((p): p is PullsOfRepo => !!p)
}

function reachText(s: McpServer): string {
  return `${BACKEND_LABEL[s.backend]} (${s.onlyIn ? `only in ${s.onlyIn}` : 'everywhere'})`
}

function mcpLines(servers: McpServer[], mine: BackendId, myFolder: string): string[] {
  if (!servers.length) return ['No agent has an MCP server set up.']
  const names = [...new Set(servers.map((s) => s.name))].sort()
  const reachOf = (name: string): string =>
    [
      ...new Set(
        servers
          .filter((s) => s.name === name)
          .sort((a, b) => SESSION_BACKENDS.indexOf(a.backend) - SESSION_BACKENDS.indexOf(b.backend))
          .map(reachText)
      )
    ].join(', ')
  const lines = names.map((name) => `- ${name}: ${reachOf(name)}`)
  const reachable = names.filter((name) =>
    servers.some(
      (s) => s.name === name && s.backend === mine && (!s.onlyIn || s.onlyIn === myFolder)
    )
  )
  return [
    ...lines,
    `You and your helpers run on ${BACKEND_LABEL[mine]}, so you can use: ${reachable.join(', ') || 'none of them'}.`
  ]
}

async function gather(d: TodoVerbDeps, me: BackendId): Promise<string> {
  const now = d.now()
  const sidebar = d.sidebar().filter((w) => !w.workspace.claim)
  const all = placedRows(sidebar, d.sessions())
  const [workspaces, trees, servers] = await Promise.all([
    Promise.all(
      sidebar.map(async ({ workspace, rows }): Promise<WorkspaceFacts> => ({
        path: workspace.path,
        label: workspaceLabel(workspace.path),
        ...(workspace.missing ? { repo: null } : await lookForRepo(d, workspace.path)),
        lastUsed: Math.max(0, ...rows.map((r) => r.mtime)),
        remote: isRemoteKey(workspace.path)
      }))
    ),
    Promise.all(sidebar.map((w) => d.worktrees(w.workspace.path).catch(() => []))),
    d.servers().catch(() => [])
  ])
  for (const w of workspaces) moveFolderNoteToRepo(d, w.repo, w.path)
  const notes = d.notes()
  const treeOf = (p: PlacedRow): { dir: string; branch?: string } | undefined =>
    trees[sidebar.findIndex((w) => w.workspace.path === p.workspace)]?.find(
      (t) => t.dir === p.row.cwd
    )
  const repoOf = new Map(workspaces.map((w) => [w.path, w.repo]))
  const mergedOfRepo = new Map<string, Promise<Map<string, string[]> | null>>()
  const mergedIn = (workspace: string): MergedHeads => {
    const key = repoOf.get(workspace) ?? workspace
    return async (dir, branch) => {
      const heads = mergedOfRepo.get(key) ?? d.mergedHeadsByBranch(workspace).catch(() => null)
      mergedOfRepo.set(key, heads)
      const byBranch = await heads
      return byBranch && (byBranch.get(branch) ?? d.mergedHeads(dir, branch))
    }
  }
  const [files, pullsOf, candidates] = await Promise.all([
    Promise.all(
      workspaces.map(async (w): Promise<FilesLook> =>
        notes[w.repo ?? w.path] === undefined && !(w.remote && w.couldNotAsk)
          ? listedFiles(d, w.path).then(
              (found) => ({ names: found.map((f) => f.name) }),
              (error) => ({ names: [], outOfReach: couldNotLook(w.path, error) })
            )
          : { names: [] }
      )
    ),
    pullsOfRepos(d, workspaces),
    mapAtMost(all, GIT_LOOKUPS_AT_ONCE, async (placed): Promise<Candidate> => {
      const tree = treeOf(placed)
      const busy = isBusy(placed, d)
      const open = !!placed.live || placed.row.running
      const checkable = (!!tree || open) && !isRemoteKey(placed.workspace) && !busy
      return {
        placed,
        busy,
        branch: tree?.branch,
        check:
          checkable || d.deleting(placed.row)
            ? await checkWorktree(
                () => d.workLeft(placed.row, mergedIn(placed.workspace)),
                () => d.deleting(placed.row)
              )
            : { state: 'skipped' }
      }
    })
  ])
  const withSession = new Set<string>()
  const workingSession = new Map<string, string>()
  const groups = new Map<SessionGroup, string[]>()
  for (const c of candidates) {
    const repo = repoOf.get(c.placed.workspace)
    const found = pullsOf.find((p) => p.repo === repo)?.pulls
    const own =
      repo && c.branch && found?.state === 'ok'
        ? found.pulls.filter((p) => p.branch === c.branch)
        : []
    if (c.busy) {
      for (const p of own) workingSession.set(pullKey(repo!, p), c.placed.title)
      continue
    }
    for (const p of own) withSession.add(pullKey(repo!, p))
    const me = found?.state === 'ok' ? found.me : null
    const group = groupOf(c, d)
    const line = sessionLine(
      c,
      group,
      !c.placed.live && d.endedUnexpectedly(c.placed.row.id),
      own.map((p) => `its pull request: ${pullFacts(p, me, now)}`),
      now
    )
    groups.set(group, [...(groups.get(group) ?? []), `- ${line}`])
  }
  const sessionPart = (Object.keys(GROUP_TITLES) as SessionGroup[]).flatMap((g) =>
    groups.has(g) ? [`${GROUP_TITLES[g]}:`, ...(groups.get(g) ?? [])] : []
  )
  const pullPart = [
    ...pullSection(pullsOf, withSession, workingSession, now),
    ...workspaces.flatMap((w) =>
      w.couldNotAsk
        ? [
            `${w.label}: ${w.couldNotAsk}, so it does not know its GitHub repository or its pull requests`
          ]
        : []
    )
  ]
  return [
    todoMethod(),
    '',
    'WORKSPACES',
    '',
    ...workspaces.map((w, i) => workspaceLine(w, notes, files[i], now)),
    '',
    'SESSIONS (every workspace; the butler and its helpers left out; working sessions left out; a session on another machine shows no work left, which Koloft cannot check there)',
    '',
    ...(sessionPart.length ? sessionPart : ['None.']),
    '',
    "PULL REQUESTS (a pull request whose branch is a listed worktree session's is listed with that session above)",
    '',
    ...(pullPart.length ? pullPart : ['No workspace is on GitHub.']),
    '',
    'TOOLS SET UP FOR THE AGENTS (MCP servers; to-do tools such as Linear or Jira are among them)',
    '',
    ...mcpLines(servers, me, d.butlerFolder())
  ].join('\n')
}

async function noteVerb(d: TodoVerbDeps, rest: string[]): Promise<AgentReply> {
  const { before, after } = splitAtDashes(rest)
  if (before.length !== 1) return refused(NOTE_USAGE, EXIT_USAGE)
  const found = resolveWorkspace(before[0], await d.pinnedWorkspaces())
  if (!found.ok) return refused(`koloft todo note: ${found.error}`)
  const saving = rest.includes('--')
  const { path } = found.value
  const { repo, couldNotAsk } = await lookForRepo(d, path)
  if (couldNotAsk)
    return refused(
      `koloft todo note: ${couldNotAsk}, so it does not know its GitHub repository, nor which to-do note counts for it.${saving ? ' Nothing was saved or removed.' : ''}`
    )
  const key = repo ?? path
  const what = repo ? `repository ${repo}` : `workspace ${workspaceLabel(path)}`
  const noteNow = d.notes()[key]
  if (!saving && noteNow !== undefined) return answered(noteNow)
  const { folders, maybeToo } = repo ? await foldersOf(d, repo) : { folders: [], maybeToo: [] }
  for (const folder of folders) moveFolderNoteToRepo(d, repo, folder)
  if (!saving) {
    const note = d.notes()[key]
    if (note !== undefined) return answered(note)
    return answered(
      maybeToo.length
        ? [`Koloft does not know whether the ${what} has a to-do note.`, ...maybeToo].join('\n')
        : `The ${what} has no to-do note yet.`
    )
  }
  d.saveNote(key, after)
  for (const folder of folders) if (d.notes()[folder] !== undefined) d.saveNote(folder, '')
  return answered(
    after
      ? `Saved the to-do note of the ${what}.`
      : [`Removed the to-do note of the ${what}.`, ...maybeToo].join('\n')
  )
}

async function fileVerb(d: TodoVerbDeps, rest: string[]): Promise<AgentReply> {
  if (rest.length !== 2) return refused(FILE_USAGE, EXIT_USAGE)
  const found = resolveWorkspace(rest[0], await d.pinnedWorkspaces())
  if (!found.ok) return refused(`koloft todo file: ${found.error}`)
  const { path } = found.value
  let files: ProjectFile[]
  try {
    files = await listedFiles(d, path)
  } catch (error) {
    return refused(
      `koloft todo file: ${couldNotLook(path, error)}, so it cannot tell whether ${rest[1]} is there.`
    )
  }
  const file = files.find((f) => f.name === rest[1])
  if (!file)
    return refused(
      `koloft todo file: ${rest[1]} is not one of the files koloft todo reads there${files.length ? ` (${files.map((f) => f.name).join(', ')})` : ''}.`
    )
  return answered(cutForATurn(await d.readText(file.path)))
}

export function registerTodoCommand(
  commands: Commands,
  { settings, ...d }: Omit<TodoVerbDeps, 'notes' | 'saveNote'> & { settings: TodoSettings }
): void {
  commands.register({ todo: todoVerb({ ...d, ...todoNotes(settings) }) })
}

export function todoVerb(d: TodoVerbDeps): AgentVerb {
  return async (args, caller) => {
    if (!d.allowed(caller.tabId)) return refused(TODO_ONLY_FOR_THE_BUTLER)
    const [sub, ...rest] = args
    if (sub === undefined) return answered(await gather(d, caller.session.backendId))
    if (sub === 'note') return noteVerb(d, rest)
    if (sub === 'file') return fileVerb(d, rest)
    return refused(TODO_USAGE, EXIT_USAGE)
  }
}
