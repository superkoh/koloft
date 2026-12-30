import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { SessionStatus } from '../../../../src/shared/types'
import type { AskPayload } from '../../../../src/shared/sessionEvent'
import {
  A_TAKEN_ANSWER_SHOWS_WITHIN_MS,
  ANSWER_NOT_TAKEN,
  dialogView,
  NO_TAKEN_WORDS_NOT_SENT,
  noTakenWordsNotSent,
  ONE_LINE_PER_QUESTION
} from '../../../../src/plugins/sessions/main/dialog'
import { pendingAskOf } from '../../../../src/agents/kit/main/keyAnswers'
import {
  ANSWER_ON_ITS_WAY,
  asksWhatKoloftCannotSee,
  inputNotProbed,
  NO_LONGER_OPEN,
  ONLY_IN_THE_TERMINAL,
  SessionAsks,
  SHOWS_NO_DIALOG,
  STARTED_IN_THE_TERMINAL,
  type SessionAskDeps
} from '../../../../src/plugins/sessions/main/sessionAsks'
import { typeKeys } from '../../../../src/core/typeKeys'
import type { ToolCall } from '../../../../src/core/moment'
import type { AgentsWithAsks } from '../../../../src/plugins/sessions/main/sessionAsks'
import { agentsAsking, stored, type AgentSide, type CodexQuestion } from '../../helpers/agentAsks'
import {
  A_HOOK_COMES_AFTER_ITS_DIALOG_CLOSED_WITHIN_MS,
  ClaudeAsks
} from '../../../../src/agents/claude/main/claudeAsks'

const TAB = 'pty-x-1'
const A_SCREEN_WITH_NO_MESSAGE_BOX = {
  screen: async () => [],
  couldNotBringTheDraftBack: () => {}
}

const agentsOf = new WeakMap<SessionAsks, AgentsWithAsks>()
const toolDone = (asks: SessionAsks, tab: string, call: ToolCall): void => {
  for (const agent of agentsOf.get(asks)!.everyAgent()) agent.toolRan(tab, call)
}
const givenTo = new WeakMap<
  SessionAsks,
  (tab: string, payload: AskPayload, hook?: string) => void
>()
const onAsk = (asks: SessionAsks, tab: string, payload: AskPayload, hook?: string): void =>
  givenTo.get(asks)!(tab, payload, hook)
const dialogOf = (asks: SessionAsks, tab: string) => {
  const ask = asks.askNow(tab)
  return ask && dialogView(ask, 'Claude')
}

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-asks-'))
})
const watching: (() => void)[] = []
afterEach(() => {
  for (const stop of watching.splice(0)) stop()
  fs.rmSync(dir, { recursive: true, force: true })
})

function setup(more: Partial<Omit<SessionAskDeps, 'agents'> & AgentSide> = {}) {
  const writes: { data: string; at: number }[] = []
  const asksChanged: string[] = []
  const answered: { tab: string; reply: string }[] = []
  const session = { takesKeys: true }
  const deps: Omit<SessionAskDeps, 'agents'> = {
    showsPromptBeforeBind: () => false,
    boundKey: () => 'session-1',
    backendOf: () => 'claude',
    status: (): SessionStatus => 'waiting',
    awaitsInput: () => false,
    turnOver: (t) => ['waiting', 'idle'].includes(deps.status(t) ?? ''),
    type: async (t, keys, stillWanted) => {
      const typed = await typeKeys(
        (data) => writes.push({ data, at: Date.now() }),
        keys,
        stillWanted
      )
      if (typed && session.takesKeys) asks.dialogGone(t, false)
      return typed
    },
    ownerTouchedSince: () => false,
    ...more
  }
  const { agents, given, askMayHaveChanged } = agentsAsking(dir, (t) => deps.backendOf(t), more)
  const asks = new SessionAsks({ ...deps, agents })
  givenTo.set(asks, given)
  agentsOf.set(asks, agents)
  watching.push(asks.watchAsks())
  asks.listen({
    asksChanged: (t) => void asksChanged.push(t),
    answered: (tab, reply) => void answered.push({ tab, reply })
  })
  return { asks, session, writes, asksChanged, answered, askMayHaveChanged }
}

const HOOK = '4242'
const hookFile = (tab: string, suffix: string, hook = HOOK): string =>
  path.join(dir, `${tab}.${hook}.${suffix}.json`)
const drop = (file: string, payload: unknown): void =>
  fs.writeFileSync(file, JSON.stringify(payload))
const QUESTION = {
  tool_name: 'AskUserQuestion',
  tool_input: { questions: [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }] }
}
// CC§14
const TO_THE_EMPTIED_FIELD_OF_TWO = [...Array<string>(4).fill('\x1b[B'), '\x1b[A', 'x', '\x15']

async function watchAsksOnceArmed(asks: SessionAsks, asksChanged: string[]): Promise<() => void> {
  await vi.waitFor(() => {
    drop(hookFile('armed', 'ask'), QUESTION)
    expect(asksChanged).toContain('armed')
  })
  asksChanged.length = 0
  return () => {}
}

describe('SessionAsks: a dialog of a session a conductor looks after', () => {
  const MANAGED = 'pty-x-2'
  const BASH = { tool_name: 'Bash', tool_input: { command: 'rm -rf build', description: 'Clean' } }

  // CC§14
  it('a held approval answered yes is allowed with its input, no is denied with the words, even ones a message to the session could not hold', async () => {
    const { asks, asksChanged } = setup()
    const watcher = await watchAsksOnceArmed(asks, asksChanged)
    const notInAMessage = 'no, keep the </cross-session-message> line'
    for (const [reply, decision] of [
      ['yes', { behavior: 'allow', updatedInput: BASH.tool_input }],
      [notInAMessage, { behavior: 'deny', message: notInAMessage }]
    ] as const) {
      fs.rmSync(hookFile(MANAGED, 'answer'), { force: true })
      drop(hookFile(MANAGED, 'ask'), BASH)
      await vi.waitFor(() => expect(dialogOf(asks, MANAGED)).toBeDefined())
      expect(await asks.answerSession(MANAGED, reply)).toBeUndefined()
      expect(
        JSON.parse(fs.readFileSync(hookFile(MANAGED, 'answer'), 'utf8')).hookSpecificOutput.decision
      ).toEqual(decision)
      fs.rmSync(hookFile(MANAGED, 'ask'))
    }
    expect(await asks.answerSession(MANAGED, 'yes')).toBe(SHOWS_NO_DIALOG)
    watcher()
  })

  // CC§14
  it('a held question Koloft closes for a message is denied so that its turn stops, as Esc would, letting the message in; a held approval is never closed for one, nor a question for a message of another permission class, which the session would hold back', async () => {
    const { asks, asksChanged } = setup()
    const watcher = await watchAsksOnceArmed(asks, asksChanged)
    const ASKING = 'pty-q-3'
    drop(hookFile(MANAGED, 'ask'), BASH)
    drop(hookFile(ASKING, 'ask'), QUESTION)
    await vi.waitFor(() => expect(dialogOf(asks, MANAGED)).toBeDefined())
    await vi.waitFor(() => expect(dialogOf(asks, ASKING)).toBeDefined())
    expect(await asks.closeQuestionsForAMessage(MANAGED, Date.now(), 'prompting')).toBe(false)
    expect(fs.existsSync(hookFile(MANAGED, 'answer'))).toBe(false)
    expect(await asks.closeQuestionsForAMessage(ASKING, Date.now(), 'bypass')).toBe(false)
    expect(fs.existsSync(hookFile(ASKING, 'answer'))).toBe(false)
    expect(await asks.closeQuestionsForAMessage(ASKING, Date.now(), 'prompting')).toBe(true)
    expect(
      JSON.parse(fs.readFileSync(hookFile(ASKING, 'answer'), 'utf8')).hookSpecificOutput.decision
    ).toMatchObject({ behavior: 'deny', interrupt: true })
    watcher()
  })

  // CC§14
  it('a held question of several parts takes one line per part; a reply of any other line count is refused, answers nothing and leaves the question open', async () => {
    const { asks, asksChanged, answered } = setup()
    const watcher = await watchAsksOnceArmed(asks, asksChanged)
    const options = [{ label: 'Red' }, { label: 'Green' }]
    drop(hookFile(MANAGED, 'ask'), {
      tool_name: 'AskUserQuestion',
      tool_input: {
        questions: [
          { question: 'Which colour?', options },
          { question: 'Which size?', options: [{ label: 'Small' }, { label: 'Large' }] }
        ]
      }
    })
    await vi.waitFor(() => expect(dialogOf(asks, MANAGED)).toBeDefined())
    for (const reply of ['2', '2\n1\n1'])
      expect(await asks.answerSession(MANAGED, reply)).toBe(ONE_LINE_PER_QUESTION)
    expect(fs.existsSync(hookFile(MANAGED, 'answer'))).toBe(false)
    expect(answered).toEqual([])
    expect(await asks.answerSession(MANAGED, '2\nlarge')).toBeUndefined()
    expect(
      JSON.parse(fs.readFileSync(hookFile(MANAGED, 'answer'), 'utf8')).hookSpecificOutput.decision
        .updatedInput.answers
    ).toEqual({ 'Which colour?': 'Green', 'Which size?': 'Large' })
    watcher()
  })

  // CC§14
  it('a newer dialog on the same tab lets the older hook, answered at the Mac, go; a result of another call leaves the open one alone', async () => {
    const { asks, asksChanged } = setup()
    const watcher = await watchAsksOnceArmed(asks, asksChanged)
    drop(hookFile(MANAGED, 'ask', '1'), BASH)
    await vi.waitFor(() => expect(dialogOf(asks, MANAGED)?.text).toContain('rm -rf build'))
    const next = { tool_name: 'Bash', tool_input: { command: 'make' } }
    drop(hookFile(MANAGED, 'ask', '2'), next)
    await vi.waitFor(() => expect(fs.existsSync(hookFile(MANAGED, 'answer', '1'))).toBe(true))
    expect(JSON.parse(fs.readFileSync(hookFile(MANAGED, 'answer', '1'), 'utf8'))).toEqual({})
    toolDone(asks, MANAGED, { name: 'Bash', input: BASH.tool_input })
    expect(fs.existsSync(hookFile(MANAGED, 'answer', '2'))).toBe(false)
    expect(dialogOf(asks, MANAGED)?.text).toBe('Claude asks to run:\n```\nmake\n```')
    watcher()
  })

  // CC§12 CC§14
  it('a dialog answered yes at the Mac lets go of its own hook and of no other that came while it was up', async () => {
    const { asks, asksChanged } = setup()
    const watcher = await watchAsksOnceArmed(asks, asksChanged)
    const claude = agentsOf.get(asks)!.ownerOfTab(MANAGED) as unknown as ClaudeAsks
    const onAskSeen = vi.spyOn(claude, 'onAsk')
    claude.boxShows(MANAGED, 'approve Bash: rm -rf build')
    drop(hookFile(MANAGED, 'ask', '1'), BASH)
    await vi.waitFor(() => expect(dialogOf(asks, MANAGED)?.text).toContain('rm -rf build'))
    const next = { tool_name: 'Bash', tool_input: { command: 'make' } }
    drop(hookFile(MANAGED, 'ask', '2'), next)
    await vi.waitFor(() => expect(onAskSeen).toHaveBeenCalledWith(MANAGED, next, '2'))
    claude.boxShows(MANAGED, 'approve Bash: make')
    expect(JSON.parse(fs.readFileSync(hookFile(MANAGED, 'answer', '1'), 'utf8'))).toEqual({})
    expect(fs.existsSync(hookFile(MANAGED, 'answer', '2'))).toBe(false)
    expect(dialogOf(asks, MANAGED)?.text).toBe('Claude asks to run:\n```\nmake\n```')
    watcher()
  })

  // CC§12 CC§14
  it('a hook that comes only after its dialog was answered yes at the Mac is let go as it comes, never asked, unless it comes later than a hook of that dialog could', async () => {
    const { asks, asksChanged } = setup()
    const watcher = await watchAsksOnceArmed(asks, asksChanged)
    const claude = agentsOf.get(asks)!.ownerOfTab(MANAGED) as unknown as ClaudeAsks
    claude.boxShows(MANAGED, 'approve Bash: ls')
    claude.boxShows(MANAGED, null)
    drop(hookFile(MANAGED, 'ask', '3'), { tool_name: 'Bash', tool_input: { command: 'ls' } })
    await vi.waitFor(() =>
      expect(JSON.parse(fs.readFileSync(hookFile(MANAGED, 'answer', '3'), 'utf8'))).toEqual({})
    )
    expect(dialogOf(asks, MANAGED)).toBeUndefined()
    expect(asksChanged).toEqual([])

    claude.boxShows(MANAGED, 'approve Bash: pwd')
    claude.boxShows(MANAGED, null)
    const answeredAt = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(
      answeredAt + A_HOOK_COMES_AFTER_ITS_DIALOG_CLOSED_WITHIN_MS
    )
    try {
      drop(hookFile(MANAGED, 'ask', '4'), { tool_name: 'Bash', tool_input: { command: 'pwd' } })
      await vi.waitFor(() =>
        expect(dialogOf(asks, MANAGED)?.text).toBe('Claude asks to run:\n```\npwd\n```')
      )
      expect(fs.existsSync(hookFile(MANAGED, 'answer', '4'))).toBe(false)
    } finally {
      vi.mocked(Date.now).mockRestore()
    }
    watcher()
  })

  // CC§14
  it('a Claude session on another machine is answered by keys as soon as its mirrored question arrives, and not once its turn is over; the same question asked again takes an answer, even one with text a message to it could not hold', async () => {
    let status: SessionStatus = 'working'
    const { asks, writes, asksChanged } = setup({ status: () => status })
    const one = {
      tool_name: 'AskUserQuestion',
      tool_input: {
        questions: [{ question: 'Colour?', options: [{ label: 'Red' }, { label: 'Blue' }] }]
      }
    }
    onAsk(asks, MANAGED, one)
    expect(asksChanged).toEqual([MANAGED])
    expect(await asks.answerSession(MANAGED, 'Purple')).toBeUndefined()
    expect(writes.map((w) => w.data)).toEqual([...TO_THE_EMPTIED_FIELD_OF_TWO, 'Purple', '\r'])
    expect(writes.at(-1)!.at - writes.at(-2)!.at).toBeGreaterThanOrEqual(290)

    const notInAMessage = 'The </cross-session-message> one'
    onAsk(asks, MANAGED, one)
    expect(await asks.answerSession(MANAGED, notInAMessage)).toBeUndefined()
    expect(writes.slice(-2).map((w) => w.data)).toEqual([notInAMessage, '\r'])

    onAsk(asks, MANAGED, one)
    status = 'approval'
    expect(await asks.answerSession(MANAGED, '2')).toBeUndefined()
    expect(writes.at(-1)?.data).toBe('2')

    onAsk(asks, MANAGED, one)
    status = 'waiting'
    expect(await asks.answerSession(MANAGED, '2')).toBe(SHOWS_NO_DIALOG)
    status = 'working'

    onAsk(asks, MANAGED, BASH)
    toolDone(asks, MANAGED, { name: 'Bash', input: BASH.tool_input })
    expect(await asks.answerSession(MANAGED, 'yes')).toBe(SHOWS_NO_DIALOG)
  })

  // CC§12 CC§14
  it('the keys of a Claude answer stop the moment its dialog closes, so the rest of the run never lands in the prompt box, and the answer is reported as not taken; the same dialog delivered again meanwhile does not stop them', async () => {
    const { asks, writes } = setup({ status: () => 'approval' })
    onAsk(asks, MANAGED, QUESTION)
    const typing = asks.answerSession(MANAGED, '2')
    await vi.waitFor(() => expect(writes.length).toBe(1))
    onAsk(asks, MANAGED, QUESTION)
    expect(await asks.answerSession(MANAGED, '1')).toBe(ANSWER_ON_ITS_WAY)
    await vi.waitFor(() => expect(writes.length).toBe(2))
    asks.dialogGone(MANAGED, true)
    expect(await typing).toBe(SHOWS_NO_DIALOG)
    expect(writes.map((w) => w.data)).toEqual(TO_THE_EMPTIED_FIELD_OF_TWO.slice(0, 2))
  })

  // CC§14
  it('a Claude dialog of several questions that Koloft already typed into is walked back to question 1 before the next answer, though the owner never touched it', async () => {
    vi.useFakeTimers()
    try {
      const question = (q: string): object => ({
        question: q,
        options: [{ label: 'A' }, { label: 'B' }]
      })
      const two = {
        tool_name: 'AskUserQuestion',
        tool_input: { questions: [question('One?'), question('Two?')] }
      }
      const { asks, writes, session } = setup({ status: () => 'approval' })
      session.takesKeys = false
      onAsk(asks, MANAGED, two)
      const first = asks.answerSession(MANAGED, '1\n1')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(await first).toBe(ANSWER_NOT_TAKEN)
      const firstRun = writes.map((w) => w.data)
      expect(firstRun).not.toContain('\x1b[Z')
      const second = asks.answerSession(MANAGED, '2\n2')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(await second).toBe(ANSWER_NOT_TAKEN)
      expect(writes.slice(firstRun.length).map((w) => w.data)).toContain('\x1b[Z')
    } finally {
      vi.useRealTimers()
    }
  })

  // CC§14
  it('the keys of a Claude answer stop when the owner presses a key at the Mac meanwhile; Koloft says it left the dialog to the owner and withdraws the reply it had recorded', async () => {
    let pressed = false
    const { asks, writes, answered } = setup({
      status: () => 'approval',
      ownerTouchedSince: () => pressed
    })
    onAsk(asks, MANAGED, QUESTION)
    const typing = asks.answerSession(MANAGED, '2')
    await vi.waitFor(() => expect(writes.length).toBe(1))
    pressed = true
    expect(await typing).toBe(STARTED_IN_THE_TERMINAL)
    expect(writes).toHaveLength(1)
    expect(answered.at(-1)).toEqual({ tab: MANAGED, reply: '' })
  })

  // CODEX§20 AGY§14 AGY§16
  it('a Codex or Antigravity question the owner pressed keys in once it was on screen, even before Koloft read it, is left to the owner: Koloft neither presses keys nor answers or declines it through the session’s own API, and says so; keys pressed before it showed do not count', async () => {
    const shownBy = 1_000
    const question: CodexQuestion = {
      id: 0,
      questions: [{ question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Green' }] }],
      shownBy
    }
    for (const backend of ['codex', 'agy'] as const) {
      const inPlace: string[] = []
      const { asks, writes } = setup({
        backendOf: () => backend,
        pendingQuestion: () => question,
        ownerTouchedSince: (_tab, at) => shownBy >= at,
        answerInPlace: async (_tab, reply) => (inPlace.push(reply), {})
      })
      expect(await asks.answerSession(MANAGED, '2')).toBe(STARTED_IN_THE_TERMINAL)
      expect(await asks.answerSession(MANAGED, 'no')).toBe(STARTED_IN_THE_TERMINAL)
      expect(writes).toEqual([])
      expect(inPlace).toEqual([])
    }
    for (const backend of ['codex', 'agy'] as const) {
      const { asks } = setup({
        backendOf: () => backend,
        pendingQuestion: () => question,
        ownerTouchedSince: (_tab, at) => shownBy - 1 >= at,
        answerInPlace: async () => ({})
      })
      expect(await asks.answerSession(MANAGED, '2')).toBeUndefined()
    }
  })

  // CODEX§20
  it('a Codex answer stops pressing keys the moment the owner presses one in the question, says it left the question to the owner, and withdraws the reply it had recorded', async () => {
    let touched = false
    const question: CodexQuestion = {
      id: 0,
      questions: [
        {
          question: 'Which colour?',
          options: [{ label: 'Red' }, { label: 'Green' }],
          ownWords: true
        }
      ]
    }
    const { asks, writes, answered } = setup({
      backendOf: () => 'codex',
      pendingQuestion: () => question,
      ownerTouchedSince: () => touched
    })
    const typing = asks.answerSession(MANAGED, 'Purple')
    await vi.waitFor(() => expect(writes.length).toBe(1))
    touched = true
    expect(await typing).toBe(STARTED_IN_THE_TERMINAL)
    expect(writes.map((w) => w.data)).toEqual(['\x1b[B'])
    expect(answered.at(-1)).toEqual({ tab: MANAGED, reply: '' })
  })

  // CC§14
  it('a Claude dialog with a many-pick question the owner already pressed keys in is left to the owner, since Koloft’s digits would flip the ticks there; one with single picks is still answered', async () => {
    const fruit = {
      tool_name: 'AskUserQuestion',
      tool_input: {
        questions: [
          {
            question: 'Which fruits?',
            options: [{ label: 'Apple' }, { label: 'Banana' }],
            multiSelect: true
          }
        ]
      }
    }
    let pressedAt = 0
    const { asks, writes } = setup({
      status: () => 'approval',
      ownerTouchedSince: (_t, at) => pressedAt >= at
    })
    onAsk(asks, MANAGED, fruit)
    pressedAt = Date.now()
    expect(await asks.answerSession(MANAGED, 'Apple')).toBe(STARTED_IN_THE_TERMINAL)
    expect(writes).toEqual([])
    await new Promise((r) => setTimeout(r, 5))
    onAsk(asks, MANAGED, QUESTION)
    expect(await asks.answerSession(MANAGED, '2')).toBeUndefined()
    expect(writes.at(-1)?.data).toBe('2')
  })

  // CC§12 CC§14
  it('a Claude dialog answered by keys stays open until the session shows it closed, a second answer meanwhile is told to wait, and the first is told it was not taken if it never closes; a yes whose closing Koloft cannot see counts once typed, a no waits', async () => {
    vi.useFakeTimers()
    try {
      let closingShows = true
      const { asks, writes, session } = setup({
        status: () => 'approval',
        showsDialogsClosing: () => closingShows
      })
      session.takesKeys = false
      onAsk(asks, MANAGED, BASH)
      const first = asks.answerSession(MANAGED, 'yes')
      await vi.advanceTimersByTimeAsync(0)
      expect(dialogOf(asks, MANAGED)?.text).toContain('rm -rf build')
      expect(await asks.answerSession(MANAGED, 'yes')).toBe(ANSWER_ON_ITS_WAY)
      expect(writes.map((w) => w.data)).toEqual(['1'])

      await vi.advanceTimersByTimeAsync(A_TAKEN_ANSWER_SHOWS_WITHIN_MS)
      expect(await first).toBe(ANSWER_NOT_TAKEN)
      const again = asks.answerSession(MANAGED, 'yes')
      await vi.advanceTimersByTimeAsync(0)
      asks.dialogGone(MANAGED, false)
      expect(await again).toBeUndefined()
      expect(dialogOf(asks, MANAGED)).toBeUndefined()

      closingShows = false
      onAsk(asks, MANAGED, BASH)
      expect(await asks.answerSession(MANAGED, 'yes')).toBeUndefined()
      expect(dialogOf(asks, MANAGED)).toBeUndefined()
      onAsk(asks, MANAGED, BASH)
      const no = asks.answerSession(MANAGED, 'no')
      await vi.advanceTimersByTimeAsync(0)
      expect(dialogOf(asks, MANAGED)).toBeDefined()
      asks.dialogGone(MANAGED, false)
      expect(await no).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  function answeredByKeysItCannotSeeClose(more: Parameters<typeof setup>[0] = {}) {
    let status: SessionStatus = 'approval'
    const s = setup({ status: () => status, showsDialogsClosing: () => false, ...more })
    s.session.takesKeys = false
    return { ...s, setStatus: (next: SessionStatus) => void (status = next) }
  }

  for (const [after, end, then] of [
    [
      'its dialog closes and a later approval shows that Koloft cannot read',
      (asks: SessionAsks, setStatus: (s: SessionStatus) => void) => {
        setStatus('waiting')
        asks.dialogGone(MANAGED, false)
        setStatus('approval')
      },
      asksWhatKoloftCannotSee()
    ],
    [
      'a new dialog shows, which takes an answer as usual',
      (asks: SessionAsks) => onAsk(asks, MANAGED, BASH),
      undefined
    ],
    [
      'a new dialog shows and goes as its command runs, answered at the Mac',
      (asks: SessionAsks) => {
        onAsk(asks, MANAGED, BASH)
        toolDone(asks, MANAGED, { name: 'Bash', input: BASH.tool_input })
      },
      asksWhatKoloftCannotSee()
    ],
    [
      'the tab is forgotten',
      (asks: SessionAsks) => asks.forget(MANAGED),
      asksWhatKoloftCannotSee()
    ],
    [
      'the wait for the first to be taken runs out',
      () => vi.advanceTimersByTimeAsync(A_TAKEN_ANSWER_SHOWS_WITHIN_MS),
      asksWhatKoloftCannotSee()
    ]
  ] as const)
    // CC§12 CC§14
    it(`a second yes to a Claude approval answered by keys whose closing Koloft cannot see is told the first is on its way and presses nothing, the first still counting as taken; once ${after}, an answer is judged as before`, async () => {
      vi.useFakeTimers()
      try {
        const { asks, writes, setStatus } = answeredByKeysItCannotSeeClose()
        onAsk(asks, MANAGED, BASH)
        const first = asks.answerSession(MANAGED, 'yes')
        expect(await asks.answerSession(MANAGED, 'yes')).toBe(ANSWER_ON_ITS_WAY)
        expect(await first).toBeUndefined()
        expect(await asks.answerSession(MANAGED, 'yes')).toBe(ANSWER_ON_ITS_WAY)
        const forNoAsk = { byASession: true, askId: '' }
        expect(await asks.answerSession(MANAGED, 'yes', forNoAsk)).toBe(ANSWER_ON_ITS_WAY)
        expect(writes.map((w) => w.data)).toEqual(['1'])

        await end(asks, setStatus)
        expect(await asks.answerSession(MANAGED, 'yes')).toBe(then)
      } finally {
        vi.useRealTimers()
      }
    })

  // CC§12 CC§14
  it('an answer to a Claude approval whose keys never went in is not on its way: the next answer to it is told Koloft cannot read it, whether the typing was stopped or broke', async () => {
    for (const type of [
      async () => false,
      async () => {
        throw new Error('the terminal is gone')
      }
    ]) {
      const { asks, writes } = answeredByKeysItCannotSeeClose({ type })
      onAsk(asks, MANAGED, BASH)
      await asks.answerSession(MANAGED, 'yes').catch(() => undefined)
      expect(await asks.answerSession(MANAGED, 'yes')).toBe(asksWhatKoloftCannotSee())
      expect(writes).toEqual([])
    }
  })

  // CC§12 CC§14
  it('an answer from the card of an older Claude approval that is over, while Koloft’s keys for the newer one are on their way, is told what it was told before, not that an answer is on its way; one from the newer card is told to wait', async () => {
    const { asks } = answeredByKeysItCannotSeeClose()
    onAsk(asks, MANAGED, BASH)
    const older = asks.askNow(MANAGED)!.id
    toolDone(asks, MANAGED, { name: 'Bash', input: BASH.tool_input })
    onAsk(asks, MANAGED, { ...BASH, tool_input: { command: 'rm -rf dist', description: 'Clean' } })
    const newer = asks.askNow(MANAGED)!.id
    expect(newer).not.toBe(older)
    expect(await asks.answerSession(MANAGED, 'yes', { askId: newer })).toBeUndefined()

    expect(await asks.answerSession(MANAGED, 'yes', { askId: older })).toBe(
      asksWhatKoloftCannotSee()
    )
    expect(await asks.answerSession(MANAGED, 'yes', { askId: newer })).toBe(ANSWER_ON_ITS_WAY)
  })

  // CC§12 CC§14
  it('a second answer to a Claude approval answered by keys whose closing Koloft cannot see is told the first is on its way for as long as its keys take to go in, and the short wait counts from when they did', async () => {
    vi.useFakeTimers()
    try {
      const typing = A_TAKEN_ANSWER_SHOWS_WITHIN_MS + 1000
      const { asks } = answeredByKeysItCannotSeeClose({
        type: () => new Promise((r) => setTimeout(() => r(true), typing))
      })
      onAsk(asks, MANAGED, BASH)
      const first = asks.answerSession(MANAGED, 'yes')
      await vi.advanceTimersByTimeAsync(typing - 1)
      expect(await asks.answerSession(MANAGED, 'yes')).toBe(ANSWER_ON_ITS_WAY)

      await vi.advanceTimersByTimeAsync(1)
      expect(await first).toBeUndefined()
      await vi.advanceTimersByTimeAsync(A_TAKEN_ANSWER_SHOWS_WITHIN_MS - 1)
      expect(await asks.answerSession(MANAGED, 'yes')).toBe(ANSWER_ON_ITS_WAY)
      await vi.advanceTimersByTimeAsync(1)
      expect(await asks.answerSession(MANAGED, 'yes')).toBe(asksWhatKoloftCannotSee())
    } finally {
      vi.useRealTimers()
    }
  })

  // CODEX§3 CODEX§20
  it('a Codex approval is pressed y or Esc only while it is open; a one-question list is pressed the digit of the option named by number or label; any other question is refused as not probed, saying the butler can press its keys unless a session answers through koloft session answer, whose reply says how to press them itself', async () => {
    let approval: { id: number } | undefined
    let question: CodexQuestion | undefined
    let input = false
    const { asks, writes } = setup({
      backendOf: () => 'codex',
      pendingApproval: () => approval,
      pendingQuestion: () => question,
      awaitsInput: () => input
    })
    expect(await asks.answerSession(MANAGED, 'yes')).toBe(SHOWS_NO_DIALOG)
    input = true
    expect(await asks.answerSession(MANAGED, 'yes')).toBe(inputNotProbed('Codex'))
    expect(inputNotProbed('Codex')).toContain('The butler can still answer')
    expect(await asks.answerSession(MANAGED, 'yes', { byASession: true })).toBe(
      'Codex is asking something Koloft cannot answer from here: it answers a yes-or-no approval, or questions that each pick an option from a list.'
    )
    question = {
      id: 0,
      questions: [{ question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Green' }] }]
    }
    expect(await asks.answerSession(MANAGED, '3')).toContain('one option')
    expect(await asks.answerSession(MANAGED, 'blue')).toContain('one option')
    expect(await asks.answerSession(MANAGED, '2')).toBeUndefined()
    expect(await asks.answerSession(MANAGED, ' green ')).toBeUndefined()
    approval = { id: 7 }
    for (const reply of ['yes', '没问题', 'no'])
      expect(await asks.answerSession(MANAGED, reply)).toBeUndefined()
    expect(writes.map((w) => w.data)).toEqual(['2', '2', 'y', 'y', '\x1b'])
  })

  // CODEX§3
  it('a key for a Codex approval that waits to be typed while the owner answers that approval in the terminal, with a second approval now open, is not pressed', async () => {
    let approval = { id: 7 }
    const typed: string[] = []
    let typeNow: (() => void) | undefined
    const { asks } = setup({
      backendOf: () => 'codex',
      pendingApproval: () => approval,
      type: async (_t, keys, stillWanted) => {
        await new Promise<void>((go) => (typeNow = go))
        if (stillWanted && !stillWanted()) return false
        typed.push(...keys)
        return true
      }
    })
    const answering = asks.answerSession(MANAGED, 'yes', { askId: '7' })
    await vi.waitFor(() => expect(typeNow).toBeDefined())
    approval = { id: 8 }
    typeNow!()
    expect(await answering).toContain(NO_LONGER_OPEN)
    expect(typed).toEqual([])
  })

  it('an answer to a Codex approval that went away while Koloft tried it in place, with another approval open now, is refused and presses nothing: the owner is told the one that waits now, another session only why, as koloft session answer adds that ask itself', async () => {
    let approval: { id: number; command?: string } = { id: 7 }
    const { asks, writes } = setup({
      backendOf: () => 'codex',
      pendingApproval: () => approval,
      answerInPlace: async () => {
        approval = { id: 8, command: 'make' }
        return false
      }
    })
    const refused = await asks.answerSession(MANAGED, 'yes', { askId: '7' })
    expect(refused).toContain(NO_LONGER_OPEN)
    expect(refused).toContain('make')
    expect(await asks.answerSession(MANAGED, 'yes', { askId: '7', byASession: true })).toBe(
      NO_LONGER_OPEN
    )
    expect(writes).toEqual([])
  })

  it('an answer that names no ask, sent just as a Codex approval opens, answers it', async () => {
    let approval: { id: number } | undefined
    const { asks, writes } = setup({
      backendOf: () => 'codex',
      pendingApproval: () => approval,
      answerInPlace: async () => {
        approval = { id: 8 }
        return false
      }
    })
    expect(await asks.answerSession(MANAGED, 'yes')).toBeUndefined()
    expect(writes.map((w) => w.data)).toEqual(['y'])
  })

  // CODEX§3
  it('a Codex approval whose place a second one takes while the session still waits for approval: the second is told as asked, the answer to the first counts as taken, and the second takes an answer at once', async () => {
    let approval: { id: number; command: string } | undefined = { id: 0, command: 'touch a.txt' }
    const { asks, session, writes, asksChanged, askMayHaveChanged } = setup({
      backendOf: () => 'codex',
      status: () => 'approval',
      pendingApproval: () => approval
    })
    const asked: string[] = []
    asks.listen({ asked: (_t, ask) => void asked.push(ask.id) })
    askMayHaveChanged(MANAGED)
    expect(asked).toEqual(['0'])
    session.takesKeys = false
    const first = asks.answerSession(MANAGED, 'yes', { askId: '0' })
    await vi.waitFor(() => expect(writes.map((w) => w.data)).toEqual(['y']))
    asksChanged.length = 0
    approval = { id: 1, command: 'touch b.txt' }
    askMayHaveChanged(MANAGED)
    expect(asksChanged).toEqual([MANAGED])
    expect(asked).toEqual(['0', '1'])
    expect(await first).toBeUndefined()
    session.takesKeys = true
    expect(await asks.answerSession(MANAGED, 'yes', { askId: '1' })).toBeUndefined()
    expect(writes.map((w) => w.data)).toEqual(['y', 'y'])
  })

  // AGY§10 AGY§14 AGY§16
  it('an Antigravity approval whose place a second one takes while the session still waits for approval: the second is told as asked; a late answer to the first, however often it is sent, is refused as no longer open, names the second and reaches the session by no route; the second takes its own answer, words and all, with no key pressed', async () => {
    let approval = { id: 'c1:4', command: 'touch a.txt' }
    const reached: string[] = []
    const { asks, writes, answered, askMayHaveChanged } = setup({
      backendOf: () => 'agy',
      status: () => 'approval',
      pendingApproval: () => approval,
      answerInPlace: async (_tab, reply) => (reached.push(`${approval.command}: ${reply}`), {})
    })
    const asked: string[] = []
    asks.listen({ asked: (_t, ask) => void asked.push(ask.id) })
    askMayHaveChanged(MANAGED)
    approval = { id: 'c1:5', command: 'rm -rf build' }
    askMayHaveChanged(MANAGED)
    expect(asked).toEqual(['c1:4', 'c1:5'])
    const lateYes = () => asks.answerSession(MANAGED, 'yes', { askId: 'c1:4' })
    for (const refused of [await lateYes(), await lateYes()]) {
      expect(refused).toContain(NO_LONGER_OPEN)
      expect(refused).toContain('rm -rf build')
    }
    expect([reached, answered]).toEqual([[], []])
    expect(asks.askNow(MANAGED)?.id).toBe('c1:5')
    const said: string[] = []
    const words = 'only delete the cache'
    const taken = await asks.answerSession(MANAGED, words, {
      askId: 'c1:5',
      sayAsItsOwnMessage: async (w) => void said.push(w)
    })
    expect(taken).toBeUndefined()
    expect(reached).toEqual([`rm -rf build: ${words}`])
    expect(said).toEqual([])
    expect(writes).toEqual([])
  })

  // AGY§14 AGY§16
  it('an answer an Antigravity session does not take in place presses no key and is refused with words that it may not have arrived and to look in its terminal, and the ask stays open; when another ask is open by then, the answer is told its own is no longer open and which one is', async () => {
    const colour: CodexQuestion = {
      id: 'c1:7',
      questions: [{ question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Green' }] }]
    }
    let approval: { id: string; command: string } | undefined = { id: 'c1:4', command: 'ls' }
    let nextOpens = (): void => {}
    const { asks, writes } = setup({
      backendOf: () => 'agy',
      status: () => 'approval',
      pendingApproval: () => approval,
      pendingQuestion: () => colour,
      answerInPlace: async () => (nextOpens(), false)
    })
    for (const reply of ['yes', 'no', 'only list the cache'])
      expect(await asks.answerSession(MANAGED, reply)).toBe(ONLY_IN_THE_TERMINAL)
    expect(ONLY_IN_THE_TERMINAL).toMatch(/cannot say that this answer arrived/)
    expect(ONLY_IN_THE_TERMINAL).not.toMatch(/nothing was answered/)
    expect(ONLY_IN_THE_TERMINAL).toMatch(/in its terminal/)
    expect(asks.askNow(MANAGED)?.id).toBe('c1:4')
    nextOpens = () => void (approval = { id: 'c1:5', command: 'rm -rf build' })
    const refused = await asks.answerSession(MANAGED, 'yes', { askId: 'c1:4' })
    expect(refused).toContain(NO_LONGER_OPEN)
    expect(refused).toContain('rm -rf build')
    nextOpens = () => {}
    approval = undefined
    for (const reply of ['2', 'no'])
      expect(await asks.answerSession(MANAGED, reply)).toBe(ONLY_IN_THE_TERMINAL)
    expect(await asks.answerSession(MANAGED, 'blue')).toContain('one option')
    expect(asks.askNow(MANAGED)?.id).toBe('c1:7')
    expect(writes).toEqual([])
  })

  // CODEX§3 AGY§10
  it('an approval shown ahead of a Codex question still open leaves the answer to that question waiting, and a second answer still on its way', async () => {
    let approval: { id: string; command: string } | undefined
    let question: CodexQuestion | undefined
    const { asks, session, writes, askMayHaveChanged } = setup({
      backendOf: () => 'codex',
      status: () => 'approval',
      pendingApproval: () => approval,
      pendingQuestion: () => question
    })
    question = {
      id: 'q',
      questions: [{ question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Green' }] }]
    }
    askMayHaveChanged(MANAGED)
    session.takesKeys = false
    let settled = false
    void asks.answerSession(MANAGED, '2', { askId: 'q' }).then(() => (settled = true))
    await vi.waitFor(() => expect(writes.map((w) => w.data)).toEqual(['2']))
    approval = { id: 'a', command: 'rm -rf build' }
    askMayHaveChanged(MANAGED)
    await new Promise((r) => setTimeout(r, 50))
    expect(settled).toBe(false)
    expect(await asks.answerSession(MANAGED, 'yes')).toBe(ANSWER_ON_ITS_WAY)
  })

  // CODEX§20
  it('a Codex dialog of several questions takes one line per question, each pressed as its digit or as a note under "None of the above"; a reply of any other line count is refused and presses nothing', async () => {
    const colours = [{ label: 'Red' }, { label: 'Green' }]
    const question: CodexQuestion = {
      id: 0,
      questions: [
        { question: 'Which colour?', options: colours, ownWords: true },
        { question: 'Which size?', options: [{ label: 'Small' }, { label: 'Large' }] }
      ]
    }
    const { asks, writes } = setup({
      backendOf: () => 'codex',
      pendingQuestion: () => question
    })
    expect(await asks.answerSession(MANAGED, 'Purple')).toBe(ONE_LINE_PER_QUESTION)
    expect(await asks.answerSession(MANAGED, 'Purple\nHuge')).toBe(ONE_LINE_PER_QUESTION)
    expect(writes).toEqual([])
    expect(await asks.answerSession(MANAGED, 'Purple\nlarge')).toBeUndefined()
    expect(writes.map((w) => w.data)).toEqual(['\x1b[B', '\x1b[B', '\t', 'Purple', '\r', '2'])
  })

  // AGY§14
  it('an Antigravity question that takes several picks gets no buttons, and an answer with fewer lines than there are questions is refused with how many picks each line may hold', async () => {
    const fruits = {
      question: 'Which fruits?',
      options: [{ label: 'Apple' }, { label: 'Banana' }, { label: 'Cherry' }],
      ownWords: true as const,
      multiSelect: true as const
    }
    const colour = {
      question: 'Which colour?',
      options: [{ label: 'Red' }, { label: 'Blue' }],
      ownWords: true as const
    }
    const { asks, writes } = setup({
      backendOf: () => 'agy',
      pendingQuestion: () => ({ id: 'c1:2', questions: [fruits, colour] })
    })
    const question: CodexQuestion = { id: 'c1:1', questions: [fruits] }
    expect(dialogView(pendingAskOf(stored(question)), 'Antigravity').choices).toEqual([])
    expect(await asks.answerSession(MANAGED, '1, 3')).toBe(
      'Reply with one line per question: a number (or several, split by commas, where it takes more than one) or your own answer.'
    )
    expect(writes).toEqual([])
  })
})

describe('SessionAsks: an answer typed as keys counts only once the session shows it took it', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const COLOUR: CodexQuestion = {
    id: 'q1',
    questions: [{ question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Green' }] }]
  }

  function codexAsking(more: Parameters<typeof setup>[0] = {}, approval?: { id: number }) {
    const s = setup({
      backendOf: () => 'codex',
      pendingApproval: () => approval,
      pendingQuestion: () => (approval ? undefined : COLOUR),
      ...more
    })
    s.session.takesKeys = false
    return s
  }

  for (const [what, approval, reply] of [
    ['a question', undefined, '2'],
    ['an approval', { id: 7 }, 'yes']
  ] as const)
    it(`keys the session ignores for ${what} are reported as not taken`, async () => {
      const { asks, writes } = codexAsking({}, approval)
      const answered = asks.answerSession(TAB, reply)
      await vi.advanceTimersByTimeAsync(A_TAKEN_ANSWER_SHOWS_WITHIN_MS)
      expect(writes).not.toEqual([])
      expect(await answered).toBe(ANSWER_NOT_TAKEN)
    })

  it('an answer that shows up late, but in time, counts as answered', async () => {
    const { asks } = codexAsking()
    const answered = asks.answerSession(TAB, '2')
    await vi.advanceTimersByTimeAsync(10_000)
    asks.dialogGone(TAB, false)
    expect(await answered).toBeUndefined()
  })

  for (const [what, approval] of [
    ['question', undefined],
    ['approval', { id: 7 }]
  ] as const)
    it(`a second answer to one Codex ${what} while the first one's keys go in, or wait to be seen taken, is told to wait and reaches the session by no route, though the dialog's id changed meanwhile; once the first is not taken, a new answer goes in`, async () => {
      let id = 'hook:1'
      let viaApi = false
      let inPlaceTries = 0
      const { asks, writes } = codexAsking(
        {
          pendingQuestion: () => (approval ? undefined : { ...COLOUR, id }),
          answerInPlace: async () => (++inPlaceTries, viaApi && {})
        },
        approval
      )
      const first = asks.answerSession(TAB, approval ? 'yes' : '1')
      await vi.advanceTimersByTimeAsync(0)
      expect(writes.length).toBeGreaterThan(0)
      id = 'traj:4'
      viaApi = true
      expect(await asks.answerSession(TAB, approval ? 'no' : '2')).toBe(ANSWER_ON_ITS_WAY)
      await vi.advanceTimersByTimeAsync(A_TAKEN_ANSWER_SHOWS_WITHIN_MS / 2)
      expect(await asks.answerSession(TAB, approval ? 'no' : '2')).toBe(ANSWER_ON_ITS_WAY)
      const firstKeys = [approval ? 'y' : '1']
      expect(writes.map((w) => w.data)).toEqual(firstKeys)
      expect(inPlaceTries).toBe(1)
      await vi.advanceTimersByTimeAsync(A_TAKEN_ANSWER_SHOWS_WITHIN_MS)
      expect(await first).toBe(ANSWER_NOT_TAKEN)
      expect(await asks.answerSession(TAB, approval ? 'yes' : '1')).toBeUndefined()
      expect(inPlaceTries).toBe(2)
    })

  it('an answer waiting on a tab that closes is reported at once, not after the whole wait', async () => {
    const { asks } = codexAsking()
    const answered = asks.answerSession(TAB, '2')
    await vi.advanceTimersByTimeAsync(0)
    asks.forget(TAB)
    expect(await answered).toBe(ANSWER_NOT_TAKEN)
  })

  it('an answer the session took in place, not as keys, counts at once', async () => {
    const { asks, writes } = codexAsking({ answerInPlace: async () => ({}) })
    expect(await asks.answerSession(TAB, '2')).toBeUndefined()
    expect(writes).toEqual([])
  })

  it('the wait starts once every key is typed, so an answer slow to go in that the session takes is not called ignored', async () => {
    const typing = A_TAKEN_ANSWER_SHOWS_WITHIN_MS + 1000
    const { asks } = codexAsking({
      type: () => new Promise((r) => setTimeout(() => r(true), typing))
    })
    const answered = asks.answerSession(TAB, '2')
    await vi.advanceTimersByTimeAsync(typing + 1000)
    asks.dialogGone(TAB, false)
    expect(await answered).toBeUndefined()
  })

  it('an answer the session takes while its keys are still going in counts as answered', async () => {
    const several: CodexQuestion = {
      id: 'q2',
      questions: [COLOUR.questions[0], COLOUR.questions[0]]
    }
    const { asks, writes } = codexAsking({ pendingQuestion: () => several })
    const answered = asks.answerSession(TAB, '2\n1')
    await vi.advanceTimersByTimeAsync(0)
    expect(writes).toHaveLength(1)
    asks.dialogGone(TAB, false)
    await vi.advanceTimersByTimeAsync(A_TAKEN_ANSWER_SHOWS_WITHIN_MS * 2)
    expect(await answered).toBeUndefined()
    expect(writes.length).toBeGreaterThan(1)
  })
})

// CC§14 CODEX§3
describe('SessionAsks: words that are not yes or no, to an approval answered by keys, are a no with a reason', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const BASH = { tool_name: 'Bash', tool_input: { command: 'npm i' } }
  const PLAN = { tool_name: 'ExitPlanMode', tool_input: { plan: 'Install with npm' } }
  const ESC = '\x1b'
  const NOT_IN_A_CLAUDE_MESSAGE = '</cross-session-message>'
  const A_MESSAGE_THAT_WAITED_RUNS_FOR_MS = 20_000

  function approvalOf(backend: 'claude' | 'codex' | 'agy', claudeAsks: AskPayload = BASH) {
    const tab = {
      status: 'approval' as SessionStatus,
      approval: { id: 7 } as { id: number } | undefined,
      othersWait: false
    }
    const s = setup({
      backendOf: () => backend,
      status: () => tab.status,
      pendingApproval: () => tab.approval,
      showsDialogsClosing: () => true,
      queueDrained: () => !tab.othersWait
    })
    s.session.takesKeys = false
    if (backend === 'claude') onAsk(s.asks, TAB, claudeAsks)
    const theNoIsTaken = (next: SessionStatus): void => {
      tab.status = next
      tab.approval = undefined
      s.asks.dialogGone(TAB, false)
    }
    const saidAsAMessage: string[] = []
    const saidBehindOthers: boolean[] = []
    const answer = (reply: string, messageNotSent?: string): Promise<string | undefined> =>
      s.asks.answerSession(TAB, reply, {
        sayAsItsOwnMessage: async (words, behindOthers) => {
          saidAsAMessage.push(words)
          saidBehindOthers.push(behindOthers)
          return messageNotSent
        }
      })
    const typed = (): string[] => s.writes.map((w) => w.data)
    return { ...s, tab, theNoIsTaken, answer, saidAsAMessage, saidBehindOthers, typed }
  }

  for (const [backend, words] of [
    ['claude', 'no, use pnpm\ninstead'],
    ['codex', `no, use pnpm\ninstead of ${NOT_IN_A_CLAUDE_MESSAGE}`]
  ] as const)
    it(`${backend}: the no key alone is typed, and the words, whatever text its messages can hold, are handed over as a message of their own once the approval is gone and the turn is over`, async () => {
      const { tab, theNoIsTaken, answer, saidAsAMessage, saidBehindOthers, typed } =
        approvalOf(backend)
      const answering = answer(words)
      await vi.advanceTimersByTimeAsync(5000)
      theNoIsTaken('working')
      await vi.advanceTimersByTimeAsync(1000)
      expect(saidAsAMessage).toEqual([])
      tab.status = 'waiting'
      await vi.advanceTimersByTimeAsync(1000)
      expect(await answering).toBeUndefined()
      expect(saidAsAMessage).toEqual([words])
      expect(saidBehindOthers).toEqual([false])
      expect(typed()).toEqual([ESC])
    })

  // CODEX§17
  it('codex: with other messages already waiting for its turn, the words are handed over behind them once the approval is gone, without waiting for the turn those start to end', async () => {
    const { tab, theNoIsTaken, answer, saidAsAMessage, saidBehindOthers, typed } =
      approvalOf('codex')
    tab.othersWait = true
    const answering = answer('no, use pnpm')
    await vi.advanceTimersByTimeAsync(1000)
    expect(saidAsAMessage).toEqual([])
    tab.othersWait = false
    theNoIsTaken('working')
    await vi.advanceTimersByTimeAsync(1000)
    expect(await answering).toBeUndefined()
    expect(saidAsAMessage).toEqual(['no, use pnpm'])
    expect(saidBehindOthers).toEqual([true])
    expect(typed()).toEqual([ESC])
  })

  // CC§14
  it.each([
    ['a command', BASH],
    ['a plan', PLAN]
  ])(
    'claude: words given with a no to %s go in once, behind a message that already waited and runs for 20 s, and the owner is told no error',
    async (_, claudeAsks) => {
      const { tab, theNoIsTaken, answer, saidAsAMessage, saidBehindOthers, typed } = approvalOf(
        'claude',
        claudeAsks
      )
      const answering = answer('no, use pnpm')
      await vi.advanceTimersByTimeAsync(0)
      theNoIsTaken('working')
      await vi.advanceTimersByTimeAsync(A_MESSAGE_THAT_WAITED_RUNS_FOR_MS)
      expect(await answering).toBeUndefined()
      expect(saidAsAMessage).toEqual(['no, use pnpm'])
      expect(saidBehindOthers).toEqual([true])
      tab.status = 'waiting'
      await vi.advanceTimersByTimeAsync(A_MESSAGE_THAT_WAITED_RUNS_FOR_MS)
      expect(saidAsAMessage).toEqual(['no, use pnpm'])
      expect(typed()).toEqual([ESC])
    }
  )

  // CC§14
  it.each([
    ['nothing waits', 0],
    ['the message that waited ends after 3 s', 3_000]
  ])(
    'claude: when %s, words given with a no go in at once after it, and not again while the turn they start runs on',
    async (_, runsForMs) => {
      const { tab, theNoIsTaken, answer, saidAsAMessage, saidBehindOthers } = approvalOf('claude')
      const answering = answer('no, use pnpm')
      await vi.advanceTimersByTimeAsync(0)
      theNoIsTaken(runsForMs ? 'working' : 'waiting')
      await vi.advanceTimersByTimeAsync(runsForMs)
      tab.status = 'waiting'
      await vi.advanceTimersByTimeAsync(100)
      expect(saidAsAMessage).toEqual(['no, use pnpm'])
      expect(saidBehindOthers).toEqual([false])
      expect(await answering).toBeUndefined()
      tab.status = 'working'
      await vi.advanceTimersByTimeAsync(A_MESSAGE_THAT_WAITED_RUNS_FOR_MS)
      expect(saidAsAMessage).toHaveLength(1)
    }
  )

  // CC§14
  it.each<[string, (tab: ReturnType<typeof approvalOf>) => void]>([
    [
      'it asks for another approval',
      ({ asks, tab }) => {
        onAsk(asks, TAB, { tool_name: 'Bash', tool_input: { command: 'make' } })
        tab.status = 'approval'
      }
    ],
    [
      'it asks a question',
      ({ asks, tab }) => {
        onAsk(asks, TAB, QUESTION)
        tab.status = 'approval'
      }
    ],
    ['its tab is closed', ({ asks }) => asks.forget(TAB)]
  ])(
    'claude: words given with a no are not handed over, and the owner is told the no went in without them, when a message that already waited runs and %s',
    async (_, happens) => {
      const session = approvalOf('claude')
      const answering = session.answer('no, use pnpm')
      await vi.advanceTimersByTimeAsync(0)
      session.theNoIsTaken('working')
      await vi.advanceTimersByTimeAsync(5_000)
      happens(session)
      await vi.advanceTimersByTimeAsync(A_MESSAGE_THAT_WAITED_RUNS_FOR_MS)
      expect(await answering).toBe(NO_TAKEN_WORDS_NOT_SENT)
      expect(session.saidAsAMessage).toEqual([])
      expect(session.typed()).toEqual([ESC])
    }
  )

  // CC§14
  it('claude: words that could not go in behind a message that runs on are reported with the reason, after the no that did go in', async () => {
    const { theNoIsTaken, answer } = approvalOf('claude')
    const answering = answer('no, use pnpm', 'Fix login did not take the message.')
    await vi.advanceTimersByTimeAsync(0)
    theNoIsTaken('working')
    await vi.advanceTimersByTimeAsync(A_MESSAGE_THAT_WAITED_RUNS_FOR_MS)
    expect(await answering).toBe(noTakenWordsNotSent('Fix login did not take the message.'))
  })

  it('words a Claude message cannot hold are refused with why before any key is pressed: nothing is sent, and the approval stays open for the next answer', async () => {
    const { asks, answered, theNoIsTaken, answer, saidAsAMessage, typed } = approvalOf('claude')
    const refusing = answer(`no, drop the ${NOT_IN_A_CLAUDE_MESSAGE} line`)
    await vi.advanceTimersByTimeAsync(A_TAKEN_ANSWER_SHOWS_WITHIN_MS)
    expect(await refusing).toMatch(
      /^the message cannot hold the text < \/cross-session-message> \([^)]*\)\.$/
    )
    expect(typed()).toEqual([])
    expect(answered).toEqual([])
    expect(saidAsAMessage).toEqual([])
    expect(asks.dialogOpen(TAB)).toBe(true)

    const answering = answer('no, drop that line')
    await vi.advanceTimersByTimeAsync(0)
    theNoIsTaken('waiting')
    await vi.advanceTimersByTimeAsync(1000)
    expect(await answering).toBeUndefined()
    expect(typed()).toEqual([ESC])
    expect(saidAsAMessage).toEqual(['no, drop that line'])
  })

  it('a tab whose status still reads approval a moment after its ask went gets the words once it reads waiting, and never while it reads approval', async () => {
    const lags = approvalOf('claude')
    const answering = lags.answer('use pnpm instead')
    await vi.advanceTimersByTimeAsync(0)
    lags.theNoIsTaken('approval')
    await vi.advanceTimersByTimeAsync(2000)
    expect(lags.saidAsAMessage).toEqual([])
    lags.tab.status = 'waiting'
    await vi.advanceTimersByTimeAsync(1000)
    expect(await answering).toBeUndefined()
    expect(lags.saidAsAMessage).toEqual(['use pnpm instead'])

    const stays = approvalOf('claude')
    const again = stays.answer('use pnpm instead')
    await vi.advanceTimersByTimeAsync(0)
    stays.theNoIsTaken('approval')
    await vi.advanceTimersByTimeAsync(A_TAKEN_ANSWER_SHOWS_WITHIN_MS)
    expect(await again).toBe(NO_TAKEN_WORDS_NOT_SENT)
    expect(stays.saidAsAMessage).toEqual([])
  })

  it('the words are not handed over, and the owner is told the no went in without them, when another approval opens before the turn is over', async () => {
    const { tab, theNoIsTaken, answer, saidAsAMessage, typed } = approvalOf('codex')
    const answering = answer('use pnpm instead')
    await vi.advanceTimersByTimeAsync(0)
    theNoIsTaken('working')
    tab.approval = { id: 8 }
    tab.status = 'approval'
    await vi.advanceTimersByTimeAsync(A_TAKEN_ANSWER_SHOWS_WITHIN_MS)
    expect(await answering).toBe(NO_TAKEN_WORDS_NOT_SENT)
    expect(saidAsAMessage).toEqual([])
    expect(typed()).toEqual([ESC])
  })

  it('the words are not handed over when the session never takes the no, or takes it and its turn does not end in time', async () => {
    const ignored = approvalOf('codex')
    const answering = ignored.answer('use pnpm instead')
    await vi.advanceTimersByTimeAsync(A_TAKEN_ANSWER_SHOWS_WITHIN_MS)
    expect(await answering).toBe(ANSWER_NOT_TAKEN)
    expect(ignored.saidAsAMessage).toEqual([])

    const goesOn = approvalOf('codex')
    const again = goesOn.answer('use pnpm instead')
    await vi.advanceTimersByTimeAsync(0)
    goesOn.theNoIsTaken('working')
    await vi.advanceTimersByTimeAsync(A_TAKEN_ANSWER_SHOWS_WITHIN_MS)
    expect(await again).toBe(NO_TAKEN_WORDS_NOT_SENT)
    expect(goesOn.saidAsAMessage).toEqual([])
  })

  it('words whose message could not be delivered are reported with the reason, after the no that did go in', async () => {
    const { theNoIsTaken, answer } = approvalOf('codex')
    const answering = answer('use pnpm instead', 'Fix login closed before it was ready.')
    await vi.advanceTimersByTimeAsync(0)
    theNoIsTaken('waiting')
    await vi.advanceTimersByTimeAsync(1000)
    expect(await answering).toBe(noTakenWordsNotSent('Fix login closed before it was ready.'))
  })

  it.each(['no', '不行'])('a plain no, "%s", hands over nothing after its key', async (reply) => {
    const { theNoIsTaken, answer, saidAsAMessage, typed } = approvalOf('codex')
    const answering = answer(reply)
    await vi.advanceTimersByTimeAsync(0)
    theNoIsTaken('waiting')
    await vi.advanceTimersByTimeAsync(1000)
    expect(await answering).toBeUndefined()
    expect(saidAsAMessage).toEqual([])
    expect(typed()).toEqual([ESC])
  })

  for (const backend of ['claude', 'codex', 'agy'] as const)
    it(`${backend}: a reply with no text is not an answer: no key is pressed`, async () => {
      const { answer, typed } = approvalOf(backend)
      expect(await answer(' ')).toBe('Reply yes or no, or say what to do instead.')
      expect(typed()).toEqual([])
    })
})

// CC§14
describe('Claude Code: an ask its hook holds for an answer from Discord', () => {
  it('a tab on this Mac gets the marker that makes its hook hold the ask, and loses it when the tab ends; a tab on another machine never gets it, as its hook only records the ask', () => {
    const claude = new ClaudeAsks({
      regDir: () => dir,
      permissionClass: () => 'prompting',
      showsDialogsClosing: () => false,
      onThisMac: (tab) => tab === 'here',
      onScreenNoSoonerThan: () => Date.now(),
      asksInTheBrowser: () => {},
      waitsForApproval: () => {},
      hearsAllAskedSoFar: async () => true,
      ...A_SCREEN_WITH_NO_MESSAGE_BOX
    })
    const marker = (tab: string): boolean => fs.existsSync(path.join(dir, `${tab}.answerable`))
    claude.answersMayComeFromElsewhere('here', true)
    claude.answersMayComeFromElsewhere('there', true)
    expect([marker('here'), marker('there')]).toEqual([true, false])
    claude.forgetAsks('here')
    expect(marker('here')).toBe(false)
  })

  const A_LOST_ASK_FILE_IS_SWEPT_UP = { timeout: 2500 }
  const heldAsks = () => {
    const claude = new ClaudeAsks({
      regDir: () => dir,
      permissionClass: () => 'prompting',
      showsDialogsClosing: () => false,
      onThisMac: () => true,
      onScreenNoSoonerThan: () => Date.now(),
      asksInTheBrowser: () => {},
      waitsForApproval: () => {},
      hearsAllAskedSoFar: async () => true,
      ...A_SCREEN_WITH_NO_MESSAGE_BOX
    })
    claude.answersMayComeFromElsewhere('here', true)
    const asked: { tab: string; id: string }[] = []
    watching.push(
      claude.listenToAsks({
        gone: () => {},
        changed: () => {},
        asked: (tab, ask) => void asked.push({ tab, id: ask.id })
      })
    )
    return { claude, asked }
  }

  const LIVE_HOOK = String(process.pid)
  const NEXT_LIVE_HOOK = String(process.ppid)
  const ABOVE_EVERY_MACOS_PID = '999999'
  const TWO_SWEEPS_MS = 2500
  const A_MARK_LANDS_AFTER_AN_EARLIER_WRITE_MS = 20

  // PLATFORM§28
  it('a held ask is found within about a second even when the folder watch never reports it; one left by a hook that is no longer running, or written before its tab was marked, is not', async () => {
    const realWatch = fs.watch.bind(fs)
    const silent = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-silent-'))
    const spy = vi.spyOn(fs, 'watch').mockImplementation((() => realWatch(silent)) as never)
    try {
      drop(hookFile('here', 'ask', NEXT_LIVE_HOOK), QUESTION)
      await new Promise((r) => setTimeout(r, A_MARK_LANDS_AFTER_AN_EARLIER_WRITE_MS))
      const { claude, asked } = heldAsks()
      drop(hookFile('here', 'ask', ABOVE_EVERY_MACOS_PID), QUESTION)
      drop(hookFile('here', 'ask', LIVE_HOOK), QUESTION)
      await vi.waitFor(
        () => expect(asked.map((a) => a.tab)).toEqual(['here']),
        A_LOST_ASK_FILE_IS_SWEPT_UP
      )
      await new Promise((r) => setTimeout(r, TWO_SWEEPS_MS))
      expect(asked).toHaveLength(1)
      await claude.answer('here', asked[0]!.id, 'yes', {
        status: () => 'approval',
        awaitsInput: () => false,
        turnOver: () => false,
        type: async () => true,
        ownerTouchedSince: () => false,
        answered: () => {},
        goingIn: () => {}
      })
      expect(fs.existsSync(hookFile('here', 'answer', LIVE_HOOK))).toBe(true)
    } finally {
      spy.mockRestore()
      for (const stop of watching.splice(0)) stop()
      fs.rmSync(silent, { recursive: true, force: true })
    }
  })

  // ADR-0062
  it('the ask of a tab that ran on without Koloft is open again, though files beside it are half written or went away as Koloft came to read them', () => {
    const wentAway = (file: string): void => fs.symlinkSync(path.join(dir, 'gone'), file)
    const halfWritten = (file: string): void => fs.writeFileSync(file, '{"tool_name"')
    for (const [cannotBeRead, its, beside] of [
      [wentAway, LIVE_HOOK, NEXT_LIVE_HOOK],
      [halfWritten, NEXT_LIVE_HOOK, LIVE_HOOK]
    ] as const) {
      cannotBeRead(hookFile('here', 'ask', beside))
      const { claude } = heldAsks()
      claude.takeBack('here')
      expect(claude.askNow('here')).toBeUndefined()
      drop(hookFile('here', 'ask', its), QUESTION)
      claude.takeBack('here')
      expect(claude.askNow('here')).toBeDefined()
      for (const hook of [its, beside]) fs.rmSync(hookFile('here', 'ask', hook))
    }
  })

  // PLATFORM§28
  it('an ask file read again by the sweep is never a new ask: one answered while its hook has not yet removed its file is not asked again, and does not push aside the next ask of the same tab', async () => {
    const { claude, asked } = heldAsks()
    const first = { tool_name: 'Bash', tool_input: { command: 'make one' } }
    const next = { tool_name: 'Bash', tool_input: { command: 'make two' } }
    drop(hookFile('here', 'ask', LIVE_HOOK), first)
    await vi.waitFor(() => expect(asked).toHaveLength(1), A_LOST_ASK_FILE_IS_SWEPT_UP)
    expect(
      await claude.answer('here', asked[0]!.id, 'yes', {
        status: () => 'approval',
        awaitsInput: () => false,
        turnOver: () => false,
        type: async () => true,
        ownerTouchedSince: () => false,
        answered: () => {},
        goingIn: () => {}
      })
    ).toEqual({ taken: 'now' })
    drop(hookFile('here', 'ask', NEXT_LIVE_HOOK), next)
    await vi.waitFor(() => expect(asked).toHaveLength(2), A_LOST_ASK_FILE_IS_SWEPT_UP)
    await new Promise((r) => setTimeout(r, TWO_SWEEPS_MS))
    expect(asked).toHaveLength(2)
    expect(claude.askNow('here')?.id).toBe(asked[1]!.id)
    expect(fs.existsSync(hookFile('here', 'answer', NEXT_LIVE_HOOK))).toBe(false)
  })
})

describe('Claude Code: an ask read from its transcript', () => {
  it('shows only once Koloft has given it the id an answer to it must carry', () => {
    const claude = new ClaudeAsks({
      regDir: () => dir,
      permissionClass: () => 'prompting',
      showsDialogsClosing: () => false,
      onThisMac: () => true,
      onScreenNoSoonerThan: () => Date.now(),
      asksInTheBrowser: () => {},
      waitsForApproval: () => {},
      hearsAllAskedSoFar: async () => true,
      ...A_SCREEN_WITH_NO_MESSAGE_BOX
    })
    const ask = QUESTION as AskPayload
    claude.heard(TAB, { type: 'asked', ask })
    expect(claude.askShown(TAB)).toBeUndefined()
    claude.onAsk(TAB, ask)
    expect(claude.askShown(TAB)?.id).toBe(claude.askNow(TAB)?.id)
  })
})

// CC§14
describe('Claude Code: a question in a tab on another machine', () => {
  const question = (text: string, labels: string[], multiSelect = false) => ({
    question: text,
    options: labels.map((label) => ({ label })),
    multiSelect
  })
  const TWO_QUESTIONS = {
    tool_name: 'AskUserQuestion',
    tool_input: {
      questions: [
        question('Which colour?', ['Red', 'Green']),
        question('Which size?', ['Small', 'Large'])
      ]
    }
  }
  const MANY_PICKS = {
    tool_name: 'AskUserQuestion',
    tool_input: { questions: [question('Which fruits?', ['Apple', 'Banana'], true)] }
  }
  const SHIFT_TAB_SENT = '\x1b[Z'

  it('counts a key the owner pressed since the time its machine gives as no later than the question showed, though before Koloft read it, as started there: a many-pick question is left to the owner, two questions are answered from the first one back; a key pressed before that time does not count', async () => {
    const readAt = Date.now()
    const pullBefore = readAt - 2000
    const claude = new ClaudeAsks({
      regDir: () => dir,
      permissionClass: () => 'prompting',
      showsDialogsClosing: () => false,
      onThisMac: () => false,
      asksInTheBrowser: () => {},
      waitsForApproval: () => {},
      hearsAllAskedSoFar: async () => true,
      onScreenNoSoonerThan: () => pullBefore,
      ...A_SCREEN_WITH_NO_MESSAGE_BOX
    })
    let tabs = 0
    const answer = async (ask: unknown, reply: string, keyAt: number) => {
      const tab = `there-${++tabs}`
      claude.onAsk(tab, ask as AskPayload)
      const typed: string[] = []
      const outcome = await claude.answer(tab, undefined, reply, {
        status: () => 'approval',
        awaitsInput: () => false,
        turnOver: () => false,
        type: async (keys) => (typed.push(...keys), true),
        ownerTouchedSince: (at) => keyAt >= at,
        answered: () => {},
        goingIn: () => {}
      })
      return { outcome, typed }
    }
    const sinceThePull = readAt - 1500
    const beforeThePull = readAt - 2500

    expect(await answer(MANY_PICKS, 'Apple', sinceThePull)).toEqual({
      outcome: { refused: 'started-in-the-terminal' },
      typed: []
    })
    expect((await answer(MANY_PICKS, 'Apple', beforeThePull)).outcome).toEqual({ taken: 'watch' })
    expect((await answer(TWO_QUESTIONS, '2\n2', sinceThePull)).typed).toContain(SHIFT_TAB_SENT)
    expect((await answer(TWO_QUESTIONS, '2\n2', beforeThePull)).typed).not.toContain(SHIFT_TAB_SENT)
  })
})
