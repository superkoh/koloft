import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionStatus } from '../../../../src/shared/types'
import type { AskPayload } from '../../../../src/shared/sessionEvent'
import { typeKeys } from '../../../../src/core/typeKeys'
import {
  asksWhatKoloftCannotSee,
  SessionAsks,
  SHOWS_NO_DIALOG,
  UNSENT_WORDS_IN_THE_WAY
} from '../../../../src/plugins/sessions/main/sessionAsks'
import { AskButtons, answeredWith } from '../../../../src/plugins/discord/main/buttons'
import { ANSWER_NOT_TAKEN, dialogView } from '../../../../src/plugins/sessions/main/dialog'
import { agentsAsking } from '../../helpers/agentAsks'
import { claudeMessageBox, type ClaudeLook } from '../../helpers/claudeMessageBox'

const TAB = 'pty-x-1'
const NO_HOOK_FOLDER = ''
const EVERY_WAIT_OF_KOLOFT_IS_OVER_MS = 40_000
const THE_PERSON_STOPPED_TYPING_MS = 2000
const KOLOFT_SEES_A_CLOSED_DIALOG_AFTER_MS = 50
const DRAFT = 'half a message\nand its second line'
const A_DRAFT_TALLER_THAN_THE_WINDOW = Array.from({ length: 60 }, (_, n) => `line ${n}`).join('\n')
const OTHER_DRAFT = 'words put aside before'
const ESC = '\x1b'
const CTRL_S = '\x13'
const SHIFT_TAB = '\x1b[Z'

interface Ask {
  payload: AskPayload
  rows: string[]
  isAPlan?: boolean
  reply: string
  lastKey: string
}

const BASH: Ask = {
  payload: { tool_name: 'Bash', tool_input: { command: 'make' } },
  rows: ['make', '', '1. Yes', '2. No'],
  reply: 'yes',
  lastKey: '1'
}
const ABOUT_STASHES = 'echo "tab to stash, then: draft stashed"'
const BASH_ABOUT_STASHES: Ask = {
  ...BASH,
  payload: { tool_name: 'Bash', tool_input: { command: ABOUT_STASHES } },
  rows: [ABOUT_STASHES, '', '1. Yes', '2. No']
}
const PLAN: Ask = {
  payload: { tool_name: 'ExitPlanMode', tool_input: { plan: 'Ship it.' } },
  rows: ['Ready to code?', 'Ship it.', '', '1. Yes', '2. No'],
  isAPlan: true,
  reply: 'yes',
  lastKey: SHIFT_TAB
}
const QUESTION: Ask = {
  payload: {
    tool_name: 'AskUserQuestion',
    tool_input: { questions: [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }] }
  },
  rows: ['Which?', '', '1. A', '2. B', '3. Type something.', '─', '4. Chat about this'],
  reply: 'neither of them',
  lastKey: '\r'
}

interface Tab extends ClaudeLook {
  closingShows?: boolean
  oneReadFailsAfterEachCtrlS?: boolean
}

function claudeTab(look: Tab = {}) {
  const sent: string[] = []
  const pressed: string[] = []
  const reachedTheDialog: string[] = []
  const announced: string[] = []
  const cardSettledWith: string[] = []
  const toldTheDraftIsStillAside: string[] = []
  let status: SessionStatus = 'working'
  let personPressedAt = 0
  let screenReads = true
  let nextReadFails = false
  const box = claudeMessageBox({ ...look, sent: (line) => sent.push(line) })
  const { agents, given } = agentsAsking(NO_HOOK_FOLDER, () => 'claude', {
    showsDialogsClosing: () => look.closingShows ?? true,
    screen: async () => {
      const reads = screenReads && !nextReadFails
      nextReadFails = false
      return reads ? box.rows() : undefined
    },
    couldNotBringTheDraftBack: (tab) => toldTheDraftIsStillAside.push(tab)
  })
  const asks = new SessionAsks({
    agents,
    showsPromptBeforeBind: () => false,
    boundKey: () => 'session-1',
    backendOf: () => 'claude',
    status: () => status,
    awaitsInput: () => false,
    turnOver: () => status === 'waiting',
    type: (_tab, keys, stillWanted) =>
      typeKeys(
        (key) => {
          pressed.push(key)
          nextReadFails = key === CTRL_S && !!look.oneReadFailsAfterEachCtrlS
          return box.press(key)
        },
        keys,
        stillWanted
      ),
    ownerTouchedSince: (_tab, at) => personPressedAt >= at
  })
  const discordCard = new AskButtons({
    owner: () => undefined,
    openAskId: (tab) => asks.askNow(tab)?.id,
    answer: async () => undefined,
    respond: async () => undefined,
    followUp: async () => undefined,
    edit: async (_placed, card) => void cardSettledWith.push(card.footer!)
  })
  asks.listen({
    asksChanged: (tab) => void discordCard.check(tab),
    answered: (tab, reply) => {
      announced.push(reply)
      discordCard.answered(tab, reply)
    }
  })
  const close = (next?: Ask): void => {
    box.closeDialog()
    status = next ? 'approval' : 'waiting'
    setTimeout(() => {
      asks.dialogGone(TAB, false)
      void discordCard.check(TAB)
    }, KOLOFT_SEES_A_CLOSED_DIALOG_AFTER_MS)
    if (next) ask(next)
  }
  function ask(asked: Ask, next?: Ask): void {
    status = 'approval'
    box.openDialog({
      rows: asked.rows,
      isAPlan: asked.isAPlan,
      takeKeys: (keys) => {
        reachedTheDialog.push(keys)
        if (keys === ESC || keys === asked.lastKey) close(next)
      }
    })
    given(TAB, asked.payload)
    const open = asks.askNow(TAB)!
    const card = discordCard.attach(TAB, open.id, dialogView(open, 'Claude'), {
      accent: 0,
      header: '',
      body: ''
    })
    discordCard.placed(card, { channelId: 'channel', messageId: 'message' })
  }
  return {
    box,
    sent,
    pressed,
    reachedTheDialog,
    announced,
    cardSettledWith,
    toldTheDraftIsStillAside,
    ask,
    dialogEndsAndAnotherOpens: close,
    dialogOpen: () => asks.dialogOpen(TAB),
    screenCanBeRead: (canBeRead: boolean) => void (screenReads = canBeRead),
    personPresses(...keys: string[]): void {
      personPressedAt = Date.now()
      for (const key of keys) box.press(key)
    },
    answer: (reply: string) => asks.answerSession(TAB, reply),
    async answerAndSettle(reply: string): Promise<string | undefined> {
      const answering = asks.answerSession(TAB, reply)
      await vi.advanceTimersByTimeAsync(EVERY_WAIT_OF_KOLOFT_IS_OVER_MS)
      return answering
    }
  }
}

async function keysWithNoDraftInTheWay(ask: Ask, reply: string): Promise<string[]> {
  const tab = claudeTab()
  tab.ask(ask)
  await tab.answerAndSettle(reply)
  return tab.reachedTheDialog
}

// CC§14
describe('an answer from Koloft to a Claude dialog, while the message box holds a message the person has not sent', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  for (const [what, ask, reply, look, draft] of [
    ['a yes to an approval', BASH, BASH.reply, {}, DRAFT],
    ['a yes whose dialog Koloft cannot see close', BASH, 'yes', { closingShows: false }, DRAFT],
    [
      'own words to a question in a narrow window',
      QUESTION,
      QUESTION.reply,
      { columns: 44 },
      DRAFT
    ],
    ['a yes in a narrow fullscreen', BASH, 'yes', { columns: 40, fullscreen: true }, DRAFT],
    ['a yes to a plan fullscreen does not draw', PLAN, 'yes', { fullscreen: true }, DRAFT],
    ['a no over a half typed command with its menu open', BASH, 'no', {}, '/comp'],
    ['a yes over a half typed shell command', BASH, 'yes', {}, '!ls -la'],
    [
      'a yes, when Koloft fails to read the screen once after each Ctrl+S,',
      BASH,
      'yes',
      { oneReadFailsAfterEachCtrlS: true },
      DRAFT
    ],
    [
      'a yes over a message taller than the window',
      BASH,
      'yes',
      { windowRows: 40 },
      A_DRAFT_TALLER_THAN_THE_WINDOW
    ],
    [
      'a yes over a message taller than the window in fullscreen',
      BASH,
      'yes',
      { windowRows: 40, fullscreen: true },
      A_DRAFT_TALLER_THAN_THE_WINDOW
    ],
    [
      'a yes, while the emptied box shows the hint about a queued message,',
      BASH,
      'yes',
      { aMessageIsQueued: true },
      DRAFT
    ],
    ['a yes to a command whose own text talks of stashes', BASH_ABOUT_STASHES, 'yes', {}, DRAFT]
  ] as const)
    it(`${what} reaches the dialog as the same keys as with an empty box, and the message is back in the box, not sent`, async () => {
      const tab = claudeTab(look)
      tab.personPresses(draft)
      tab.ask(ask)
      vi.advanceTimersByTime(1)
      expect(await tab.answerAndSettle(reply)).toBeUndefined()
      expect(tab.reachedTheDialog).toEqual(await keysWithNoDraftInTheWay(ask, reply))
      expect([tab.box.draft(), tab.box.putAside()]).toEqual([draft, undefined])
      expect(tab.sent).toEqual([])
      expect(tab.toldTheDraftIsStillAside).toEqual([])
    })

  for (const [what, look, before] of [
    ['a version whose dialog takes keys over a draft', { dialogsWaitForADraft: false }, [DRAFT]],
    [
      'such a version with a window full of conversation above the dialog',
      {
        dialogsWaitForADraft: false,
        windowRows: 40,
        conversation: Array.from({ length: 60 }, (_, n) => `said ${n}`)
      },
      [DRAFT]
    ],
    ['a box that is empty', {}, []],
    ['an empty box and a message the person put aside', {}, [OTHER_DRAFT, CTRL_S]]
  ] as const)
    it(`${what} gets the answer’s key and no other, and the person’s words stay where they were`, async () => {
      const tab = claudeTab(look)
      tab.personPresses(...before)
      const words = [tab.box.draft(), tab.box.putAside()]
      tab.ask(BASH)
      vi.advanceTimersByTime(1)
      expect(await tab.answerAndSettle('yes')).toBeUndefined()
      expect(tab.pressed).toEqual(['1'])
      expect([tab.box.draft(), tab.box.putAside()]).toEqual(words)
    })

  for (const closingShows of [true, false])
    it(`with another message already put aside, a yes presses nothing, both messages stay, and whoever answered is told so; the approval and its Discord card stay open, and a yes goes in once the box is free (its closing ${closingShows ? 'shows' : 'cannot be seen'})`, async () => {
      const tab = claudeTab({ closingShows })
      tab.personPresses(OTHER_DRAFT, CTRL_S, DRAFT)
      tab.ask(BASH)
      vi.advanceTimersByTime(1)
      expect(await tab.answerAndSettle('yes')).toBe(UNSENT_WORDS_IN_THE_WAY)
      expect(tab.pressed).toEqual([])
      expect([tab.box.draft(), tab.box.putAside()]).toEqual([DRAFT, OTHER_DRAFT])
      expect([tab.announced, tab.cardSettledWith]).toEqual([[], []])
      expect(tab.dialogOpen()).toBe(true)

      tab.personPresses('\x15')
      await vi.advanceTimersByTimeAsync(2000)
      expect(await tab.answerAndSettle('yes')).toBeUndefined()
      expect(tab.reachedTheDialog).toEqual(['1'])
      expect(tab.cardSettledWith).toEqual([`-# ${answeredWith('yes')}`])
      expect(tab.box.putAside()).toBe(OTHER_DRAFT)
    })

  for (const ask of [BASH, QUESTION])
    it(`with another message already put aside, a plain no to ${ask === BASH ? 'an approval' : 'a question'} still goes through as one Esc, and both messages stay`, async () => {
      const tab = claudeTab()
      tab.personPresses(OTHER_DRAFT, CTRL_S, DRAFT)
      tab.ask(ask)
      vi.advanceTimersByTime(1)
      expect(await tab.answerAndSettle('no')).toBeUndefined()
      expect(tab.pressed).toEqual([ESC])
      expect(tab.reachedTheDialog).toEqual([ESC])
      expect([tab.box.draft(), tab.box.putAside()]).toEqual([DRAFT, OTHER_DRAFT])
    })

  it('when the next dialog opens right away and is answered much later, the message comes back once that one is over, and the person is told nothing', async () => {
    const tab = claudeTab()
    tab.personPresses(DRAFT)
    tab.ask(BASH, QUESTION)
    vi.advanceTimersByTime(1)
    expect(await tab.answerAndSettle('yes')).toBeUndefined()
    expect(tab.box.putAside()).toBe(DRAFT)
    expect(await tab.answerAndSettle(QUESTION.reply)).toBeUndefined()
    expect([tab.box.draft(), tab.box.putAside()]).toEqual([DRAFT, undefined])
    expect(tab.toldTheDraftIsStillAside).toEqual([])
  })

  for (const [what, words, look] of [
    ['something new', 'new words', {}],
    ['a command, whose menu covers the note in fullscreen,', '/comp', { fullscreen: true }]
  ] as const)
    it(`when the person is typing ${what} by the time the dialog closes, Koloft presses nothing over it, both messages stay, and the person is told once where the first one is`, async () => {
      const tab = claudeTab(look)
      tab.personPresses(DRAFT)
      tab.ask(BASH)
      vi.advanceTimersByTime(1)
      const answering = tab.answer('yes')
      while (!tab.reachedTheDialog.length) await vi.advanceTimersByTimeAsync(10)
      tab.personPresses(words)
      await vi.advanceTimersByTimeAsync(EVERY_WAIT_OF_KOLOFT_IS_OVER_MS)
      expect(await answering).toBeUndefined()
      expect([tab.box.draft(), tab.box.putAside()]).toEqual([words, DRAFT])
      expect(tab.toldTheDraftIsStillAside).toEqual([TAB])
    })

  it('a half typed command put aside in fullscreen comes back, though its menu then covers the note, and the person is told nothing', async () => {
    const tab = claudeTab({ fullscreen: true })
    tab.personPresses('/co', ESC)
    tab.ask(BASH)
    vi.advanceTimersByTime(1)
    expect(await tab.answerAndSettle('yes')).toBeUndefined()
    expect(tab.pressed).toEqual([CTRL_S, '1', CTRL_S])
    expect([tab.box.draft(), tab.box.putAside()]).toEqual(['/co', undefined])
    expect(tab.toldTheDraftIsStillAside).toEqual([])
  })

  it('when the person sends another message once the dialog closed, which brings the first one back, Koloft leaves it there and tells nothing', async () => {
    const tab = claudeTab()
    tab.personPresses(DRAFT)
    tab.ask(BASH)
    vi.advanceTimersByTime(1)
    const answering = tab.answer('yes')
    while (!tab.reachedTheDialog.length) await vi.advanceTimersByTimeAsync(10)
    tab.personPresses('go on', '\r')
    await vi.advanceTimersByTimeAsync(EVERY_WAIT_OF_KOLOFT_IS_OVER_MS)
    expect(await answering).toBeUndefined()
    expect([tab.box.draft(), tab.box.putAside()]).toEqual([DRAFT, undefined])
    expect(tab.sent).toEqual(['go on'])
    expect(tab.toldTheDraftIsStillAside).toEqual([])
  })

  for (const closingShows of [true, false])
    it(`when the person goes on typing while the answer waits, Koloft presses nothing, their words stay where they are, and whoever answered is told about the unsent words (its closing ${closingShows ? 'shows' : 'cannot be seen'})`, async () => {
      const tab = claudeTab({ closingShows })
      tab.personPresses(DRAFT)
      tab.ask(BASH)
      vi.advanceTimersByTime(1)
      const answering = tab.answer('yes')
      await vi.advanceTimersByTimeAsync(1000)
      tab.personPresses(' more')
      await vi.advanceTimersByTimeAsync(EVERY_WAIT_OF_KOLOFT_IS_OVER_MS)
      expect(await answering).toBe(UNSENT_WORDS_IN_THE_WAY)
      expect(tab.pressed).toEqual([])
      expect([tab.box.draft(), tab.box.putAside()]).toEqual([`${DRAFT} more`, undefined])
    })

  for (const closingShows of [true, false])
    it(`while Koloft cannot read the screen, a yes presses nothing and whoever answered is told Koloft cannot read it; the approval stays open, and a yes goes in once the screen can be read (its closing ${closingShows ? 'shows' : 'cannot be seen'})`, async () => {
      const tab = claudeTab({ closingShows })
      tab.personPresses(DRAFT)
      tab.ask(BASH)
      vi.advanceTimersByTime(1)
      tab.screenCanBeRead(false)
      expect(await tab.answerAndSettle('yes')).toBe(asksWhatKoloftCannotSee())
      expect(tab.pressed).toEqual([])
      expect(tab.dialogOpen()).toBe(true)

      const answering = tab.answer('yes')
      await vi.advanceTimersByTimeAsync(1000)
      tab.screenCanBeRead(true)
      await vi.advanceTimersByTimeAsync(EVERY_WAIT_OF_KOLOFT_IS_OVER_MS)
      expect(await answering).toBeUndefined()
      expect(tab.reachedTheDialog).toEqual(['1'])
      expect([tab.box.draft(), tab.box.putAside()]).toEqual([DRAFT, undefined])
    })

  it('while Koloft cannot read the screen, a plain no still goes through as one Esc', async () => {
    const tab = claudeTab()
    tab.ask(BASH)
    vi.advanceTimersByTime(1)
    tab.screenCanBeRead(false)
    expect(await tab.answerAndSettle('no')).toBeUndefined()
    expect(tab.reachedTheDialog).toEqual([ESC])
    expect(tab.pressed).toEqual([ESC])
  })

  for (const closingShows of [true, false])
    it(`when the approval ends and another one opens while Koloft waits for the box, no key goes into the new one, whoever answered is told the old one is gone, and the message is back once the new one is answered (its closing ${closingShows ? 'shows' : 'cannot be seen'})`, async () => {
      const tab = claudeTab({ closingShows })
      tab.personPresses(DRAFT)
      vi.advanceTimersByTime(THE_PERSON_STOPPED_TYPING_MS)
      tab.ask(BASH)
      const answering = tab.answer('yes')
      await vi.advanceTimersByTimeAsync(300)
      expect(tab.box.putAside()).toBe(DRAFT)
      tab.dialogEndsAndAnotherOpens(BASH_ABOUT_STASHES)
      await vi.advanceTimersByTimeAsync(EVERY_WAIT_OF_KOLOFT_IS_OVER_MS)
      expect(await answering).toBe(SHOWS_NO_DIALOG)
      expect([tab.reachedTheDialog, tab.announced]).toEqual([[], []])

      expect(await tab.answerAndSettle('yes')).toBeUndefined()
      expect(tab.reachedTheDialog).toEqual(['1'])
      expect([tab.box.draft(), tab.box.putAside()]).toEqual([DRAFT, undefined])
    })

  for (const [reply, keys, outcome] of [
    ['yes', [], SHOWS_NO_DIALOG],
    ['no', [ESC], ANSWER_NOT_TAKEN]
  ] as const)
    it(`when the box stays on screen, empty, with no dialog, a ${reply} presses ${keys.length ? 'one Esc' : 'nothing, and whoever answered is told there is no approval'}`, async () => {
      const tab = claudeTab()
      tab.ask(BASH)
      tab.box.closeDialog()
      vi.advanceTimersByTime(1)
      expect(await tab.answerAndSettle(reply)).toBe(outcome)
      expect(tab.pressed).toEqual(keys)
    })
})
