import fs from 'fs'
import path from 'path'
import { vi } from 'vitest'
import type { AskPayload } from '../../../src/shared/sessionEvent'
import type { PendingAsk } from '../../../src/core/agent/ask'
import { typeKeys } from '../../../src/core/typeKeys'
import { ClaudeDialogWatch } from '../../../src/agents/claude/main/claudeDialogWatch'
import { aMomentLaterForAMove } from '../../../src/agents/claude/main/jobMoves'
import { SessionAsks } from '../../../src/plugins/sessions/main/sessionAsks'
import { sleep } from '../../../src/core/sleep'
import { agentsAsking } from './agentAsks'
import { besideAScrap, boxOf, SCRAP_OF_OLDER_WORDS } from './claudeBoxes'

const TAB = 'pty-x-1'
const ESC = '\x1b'
const SHIFT_TAB = '\x1b[Z'
const PERSON_READS_THE_BOX_MS = 3_000
const A_HOOK_LOOKS_FOR_ITS_ANSWER_EVERY_MS = 1_000
const ANSWERED_BY_THE_NEW_RULE_AFTER_MS = 15
const A_NEW_BOX_DROPS_KEYS_FOR_MS = 150
const THE_NEXT_BOX_COMES_AFTER_A_KEY_MS = 5
const A_MACHINE_ANSWERS_AFTER_MS = 1_000
const THE_SESSIONS_FOLDER = '/ws'
const WINDOW = { columns: 80, rows: 60 }

// CC§14
export interface Ask {
  name: string
  payload: AskPayload
  words: string
  yes: string
}

const ask = (name: string, tool_name: string, tool_input: object, words: string): Ask => ({
  name,
  payload: { tool_name, tool_input: { ...tool_input }, cwd: THE_SESSIONS_FOLDER },
  words,
  yes: 'yes'
})

export const command = (text: string): Ask =>
  ask(text, 'Bash', { command: text }, `approve Bash: ${text.replace(/\s+/g, ' ')}`)
export const longCommand = (text: string, end = ''): Ask => ({
  ...command(`${text} ${'x'.repeat(800)}${end}`),
  words: 'permission prompt'
})
export const read = (file: string, part: { offset?: number; limit?: number } = {}): Ask =>
  ask(file, 'Read', { file_path: file, ...part }, `approve Read: ${file}`)
export const write = (file: string, content = 'x'): Ask =>
  ask(file, 'Write', { file_path: file, content }, `approve Write: ${file}`)
export const edit = (file: string, from = 'a'): Ask =>
  ask(
    file,
    'Edit',
    { file_path: file, old_string: from, new_string: 'b' },
    `approve Update: ${file}`
  )
export const inFolder = (cwd: string, asked: Ask): Ask => ({
  ...asked,
  payload: { ...asked.payload, cwd }
})
export const fetchOf = (url: string): Ask =>
  ask(url, 'WebFetch', { url, prompt: 'p' }, `approve Fetch: ${url}`)
export const notebookEdit: Ask = ask(
  '/out/a.ipynb',
  'NotebookEdit',
  { notebook_path: '/out/a.ipynb', new_source: 'x' },
  'approve Edit Notebook'
)
export const webSearch: Ask = ask(
  'WebSearch',
  'WebSearch',
  { query: 'chairs' },
  'approve Web Search'
)
export const skill: Ask = ask('Skill', 'Skill', { skill: 'tidy' }, 'approve Skill')
export const aDialogThatIsNoToolsAsk: Ask = ask('sandbox', 'sandbox', {}, 'sandbox request')
export const buy = (item: string, input: object = {}): Ask =>
  ask(item, `mcp__shop__${item}`, input, `approve shop - ${item} (MCP)`)
export const buyOfAServerNamedMyShopAi: Ask = ask(
  'buy_it',
  'mcp__my_shop_ai__buy_it',
  {},
  'approve my shop.ai - buy_it (MCP)'
)
export const underItsTitle = (asked: Ask): Ask => ({
  ...asked,
  words: 'approve shop - Annotated Title (MCP)'
})
export const plan = (text: string): Ask => ask(text, 'ExitPlanMode', { plan: text }, 'approve plan')
export const question = (text: string, ...labels: string[]): Ask => ({
  ...ask(
    text,
    'AskUserQuestion',
    { questions: [{ question: text, options: labels.map((label) => ({ label })) }] },
    `answer: ${text} (${labels.join(' · ')})`
  ),
  yes: '1'
})
export const questionOfManyPicks = (text: string, ...labels: string[]): Ask => {
  const one = question(text, ...labels)
  const [asked] = one.payload.tool_input!.questions as object[]
  return {
    ...one,
    payload: { ...one.payload, tool_input: { questions: [{ ...asked, multiSelect: true }] } },
    yes: '1, 2'
  }
}
export const longQuestion = (text: string): Ask => ({
  ...question(`${text} ${'x'.repeat(800)}`, 'Red', 'Green'),
  words: 'input needed'
})

let helpers = 0
let hooksStarted = 0
export const ofAHelper = (asked: Ask): Ask => ({
  ...asked,
  payload: { ...asked.payload, agent_id: `helper-${++helpers}` }
})
// CC§8
const TEAMMATE = { agentId: 'amate1-c67194339cdf63e7', task: { id: 'td0vxjzpg', type: 'teammate' } }
export const ofATeammate = (asked: Ask): Ask => ({
  ...asked,
  payload: { ...asked.payload, agent_id: TEAMMATE.agentId }
})
const isAHelpers = (a: Ask): boolean => !!a.payload.agent_id

const AN_EMPTY_MESSAGE_BOX = ['─'.repeat(WINDOW.columns), '❯ ', '─'.repeat(WINDOW.columns)]

export type Seen = (lines: string[]) => string[]
export const nothingIsSeen: Seen = () => []
export const seenInAShapeKoloftDoesNotKnow: Seen = (lines) =>
  lines.filter((line) => !/[─╌]{10}/u.test(line))

export const seenBesideOlderWords: Seen = (lines) => besideAScrap(lines, SCRAP_OF_OLDER_WORDS)

export function nameOf({ what }: PendingAsk): string {
  if (what.kind === 'questions') return what.questions[0].question
  if (what.kind === 'plan') return what.plan!
  const url = (JSON.parse(what.input ?? '{}') as { url?: string }).url
  return what.command ?? what.file?.path ?? url ?? what.tool!.nameWithoutItsServer
}

// CC§14
export function claudeAsking(
  dir: string,
  {
    reportsItsBox = true,
    turnOver = true,
    saysItWaits = true,
    onAnotherMachine = false,
    ofAJobThatMayEditFiles = false,
    seen = ((lines) => lines) as Seen,
    rows = WINDOW.rows
  } = {}
) {
  const waiting: Ask[] = []
  const hooks = new Map<Ask, string>()
  const answeredYes: string[] = []
  const answeredNo: string[] = []
  const keysInNoBox: string[] = []
  const keys: string[] = []
  const asked: { name: string; id: string }[] = []
  let onScreen: Ask | undefined
  let drawnAt = 0
  let wordsSent: string | undefined
  let framesHeldUp: string[] | undefined
  let screenHeldUp: string[] | undefined
  const screenNow = (): string[] =>
    onScreen
      ? boxOf(onScreen.payload, onScreen.words, { ...WINDOW, rows }, !reportsItsBox)
      : AN_EMPTY_MESSAGE_BOX
  let personPressedAt = 0
  let dialogShown = false
  let timesSaidToWait = 0
  let timesTheMachineWasAsked = 0
  let machineAnswers = true
  const loggedThere: Ask[] = []

  const saidToWait = (): boolean => !reportsItsBox && saysItWaits && waiting.length > 0

  const { agents, given, claude } = agentsAsking(dir, () => 'claude', {
    showsDialogsClosing: () => watch.showsDialogsClosing(TAB),
    waitsForApproval: () => void timesSaidToWait++,
    screen: async () => seen(screenHeldUp ?? screenNow()),
    onThisMac: () => !onAnotherMachine,
    hearsAllAskedSoFar: async () => {
      timesTheMachineWasAsked++
      await sleep(A_MACHINE_ANSWERS_AFTER_MS)
      if (machineAnswers) for (const a of loggedThere.splice(0)) given(TAB, a.payload)
      return machineAnswers
    }
  })
  const asks = new SessionAsks({
    agents,
    showsPromptBeforeBind: () => false,
    boundKey: () => 'session-1',
    backendOf: () => 'claude',
    status: () => {
      if (dialogShown || saidToWait()) return 'approval'
      return turnOver ? 'waiting' : 'working'
    },
    awaitsInput: () => false,
    turnOver: () => turnOver && !saidToWait(),
    type: (_tab, typed, stillWanted) => typeKeys(press, typed, stillWanted),
    ownerTouchedSince: (_tab, at) => personPressedAt >= at
  })
  const noFolderWatch = vi.spyOn(fs, 'watch').mockImplementation(() => {
    throw new Error('the test hands over each ask itself')
  })
  const stop = asks.watchAsks()
  noFolderWatch.mockRestore()
  asks.listen({ asked: (_tab, a) => void asked.push({ name: nameOf(a), id: a.id }) })

  const program = {}
  const watch = new ClaudeDialogWatch({
    watchedProcess: () => program,
    reply: () => {},
    dialogShown: aMomentLaterForAMove(
      (_tab, shown) => {
        dialogShown = shown
        if (!shown) asks.dialogGone(TAB, false)
      },
      () => ofAJobThatMayEditFiles
    ),
    closed: () => asks.dialogGone(TAB, true),
    box: (tab, words) => claude.boxShows(tab, words)
  })
  const sendFrame = (body: string): void => {
    if (!reportsItsBox) return
    const frame = `\x1b]7501;${body}:app=claude-code\x07`
    if (framesHeldUp) framesHeldUp.push(frame)
    else watch.data(TAB, frame)
  }
  sendFrame('state=working')

  function draw(afterTheLastBox = 'working'): void {
    const drawn = waiting.filter((a) => !(isAHelpers(a) && hooks.has(a)))
    if (!onScreen || !drawn.includes(onScreen)) {
      onScreen = drawn[0]
      drawnAt = Date.now()
    }
    if (onScreen?.words === wordsSent) return
    wordsSent = onScreen?.words
    if (!onScreen) return sendFrame(`state=${afterTheLastBox}`)
    const kind = onScreen.payload.tool_name === 'AskUserQuestion' ? 'question' : 'permission'
    const msg = Buffer.from(onScreen.words).toString('base64')
    sendFrame(`state=blocked:kind=${kind}:msg=${msg}`)
  }

  const hookFile = (hook: string, what: string): string =>
    path.join(dir, `${TAB}.${hook}.${what}.json`)
  function hookEnds(a: Ask): void {
    const hook = hooks.get(a)
    if (!hook) return
    for (const what of ['ask', 'answer']) fs.rmSync(hookFile(hook, what), { force: true })
    hooks.delete(a)
  }
  function hookLooksForItsAnswer(a: Ask): void {
    const hook = hooks.get(a)
    if (!hook || !fs.existsSync(hookFile(hook, 'answer'))) return
    const { hookSpecificOutput } = JSON.parse(fs.readFileSync(hookFile(hook, 'answer'), 'utf8'))
    const behavior = hookSpecificOutput?.decision.behavior
    hookEnds(a)
    if (behavior && waiting.includes(a)) end([a], behavior === 'allow' ? answeredYes : answeredNo)
    draw()
  }

  function end(ended: Ask[], as: string[]): void {
    for (const a of ended) {
      waiting.splice(waiting.indexOf(a), 1)
      as.push(a.name)
    }
  }

  function press(key: string): void {
    keys.push(key)
    const box = onScreen
    if (!box) return void keysInNoBox.push(key)
    if (Date.now() - drawnAt < A_NEW_BOX_DROPS_KEYS_FOR_MS) return
    const tool = box.payload.tool_name
    const [asked] = (box.payload.tool_input?.questions ?? []) as { multiSelect?: true }[]
    const takesAYes = asked?.multiSelect ? /^\r$/ : /^[1-4]$/
    const yes = tool === 'ExitPlanMode' ? key === SHIFT_TAB : takesAYes.test(key)
    if (key === ESC) {
      const goesWithIt = (a: Ask): boolean =>
        !isAHelpers(a) && !isAHelpers(box) && a.payload.tool_name === tool
      const refused = waiting.filter((a) => a === box || goesWithIt(a))
      refused.forEach(hookEnds)
      end(refused, answeredNo)
      draw('idle')
    } else if (yes) {
      end([box], answeredYes)
      draw()
    }
  }

  function turnStops({ besideAnIdleTeammate = false } = {}): void {
    const stillRun = waiting.filter(isAHelpers).map((a) => a.payload.agent_id!)
    claude.heard(TAB, {
      type: 'stop',
      reported: [
        ...(besideAnIdleTeammate ? [TEAMMATE.task] : []),
        ...stillRun.map((id) =>
          id === TEAMMATE.agentId ? TEAMMATE.task : { id, type: 'subagent' }
        )
      ]
    })
  }

  async function settled<T>(promise: Promise<T>): Promise<T> {
    let done = false
    void promise.finally(() => (done = true)).catch(() => undefined)
    while (!done) await vi.advanceTimersByTimeAsync(50)
    return promise
  }

  return {
    answeredYes,
    answeredNo,
    keys,
    keysInNoBox,
    asked,
    hears(a: Ask, { held = false } = {}): void {
      if (!held) return given(TAB, a.payload)
      const hook = String(++hooksStarted)
      hooks.set(a, hook)
      fs.writeFileSync(hookFile(hook, 'ask'), JSON.stringify(a.payload))
      given(TAB, a.payload, hook)
      const looking = setInterval(() => {
        hookLooksForItsAnswer(a)
        if (!hooks.has(a)) clearInterval(looking)
      }, A_HOOK_LOOKS_FOR_ITS_ANSWER_EVERY_MS)
    },
    isLoggedThere: (a: Ask): void => void loggedThere.push(a),
    machineAnswers: (does: boolean): void => void (machineAnswers = does),
    timesTheMachineWasAsked: (): number => timesTheMachineWasAsked,
    waitsFor(...more: Ask[]): void {
      waiting.push(...more)
      draw()
    },
    runsAsItsOwnHookSaysYes(a: Ask): void {
      if (!waiting.includes(a)) throw new Error(`${a.name} was answered by a key`)
      waiting.splice(waiting.indexOf(a), 1)
      draw()
      this.toolRan(a)
    },
    helperEnds(itsAsk?: Ask): void {
      if (itsAsk) waiting.splice(waiting.indexOf(itsAsk), 1)
      claude.heard(TAB, { type: 'prompt' })
      if (!reportsItsBox) asks.dialogGone(TAB, false)
      turnStops()
      draw()
    },
    turnStops,
    tabWaitsNoMore: (): void => claude.tabWaitsNoMore(TAB),
    mainConversationCompacts: (): void =>
      claude.heard(TAB, { type: 'bound', key: 'session-1', idleCompaction: true }),
    stillHeld: (): string[] =>
      [...hooks].filter(([, h]) => !fs.existsSync(hookFile(h, 'answer'))).map(([a]) => a.name),
    personPresses(key: string): void {
      personPressedAt = Date.now() - THE_NEXT_BOX_COMES_AFTER_A_KEY_MS
      press(key)
    },
    async personAllowsAlways(alsoAllowed: Ask): Promise<void> {
      this.personPresses('2')
      await vi.advanceTimersByTimeAsync(ANSWERED_BY_THE_NEW_RULE_AFTER_MS)
      end([alsoAllowed], answeredYes)
      draw()
    },
    outputIsHeldUp(): void {
      framesHeldUp = []
      screenHeldUp = screenNow()
    },
    heldUpOutputComes(): void {
      const frames = framesHeldUp ?? []
      framesHeldUp = undefined
      screenHeldUp = undefined
      for (const frame of frames) watch.data(TAB, frame)
    },
    toolRan: (a: Ask, input = a.payload.tool_input!): void =>
      void claude.toolRan(TAB, { name: a.payload.tool_name!, input }),
    named: (): string | undefined => {
      const now = asks.askNow(TAB)
      return now && nameOf(now)
    },
    idOf(a: Ask): string {
      const told = asked.findLast((x) => x.name === a.name)
      if (!told) throw new Error(`${a.name} was never told as asked`)
      return told.id
    },
    takesAReplyNow: (): boolean => asks.takesAReplyNow(TAB),
    timesSaidToWait: (): number => timesSaidToWait,
    onScreen: (): string | undefined => onScreen?.name,
    answer: (
      reply: string,
      askId = asks.askNow(TAB)?.id,
      byASession = false
    ): Promise<string | undefined> =>
      settled(asks.answerSession(TAB, reply, { askId, byASession })),
    answerSentNow: (reply: string, askId?: string): Promise<string | undefined> =>
      asks.answerSession(TAB, reply, { askId }),
    settled,
    later: (ms = PERSON_READS_THE_BOX_MS) => vi.advanceTimersByTimeAsync(ms),
    stop
  }
}
