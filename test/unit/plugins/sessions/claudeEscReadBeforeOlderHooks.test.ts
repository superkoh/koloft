import { describe, it, expect, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import type { ClaudeBackend, ClaudeBackendDeps } from '../../../../src/agents/claude/main/backend'
import type { SessionEvent } from '@shared/sessionEvent'
import type { SessionStatus } from '@shared/types'
import { encodeCwd } from '@shared/cwdKey'
import {
  FROM_SESSION_FIELD,
  SENT_TO_A_SESSION_EVENT,
  TO_SESSION_FIELD
} from '../../../../src/agents/claude/main/claudeHooks'
import { mirrorHookDir } from '../../../../src/main/remote/paths'
import {
  useSessionTrackers,
  home,
  projectsRoot,
  HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS,
  newTracker,
  runtimeOf,
  waitFor,
  human,
  said,
  text
} from '../../helpers/sessionTracker'
import { queued } from '../../helpers/claudeTurnLines'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-late-hooks-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

useSessionTrackers()

const TAB = 'tabStopped'
const SID = '41380000-0001-4000-8222-222222222222'
const SENDER = '41380000-0002-4000-8222-222222222222'
const MACHINE = 'devbox'
const TMUX = `k-${SID}`
const CWD = '/home/koh/app'
const BEFORE_THE_ESC_MS = 2500
const ASKS_FOR_PERMISSION = { message: 'Claude needs your permission to use Bash' }
const ON_THIS_MAC = 'on this Mac'
const ON_A_MACHINE = 'on a remote machine'
type Where = typeof ON_THIS_MAC | typeof ON_A_MACHINE

const inWholeSeconds = (ms: number): number => Math.floor(ms / 1000)

interface ClaudeTab {
  status(): SessionStatus | undefined
  shows(status: SessionStatus): Promise<void>
  shownSince(): SessionStatus[]
  heldByIt: Set<string>
  hookRan(event: string, ranAt: number, more?: object): void
  everyHookLineIsRead(): Promise<void>
  claudeWrites(line: unknown, writtenAt?: number): number
  ownerPressesEsc(): number
}

async function aClaudeTab(where: Where): Promise<ClaudeTab> {
  const { ClaudeBackend } = await import('../../../../src/agents/claude/main/backend')
  const root = fs.mkdtempSync(path.join(home, 'tab-'))
  const onAMachine = where === ON_A_MACHINE
  const projects = onAMachine ? path.join(root, 'projects') : projectsRoot
  const transcript = path.join(projects, encodeCwd(CWD), `${SID}.jsonl`)
  const hooks = onAMachine ? mirrorHookDir(root, MACHINE) : path.join(root, 'hooks')
  for (const dir of [path.dirname(transcript), hooks]) fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    transcript,
    [human('earlier question', 1), said(text('earlier answer'), 2)]
      .map((l) => JSON.stringify(l) + '\n')
      .join('')
  )

  const tracker = newTracker()
  const runtime = runtimeOf(tracker)
  const shown: SessionStatus[] = []
  const heldByIt = new Set<string>()
  runtime.on('status', ({ prev, next }) => {
    shown.push(next)
    if (prev === 'working' && next === 'waiting') heldByIt.clear()
  })
  let sendsRead = 0
  const backend: ClaudeBackend = new ClaudeBackend({
    pty: {
      get: (id: string) => (id === TAB ? { alive: true, cwd: CWD } : undefined),
      pidOf: () => undefined
    },
    tracker,
    userData: () => root,
    remoteTargets: () => [{ host: MACHINE, paths: [] }],
    machines: { sizeInTheMirrorBeforeThisRun: () => 0, mirrorPulledThisRun: () => true },
    messaged: (_tab: string, from: string) => heldByIt.add(from),
    sentItself: () => sendsRead++,
    events: (id: string, event: SessionEvent) => backend.observe(id, event)
  } as unknown as ClaudeBackendDeps)

  tracker.track(
    TAB,
    CWD,
    onAMachine ? { host: MACHINE, projectsRoot: projects, tmuxName: TMUX } : undefined
  )
  tracker.bindSession(TAB, transcript, SID, CWD)
  await waitFor(tracker, (s) => s.tabId === TAB && s.title === 'earlier question')
  if (onAMachine) backend.watchRemoteHookMirrors()
  else backend.watchLocalHooks(hooks)

  const untilRead = { timeout: HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS }
  const itsMachinesTmux = onAMachine ? TMUX : ''
  const log = (line: object): void =>
    fs.appendFileSync(path.join(hooks, `${TAB}.status.jsonl`), JSON.stringify(line) + '\n')
  const status = (): SessionStatus | undefined => runtime.statusOf(TAB)
  const claudeWrites = (line: unknown, writtenAt = Date.now()): number => {
    const timestamp = new Date(writtenAt).toISOString()
    fs.appendFileSync(transcript, JSON.stringify({ ...(line as object), timestamp }) + '\n')
    return writtenAt
  }
  return {
    status,
    shows: (wanted) => expect.poll(status, untilRead).toBe(wanted),
    shownSince: () => shown.splice(0),
    heldByIt,
    hookRan: (event, ranAt, more) =>
      log({
        tabId: TAB,
        event,
        sessionId: SID,
        message: '',
        tmux: itsMachinesTmux,
        at: inWholeSeconds(ranAt),
        ...more
      }),
    everyHookLineIsRead: async () => {
      const before = sendsRead
      log({
        tabId: TAB,
        event: SENT_TO_A_SESSION_EVENT,
        sessionId: SID,
        tmux: itsMachinesTmux,
        [TO_SESSION_FIELD]: SID,
        fromSocket: '',
        at: inWholeSeconds(Date.now())
      })
      await expect.poll(() => sendsRead, untilRead).toBe(before + 1)
    },
    claudeWrites,
    ownerPressesEsc: () =>
      claudeWrites({
        type: 'user',
        isSidechain: false,
        message: {
          role: 'user',
          content: [{ type: 'text', text: '[Request interrupted by user]' }]
        }
      })
  }
}

async function aTurnTheOwnerStoppedWithEsc(where: Where): Promise<ClaudeTab & { escAt: number }> {
  const tab = await aClaudeTab(where)
  tab.hookRan('prompt', Date.now())
  await tab.shows('working')
  tab.claudeWrites(human('fix the login', 0))
  const escAt = tab.ownerPressesEsc()
  await tab.shows('waiting')
  tab.shownSince()
  return { ...tab, escAt }
}

// CC§2
describe('a Claude Code turn the owner stopped with Esc, when Koloft reads the Esc before what an older hook reported', () => {
  // CC§13
  it.each([
    { line: 'the owner’s prompt', where: ON_THIS_MAC },
    { line: 'the owner’s prompt', where: ON_A_MACHINE },
    { line: 'another session’s message', where: ON_A_MACHINE }
  ] as const)(
    '$where, the late report of $line leaves the row stopped and nobody waiting on it, and the owner’s next line shows it working, still with nobody waiting on it',
    async ({ line, where }) => {
      const tab = await aClaudeTab(where)
      const fromAnotherSession = line !== 'the owner’s prompt'
      if (fromAnotherSession) tab.hookRan('prompt', Date.now() - BEFORE_THE_ESC_MS * 2)
      const words = fromAnotherSession
        ? queued('is the build done?', 'peer', 0)
        : human('fix the login', 0)
      const sentAt = tab.claudeWrites(words, Date.now() - BEFORE_THE_ESC_MS)
      await tab.shows('working')
      tab.ownerPressesEsc()
      await tab.shows('waiting')

      tab.hookRan('prompt', sentAt, fromAnotherSession ? { [FROM_SESSION_FIELD]: SENDER } : {})
      await tab.everyHookLineIsRead()
      expect(tab.status()).toBe('waiting')
      expect([...tab.heldByIt]).toEqual([])

      tab.hookRan('prompt', Date.now())
      await tab.shows('working')
      expect([...tab.heldByIt]).toEqual([])
    }
  )

  it('a new line the owner sent after the Esc keeps the row working when the older line’s report comes in after it', async () => {
    const tab = await aTurnTheOwnerStoppedWithEsc(ON_A_MACHINE)
    const sentAt = tab.claudeWrites(human('now the tests', 0))
    await tab.shows('working')
    tab.shownSince()

    tab.hookRan('prompt', tab.escAt - BEFORE_THE_ESC_MS)
    tab.hookRan('prompt', sentAt)
    await tab.everyHookLineIsRead()
    expect(tab.shownSince()).toEqual([])
    expect(tab.status()).toBe('working')
  })

  it('a permission notification from before the Esc never makes the row ask for the owner', async () => {
    const tab = await aTurnTheOwnerStoppedWithEsc(ON_A_MACHINE)
    tab.hookRan('notify', tab.escAt - BEFORE_THE_ESC_MS, ASKS_FOR_PERMISSION)
    await tab.everyHookLineIsRead()
    expect(tab.shownSince()).toEqual([])
    expect(tab.status()).toBe('waiting')
  })

  it('a prompt and a permission notification reported in the same second as the Esc, which may have come after it, still show the row working and then asking for the owner', async () => {
    const tab = await aTurnTheOwnerStoppedWithEsc(ON_A_MACHINE)
    tab.hookRan('prompt', tab.escAt)
    await tab.shows('working')
    tab.hookRan('notify', tab.escAt, ASKS_FOR_PERMISSION)
    await tab.shows('approval')
  })
})
