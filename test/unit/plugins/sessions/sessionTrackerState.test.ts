import { describe, it, expect, vi, afterEach, onTestFinished } from 'vitest'
import fs from 'fs'
import path from 'path'
import { encodeCwd } from '@shared/cwdKey'
import type { ClaudeBackend, ClaudeBackendDeps } from '../../../../src/agents/claude/main/backend'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-run-state-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

import {
  type SessionTracker,
  runtimeOf,
  scratchpadDirFor,
  home,
  projectsRoot,
  newTracker,
  makeWorkspace,
  writeJsonl,
  writeSubagentJsonl,
  waitFor,
  repoWithWorktree,
  SID,
  useSessionTrackers
} from '../../helpers/sessionTracker'

useSessionTrackers()

describe('SessionTracker — run-state', () => {
  it('bindSession seeds waiting; setStatus transitions are reflected + emitted', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabS', cwd)
    const file = writeJsonl(cwd, SID, [{ type: 'user', message: { content: 'go' }, cwd }])
    tracker.bindSession('tabS', file, SID, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabS' && x.status === 'waiting')

    tracker.setStatus('tabS', 'working')
    await waitFor(tracker, (x) => x.tabId === 'tabS' && x.status === 'working')

    tracker.setStatus('tabS', 'approval')
    const s = await waitFor(tracker, (x) => x.tabId === 'tabS' && x.status === 'approval')
    expect(s.status).toBe('approval')
  })

  it('setStatus emits a prev→next transition event (the attention layer feeds on it)', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabT', cwd)
    const file = writeJsonl(cwd, SID, [{ type: 'user', message: { content: 'go' }, cwd }])
    const transitions: { tabId: string; prev?: string; next: string }[] = []
    runtimeOf(tracker).on('status', (t: { tabId: string; prev?: string; next: string }) =>
      transitions.push(t)
    )
    tracker.bindSession('tabT', file, SID, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabT' && x.status === 'waiting')

    tracker.setStatus('tabT', 'working')
    tracker.setStatus('tabT', 'working')
    tracker.setStatus('tabT', 'waiting')
    const relevant = transitions.filter((t) => t.tabId === 'tabT')
    expect(relevant.at(-2)).toMatchObject({ prev: 'waiting', next: 'working' })
    expect(relevant.at(-1)).toMatchObject({ prev: 'working', next: 'waiting' })
    expect(relevant.filter((t) => t.next === 'working').length).toBe(1)
  })

  it('an image-only prompt still signals user activity and resumes a stale run-state dot', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabS2', cwd)
    const file = writeJsonl(cwd, SID, [
      { type: 'user', message: { content: 'initial prompt' }, cwd },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'done' }] }, cwd }
    ])
    tracker.bindSession('tabS2', file, SID, cwd)
    await waitFor(
      tracker,
      (x) => x.tabId === 'tabS2' && x.status === 'waiting' && x.title === 'initial prompt'
    )

    fs.appendFileSync(
      file,
      JSON.stringify({
        type: 'user',
        message: {
          content: [
            { type: 'text', text: '[Image #1]' },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'xx' } }
          ]
        },
        cwd
      }) + '\n'
    )
    const s = await waitFor(tracker, (x) => x.tabId === 'tabS2' && x.status === 'working')
    expect(s.status).toBe('working')
  })

  // CC§12 CC§14
  it("while claude's terminal shows a dialog the row waits on you whatever a hook or the transcript says, goes back to its own turn once the dialog leaves, works again once it is answered whatever a hook made of it, and a permission hook read just after the dialog closed is not taken", async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    let justClosed = false
    tracker.dialogJustClosed = () => justClosed
    tracker.track('tabD', cwd)
    const file = writeJsonl(cwd, SID, [{ type: 'user', message: { content: 'go' }, cwd }])
    tracker.bindSession('tabD', file, SID, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabD' && x.status === 'waiting' && !!x.title)

    runtimeOf(tracker).showDialog('tabD', true)
    expect(runtimeOf(tracker).statusOf('tabD')).toBe('approval')
    runtimeOf(tracker).showDialog('tabD', false)
    expect(runtimeOf(tracker).statusOf('tabD')).toBe('waiting')

    tracker.receive('tabD', { type: 'prompt' })
    runtimeOf(tracker).showDialog('tabD', true)
    expect(runtimeOf(tracker).statusOf('tabD')).toBe('approval')
    tracker.receive('tabD', { type: 'prompt' })
    fs.appendFileSync(
      file,
      JSON.stringify({
        type: 'assistant',
        timestamp: new Date().toISOString(),
        message: {
          id: 'msg_dialog',
          model: 'claude-opus-4-8',
          content: [
            { type: 'tool_use', id: 'toolu_dialog', name: 'Bash', input: { command: 'ls' } }
          ],
          usage: { input_tokens: 1, output_tokens: 1 }
        },
        cwd
      }) + '\n'
    )
    await waitFor(tracker, (x) => x.tabId === 'tabD' && !!x.usage)
    expect(runtimeOf(tracker).statusOf('tabD')).toBe('approval')

    tracker.receive('tabD', { type: 'notify', need: 'approval' })
    justClosed = true
    runtimeOf(tracker).showDialog('tabD', false)
    expect(runtimeOf(tracker).statusOf('tabD')).toBe('approval')
    tracker.dialogAnswered('tabD')
    expect(runtimeOf(tracker).statusOf('tabD')).toBe('working')
    tracker.receive('tabD', { type: 'notify', need: 'approval' })
    expect(runtimeOf(tracker).statusOf('tabD')).toBe('working')

    justClosed = false
    tracker.receive('tabD', { type: 'notify', need: 'approval' })
    expect(runtimeOf(tracker).statusOf('tabD')).toBe('approval')

    await tracker.reportTurnEnd('tabD')
    expect(runtimeOf(tracker).statusOf('tabD')).toBe('waiting')
    tracker.dialogAnswered('tabD')
    expect(runtimeOf(tracker).statusOf('tabD')).toBe('working')
  })

  // CC§2
  it('an assistant record flushed just after Stop does not bounce a waiting dot', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabS3', cwd)
    const file = writeJsonl(cwd, SID, [{ type: 'user', message: { content: 'go' }, cwd }])
    tracker.bindSession('tabS3', file, SID, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabS3' && x.status === 'waiting' && !!x.title)
    tracker.setStatus('tabS3', 'working')
    await tracker.reportTurnEnd('tabS3')
    expect(tracker.list().find((x) => x.tabId === 'tabS3')?.status).toBe('waiting')

    fs.appendFileSync(
      file,
      JSON.stringify({
        type: 'assistant',
        timestamp: new Date().toISOString(),
        message: {
          id: 'msg_tail',
          model: 'claude-opus-4-8',
          content: [{ type: 'text', text: 'all done' }],
          usage: { input_tokens: 1, output_tokens: 1 }
        },
        cwd
      }) + '\n'
    )
    const s = await waitFor(tracker, (x) => x.tabId === 'tabS3' && !!x.usage)
    expect(s.status).toBe('waiting')
  })
})

// CC§2
describe('SessionTracker — a session that moved: EnterWorktree / ExitWorktree rename the transcript and fire no hook', () => {
  function moveTranscript(from: string, toCwd: string): string {
    const dir = path.join(projectsRoot, encodeCwd(toCwd))
    fs.mkdirSync(dir, { recursive: true })
    const to = path.join(dir, path.basename(from))
    fs.renameSync(from, to)
    return to
  }

  const relocated = (dir: string): Record<string, unknown> => ({
    type: 'relocated',
    sessionId: SID,
    relocatedCwd: dir
  })
  const wtState = (wt: string | null): Record<string, unknown> => ({
    type: 'worktree-state',
    sessionId: SID,
    worktreeSession: wt
      ? { originalCwd: 'x', worktreePath: wt, worktreeName: path.basename(wt) }
      : null
  })
  const spend = (inTok: number): Record<string, unknown> => ({
    type: 'assistant',
    timestamp: new Date().toISOString(),
    message: {
      role: 'assistant',
      model: 'claude-opus-4-8',
      content: [{ type: 'text', text: 'ok' }],
      usage: { input_tokens: inTok, output_tokens: 0 }
    }
  })
  const append = (file: string, lines: Record<string, unknown>[]): void =>
    fs.appendFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')

  it('follows the transcript into the worktree, keeping the cursor, the spend and the scratchpad', async () => {
    const { repo, wt } = repoWithWorktree('feat')
    const tracker = newTracker()
    tracker.track('tabM1', repo)
    const file = writeJsonl(repo, SID, [
      { type: 'user', message: { content: 'hi' }, cwd: repo },
      spend(100)
    ])
    tracker.bindSession('tabM1', file, SID, repo)
    const before = await waitFor(tracker, (x) => x.tabId === 'tabM1' && x.usage?.inTok === 100)
    expect(before.treeRoot).toBe(repo)
    const scratchpad = before.scratchpadDir

    const moved = moveTranscript(file, wt)
    append(moved, [relocated(wt), wtState(wt), spend(5)])

    const after = await waitFor(tracker, (x) => x.tabId === 'tabM1' && x.treeRoot === wt)
    expect(after.jsonlPath).toBe(moved)
    expect(after.treeRoot).toBe(wt)
    expect(after.worktree).toBe('feat')
    expect(after.usage!.inTok).toBe(105)
    expect(after.scratchpadDir).toBe(scratchpad)
    expect(scratchpadDirFor(moved)).not.toBe(scratchpad)
  })

  it('follows it back out, where no line ever carries a directory again, with no notice: leaving the worktree is how a session closes it (R4)', async () => {
    const { repo, wt } = repoWithWorktree('back')
    const tracker = newTracker()
    const events: { tabId: string; dir: string; backendId: string }[] = []
    tracker.on('relocated', (e: { tabId: string; dir: string; backendId: string }) =>
      events.push(e)
    )
    tracker.track('tabM2', wt)
    const file = writeJsonl(wt, SID, [{ type: 'user', message: { content: 'hi' }, cwd: wt }])
    tracker.bindSession('tabM2', file, SID, wt)
    const before = await waitFor(tracker, (x) => x.tabId === 'tabM2' && x.treeRoot === wt)
    expect(before.worktree).toBe('back')

    const moved = moveTranscript(file, repo)
    append(moved, [relocated(repo), wtState(null)])

    const after = await waitFor(tracker, (x) => x.tabId === 'tabM2' && x.treeRoot === repo)
    expect(after.worktree).toBeUndefined()
    expect(after.cwd).toBe(wt)
    expect(events).toEqual([])
  })

  it('a resume launched from the repo root, whose SessionStart names that root, is rooted in the worktree its last worktree-state says Claude Code re-entered', async () => {
    const { repo, wt } = repoWithWorktree('resumed')
    const tracker = newTracker()
    tracker.track('tabM6', repo)
    const file = writeJsonl(repo, SID, [
      wtState(wt),
      { type: 'user', message: { content: 'hi' }, cwd: wt },
      wtState(wt)
    ])
    tracker.bindSession('tabM6', file, SID, repo, '', 'resume')

    const s = await waitFor(tracker, (x) => x.tabId === 'tabM6' && x.treeRoot === wt)
    expect(s.worktree).toBe('resumed')
  })

  it('coalesces a burst of moves: one landing, one notice (R8)', async () => {
    const { repo, wt } = repoWithWorktree('burst')
    const other = repoWithWorktree('burst2')
    const tracker = newTracker()
    const events: { tabId: string; dir: string; backendId: string }[] = []
    tracker.on('relocated', (e: { tabId: string; dir: string; backendId: string }) =>
      events.push(e)
    )
    tracker.track('tabM3', repo)
    const file = writeJsonl(repo, SID, [{ type: 'user', message: { content: 'hi' }, cwd: repo }])
    tracker.bindSession('tabM3', file, SID, repo)
    await waitFor(tracker, (x) => x.tabId === 'tabM3' && x.jsonlPath === file)

    // CC§2
    const first = moveTranscript(file, wt)
    append(first, [relocated(wt), wtState(wt)])
    const waitFirstMoveSeenSoTheSecondHasSomethingToCoalesceWith = (): ReturnType<typeof waitFor> =>
      waitFor(tracker, (x) => x.tabId === 'tabM3' && x.jsonlPath === first)
    await waitFirstMoveSeenSoTheSecondHasSomethingToCoalesceWith()
    expect(events).toEqual([])
    const second = moveTranscript(first, other.wt)
    append(second, [relocated(other.wt), wtState(other.wt)])

    const after = await waitFor(tracker, (x) => x.tabId === 'tabM3' && x.treeRoot === other.wt)
    expect(after.jsonlPath).toBe(second)
    expect(events).toEqual([{ tabId: 'tabM3', dir: other.wt, backendId: 'claude' }])
  })

  it('a deleted transcript is not answered with a same-id copy in another bucket (R2)', async () => {
    const { repo, wt } = repoWithWorktree('stray')
    const tracker = newTracker()
    tracker.track('tabM4', repo)
    const file = writeJsonl(repo, SID, [{ type: 'user', message: { content: 'mine' }, cwd: repo }])
    tracker.bindSession('tabM4', file, SID, repo)
    await waitFor(tracker, (x) => x.tabId === 'tabM4' && x.title === 'mine')

    const dir = path.join(projectsRoot, encodeCwd(wt))
    fs.mkdirSync(dir, { recursive: true })
    const stray = path.join(dir, SID + '.jsonl')
    fs.copyFileSync(file, stray)
    fs.appendFileSync(stray, JSON.stringify({ type: 'ai-title', aiTitle: 'not mine' }) + '\n')
    fs.rmSync(file)

    await new Promise((r) => setTimeout(r, 2500))
    const s = tracker.list().find((x) => x.tabId === 'tabM4')!
    expect(s.jsonlPath).toBe(file)
    expect(s.title).toBe('mine')
    expect(s.treeRoot).toBe(repo)
  })

  it('a plain cd into another checkout moves nothing: the file never moved (R1)', async () => {
    const { repo, wt } = repoWithWorktree('cdonly')
    const tracker = newTracker()
    tracker.track('tabM5', repo)
    const file = writeJsonl(repo, SID, [{ type: 'user', message: { content: 'hi' }, cwd: repo }])
    tracker.bindSession('tabM5', file, SID, repo)
    await waitFor(tracker, (x) => x.tabId === 'tabM5' && x.jsonlPath === file)

    append(file, [{ type: 'assistant', cwd: wt }])
    const s = await waitFor(tracker, (x) => x.tabId === 'tabM5' && x.cwd === wt)
    expect(s.treeRoot).toBe(repo)
    expect(s.worktree).toBeUndefined()
  })

  // ADR-0062
  describe('still running on this Mac when Koloft closes and the next Koloft takes its tab back', () => {
    async function theNextKoloftTakesBack(
      tab: string,
      tracker: SessionTracker,
      launchedIn: string
    ): Promise<SessionTracker> {
      const { ClaudeBackend } = await import('../../../../src/agents/claude/main/backend')
      let noted = ''
      const aKoloftWith = (its: SessionTracker): ClaudeBackend => {
        const backend = new ClaudeBackend({
          pty: {
            get: () => ({ alive: true, cwd: launchedIn }),
            list: () => [{ id: tab, kind: 'claude', outlivesKoloft: true }],
            noteAgentFacts: (_id: string, facts: unknown) => void (noted = JSON.stringify(facts))
          },
          tracker: its,
          store: () => null,
          events: () => {}
        } as unknown as ClaudeBackendDeps)
        backend.watchLocalHooks(fs.mkdtempSync(path.join(home, 'hooks-')))
        return backend
      }
      aKoloftWith(tracker).noteFactsForTheNextKoloft()
      tracker.untrack(tab)
      const next = newTracker()
      await aKoloftWith(next).takeBack({
        tabId: tab,
        facts: JSON.parse(noted),
        logBytesWhenKoloftLeft: 0
      })
      return next
    }

    it('a session that only ran cd into a subfolder is still in the folder it was started in', async () => {
      const ws = makeWorkspace({ 'build/out.txt': 'built\n' })
      const build = path.join(ws, 'build')
      const tracker = newTracker()
      tracker.track('tabM7', ws)
      const file = writeJsonl(ws, SID, [{ type: 'user', message: { content: 'hi' }, cwd: ws }])
      tracker.bindSession('tabM7', file, SID, ws)
      append(file, [{ type: 'assistant', cwd: build }])
      await waitFor(tracker, (x) => x.tabId === 'tabM7' && x.cwd === build)

      const next = await theNextKoloftTakesBack('tabM7', tracker, ws)

      const s = await waitFor(next, (x) => x.title === 'hi' && x.cwd === build)
      expect(s.treeRoot).toBe(ws)
    })

    it('a session that left the worktree it was started in for the main checkout is still in the main checkout', async () => {
      const { repo, wt } = repoWithWorktree('left')
      const tracker = newTracker()
      tracker.track('tabM8', wt)
      const file = writeJsonl(wt, SID, [{ type: 'user', message: { content: 'hi' }, cwd: wt }])
      tracker.bindSession('tabM8', file, SID, wt)
      await waitFor(tracker, (x) => x.tabId === 'tabM8' && x.title === 'hi')
      append(moveTranscript(file, repo), [relocated(repo), wtState(null)])
      await waitFor(tracker, (x) => x.tabId === 'tabM8' && x.treeRoot === repo)

      const next = await theNextKoloftTakesBack('tabM8', tracker, wt)

      const s = await waitFor(next, (x) => x.title === 'hi' && x.cwd === wt)
      expect(s.treeRoot).toBe(repo)
    })
  })

  it('re-reads from the top when the file is smaller than the cursor (R3)', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabM6', cwd)
    const file = writeJsonl(cwd, SID, [
      { type: 'ai-title', aiTitle: 'the long one' },
      { type: 'user', message: { content: 'x' }, cwd },
      spend(100)
    ])
    tracker.bindSession('tabM6', file, SID, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabM6' && x.title === 'the long one')

    // CC§2
    fs.writeFileSync(file, JSON.stringify({ type: 'ai-title', aiTitle: 'the stub' }) + '\n')
    const s = await waitFor(tracker, (x) => x.tabId === 'tabM6' && x.title === 'the stub')
    expect(s.usage).toBeUndefined()
  })

  it('a relative path keeps meaning the file under the directory it was read in (R12)', async () => {
    const a = makeWorkspace({ 'notes.md': 'A\n' })
    const b = makeWorkspace({ 'notes.md': 'B\n' })
    const tracker = newTracker()
    tracker.track('tabM7', a)
    const file = writeJsonl(a, SID, [
      {
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'notes.md' } }]
        },
        cwd: a
      }
    ])
    tracker.bindSession('tabM7', file, SID, a)
    await waitFor(tracker, (x) => x.tabId === 'tabM7' && x.files.length === 1)

    append(file, [{ type: 'assistant', cwd: b }])
    const s = await waitFor(tracker, (x) => x.tabId === 'tabM7' && x.cwd === b)
    expect(s.files.map((f) => f.src)).toEqual([path.join(a, 'notes.md')])
    expect(s.lastTouched).toBe(path.join(a, 'notes.md'))
  })
})

describe('SessionTracker — per-session usage', () => {
  const asst = (o: {
    id: string
    req: string
    model: string
    in: number
    out: number
    cw: number
    cr: number
    ts?: string
    cwd: string
  }): Record<string, unknown> => ({
    type: 'assistant',
    requestId: o.req,
    timestamp: o.ts ?? new Date().toISOString(),
    message: {
      role: 'assistant',
      id: o.id,
      model: o.model,
      content: [{ type: 'text', text: 'ok' }],
      usage: {
        input_tokens: o.in,
        output_tokens: o.out,
        cache_creation_input_tokens: o.cw,
        cache_read_input_tokens: o.cr
      }
    },
    cwd: o.cwd
  })

  it('captures the hook-reported account (info-card metadata)', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabUM', cwd)
    const rec = asst({
      id: 'mv',
      req: 'rv',
      model: 'claude-opus-4-8',
      in: 1,
      out: 1,
      cw: 0,
      cr: 0,
      cwd
    })
    const file = writeJsonl(cwd, SID, [rec])
    tracker.bindSession('tabUM', file, SID, cwd, 'acct-x')

    const s = await waitFor(tracker, (x) => x.tabId === 'tabUM' && !!x.usage)
    expect(s.account).toBe('acct-x')
  })

  it('rebinding to a DIFFERENT session resets the accumulators', async () => {
    const cwd = makeWorkspace({})
    const SID_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const SID_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    const tracker = newTracker()
    tracker.track('tabU6', cwd)
    const fileA = writeJsonl(cwd, SID_A, [
      asst({ id: 'ma', req: 'ra', model: 'claude-opus-4-8', in: 500, out: 500, cw: 0, cr: 0, cwd })
    ])
    tracker.bindSession('tabU6', fileA, SID_A, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabU6' && x.usage?.inTok === 500)

    const fileB = writeJsonl(cwd, SID_B, [
      asst({ id: 'mb', req: 'rb', model: 'claude-opus-4-8', in: 7, out: 7, cw: 0, cr: 0, cwd })
    ])
    tracker.bindSession('tabU6', fileB, SID_B, cwd)

    const s = await waitFor(
      tracker,
      (x) => x.tabId === 'tabU6' && x.sessionId === SID_B && x.usage?.inTok === 7
    )
    expect(s.usage!.inTok).toBe(7)
    expect(s.usage!.outTok).toBe(7)
  })

  const spend = (cwd: string, who: string, n: number, tok: number): unknown[] =>
    Array.from({ length: n }, (_, i) =>
      asst({
        id: `m${who}${i}`,
        req: 'r',
        model: 'claude-opus-4-8',
        in: tok,
        out: tok,
        cw: 0,
        cr: 0,
        cwd
      })
    )

  function swapWhenThirdPieceOfIsRead(file: string, swap: () => void): void {
    const realOpen = fs.promises.open
    let pieces = 0
    const open = vi.spyOn(fs.promises, 'open').mockImplementation((...args) => {
      if (args[0] === file && ++pieces === 3) swap()
      return realOpen(...args)
    })
    onTestFinished(() => open.mockRestore())
  }

  it('a session swapped in while a long transcript is still being read in pieces shows only the new session', async () => {
    const cwd = makeWorkspace({})
    const SID_A = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    const SID_B = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
    const prompt = (text: string): unknown => ({ type: 'user', message: { content: text }, cwd })
    const fileA = writeJsonl(cwd, SID_A, [prompt('about A'), ...spend(cwd, 'a', 20, 500)])
    const fileB = writeJsonl(cwd, SID_B, [prompt('about B'), ...spend(cwd, 'b', 40, 7)])
    const tracker = newTracker()
    tracker.track('tabU7', cwd)
    swapWhenThirdPieceOfIsRead(fileA, () => tracker.bindSession('tabU7', fileB, SID_B, cwd))
    tracker.bindSession('tabU7', fileA, SID_A, cwd)

    const s = await waitFor(
      tracker,
      (x) => x.tabId === 'tabU7' && x.sessionId === SID_B && x.usage?.inTok === 7 * 40
    )
    expect(s.title).toBe('about B')
    expect(s.usage!.outTok).toBe(7 * 40)
  })

  it('a session swapped in while a long sub-agent transcript of the old one is still being read never counts its spend', async () => {
    const cwd = makeWorkspace({})
    const SID_A = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
    const SID_B = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
    const fileA = writeJsonl(cwd, SID_A, spend(cwd, 'a', 1, 1))
    const subOfA = writeSubagentJsonl(cwd, SID_A, 'agent-long.jsonl', spend(cwd, 'sub', 20, 500))
    const fileB = writeJsonl(cwd, SID_B, spend(cwd, 'b', 40, 7))
    const tracker = newTracker()
    tracker.track('tabU8', cwd)
    swapWhenThirdPieceOfIsRead(subOfA, () => tracker.bindSession('tabU8', fileB, SID_B, cwd))
    tracker.bindSession('tabU8', fileA, SID_A, cwd)

    const s = await waitFor(
      tracker,
      (x) => x.tabId === 'tabU8' && x.sessionId === SID_B && x.usage?.inTok === 7 * 40
    )
    expect(s.usage!.outTok).toBe(7 * 40)
  })

  // CC§8
  it('folds subagent-transcript spend into the session totals but not its context (#1)', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabSA', cwd)
    const file = writeJsonl(cwd, SID, [
      asst({
        id: 'main',
        req: 'rmain',
        model: 'claude-opus-4-8',
        in: 10,
        out: 20,
        cw: 0,
        cr: 40_000,
        cwd
      })
    ])
    writeSubagentJsonl(cwd, SID, 'agent-x.jsonl', [
      asst({
        id: 'sub',
        req: 'rsub',
        model: 'claude-opus-4-8',
        in: 4632,
        out: 1,
        cw: 10_478,
        cr: 0,
        cwd
      })
    ])
    tracker.bindSession('tabSA', file, SID, cwd)

    const s = await waitFor(tracker, (x) => x.tabId === 'tabSA' && x.usage?.inTok === 4642)
    expect(s.usage!.inTok).toBe(4642)
    const mainCost = (10 * 5 + 20 * 25 + 40_000 * 0.5) / 1_000_000
    const subCost = (4632 * 5 + 1 * 25 + 10_478 * 6.25) / 1_000_000
    expect(s.usage!.costUsd).toBeCloseTo(mainCost + subCost, 9)
    expect(s.usage!.ctxTokens).toBe(40_010)
  })

  it('folds subagent spend when ONLY the subagent transcript grows (idle main jsonl), so the cost never freezes while a background Task runs', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabSP', cwd)
    const file = writeJsonl(cwd, SID, [
      asst({ id: 'main', req: 'rm', model: 'claude-opus-4-8', in: 10, out: 5, cw: 0, cr: 0, cwd })
    ])
    tracker.bindSession('tabSP', file, SID, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabSP' && x.usage?.inTok === 10)

    writeSubagentJsonl(cwd, SID, 'agent-late.jsonl', [
      asst({ id: 'late', req: 'rl', model: 'claude-opus-4-8', in: 777, out: 1, cw: 0, cr: 0, cwd })
    ])
    const s = await waitFor(tracker, (x) => x.tabId === 'tabSP' && x.usage?.inTok === 787, 15_000)
    expect(s.usage!.inTok).toBe(787)
  }, 20_000)

  // CC§2
  it('a sidechain record in the MAIN jsonl adds cost but not context/model', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabSC', cwd)
    const main = asst({
      id: 'm1',
      req: 'r1',
      model: 'claude-opus-4-8',
      in: 10,
      out: 5,
      cw: 0,
      cr: 40_000,
      cwd
    })
    const side = asst({
      id: 's1',
      req: 'rs1',
      model: 'claude-haiku-4-5',
      in: 4000,
      out: 2,
      cw: 0,
      cr: 0,
      cwd
    })
    ;(side as Record<string, unknown>).isSidechain = true
    const file = writeJsonl(cwd, SID, [main, side])
    tracker.bindSession('tabSC', file, SID, cwd)

    const s = await waitFor(tracker, (x) => x.tabId === 'tabSC' && x.usage?.inTok === 4010)
    expect(s.usage!.model).toBe('claude-opus-4-8')
    expect(s.usage!.ctxTokens).toBe(40_010)
    const mainCost = (10 * 5 + 5 * 25 + 40_000 * 0.5) / 1_000_000
    const sideCost = (4000 * 1 + 2 * 5) / 1_000_000
    expect(s.usage!.costUsd).toBeCloseTo(mainCost + sideCost, 10)
  })
})

// CC§1
describe('SessionTracker — compact SessionStart (auto-compaction fires mid-turn)', () => {
  it("source='compact' does not reseed waiting — no phantom working→waiting edge, which would raise a false turn-done banner", async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabCP', cwd)
    const file = writeJsonl(cwd, SID, [{ type: 'user', message: { content: 'go' }, cwd }])
    tracker.bindSession('tabCP', file, SID, cwd, '', 'startup')
    await waitFor(tracker, (x) => x.tabId === 'tabCP' && x.status === 'waiting')
    tracker.setStatus('tabCP', 'working')
    await waitFor(tracker, (x) => x.tabId === 'tabCP' && x.status === 'working')

    const transitions: { prev?: string; next: string }[] = []
    runtimeOf(tracker).on('status', (t: { prev?: string; next: string }) => transitions.push(t))
    tracker.bindSession('tabCP', file, SID, cwd, '', 'compact')
    expect(tracker.list().find((s) => s.tabId === 'tabCP')!.status).toBe('working')
    expect(transitions).toEqual([])

    tracker.bindSession('tabCP', file, SID, cwd, '', 'clear')
    expect(tracker.list().find((s) => s.tabId === 'tabCP')!.status).toBe('waiting')
  })
})

// CC§2
describe('scratchpadDirFor — Claude Code per-session scratchpad', () => {
  afterEach(() => {
    delete process.env.KOLOFT_SCRATCHPAD_BASE
  })

  it('composes <base>/<slug>/<sessionId>/scratchpad from the transcript path', () => {
    process.env.KOLOFT_SCRATCHPAD_BASE = '/tmp/koloft-test-claude-uid'
    expect(
      scratchpadDirFor('/somewhere/.claude/projects/-Users-me-Projects-proj/abc-123.jsonl')
    ).toBe('/tmp/koloft-test-claude-uid/-Users-me-Projects-proj/abc-123/scratchpad')
  })

  it('defaults the base to the resolved /tmp/claude-<uid>, the spelling canonFile gives session files too', () => {
    expect(scratchpadDirFor('/h/.claude/projects/-p/sid.jsonl')).toBe(
      `${fs.realpathSync('/tmp')}/claude-${process.getuid!()}/-p/sid/scratchpad`
    )
  })

  it('has no scratchpad before a transcript is bound', () => {
    expect(scratchpadDirFor(null)).toBe(null)
  })

  it('has no scratchpad for a path that is not a .jsonl transcript', () => {
    expect(scratchpadDirFor('/h/.claude/projects/-p/sid')).toBe(null)
  })

  it('takes the slug of the folder claude started in when the transcript sits in a worktree under it', () => {
    process.env.KOLOFT_SCRATCHPAD_BASE = '/b'
    const inWorktree = '/h/.claude/projects/-r--claude-worktrees-w/sid.jsonl'
    expect(scratchpadDirFor(inWorktree, '/r')).toBe('/b/-r/sid/scratchpad')
    expect(scratchpadDirFor(inWorktree, '/r/.claude/worktrees/w')).toBe(
      '/b/-r--claude-worktrees-w/sid/scratchpad'
    )
  })
})

// CC§2
describe('SessionTracker — scratchpad dir on the emitted session', () => {
  it('keeps the transcript slug when Claude Code cut an over-long folder slug short, since the full one would not exist', async () => {
    const base = fs.mkdtempSync(path.join(home, 'spbase-'))
    process.env.KOLOFT_SCRATCHPAD_BASE = base
    try {
      const cwd = makeWorkspace({ 'a.txt': 'a\n' })
      const otherSlug = encodeCwd(cwd).slice(0, -3) + '-ezjn6r'
      const dir = path.join(projectsRoot, otherSlug)
      fs.mkdirSync(dir, { recursive: true })
      const file = path.join(dir, SID + '.jsonl')
      fs.writeFileSync(
        file,
        JSON.stringify({ type: 'user', message: { role: 'user', content: 'hi' }, cwd }) + '\n'
      )

      const tracker = newTracker()
      tracker.track('tabSP', cwd)
      tracker.bindSession('tabSP', file, SID, cwd)
      const s = await waitFor(tracker, (x) => x.tabId === 'tabSP' && !!x.jsonlPath)
      expect(s.scratchpadDir).toBe(path.join(base, otherSlug, SID, 'scratchpad'))
    } finally {
      delete process.env.KOLOFT_SCRATCHPAD_BASE
    }
  })

  it('keeps the scratchpad under the folder claude started in when its transcript sits in a worktree of it', async () => {
    const base = fs.mkdtempSync(path.join(home, 'spbase-'))
    process.env.KOLOFT_SCRATCHPAD_BASE = base
    try {
      const { repo, wt } = repoWithWorktree('scratch-wt')
      const file = writeJsonl(wt, SID, [
        { type: 'user', message: { role: 'user', content: 'hi' }, cwd: wt }
      ])
      const tracker = newTracker()
      tracker.track('tabSPW', repo)
      tracker.bindSession('tabSPW', file, SID, wt)
      const s = await waitFor(tracker, (x) => x.tabId === 'tabSPW' && !!x.jsonlPath)
      expect(s.scratchpadDir).toBe(path.join(base, encodeCwd(repo), SID, 'scratchpad'))
    } finally {
      delete process.env.KOLOFT_SCRATCHPAD_BASE
    }
  })
})

// CC§2
describe('SessionTracker.launchedSessions — which account, by name and kind, each running launch holds', () => {
  it('lists a pick before its tab registers, once after it does, and drops it when the tab dies unregistered', () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.setPickedAccount('tabLS1', 'koh', 'oauth')
    tracker.setPickedAccount('tabLS2', 'nb', 'custom')
    expect(tracker.launchedSessions()).toMatchObject([
      { tabId: 'tabLS1', account: 'koh', kind: 'oauth' },
      { tabId: 'tabLS2', account: 'nb', kind: 'custom' }
    ])

    tracker.track('tabLS1', cwd)
    tracker.setAlive('tabLS2', false)
    expect(tracker.launchedSessions()).toMatchObject([
      { tabId: 'tabLS1', account: 'koh', kind: 'oauth' }
    ])
  })

  it('a remote pick held under its launch key moves to its tab and counts once', () => {
    const tracker = newTracker()
    tracker.setPickedAccount('launch-sid1', 'koh', 'oauth')
    tracker.track('tabLS3', '/w', { host: 'devbox', projectsRoot: '/mirror', tmuxName: 'k-sid1' })
    tracker.movePick('launch-sid1', 'tabLS3')
    expect(tracker.launchedSessions()).toMatchObject([
      { tabId: 'tabLS3', account: 'koh', kind: 'oauth' }
    ])
  })

  it('keeps the kind of the picked account beside its name, so a same-name account of another kind is never taken for it', () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    const pickOf = (tabId: string) => {
      const info = tracker.infoOf(tabId)
      return { name: info?.pickedAccount, kind: info?.pickedAccountKind }
    }
    tracker.setPickedAccount('tabLS4', 'work', 'oauth')
    tracker.track('tabLS4', cwd)
    expect(pickOf('tabLS4')).toEqual({ name: 'work', kind: 'oauth' })
    tracker.setPickedAccount('tabLS4', 'work', 'custom')
    expect(pickOf('tabLS4')).toEqual({ name: 'work', kind: 'custom' })

    tracker.setPickedAccount('launch-sid2', 'work', 'oauth')
    tracker.track('tabLS5', '/w', { host: 'devbox', projectsRoot: '/mirror', tmuxName: 'k-sid2' })
    tracker.movePick('launch-sid2', 'tabLS5')
    expect(pickOf('tabLS5')).toEqual({ name: 'work', kind: 'oauth' })
  })
})

describe('SessionTracker.transcriptExists — the pre-kill disk truth ⇧⌘R asks before it kills anything', () => {
  it('answers true for a bound session whose transcript is on disk', () => {
    const cwd = makeWorkspace({ 'a.txt': 'a\n' })
    const file = writeJsonl(cwd, SID, [
      { type: 'user', message: { role: 'user', content: 'hi' }, cwd }
    ])
    const tracker = newTracker()
    tracker.track('tabTE1', cwd)
    tracker.bindSession('tabTE1', file, SID, cwd)

    expect(tracker.transcriptExists(SID)).toBe(true)
  })

  it('answers false for a bound session that was never conversed with — its jsonl is only a prediction', () => {
    const cwd = makeWorkspace({ 'a.txt': 'a\n' })
    const predicted = path.join(projectsRoot, encodeCwd(cwd), SID + '.jsonl')
    fs.mkdirSync(path.dirname(predicted), { recursive: true })
    const tracker = newTracker()
    tracker.track('tabTE2', cwd)
    tracker.bindSession('tabTE2', predicted, SID, cwd)

    expect(tracker.transcriptExists(SID)).toBe(false)
  })

  it('answers false when the bound transcript was deleted, without falling back to the sweep', () => {
    const cwd = makeWorkspace({ 'a.txt': 'a\n' })
    const file = writeJsonl(cwd, SID, [
      { type: 'user', message: { role: 'user', content: 'hi' }, cwd }
    ])
    const tracker = newTracker()
    tracker.track('tabTE3', cwd)
    tracker.bindSession('tabTE3', file, SID, cwd)
    fs.rmSync(file)
    const other = path.join(projectsRoot, encodeCwd(cwd) + '-other')
    fs.mkdirSync(other, { recursive: true })
    fs.writeFileSync(path.join(other, SID + '.jsonl'), '{}\n')

    expect(tracker.transcriptExists(SID)).toBe(false)
  })

  it('answers false for the empty session id a registered-unbound tab carries, even with a stray .jsonl dotfile', () => {
    const cwd = makeWorkspace({ 'a.txt': 'a\n' })
    const bucket = path.join(projectsRoot, encodeCwd(cwd))
    fs.mkdirSync(bucket, { recursive: true })
    fs.writeFileSync(path.join(bucket, '.jsonl'), '{}\n')
    const tracker = newTracker()

    expect(tracker.transcriptExists('')).toBe(false)
    tracker.track('tabTE4', cwd)
    expect(tracker.transcriptExists('')).toBe(false)
  })

  it("finds an untracked session by sweeping Claude storage, as a dead tab's anchor needs", () => {
    const cwd = makeWorkspace({ 'a.txt': 'a\n' })
    const gone = '22222222-2222-4222-8222-222222222222'
    writeJsonl(cwd, gone, [{ type: 'user', message: { role: 'user', content: 'hi' }, cwd }])
    const tracker = newTracker()

    expect(tracker.transcriptExists(gone)).toBe(true)
  })

  it('answers false for an id no bucket in Claude storage holds', () => {
    const tracker = newTracker()

    expect(tracker.transcriptExists('33333333-3333-4333-8333-333333333333')).toBe(false)
  })

  it('finds a session filed under a bucket its cwd would never produce — the sweep is by file name', () => {
    const cwd = makeWorkspace({ 'a.txt': 'a\n' })
    const elsewhere = '44444444-4444-4444-8444-444444444444'
    const foreign = path.join(projectsRoot, encodeCwd(cwd) + '-launch-bucket')
    fs.mkdirSync(foreign, { recursive: true })
    fs.writeFileSync(path.join(foreign, elsewhere + '.jsonl'), '{}\n')
    const tracker = newTracker()

    expect(tracker.transcriptExists(elsewhere)).toBe(true)
  })

  it('answers false instead of throwing when Claude storage does not exist', () => {
    const stashed = projectsRoot + '.stashed'
    fs.renameSync(projectsRoot, stashed)
    try {
      const tracker = newTracker()
      expect(tracker.transcriptExists(SID)).toBe(false)
    } finally {
      fs.rmSync(projectsRoot, { recursive: true, force: true })
      fs.renameSync(stashed, projectsRoot)
    }
  })
})

describe("a tab whose claude runs on another machine: its transcript lives in a mirror, and this Mac's disk is never walked for it", () => {
  const RCWD = '/home/koh/api'
  const RSID = 'remote-session-1'

  function mirrorRoot(): string {
    return path.join(home, 'remote', 'devbox', 'projects')
  }

  function remoteTracker(): SessionTracker {
    const tracker = newTracker()
    tracker.track('tabR', RCWD, {
      host: 'devbox',
      projectsRoot: mirrorRoot(),
      tmuxName: `k-${RSID}`
    })
    return tracker
  }

  it('U-TRK-1: predicts the transcript inside the machine mirror, not local storage', () => {
    const tracker = remoteTracker()
    tracker.bindSession(
      'tabR',
      `/home/koh/.claude/projects/-home-koh-api/${RSID}.jsonl`,
      RSID,
      RCWD
    )
    const info = tracker.list().find((s) => s.tabId === 'tabR')
    expect(info?.jsonlPath).toBe(path.join(mirrorRoot(), '-home-koh-api', RSID + '.jsonl'))
    expect(info?.remote).toEqual({ host: 'devbox' })
    expect(info?.cwd).toBe(RCWD)
  })

  // CC§2
  it("keys the scratchpad to the machine's own /tmp and uid, names none before the machine has told them, and fills it in once it has", () => {
    const tracker = remoteTracker()
    tracker.bindSession('tabR', '', RSID, RCWD)
    expect(tracker.list().find((s) => s.tabId === 'tabR')?.scratchpadDir).toBeUndefined()

    tracker.machineTmp = (host) => (host === 'devbox' ? { tmpRoot: '/tmp', uid: 1000 } : undefined)
    tracker.fillMachineScratchpads('devbox')
    expect(tracker.list().find((s) => s.tabId === 'tabR')?.scratchpadDir).toBe(
      `/tmp/claude-1000/${encodeCwd(RCWD)}/${RSID}/scratchpad`
    )

    tracker.bindSession('tabR', '', 'session-after-clear', RCWD, '', 'clear')
    expect(tracker.list().find((s) => s.tabId === 'tabR')?.scratchpadDir).toBe(
      `/tmp/claude-1000/${encodeCwd(RCWD)}/session-after-clear/scratchpad`
    )
  })

  it('falls back to the encoded machine path when the hook reported no transcript', () => {
    const tracker = remoteTracker()
    tracker.bindSession('tabR', '', RSID, RCWD)
    expect(tracker.list().find((s) => s.tabId === 'tabR')?.jsonlPath).toBe(
      path.join(mirrorRoot(), encodeCwd(RCWD), RSID + '.jsonl')
    )
  })

  it('U-TRK-2: follows the tmux name when an in-TUI /clear mints a new session id — liveness, kill and restart key off it', () => {
    const tracker = remoteTracker()
    tracker.bindSession('tabR', '', RSID, RCWD)
    tracker.bindSession('tabR', '', 'session-after-clear', RCWD, '', 'clear')
    tracker.setRemoteTmuxName('tabR', 'k-session-after-clear')
    expect(tracker.remoteOf('tabR')?.tmuxName).toBe('k-session-after-clear')
    expect(tracker.list().find((s) => s.tabId === 'tabR')?.sessionId).toBe('session-after-clear')
  })

  it('U-TRK-3: answers ⇧⌘R from the mirror, exactly like a local session from its own file', () => {
    const tracker = remoteTracker()
    tracker.bindSession('tabR', '', RSID, RCWD)
    const file = path.join(mirrorRoot(), encodeCwd(RCWD), RSID + '.jsonl')
    expect(tracker.transcriptExists(RSID)).toBe(false)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '{}\n')
    expect(tracker.transcriptExists(RSID)).toBe(true)
  })

  it('lists the files it wrote under their real path on the machine, asked of the machine in one batch, ~/ paths included, though this Mac has no such file (#182)', async () => {
    const tracker = remoteTracker()
    const asked: [string, string[]][] = []
    const onMachine = new Map([
      ['/home/koh/api/docs/plan.md', '/srv/api/docs/plan.md'],
      ['~/notes.md', '/home/koh/notes.md']
    ])
    tracker.realFilesOn = async (host, files) => {
      asked.push([host, files])
      return new Map(files.flatMap((f) => (onMachine.has(f) ? [[f, onMachine.get(f)!]] : [])))
    }
    const file = path.join(mirrorRoot(), encodeCwd(RCWD), RSID + '.jsonl')
    const write = (filePath: string, at: string): unknown => ({
      type: 'assistant',
      message: {
        content: [
          { type: 'tool_use', name: 'Write', input: { file_path: filePath, content: 'a\n' } }
        ]
      },
      timestamp: at,
      cwd: RCWD
    })
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(
      file,
      [
        write('docs/plan.md', '2026-09-01T10:00:00.000Z'),
        write('~/notes.md', '2026-09-01T10:01:00.000Z'),
        write('/home/koh/api/docs/plan.md', '2026-09-01T10:02:00.000Z')
      ]
        .map((l) => JSON.stringify(l))
        .join('\n') + '\n'
    )
    expect(fs.existsSync('/home/koh/api/docs/plan.md')).toBe(false)
    tracker.bindSession('tabR', file, RSID, RCWD)

    const s = await waitFor(tracker, (x) => x.tabId === 'tabR' && x.files.length === 2)
    expect(asked[0]).toEqual([
      'devbox',
      expect.arrayContaining(['/home/koh/api/docs/plan.md', '~/notes.md'])
    ])
    expect(s.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          src: '/srv/api/docs/plan.md',
          access: 'wrote',
          wroteAt: Date.parse('2026-09-01T10:02:00.000Z')
        }),
        expect.objectContaining({ src: '/home/koh/notes.md', access: 'wrote' })
      ])
    )
    expect(s.lastWritten).toBe('/srv/api/docs/plan.md')
  })
})
