import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  ANSWER_ON_ITS_WAY,
  BEHIND_ANOTHER_ASK,
  NO_LONGER_OPEN,
  ONLY_IN_THE_TERMINAL,
  SHOWS_NO_DIALOG,
  STARTED_IN_THE_TERMINAL
} from '../../../../src/plugins/sessions/main/sessionAsks'
import { NO_TAKEN_WORDS_NOT_SENT } from '../../../../src/plugins/sessions/main/dialog'
import {
  aDialogThatIsNoToolsAsk,
  buy,
  buyOfAServerNamedMyShopAi,
  claudeAsking,
  command,
  edit,
  fetchOf,
  inFolder,
  longCommand,
  longQuestion,
  notebookEdit,
  nothingIsSeen,
  ofAHelper,
  ofATeammate,
  plan,
  question,
  questionOfManyPicks,
  read,
  seenBesideOlderWords,
  seenInAShapeKoloftDoesNotKnow,
  skill,
  underItsTitle,
  webSearch,
  write,
  type Ask,
  type Seen
} from '../../helpers/claudeAsking'

const ESC = '\x1b'
const A_MAIN_BOX_COMES_BEFORE_ITS_HOOK_MS = 30
const A_HELPERS_BOX_COMES_AFTER_ITS_HOOK_MS = 50
const LINES_FROM_ANOTHER_MACHINE_COME_WITHIN_MS = 3_000
const LONGEST_DISCORD_MESSAGE = 2_000

let dir: string
let tabs: ReturnType<typeof claudeAsking>[]
beforeEach(() => {
  vi.useFakeTimers()
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-several-asks-'))
  tabs = []
})
afterEach(() => {
  for (const tab of tabs) tab.stop()
  vi.useRealTimers()
  fs.rmSync(dir, { recursive: true, force: true })
})

function claudeTab(...options: [Parameters<typeof claudeAsking>[1]?]) {
  const tab = claudeAsking(dir, ...options)
  tabs.push(tab)
  return tab
}
type Tab = ReturnType<typeof claudeTab>

async function askAtOnce(
  t: Tab,
  inOrderOfBoxes: Ask[],
  inOrderOfHooks = inOrderOfBoxes,
  held = false
): Promise<void> {
  const hooks = async (): Promise<void> => {
    for (const a of inOrderOfHooks) {
      t.hears(a, { held })
      await t.later(5)
    }
  }
  if (inOrderOfBoxes[0].payload.agent_id) {
    await hooks()
    await t.later(A_HELPERS_BOX_COMES_AFTER_ITS_HOOK_MS)
    t.waitsFor(...inOrderOfBoxes)
  } else {
    t.waitsFor(...inOrderOfBoxes)
    await t.later(A_MAIN_BOX_COMES_BEFORE_ITS_HOOK_MS)
    await hooks()
  }
}

async function answerThatShowsAfter(
  t: Tab,
  ms: number,
  reply: string,
  then: () => unknown = () => {}
): Promise<string | undefined> {
  t.outputIsHeldUp()
  const answering = t.answerSentNow(reply)
  const keysBefore = t.keys.length
  while (t.keys.length === keysBefore) await t.later(5)
  await t.later(ms)
  t.heldUpOutputComes()
  then()
  return t.settled(answering)
}

function ordersOf<T>(list: T[]): T[][] {
  if (list.length < 2) return [list]
  return list.flatMap((x, i) =>
    ordersOf([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [x, ...rest])
  )
}

const helpersAsk = (...asks: Ask[]): Ask[] => asks.map(ofAHelper)

// CC§14
const WAIT_TOGETHER: [string, Ask[]][] = [
  ['the commands of two helpers', helpersAsk(command('make a'), command('make b'))],
  [
    'the commands of two helpers, one the start of the other and one of several lines',
    helpersAsk(command('make'), command('make &&\n\tmake   test'))
  ],
  ['two file reads of one reply', [read('/out/a.txt'), read('/out/b.txt')]],
  ['two web fetches of one reply', [fetchOf('https://a.test/'), fetchOf('https://b.test/')]],
  [
    'a write and an edit of two helpers, and a read of the file one of them writes',
    helpersAsk(write('/out/a.txt'), edit('/out/b.txt'), read('/out/a.txt'))
  ],
  ['two tools of one MCP server', helpersAsk(buy('buy_it'), buy('buy_all'))],
  [
    'a question of Claude’s own and a helper’s command',
    [question('Which colour?', 'Red', 'Green'), ofAHelper(command('make a'))]
  ],
  ['a plan and a helper’s command', [plan('Ship it.'), ofAHelper(command('make a'))]],
  [
    'the commands of three helpers',
    helpersAsk(command('make a'), command('make b'), command('make c'))
  ]
]

// CC§14
const THEIR_BOXES_SAY_THE_SAME: [string, Ask[]][] = [
  ['two commands of one reply too long to name', [longCommand('cat a'), longCommand('cat b')]],
  [
    'the commands of two helpers, too long to name',
    helpersAsk(longCommand('make a'), longCommand('make b'))
  ],
  [
    'two tools of one MCP server, whose box shows a title',
    helpersAsk(underItsTitle(buy('buy_it')), underItsTitle(buy('buy_all')))
  ]
]

type Options = NonNullable<Parameters<typeof claudeAsking>[1]>

// CC§14
type AsksOf = [string, Ask[], Options?]
const THE_WORDS_TELL: AsksOf = [
  'two commands their boxes name',
  helpersAsk(command('make a'), command('make b'))
]
const THE_SCREEN_TELLS: AsksOf[] = [
  [
    'two commands too long to name, told by the screen',
    helpersAsk(longCommand('make a'), longCommand('make b'))
  ],
  [
    'two commands too long to name, of which the window shows only the ends',
    helpersAsk(
      longCommand('make a', `${'y'.repeat(300)} a`),
      longCommand('make b', `${'y'.repeat(300)} b`)
    ),
    { rows: 10 }
  ],
  [
    'two tools of one MCP server under one title, told by what they are given',
    helpersAsk(
      underItsTitle(
        buy('buy_it', { item: 'blue chair', count: 3, list: [1, 2], note: 'by hand, '.repeat(30) })
      ),
      underItsTitle(buy('sell', { item: { name: 'x', tags: ['a b'] }, count: 3 }))
    )
  ],
  [
    'two commands in a Claude Code too old to report its box',
    helpersAsk(command('make a'), command('make b &&\n\tmake a')),
    { reportsItsBox: false }
  ],
  [
    'two reads of one reply, one of a part of its file, in a Claude Code too old to report its box',
    [read('/out/a.txt'), read('/out/b.txt', { offset: 2, limit: 5 })],
    { reportsItsBox: false }
  ],
  [
    'two web fetches in a Claude Code too old to report its box',
    [fetchOf('https://a.test/'), fetchOf('https://b.test/')],
    { reportsItsBox: false }
  ],
  [
    'a write and an edit of files of one name in two folders, in a Claude Code too old to report its box',
    helpersAsk(write('/ws/a/x.txt'), edit('/out/x.txt')),
    { reportsItsBox: false }
  ],
  [
    'two edits of files of one name, one in the folder Claude went into and one above it, in a Claude Code too old to report its box',
    [inFolder('/ws/sub', edit('/ws/sub/x.txt')), inFolder('/ws/sub', edit('/ws/x.txt'))],
    { reportsItsBox: false }
  ]
]

// CC§14
const NEITHER_TELLS: AsksOf[] = [
  ['two helpers’ asks for the same command', helpersAsk(command('make'), command('make'))],
  [
    'two long commands and nothing on the screen',
    helpersAsk(longCommand('make a'), longCommand('make b')),
    { seen: nothingIsSeen }
  ],
  [
    'two long commands drawn in a shape Koloft does not know',
    helpersAsk(longCommand('make a'), longCommand('make b')),
    { seen: seenInAShapeKoloftDoesNotKnow }
  ],
  [
    'two long commands of which only a few characters are left on the screen',
    helpersAsk(longCommand('make a', '\n\nls a'), longCommand('make b', '\n\nls b')),
    { rows: 10 }
  ],
  [
    'two tools of one MCP server under one title, given the same',
    helpersAsk(
      underItsTitle(buy('buy_it', { item: 'chair' })),
      underItsTitle(buy('sell', { item: 'chair' }))
    )
  ],
  [
    'two tools of one MCP server under one title, given nothing',
    helpersAsk(underItsTitle(buy('buy_it')), underItsTitle(buy('buy_all')))
  ],
  [
    'two edits of one file in a Claude Code too old to report its box',
    [edit('/ws/a.txt', 'one'), edit('/ws/a.txt', 'two')],
    { reportsItsBox: false }
  ],
  [
    'two reads of two parts of one file in a Claude Code too old to report its box',
    [read('/out/a.txt', { offset: 2, limit: 5 }), read('/out/a.txt', { offset: 9, limit: 5 })],
    { reportsItsBox: false }
  ]
]

describe('several asks of Claude Code wait at once', () => {
  for (const [what, asks, hooksWait] of [
    ...WAIT_TOGETHER.map((row) => [...row, [false, true]] as const),
    ...THEIR_BOXES_SAY_THE_SAME.map((row) => [...row, [true]] as const)
  ])
    for (const held of hooksWait)
      it(`${what}${held ? ', each with a hook that waits for an answer' : ''}: in whatever order their hooks and boxes come, a yes runs the ask the row names and no other, then the next one is named and takes a yes, each under one id of its own`, async () => {
        for (const boxes of ordersOf(asks))
          for (const hooks of ordersOf(asks)) {
            const t = claudeTab()
            await askAtOnce(t, boxes, hooks, held)
            const ran: string[] = []
            for (let left = asks.length; left > 0; left--) {
              await t.later()
              const name = t.named()!
              expect(await t.answer(asks.find((a) => a.name === name)!.yes)).toBeUndefined()
              await t.later()
              ran.push(name)
              expect(t.answeredYes).toEqual(ran)
            }
            expect(t.named()).toBeUndefined()
            expect([...ran].sort()).toEqual(asks.map((a) => a.name).sort())
            expect([t.answeredNo, t.keysInNoBox]).toEqual([[], []])
            expect(new Set(t.asked.map((a) => `${a.name} ${a.id}`)).size).toBe(asks.length)
            expect(new Set(t.asked.map((a) => a.id)).size).toBe(asks.length)
          }
      })

  for (const held of [false, true])
    it(`a no ${held ? 'through the hook of' : 'pressed as Esc for'} the named one refuses that one alone: a helper’s ask, a question or a plan beside it still waits and is named next`, async () => {
      for (const main of [question('Which colour?', 'Red', 'Green'), plan('Ship it.')])
        for (const asks of ordersOf([main, ofAHelper(command('make a'))])) {
          const t = claudeTab()
          await askAtOnce(t, asks, asks, held)
          await t.later()
          const first = t.named()!
          expect(await t.answer('no')).toBeUndefined()
          await t.later()
          expect([t.answeredNo, t.answeredYes]).toEqual([[first], []])
          expect(t.named()).toBe(asks.find((a) => a.name !== first)!.name)
        }
    })

  it('of two reads whose hooks come in the other order than their boxes, only the one on the screen is asked, never first the other', async () => {
    const [a, b] = [read('/out/a.txt'), read('/out/b.txt')]
    const t = claudeTab()
    await askAtOnce(t, [a, b], [b, a])
    await t.later()
    expect(t.asked.map((x) => x.name)).toEqual([a.name])
  })

  it.each([
    ['a command', command('make b'), 'make b'],
    ['a write of 5 KB', write('/out/b.txt', 'word '.repeat(1_000)), '/out/b.txt'],
    ['a long plan', plan(`Ship it. ${'word '.repeat(1_000)}`), 'Ship it.']
  ])(
    'an answer to an ask that no longer waits is refused, names what waits now, %s, in no more than one Discord message, and runs nothing',
    async (_what, next, named) => {
      const [a, b] = helpersAsk(command('make a'), next)
      const t = claudeTab()
      await askAtOnce(t, [a, b])
      const cardOfA = t.idOf(a)
      await t.later()
      t.personPresses('1')
      await t.later()
      const refused = await t.answer('yes', cardOfA)
      expect(refused).toContain(NO_LONGER_OPEN)
      expect(refused).toContain(named)
      expect(refused!.length).toBeLessThanOrEqual(LONGEST_DISCORD_MESSAGE)
      expect(t.answeredYes).toEqual([a.name])
      expect(t.named()).toBe(b.name)
    }
  )

  it.each([THE_WORDS_TELL, ...THE_SCREEN_TELLS])(
    'with %s, the first yes runs the first alone and the next one the other',
    async (_what, asks, options) => {
      const t = claudeTab(options)
      await askAtOnce(t, asks)
      const ran: string[] = []
      for (const a of asks) {
        await t.later()
        expect(await t.answer('yes', t.idOf(a))).toBeUndefined()
        ran.push(a.name)
        expect(t.answeredYes).toEqual(ran)
      }
    }
  )

  it('an answer to an ask that waits behind the box of another one is refused, presses nothing and leaves both open; it goes in once its own box is up', async () => {
    const [a, b] = helpersAsk(command('make a'), command('make b'))
    const t = claudeTab()
    t.hears(a)
    t.hears(b)
    const cardOfA = t.idOf(a)
    t.waitsFor(b, a)
    await t.later()
    expect(await t.answer('yes', cardOfA)).toBe(ONLY_IN_THE_TERMINAL)
    expect(t.keys).toEqual([])
    expect(t.named()).toBe(b.name)
    t.personPresses('1')
    await t.later()
    expect(await t.answer('yes', cardOfA)).toBeUndefined()
    expect(t.answeredYes).toEqual([b.name, a.name])
  })

  for (const [who, answersTheOneOnTheScreen] of [
    ['a yes from outside', (t: Tab) => t.answer('yes')],
    ['a person at the terminal', async (t: Tab) => t.personPresses('1')]
  ] as const)
    it.each(THE_SCREEN_TELLS)(
      `with %s, a yes to the one behind the other’s box presses nothing and is refused, to the owner with the one on the screen, to another session with only why, and the one on the screen is named from then on; once ${who} has answered that one, the first is named and takes its yes`,
      async (_what, [behind, onScreen], options) => {
        const t = claudeTab(options)
        t.hears(behind)
        const card = t.idOf(behind)
        t.hears(onScreen)
        t.waitsFor(onScreen, behind)
        await t.later()
        const refused = await t.answer('yes', card)
        expect(refused).toContain(BEHIND_ANOTHER_ASK)
        expect(refused).toContain(onScreen.name)
        expect(await t.answer('yes', card, true)).toBe(BEHIND_ANOTHER_ASK)
        expect(t.keys).toEqual([])
        expect(t.asked.at(-1)!.name).toBe(onScreen.name)
        await answersTheOneOnTheScreen(t)
        await t.later()
        expect(t.answeredYes).toEqual([onScreen.name])
        expect(t.asked.at(-1)!.name).toBe(behind.name)
        expect(t.named()).toBe(behind.name)
        expect(await t.answer('yes', card)).toBeUndefined()
        expect(t.answeredYes).toEqual([onScreen.name, behind.name])
      }
    )

  it.each(THE_SCREEN_TELLS)(
    'with %s, once a person has answered the first at the terminal, the other is named and told as asked within seconds, though Claude reports nothing, and takes a yes; the first is not named again',
    async (_what, asks, options) => {
      const [a, b] = asks
      const t = claudeTab(options)
      await askAtOnce(t, asks)
      await t.later()
      expect(t.named()).toBe(a.name)
      const saidBefore = t.timesSaidToWait()
      t.personPresses('1')
      await t.later(5_000)
      expect(t.named()).toBe(b.name)
      expect(t.asked.at(-1)!.name).toBe(b.name)
      if (options?.reportsItsBox === false) expect(t.timesSaidToWait()).toBeGreaterThan(saidBefore)
      const told = [...t.asked]
      await t.later(60_000)
      expect(await t.answer('yes')).toBeUndefined()
      expect(t.answeredYes).toEqual([a.name, b.name])
      await t.later(60_000)
      expect(t.named()).toBeUndefined()
      expect(t.asked).toEqual(told)
    }
  )

  for (const ms of [0, 10, 300])
    it.each([
      ['from outside', (t: Tab) => t.answer('yes')],
      ['by a person at the terminal', async (t: Tab) => t.personPresses('1')]
    ])(
      `of a long, a short and a long command, once the first is answered from outside, its key showing after ${ms} ms, and the second %s, the third is named and takes a yes; each is told as asked once, in turn`,
      async (_who, answersTheSecond) => {
        const asks = helpersAsk(longCommand('make a'), command('make b'), longCommand('make c'))
        const names = asks.map((a) => a.name)
        const t = claudeTab()
        await askAtOnce(t, asks)
        await t.later(300)
        expect(await answerThatShowsAfter(t, ms, 'yes')).toBeUndefined()
        await t.later()
        expect(t.named()).toBe(names[1])
        await answersTheSecond(t)
        await t.later(20_000)
        expect(t.named()).toBe(names[2])
        expect(await t.answer('yes')).toBeUndefined()
        expect(t.answeredYes).toEqual(names)
        expect(t.asked.map((a) => a.name)).toEqual(names)
      }
    )

  for (const [reply, key, told] of [
    ['yes', '1', undefined],
    ['no', ESC, undefined],
    ['use pnpm instead', ESC, NO_TAKEN_WORDS_NOT_SENT]
  ] as const)
    for (const [what, second] of [
      ['says the same words', longCommand('make b')],
      ['names it', command('make b')]
    ] as const)
      it.each([0, 200, 400, 700])(
        `"${reply}" to the first of two asks reaches it alone, and whoever answered hears within a second of the next box, which ${what}, that ${told ? 'the words were not sent' : 'it was taken'}, when that box shows %i ms after the key; then the second is named and takes a yes`,
        async (ms) => {
          const [a, b] = helpersAsk(longCommand('make a'), second)
          const t = claudeTab()
          await askAtOnce(t, [a, b])
          await t.later()
          let shownAt = 0
          const heard = await answerThatShowsAfter(t, ms, reply, () => (shownAt = Date.now()))
          expect(heard).toBe(told)
          expect(Date.now() - shownAt).toBeLessThanOrEqual(1_000)
          expect(t.keys).toEqual([key])
          expect([...t.answeredYes, ...t.answeredNo]).toEqual([a.name])
          await t.later()
          expect(t.named()).toBe(b.name)
          expect(await t.answer('yes')).toBeUndefined()
          expect(t.answeredYes.at(-1)).toBe(b.name)
        }
      )

  it.each(NEITHER_TELLS)(
    'with %s, no key is pressed for either: the answer is refused for the terminal, and the ask stays open and named',
    async (_what, asks, options) => {
      const t = claudeTab(options)
      await askAtOnce(t, asks)
      await t.later()
      const named = t.named()
      expect(named).toBeDefined()
      expect(await t.answer('yes')).toBe(ONLY_IN_THE_TERMINAL)
      expect(await t.answer('no')).toBe(ONLY_IN_THE_TERMINAL)
      expect(t.keys).toEqual([])
      expect(t.named()).toBe(named)
    }
  )

  it.each<[string, Ask, Options?]>([
    ['a command too long for its box', longCommand('make a')],
    ['a command too long for its box and for the window', longCommand('make a'), { rows: 10 }],
    [
      'a command too long for its box, with nothing on the screen',
      longCommand('make a'),
      { seen: nothingIsSeen }
    ],
    [
      'a command too long for its box, drawn in a shape Koloft does not know',
      longCommand('make a'),
      { seen: seenInAShapeKoloftDoesNotKnow }
    ],
    ['a question too long for its box', longQuestion('Which colour?')],
    ['a tool whose box shows its title', underItsTitle(buy('buy_it'))],
    ['a tool of a server its box names as the config does', buyOfAServerNamedMyShopAi],
    ['an edit of a notebook', notebookEdit],
    ['a web search', webSearch],
    ['a skill', skill]
  ])('%s is still answered while it is the only one that waits', async (_what, alone, options) => {
    const t = claudeTab(options)
    await askAtOnce(t, [alone])
    expect(await t.answer(alone.yes)).toBeUndefined()
    expect(t.answeredYes).toEqual([alone.name])
    expect(t.named()).toBeUndefined()
  })

  it.each([notebookEdit, webSearch, skill, longCommand('make a')])(
    'a dialog that is no tool’s ask takes no key of a yes to $payload.tool_name behind it',
    async (behind) => {
      const t = claudeTab()
      t.hears(behind)
      const card = t.idOf(behind)
      t.waitsFor(aDialogThatIsNoToolsAsk, behind)
      await t.later()
      expect(await t.answer('yes', card)).toBe(ONLY_IN_THE_TERMINAL)
      expect(t.keys).toEqual([])
    }
  )

  it.each<AsksOf>([
    ['a long command', helpersAsk(longCommand('make a'), longCommand('make b'))],
    [
      'a long command, in a window that shows only its end',
      helpersAsk(
        longCommand('make a', `${'y'.repeat(300)} a`),
        longCommand('make b', `${'y'.repeat(300)} b`)
      ),
      { rows: 10 }
    ],
    [
      'another tool of the same MCP server',
      helpersAsk(
        underItsTitle(buy('buy_it', { item: 'blue chair' })),
        underItsTitle(buy('sell', { item: 'red chair' }))
      )
    ],
    [
      'a command, in a Claude Code too old to report its box',
      helpersAsk(command('make a'), command('make b')),
      { reportsItsBox: false }
    ]
  ])(
    '%s is in the box and Koloft has not heard of it: a yes to the one Koloft knows runs nothing, however late the other is heard, and that one stays open',
    async (_what, [known, inTheBox], options) => {
      const t = claudeTab(options)
      t.hears(known)
      const card = t.idOf(known)
      t.waitsFor(inTheBox, known)
      expect(await t.answer('yes', card)).toBe(ONLY_IN_THE_TERMINAL)
      await t.later(10_000)
      expect(await t.answer('yes', card)).toBe(ONLY_IN_THE_TERMINAL)
      t.hears(inTheBox)
      expect(await t.answer('yes', card)).toContain(BEHIND_ANOTHER_ASK)
      expect(t.keys).toEqual([])
      t.personPresses('1')
      await t.later()
      expect(await t.answer('yes', card)).toBeUndefined()
      expect(t.answeredYes).toEqual([inTheBox.name, known.name])
    }
  )

  it.each([
    ['another tool of the same MCP server', buy('buy_it'), buy('buy_all')],
    ['another command too long to name', longCommand('make a'), longCommand('make b')]
  ])(
    'a yes sent while the box shows %s, which the screen does not tell and whose hook is heard only a second later, presses nothing',
    async (_what, known, inTheBox) => {
      const [a, b] = helpersAsk(known, inTheBox)
      const t = claudeTab({ seen: nothingIsSeen })
      t.hears(a)
      const cardOfA = t.idOf(a)
      t.waitsFor(b, a)
      const answering = t.answerSentNow('yes')
      await t.later(1_000)
      t.hears(b)
      expect(await t.settled(answering)).toBe(ONLY_IN_THE_TERMINAL)
      expect(await t.answer('yes', cardOfA)).toBe(ONLY_IN_THE_TERMINAL)
      expect(t.keys).toEqual([])
    }
  )

  it('a box that names no ask is not taken for a short command, whose box would name it: a yes to that command presses nothing', async () => {
    const [short, long] = helpersAsk(command('make a'), longCommand('rm -rf build'))
    const t = claudeTab()
    t.hears(short)
    t.waitsFor(long, short)
    await t.later()
    await t.answer('yes', t.idOf(short))
    expect(t.answeredYes).toEqual([])
  })

  it('a yes sent just after a person pressed a key in the box is refused, as that key may have brought up the next one; it is taken a moment later', async () => {
    const [a, b] = helpersAsk(command('make a'), command('make b'))
    const t = claudeTab()
    await askAtOnce(t, [a, b])
    await t.later()
    t.outputIsHeldUp()
    t.personPresses('1')
    expect(await t.answer('yes', t.idOf(a))).toBe(STARTED_IN_THE_TERMINAL)
    t.heldUpOutputComes()
    await t.later()
    expect(t.answeredYes).toEqual([a.name])
    expect(await t.answer('yes')).toBeUndefined()
    expect(t.answeredYes).toEqual([a.name, b.name])
  })

  it('when the box changes while the keys of an answer go in, the rest of the keys do not reach the next box', async () => {
    const [q, b] = [question('Which colour?', 'Red', 'Green'), ofAHelper(command('make a'))]
    const t = claudeTab()
    await askAtOnce(t, [q, b])
    await t.later()
    const answering = t.answerSentNow('2')
    await vi.waitFor(() => expect(t.keys.length).toBeGreaterThan(1))
    t.personPresses(ESC)
    await t.settled(answering)
    expect(t.answeredNo).toEqual([q.name])
    expect(t.answeredYes).toEqual([])
    await t.later()
    expect(await t.answer('yes')).toBeUndefined()
    expect(t.answeredYes).toEqual([b.name])
  })

  it('a second yes to the same ask while the first is on its way is told to wait, and does not run the next one', async () => {
    const [a, b] = helpersAsk(command('make a'), command('make b'))
    const t = claudeTab()
    await askAtOnce(t, [a, b])
    await t.later()
    const cardOfA = t.idOf(a)
    t.outputIsHeldUp()
    const first = t.answerSentNow('yes')
    await t.later(100)
    expect(await t.answer('yes', cardOfA)).toBe(ANSWER_ON_ITS_WAY)
    t.heldUpOutputComes()
    expect(await t.settled(first)).toBeUndefined()
    expect(t.answeredYes).toEqual([a.name])
    expect(t.named()).toBe(b.name)
  })

  it.each([
    ['', command('make a'), command('make b')],
    [' of which the screen tells which it is', longCommand('make a'), longCommand('make b')]
  ])(
    'a yes given the moment the next box%s comes up reaches it, though Claude drops the keys of its first 150 ms',
    async (_what, ...both) => {
      const asks = helpersAsk(...both)
      const t = claudeTab()
      await askAtOnce(t, asks)
      await t.later()
      expect(await t.answer('yes')).toBeUndefined()
      expect(await t.answer('yes')).toBeUndefined()
      expect(t.answeredYes).toEqual(asks.map((a) => a.name))
    }
  )

  it('a question of many picks that waited behind a box a person answered in the terminal can still be answered from outside', async () => {
    const [a, q] = [
      ofAHelper(command('make a')),
      questionOfManyPicks('Which fruits?', 'Apple', 'Banana')
    ]
    const t = claudeTab()
    await askAtOnce(t, [a, q])
    await t.later()
    t.personPresses('1')
    await t.later()
    expect(await t.answer(q.yes)).toBeUndefined()
    expect(t.answeredYes).toEqual([a.name, q.name])
  })

  for (const reportsItsBox of [true, false])
    it(`when Claude’s own command has run, a helper’s ask for the very same command stays open and takes a yes${reportsItsBox ? '' : ', in a Claude Code too old to report its box'}`, async () => {
      const [own, helpers] = [command('make'), ofAHelper(command('make'))]
      const t = claudeTab({ reportsItsBox })
      await askAtOnce(t, [own, helpers], [helpers, own])
      const cardOfTheHelpers = t.asked[0].id
      await t.later()
      t.personPresses('1')
      t.toolRan(own)
      await t.later()
      expect(t.named()).toBe('make')
      expect(await t.answer('yes', cardOfTheHelpers)).toBeUndefined()
      expect(t.answeredYes).toEqual(['make', 'make'])
    })

  it('when "always allow" on one read answers the second one too, neither is left open', async () => {
    const [a, b] = [read('/out/a.txt'), read('/out/b.txt')]
    const t = claudeTab()
    await askAtOnce(t, [a, b])
    await t.later()
    await t.personAllowsAlways(b)
    expect(t.named()).toBeUndefined()
    const refused = await t.answer('yes', t.idOf(b))
    expect(refused).toBeDefined()
    expect(t.keysInNoBox).toEqual([])
  })

  it('an Esc in the terminal takes away the helper’s ask in the box and names the next; on one of two reads it takes both', async () => {
    const [a, b] = helpersAsk(command('make a'), command('make b'))
    const helpers = claudeTab()
    await askAtOnce(helpers, [a, b])
    await helpers.later()
    helpers.personPresses(ESC)
    expect(helpers.named()).toBe(b.name)
    expect(helpers.asked.at(-1)!.name).toBe(b.name)

    const reads = claudeTab()
    await askAtOnce(reads, [read('/out/a.txt'), read('/out/b.txt')])
    await reads.later()
    reads.personPresses(ESC)
    expect(reads.named()).toBeUndefined()
  })

  for (const reportsItsBox of [true, false])
    it.each([
      ['another helper ends', (t: Tab) => t.helperEnds()],
      ['the main conversation compacts', (t: Tab) => t.mainConversationCompacts()]
    ])(
      `a helper’s ask still waits and takes a yes after %s${reportsItsBox ? '' : ', in a Claude Code too old to report its box'}`,
      async (_what, happens) => {
        const a = ofAHelper(command('make a'))
        const t = claudeTab({ reportsItsBox })
        await askAtOnce(t, [a])
        const card = t.idOf(a)
        happens(t)
        await t.later()
        expect(t.named()).toBe(a.name)
        expect(await t.answer('yes', card)).toBeUndefined()
        expect(t.answeredYes).toEqual([a.name])
      }
    )
})

describe('asks of a Claude Code too old to report its box', () => {
  it('one that waits alone is answered; with two, the one asked last is named, as an older one may have been answered in the terminal unseen; while the screen does not tell which one is up, no key is pressed for either and both stay open, until one helper has ended', async () => {
    const [a, b] = helpersAsk(command('make a'), command('make b'))
    const t = claudeTab({ reportsItsBox: false, seen: nothingIsSeen })
    await askAtOnce(t, [a, b])
    await t.later()
    for (const asked of [a, b])
      for (const reply of ['yes', 'no']) {
        const id = t.asked.find((x) => x.name === asked.name)?.id
        expect(await t.answer(reply, id ?? t.asked[0].id)).toBe(ONLY_IN_THE_TERMINAL)
      }
    expect(t.keys).toEqual([])
    expect(t.named()).toBe(b.name)

    t.personPresses('1')
    t.helperEnds()
    await t.later()
    expect(t.asked.at(-1)!.name).toBe(b.name)
    expect(await t.answer('yes')).toBeUndefined()
    expect(t.answeredYes).toEqual([a.name, b.name])
  })

  it.each(['yes', 'no'])(
    'of two helpers’ asks the one on the screen is named, though the other was heard last, and a %s reaches it alone; then the other is named and the tab is said to wait for approval again, also after the first helper has ended, but not once none is left',
    async (reply) => {
      const asks = helpersAsk(command('make a'), command('make b'))
      const t = claudeTab({ reportsItsBox: false })
      const answered = reply === 'yes' ? t.answeredYes : t.answeredNo
      await askAtOnce(t, asks)
      for (const [i, a] of asks.entries()) {
        await t.later()
        expect(t.named()).toBe(a.name)
        expect(t.asked.at(-1)!.name).toBe(a.name)
        let answering: Promise<string | undefined> | undefined
        for (const happens of [() => (answering = t.answerSentNow(reply)), () => t.helperEnds()]) {
          const before = t.timesSaidToWait()
          void happens()
          await t.later()
          expect(t.timesSaidToWait() > before).toBe(i === 0)
        }
        expect(await t.settled(answering!)).toBeUndefined()
        expect(answered).toEqual(asks.slice(0, i + 1).map((x) => x.name))
      }
      expect([...t.answeredYes, ...t.answeredNo]).toHaveLength(2)
    }
  )

  describe('two helpers and Claude itself each ask to run a command', () => {
    const SO_THAT_EITHER_LOOK_SEES_IT_FIRST_MS = [100, 350]
    const threeAsk = async (moment: number): Promise<[Tab, Ask[]]> => {
      const asks = [ofAHelper(command('make a')), command('make b'), ofAHelper(command('make c'))]
      const t = claudeTab({ reportsItsBox: false })
      await askAtOnce(t, asks)
      await t.later(3_000 + moment)
      expect(t.named()).toBe(asks[0].name)
      return [t, asks]
    }
    const theNextOneIsNamedAndTakesAYes = async (t: Tab, [first, next]: Ask[]): Promise<void> => {
      expect(t.named()).toBe(next.name)
      expect(t.asked.at(-1)!.name).toBe(next.name)
      expect(await t.answer('yes', t.idOf(first))).toContain(NO_LONGER_OPEN)
      expect(t.onScreen()).toBe(next.name)
      expect(await t.answer('yes', t.idOf(next))).toBeUndefined()
      expect(t.answeredYes.at(-1)).toBe(next.name)
    }

    it.each(SO_THAT_EITHER_LOOK_SEES_IT_FIRST_MS)(
      'a no to the first is told as taken once the next box is up, and the next one is named and takes a yes (sent %i ms after a look at the screen)',
      async (moment) => {
        const [t, asks] = await threeAsk(moment)
        expect(await t.answer('no')).toBeUndefined()
        expect(t.answeredNo).toEqual([asks[0].name])
        await t.later(1_000)
        await theNextOneIsNamedAndTakesAYes(t, asks)
      }
    )

    it.each(SO_THAT_EITHER_LOOK_SEES_IT_FIRST_MS)(
      'once a person has answered the first in the terminal, it is over, and the next one is named and takes a yes (answered %i ms after a look at the screen)',
      async (moment) => {
        const [t, asks] = await threeAsk(moment)
        t.personPresses('1')
        t.tabWaitsNoMore()
        await t.later()
        await theNextOneIsNamedAndTakesAYes(t, asks)
      }
    )
  })

  it('a no to the only ask, whose box is still drawn 300 ms later, does not make Koloft say again that the tab waits for approval', async () => {
    const [a] = helpersAsk(command('make a'))
    const t = claudeTab({ reportsItsBox: false })
    await askAtOnce(t, [a])
    await t.later()
    const before = t.timesSaidToWait()
    expect(await answerThatShowsAfter(t, 300, 'no', () => t.helperEnds())).toBeUndefined()
    await t.later()
    expect(t.answeredNo).toEqual([a.name])
    expect(t.timesSaidToWait()).toBe(before)
  })

  it.each([
    ['a new ask alone, as Claude says so itself,', (t: Tab, a: Ask) => t.waitsFor(a)],
    ['the end of a helper while no box is on the screen', (t: Tab) => t.helperEnds()]
  ])('%s does not make Koloft say that the tab waits for approval', async (_what, happens) => {
    const [a] = helpersAsk(command('make a'))
    const t = claudeTab({ reportsItsBox: false })
    t.hears(a)
    happens(t, a)
    await t.later(10_000)
    expect(t.timesSaidToWait()).toBe(0)
  })

  it('a question answered from outside is heard to be taken as soon as the turn stops, before its result is read', async () => {
    const q = question('Which colour?', 'Red', 'Green')
    const t = claudeTab({ reportsItsBox: false })
    await askAtOnce(t, [q])
    await t.later(1_000)
    const answering = t.answerSentNow('1')
    await t.later()
    expect(t.answeredYes).toEqual([q.name])
    t.turnStops()
    const stoppedAt = Date.now()
    expect(await t.settled(answering)).toBeUndefined()
    expect(Date.now() - stoppedAt).toBeLessThanOrEqual(1_000)
    expect(t.named()).toBeUndefined()
  })

  describe('while Claude’s own turn is over and it has not said yet that a helper’s ask waits', () => {
    const helperAsksWhileTheTurnIsOver = async (seen?: Seen): Promise<[Tab, Ask]> => {
      const [a] = helpersAsk(command('make a'))
      const t = claudeTab({ reportsItsBox: false, saysItWaits: false, seen })
      await askAtOnce(t, [a])
      await t.later(1_000)
      expect(t.named()).toBe(a.name)
      return [t, a]
    }

    it('an ask whose box Koloft saw on the screen takes a reply, and a yes runs it', async () => {
      const [t, a] = await helperAsksWhileTheTurnIsOver()
      expect(t.takesAReplyNow()).toBe(true)
      expect(await t.answer('yes')).toBeUndefined()
      expect(t.answeredYes).toEqual([a.name])
      expect(t.keysInNoBox).toEqual([])
    })

    it('an ask whose box Koloft did not see takes no reply, and a yes is refused and presses nothing', async () => {
      const [t] = await helperAsksWhileTheTurnIsOver(nothingIsSeen)
      expect(await t.answer('yes')).toBe(SHOWS_NO_DIALOG)
      expect(t.takesAReplyNow()).toBe(false)
      expect(t.keys).toEqual([])
    })

    it('an ask whose box was seen but is gone from the screen refuses a yes, and nothing is pressed', async () => {
      const [t] = await helperAsksWhileTheTurnIsOver()
      t.personPresses('1')
      await t.later(1_000)
      expect(await t.answer('yes')).toBe(SHOWS_NO_DIALOG)
      expect(t.keys).toEqual(['1'])
    })
  })

  const colour = question('Which colour?', 'Red', 'Green')
  it.each<[string, Ask, Ask]>([
    ['another file', write('/ws/b.txt'), write('/ws/a.txt')],
    ['a file of the same name in another folder', edit('/ws/b/x.txt'), edit('/ws/a/x.txt')],
    ['a file of the same name in the session’s folder', edit('/ws/x.txt'), edit('/ws/a/x.txt')],
    ['another web address', fetchOf('https://b.test/'), fetchOf('https://a.test/')],
    ['another question', question('Which size?', 'S', 'L'), colour],
    ['a command, not a question', command('make a'), colour],
    ['a question, not a command', colour, command('make a')],
    ['a plan, not a file', plan('Ship it.'), write('/ws/a.txt')],
    ['a plan, not a question', plan('Ship it.'), colour],
    ['a question, not a plan', colour, plan('Ship it.')],
    ['a command, not a plan', command('make a'), plan('Ship it.')],
    ['a file, not a web search', write('/ws/a.txt'), webSearch],
    ['a file, not a skill', edit('/ws/a.txt'), skill]
  ])(
    'while the box on the screen is about %s, and Koloft has not heard of it, a yes to the ask it knows is refused and presses nothing',
    async (_what, inTheBox, known) => {
      const t = claudeTab({ reportsItsBox: false })
      t.hears(known)
      const card = t.idOf(known)
      t.waitsFor(inTheBox)
      await t.later(5_000)
      expect(await t.answer(known.yes, card)).toBe(ONLY_IN_THE_TERMINAL)
      expect(t.keys).toEqual([])
    }
  )

  it.each([question('Which colour?', 'Red', 'Green'), question('选哪个颜色？', '红', '绿')])(
    'with scraps of older, wider text to the right of its box, a question ($name) still takes an answer, in a Claude Code too old to report its box',
    async (asked) => {
      const t = claudeTab({ reportsItsBox: false, seen: seenBesideOlderWords })
      await askAtOnce(t, [asked])
      await t.later()
      const answering = t.answerSentNow(asked.yes)
      await t.later()
      t.turnStops()
      expect(await t.settled(answering)).toBeUndefined()
      expect(t.answeredYes).toEqual([asked.name])
    }
  )

  it.each(['a.txt', './a.txt', '../ws/a.txt', '~/ws/a.txt'])(
    'of two edits of one file, the first answered in the terminal is over once its result comes, though Claude wrote its path as %s, and the second takes a yes; the result of an edit of another file ends neither',
    async (file_path) => {
      const [first, second] = [
        edit('/home/me/ws/a.txt', 'one'),
        edit('/home/me/ws/a.txt', 'two')
      ].map((a) => inFolder('/home/me/ws', a))
      const t = claudeTab({ reportsItsBox: false })
      await askAtOnce(t, [first])
      await t.later()
      t.personPresses('1')
      t.waitsFor(second)
      t.hears(second)
      await t.later()
      for (const another of ['sub/a.txt', '~/ws/sub/a.txt'])
        t.toolRan(first, { ...first.payload.tool_input, file_path: another })
      await t.later()
      expect(await t.answer('yes')).toBe(ONLY_IN_THE_TERMINAL)
      expect(t.keys).toEqual(['1'])
      t.toolRan(first, { ...first.payload.tool_input, file_path })
      await t.later()
      expect(t.asked.at(-1)!.id).not.toBe(t.asked[0].id)
      expect(await t.answer('yes', t.asked.at(-1)!.id)).toBeUndefined()
      expect(t.answeredYes).toEqual([first.name, second.name])
    }
  )

  it('the ask of a helper that ended goes with it, and the one left is told as asked and takes a yes', async () => {
    const [a, b] = helpersAsk(command('make a'), command('make b'))
    const t = claudeTab({ reportsItsBox: false })
    await askAtOnce(t, [a, b])
    await t.later()
    const cardOfB = t.idOf(b)
    t.helperEnds(b)
    expect(t.asked.at(-1)!.name).toBe(a.name)
    expect(await t.answer('yes', cardOfB)).toContain(NO_LONGER_OPEN)
    expect(t.keys).toEqual([])
    expect(await t.answer('yes')).toBeUndefined()
    expect(t.answeredYes).toEqual([a.name])
  })

  // CC§8
  it('a teammate’s ask still waits after Claude’s own turn stops, though the list of what still runs names the teammate by another id than its ask: the tab is said to wait for approval again, and a yes runs it', async () => {
    const a = ofATeammate(command('make a'))
    const t = claudeTab({ reportsItsBox: false })
    await askAtOnce(t, [a])
    await t.later()
    const card = t.idOf(a)
    const saidBefore = t.timesSaidToWait()
    t.turnStops()
    await t.later()
    expect(t.timesSaidToWait()).toBeGreaterThan(saidBefore)
    expect(t.named()).toBe(a.name)
    expect(await t.answer('yes', card)).toBeUndefined()
    expect(t.answeredYes).toEqual([a.name])
  })

  // CC§8
  it.each([
    ['a teammate’s ask', ofATeammate(command('make a'))],
    ['the ask of a helper that has ended since', ofAHelper(command('make a'))]
  ])(
    '%s, answered in the terminal, is over soon after Claude’s next turn stops, though an idle teammate is still on the list of what runs',
    async (_whose, a) => {
      const t = claudeTab({ reportsItsBox: false })
      await askAtOnce(t, [a])
      await t.later()
      t.personPresses('1')
      t.turnStops({ besideAnIdleTeammate: true })
      await t.later()
      expect(t.named()).toBeUndefined()
    }
  )

  it('a helper’s ask left once Claude’s own question beside it is over is told as asked and takes a yes', async () => {
    const [q, b] = [question('Which colour?', 'Red', 'Green'), ofAHelper(command('make b'))]
    const t = claudeTab({ reportsItsBox: false })
    await askAtOnce(t, [q, b])
    await t.later()
    t.personPresses(ESC)
    t.helperEnds()
    await t.later()
    expect(t.asked.at(-1)!.name).toBe(b.name)
    expect(await t.answer('yes')).toBeUndefined()
    expect(t.answeredYes).toEqual([b.name])
  })
})

// CC§14
describe('a tab on another machine, whose lines reach Koloft later than its screen', () => {
  const ANSWERED_THERE_THEN_THE_NEXT: AsksOf[] = [
    ['two files Claude writes', [write('/ws/a.txt'), write('/ws/b.txt')]],
    ['two edits of one file', [edit('/ws/a.txt', 'one'), edit('/ws/a.txt', 'two')]],
    [
      'two long commands the screen does not tell apart',
      [longCommand('make a'), longCommand('make b')],
      { seen: nothingIsSeen }
    ]
  ]
  for (const reportsItsBox of [true, false])
    for (const reply of ['yes', 'no'])
      it.each(ANSWERED_THERE_THEN_THE_NEXT)(
        `of %s, a late ${reply} to the first, already answered in the terminal, is refused and presses nothing in the box of the second, which only the machine has heard of${reportsItsBox ? '' : ', in a Claude Code too old to report its box'}`,
        async (_what, [first, second], options) => {
          const t = claudeTab({ ...options, reportsItsBox, onAnotherMachine: true })
          await askAtOnce(t, [first])
          await t.later()
          const card = t.idOf(first)
          t.personPresses('1')
          t.waitsFor(second)
          t.isLoggedThere(second)
          await t.later(1_000)
          expect(await t.answer(reply, card)).toBeDefined()
          expect(t.keys).toEqual(['1'])
          expect(t.onScreen()).toBe(second.name)
        }
      )

  it('a yes goes in once the machine has said what it logged up to then, not before; in a tab on this Mac it goes in without asking anyone', async () => {
    for (const onAnotherMachine of [true, false]) {
      const [a] = helpersAsk(command('make a'))
      const t = claudeTab({ onAnotherMachine })
      await askAtOnce(t, [a])
      await t.later()
      const answering = t.answerSentNow('yes')
      await t.later(500)
      expect(t.keys).toEqual(onAnotherMachine ? [] : ['1'])
      expect(await t.settled(answering)).toBeUndefined()
      expect(t.answeredYes).toEqual([a.name])
      expect(t.timesTheMachineWasAsked() > 0).toBe(onAnotherMachine)
    }
  })

  it('while the machine does not say what it logged, an answer is left to the terminal and the ask stays open and named; once it does, a yes goes in', async () => {
    const [a] = helpersAsk(command('make a'))
    const t = claudeTab({ onAnotherMachine: true })
    await askAtOnce(t, [a])
    await t.later()
    t.machineAnswers(false)
    expect(await t.answer('yes')).toBe(ONLY_IN_THE_TERMINAL)
    expect(await t.answer('no')).toBe(ONLY_IN_THE_TERMINAL)
    expect(t.keys).toEqual([])
    expect(t.named()).toBe(a.name)
    t.machineAnswers(true)
    expect(await t.answer('yes')).toBeUndefined()
    expect(t.answeredYes).toEqual([a.name])
  })
})

describe('hooks that wait for an answer', () => {
  it('at most one helper’s ask is held, so the box of an earlier one shows at the terminal, while Claude’s own asks all stay held', async () => {
    const [a, b, c] = helpersAsk(command('make a'), command('make b'), command('make c'))
    const helpers = claudeTab()
    await askAtOnce(helpers, [a, b, c], [a, b, c], true)
    expect(helpers.stillHeld()).toEqual([c.name])
    await helpers.later()
    expect(helpers.onScreen()).toBe(a.name)

    const reads = claudeTab()
    await askAtOnce(reads, [read('/out/a.txt'), read('/out/b.txt')], undefined, true)
    expect(reads.stillHeld()).toEqual(['/out/a.txt', '/out/b.txt'])
  })

  it.each([
    [
      'for commands too long to name',
      [longCommand('cat a'), longCommand('make b'), longCommand('make c')]
    ],
    [
      'for tools of one MCP server whose box shows a title',
      [buy('buy_it'), buy('buy_all'), buy('sell')].map(underItsTitle)
    ]
  ])(
    'when Claude and two helpers ask %s, a yes through the hook of Claude’s own leaves the helper’s whose box comes next with the same words, and it takes a yes as well',
    async (_what, [own, ...ofTwoHelpers]) => {
      const asks = [own, ...helpersAsk(...ofTwoHelpers)]
      const t = claudeTab()
      await askAtOnce(t, asks, asks, true)
      const ran: string[] = []
      for (const a of asks) {
        await t.later()
        expect(t.named()).toBe(a.name)
        expect(await t.answer('yes')).toBeUndefined()
        await t.later()
        ran.push(a.name)
        expect(t.answeredYes).toEqual(ran)
      }
    }
  )

  it.each([
    ['names it', command('make a'), command('make b')],
    ['says the same words', longCommand('cat a'), longCommand('make b')]
  ])(
    'right after Claude’s own ask is answered through its hook, before the hook has looked, a yes to the helper’s behind it waits for that box, which %s, and runs it',
    async (_what, own, behind) => {
      const b = ofAHelper(behind)
      const t = claudeTab()
      t.waitsFor(own, b)
      t.hears(own, { held: true })
      t.hears(b)
      await t.later()
      expect(await t.answer('yes')).toBeUndefined()
      expect(t.answeredYes).toEqual([])
      expect(await t.answer('yes')).toBeUndefined()
      expect(t.answeredYes).toEqual([own.name, b.name])
    }
  )

  for (const reportsItsBox of [true, false])
    it(`right after a newer helper’s ask lets go of the hook of an older one, a yes to the older one waits for its box and runs it${reportsItsBox ? '' : ', in a Claude Code too old to report its box'}`, async () => {
      const [a, b] = helpersAsk(command('make a'), command('make b'))
      const t = claudeTab({ reportsItsBox })
      t.hears(a, { held: true })
      const cardOfA = t.idOf(a)
      t.hears(b, { held: true })
      t.waitsFor(a, b)
      expect(t.onScreen()).toBeUndefined()
      expect(await t.answer('yes', cardOfA)).toBeUndefined()
      expect(t.answeredYes).toEqual([a.name])
      expect(t.keysInNoBox).toEqual([])
    })

  for (const reportsItsBox of [true, false])
    it(`of two helpers’ asks heard one after the other, the first, let go to the terminal, stays named; the second is told as asked only once the first is over, and takes its yes through its hook${reportsItsBox ? '' : ', in a Claude Code too old to report its box'}`, async () => {
      const [a, b] = helpersAsk(command('make a'), command('make b'))
      const t = claudeTab({ reportsItsBox })
      t.hears(a, { held: true })
      t.hears(b, { held: true })
      expect(t.named()).toBe(a.name)
      t.waitsFor(a, b)
      await t.later(5_000)
      expect(t.onScreen()).toBe(a.name)
      expect(t.asked.map((x) => x.name)).toEqual([a.name])
      expect(await t.answer('yes')).toBeUndefined()
      await t.later()
      expect(t.answeredYes).toEqual([a.name])
      expect(t.asked.map((x) => x.name)).toEqual([a.name, b.name])
      expect(await t.answer('yes', t.idOf(b))).toBeUndefined()
      await t.later()
      expect(t.answeredYes).toEqual([a.name, b.name])
      expect(t.keys).toEqual(['1'])
    })

  it('a held ask answered in its box at the terminal is let go and no longer asked', async () => {
    const [a, b] = [read('/out/a.txt'), read('/out/b.txt')]
    const t = claudeTab()
    await askAtOnce(t, [a, b], [a, b], true)
    await t.later()
    t.personPresses('1')
    expect(t.stillHeld()).toEqual([b.name])
    expect(t.named()).toBe(b.name)
  })
})

describe('asks heard after their boxes, as the lines of another machine come late', () => {
  for (const [what, first, second] of [
    ['command', ofAHelper(command('make a')), ofAHelper(command('make b'))],
    ['question', question('Which colour?', 'Red', 'Green'), question('Which size?', 'S', 'L')]
  ] as const)
    for (const inOneBatch of [true, false])
      it(`a ${what} already answered in the terminal is never asked, and an answer goes to the one in the box alone (their lines come ${inOneBatch ? 'together' : 'one after the other'})`, async () => {
        const t = claudeTab()
        t.waitsFor(first)
        await t.later(500)
        t.waitsFor(second)
        t.personPresses('1')
        await t.later(LINES_FROM_ANOTHER_MACHINE_COME_WITHIN_MS)
        t.hears(first)
        if (!inOneBatch) {
          await t.later(1_000)
          expect(t.named()).toBeUndefined()
          await t.answer(second.yes)
          expect(t.answeredYes).toEqual([first.name])
        }
        t.hears(second)
        await t.later()
        expect(t.asked.map((a) => a.name)).toEqual([second.name])
        expect(await t.answer(second.yes)).toBeUndefined()
        expect(t.answeredYes).toEqual([first.name, second.name])
      })

  it.each([
    ['', question('Which colour?', 'Red', 'Green'), question('Which size?', 'S', 'L')],
    [' too long for its box', longQuestion('Which colour?'), longQuestion('Which size?')]
  ])(
    'a late answer to a question%s that was answered in the terminal is refused and presses nothing in the box of the next one, before that one is heard and after',
    async (_what, first, second) => {
      const t = claudeTab()
      await askAtOnce(t, [first])
      await t.later()
      const oldCard = t.idOf(first)
      t.personPresses('1')
      await t.later(500)
      t.waitsFor(second)
      const keysBefore = [...t.keys]
      expect(await t.answer('1', oldCard)).toBeDefined()
      t.hears(second)
      await t.later()
      expect(await t.answer('1', oldCard)).toContain(NO_LONGER_OPEN)
      expect(t.keys).toEqual(keysBefore)
      expect(await t.answer('1')).toBeUndefined()
      expect(t.answeredYes).toEqual([first.name, second.name])
    }
  )

  it('while the ask in the box is not heard yet, the one behind it is not named; if it is never heard, the one behind is named about 3 seconds later, and a yes to it still presses nothing', async () => {
    const [unheard, behind] = helpersAsk(command('make a'), command('make b'))
    const t = claudeTab()
    t.waitsFor(unheard, behind)
    t.hears(behind)
    await t.later(2_000)
    expect(t.named()).toBeUndefined()
    expect(t.asked).toEqual([])
    await t.later(2_000)
    expect(t.named()).toBe(behind.name)
    expect(t.asked.map((a) => a.name)).toEqual([behind.name])
    expect(await t.answer('yes')).toBe(ONLY_IN_THE_TERMINAL)
    expect(t.keys).toEqual([])
  })

  it('asks all answered in the terminal before their lines come are never asked', async () => {
    for (const asks of [
      helpersAsk(command('make a'), command('make b')),
      [read('/out/a.txt'), read('/out/b.txt')],
      [question('Which colour?', 'Red', 'Green')],
      [longQuestion('Which colour?')],
      [plan('Ship it.')]
    ]) {
      const t = claudeTab()
      t.waitsFor(...asks)
      for (const a of asks) {
        await t.later(500)
        t.personPresses(a.payload.tool_name === 'ExitPlanMode' ? '\x1b[Z' : '1')
      }
      await t.later(LINES_FROM_ANOTHER_MACHINE_COME_WITHIN_MS)
      for (const a of asks) t.hears(a)
      await t.later()
      expect(t.asked).toEqual([])
      expect(t.named()).toBeUndefined()
    }
  })
})

// CC§14
describe('a job that may edit files, whose own hook says yes to a plain move within milliseconds', () => {
  const A_HOOK_SAYS_YES_WITHIN_MS = 30
  const PLACES: { place: string; held: boolean; options: Options }[] = [
    { place: 'on this Mac, where Koloft holds the hook of an ask', held: true, options: {} },
    { place: 'over SSH', held: false, options: { onAnotherMachine: true } },
    {
      place: 'over SSH, where Claude Code does not report its box',
      held: false,
      options: { onAnotherMachine: true, reportsItsBox: false }
    }
  ]
  const jobTab = (options: Options): Tab =>
    claudeTab({ ...options, ofAJobThatMayEditFiles: true, turnOver: false })
  async function movesAFile(t: Tab, meanwhile: () => unknown = () => {}): Promise<void> {
    const move = command('mv a.txt b.txt')
    t.waitsFor(move)
    await meanwhile()
    await t.later(A_HOOK_SAYS_YES_WITHIN_MS)
    t.runsAsItsOwnHookSaysYes(move)
    await t.later(200)
  }

  for (const reply of ['yes', 'no'])
    it.each(PLACES)(
      `$place: a helper’s command asked among many moves stays named, is told as asked once, and a ${reply} reaches it alone`,
      async ({ held, options }) => {
        const t = jobTab(options)
        const [a] = helpersAsk(command('make a'))
        await movesAFile(t)
        await movesAFile(t, () => {
          t.hears(a, { held })
          t.waitsFor(a)
        })
        for (let i = 0; i < 20; i++) {
          await movesAFile(t)
          expect(t.named()).toBe(a.name)
        }
        await t.later()
        expect(t.asked.map((x) => x.name)).toEqual([a.name])
        const answering = t.answerSentNow(reply, t.idOf(a))
        await t.later()
        if (options.reportsItsBox === false) t.helperEnds()
        expect(await t.settled(answering)).toBeUndefined()
        expect(reply === 'yes' ? t.answeredYes : t.answeredNo).toEqual([a.name])
        expect(t.keys).toHaveLength(held ? 0 : 1)
        expect(t.named()).toBeUndefined()
      }
    )

  it.each(PLACES)(
    '$place: a yes to a helper’s command sent while a move is being answered goes into no other box, and the command still takes a yes if that one was refused',
    async ({ held, options }) => {
      const t = jobTab(options)
      const [a] = helpersAsk(command('make a'))
      let answering: Promise<string | undefined> | undefined
      await movesAFile(t, () => {
        t.hears(a, { held })
        t.waitsFor(a)
        answering = t.answerSentNow('yes')
      })
      if (await t.settled(answering!)) expect(await t.answer('yes', t.idOf(a))).toBeUndefined()
      await t.later()
      expect(t.answeredYes).toEqual([a.name])
      expect(t.keys).toHaveLength(held ? 0 : 1)
    }
  )

  it.each(PLACES)(
    '$place: once a helper’s command is answered, by a person where the terminal shows it, a late yes to it, or one that names no ask, is refused and presses nothing in the box of a move',
    async ({ held, options }) => {
      const t = jobTab(options)
      const [a] = helpersAsk(command('make a'))
      await askAtOnce(t, [a], [a], held)
      await t.later()
      const card = t.idOf(a)
      if (held) expect(await t.answer('yes')).toBeUndefined()
      else t.personPresses('1')
      await t.later()
      const keysBefore = [...t.keys]
      const late: Promise<string | undefined>[] = []
      await movesAFile(t, () => late.push(t.answerSentNow('yes'), t.answerSentNow('yes', card)))
      late.push(t.answerSentNow('yes', card))
      for (const answering of late) expect(await t.settled(answering)).toBeDefined()
      expect(t.keys).toEqual(keysBefore)
      expect(t.answeredYes).toEqual([a.name])
    }
  )

  for (const [when, waitMs, places] of [
    ['at once', 0, PLACES.filter(({ options }) => options.reportsItsBox !== false)],
    ['later', 5_000, PLACES]
  ] as const)
    it.each(places)(
      `$place: a move its hook leaves to the person is an ask like any other: beside a helper’s command, whichever comes first, a yes sent ${when} runs the one that is named and no other, then the other is named and takes a yes`,
      async ({ held, options }) => {
        const [move, a] = [command('mv a.txt ../out/a.txt'), ofAHelper(command('make a'))]
        for (const order of ordersOf([move, a])) {
          const t = jobTab(options)
          await askAtOnce(t, order, order, held)
          await t.later(waitMs)
          const first = t.named()!
          const card = t.asked.at(-1)!
          expect(card.name).toBe(first)
          expect(await t.answer('yes', card.id)).toBeUndefined()
          await t.later()
          expect(t.answeredYes).toEqual([first])
          const [other] = order.filter((x) => x.name !== first)
          expect(t.named()).toBe(other.name)
          const keysBefore = [...t.keys]
          expect(await t.answer('yes', card.id)).toBeDefined()
          expect(t.keys).toEqual(keysBefore)
          expect(t.answeredYes).toEqual([first])
          expect(await t.answer('yes', t.idOf(other))).toBeUndefined()
          await t.later()
          expect(t.answeredYes).toEqual([first, other.name])
        }
      }
    )
})
