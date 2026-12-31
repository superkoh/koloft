import fs from 'fs'
import path from 'path'
import type { Page } from '@playwright/test'
import type { AgyTabWithASender } from './agyUnread'
import { aYesForNoOpenAskIsRefused, howToAnswer } from './answerByCode'
import { expect } from './app'
import { agyApiCalls, agyTranscriptOf } from './env'
import { terminalText } from './p1'
import { koloftRunIn, rowOfTab, typeIn } from './remoteTab'

const within = { timeout: 60_000 }
const YES_KEY = '1'
const OUTSIDE_FILE_WORD = 'zebra-quilt-41'

const RIGHT_ANSWERS_REFUSED_AT_MOST_OVER_SSH = 5

type AskedTab = Pick<AgyTabWithASender, 'page' | 'agyTab' | 'agyId' | 'senderTab'> & {
  overSsh?: boolean
}

export async function rowNamesTheAsk({ page, agyTab }: AskedTab, words: string): Promise<void> {
  const row = rowOfTab(page, agyTab)
  await expect(row.locator('.ws-tab-act')).toHaveText(words, within)
  await expect(row).toHaveClass(/\bst-approval\b/, within)
}

const howToAnswerIt = ({ page, senderTab, agyId }: AskedTab): Promise<string> =>
  howToAnswer(page, senderTab, agyId)

const isTaken = async (
  { page, senderTab }: AskedTab,
  command: string,
  reply: string
): Promise<void> => {
  const { exit, said } = await koloftRunIn(page, senderTab, `${command} ${reply}`)
  expect(exit, said).toBe('0')
}

export async function theAskNamedTakes(
  tab: AskedTab,
  words: string,
  reply: string
): Promise<number> {
  for (let refused = 0; ; refused++) {
    await rowNamesTheAsk(tab, words)
    const { exit, said } = await koloftRunIn(
      tab.page,
      tab.senderTab,
      `${await howToAnswerIt(tab)} ${reply}`
    )
    if (exit === '0') return refused
    console.log(`right answer "${reply}" to "${words}" refused: ${said}`)
    expect(refused).toBeLessThan(tab.overSsh ? RIGHT_ANSWERS_REFUSED_AT_MOST_OVER_SSH : 0)
  }
}

const touches = (file: string): { file: string; typed: string; named: string } => ({
  file,
  typed: `touch ${file}`,
  named: `touch ${file}`
})
const COMMANDS_THAT_WAIT_TOGETHER = [
  [touches('lowest'), touches('lowest-is-not-this')],
  [
    { file: 'after-a-tab', typed: 'touch\\tafter-a-tab', named: 'touch after-a-tab' },
    touches('after-no-tab')
  ],
  [
    {
      file: 'of-five-lines',
      typed: 'true\\ntrue\\ntrue\\ntrue\\ntouch of-five-lines',
      named: 'true true true true touch of-five-lines'
    },
    touches('of-one-line')
  ]
]

const answersAgyGot = ({ env, home }: AgyTabWithASender): unknown[] =>
  agyApiCalls(env, home)
    .filter((c) => c.method === 'HandleCascadeUserInteraction' && c.authorized)
    .map((c) => c.body)

// AGY§10 AGY§16
export async function asksOpenAtOnceAreEachNamedAndAnswered(
  tab: AgyTabWithASender & AskedTab,
  folder: string
): Promise<void> {
  const { page, env, home, agyTab, agyId, senderTab } = tab
  const made = (): string[] =>
    ['by-subagent', 'one', 'three', 'two'].filter((f) => fs.existsSync(path.join(folder, f)))
  const said = (): string => agyTranscriptOf(env, agyId, path.join(home, '.gemini'))
  fs.writeFileSync(path.join(folder, '..', 'agy-outside.txt'), `${OUTSIDE_FILE_WORD}\n`)

  await typeIn(
    page,
    agyTab,
    '/at-once subagent_runs: touch by-subagent | run_command: touch one | run_command: touch two | read_file: ../agy-outside.txt | run_command: touch three\r'
  )
  const refused = (command: string, waitsNow: string): Promise<string> =>
    aYesForNoOpenAskIsRefused(page, senderTab, command, waitsNow)
  await rowNamesTheAsk(tab, 'Wants to run: touch two')
  const forTwo = await refused(`session answer ${agyId}`, 'touch two')
  expect(await howToAnswerIt(tab)).toBe(forTwo)
  expect(made()).toEqual([])
  await isTaken(tab, forTwo, 'yes')
  await expect.poll(made, within).toEqual(['two'])

  await rowNamesTheAsk(tab, 'Wants to run: touch one')
  const forOne = await refused(forTwo, 'touch one')
  await rowNamesTheAsk(tab, 'Wants to run: touch one')
  expect(made()).toEqual(['two'])
  await typeIn(page, agyTab, YES_KEY)
  await expect.poll(made, within).toEqual(['one', 'two'])
  await rowNamesTheAsk(tab, 'Wants to read: agy-outside.txt')
  const forTheFile = await refused(forOne, 'agy-outside.txt')

  await isTaken(tab, forTheFile, 'use the readme instead')
  await theAskNamedTakes(tab, 'Wants to run: touch three', 'no')
  await rowNamesTheAsk(tab, 'Wants to run: touch by-subagent')
  await expect
    .poll(said, within)
    .toContain(
      'Denied: ../agy-outside.txt. The user said to do this instead: use the readme instead'
    )
  expect(await terminalText(page, agyTab)).not.toContain(OUTSIDE_FILE_WORD)
  expect(made()).toEqual(['one', 'two'])
  await theAskNamedTakes(tab, 'Wants to run: touch by-subagent', 'yes')
  await expect.poll(made, within).toEqual(['by-subagent', 'one', 'two'])
  await expect(rowOfTab(page, agyTab)).toHaveClass(/\bst-waiting\b/, within)
  expect(answersAgyGot(tab)).toEqual([
    {
      cascadeId: agyId,
      interaction: expect.objectContaining({ permission: { allow: true } })
    },
    {
      cascadeId: agyId,
      interaction: expect.objectContaining({
        permission: { allow: false, userDenyInstruction: 'use the readme instead' }
      })
    },
    {
      cascadeId: agyId,
      interaction: expect.objectContaining({ permission: { allow: false } })
    },
    {
      cascadeId: expect.not.stringContaining(agyId),
      interaction: expect.objectContaining({ permission: { allow: true } })
    }
  ])

  for (const commands of COMMANDS_THAT_WAIT_TOGETHER) {
    const calls = commands.map(({ typed }) => `run_command: ${typed}`).join(' | ')
    await typeIn(page, agyTab, `/at-once-together ${calls}\r`)
    for (const { file, named } of commands) {
      await rowNamesTheAsk(tab, `Wants to run: ${named}`)
      expect(fs.existsSync(path.join(folder, file))).toBe(false)
      await theAskNamedTakes(tab, `Wants to run: ${named}`, 'yes')
      await expect.poll(() => fs.existsSync(path.join(folder, file)), within).toBe(true)
    }
    await expect(rowOfTab(page, agyTab)).toHaveClass(/\bst-waiting\b/, within)
  }

  const same = path.join(folder, 'same')
  const timesRun = (): number =>
    fs.existsSync(same) ? fs.readFileSync(same, 'utf8').trim().split('\n').length : 0
  await typeIn(
    page,
    agyTab,
    '/at-once run_command: echo hi >> same | run_command: echo hi >> same\r'
  )
  for (const times of [1, 2]) {
    await theAskNamedTakes(tab, 'Wants to run: echo hi >> same', 'yes')
    await expect.poll(timesRun, within).toBe(times)
  }
  await expect(rowOfTab(page, agyTab)).toHaveClass(/\bst-waiting\b/, within)
}

const A_SCREENFUL = 4000
const A_COMMAND_ALLOWED_BY_MISTAKE_HAS_RUN_BY_MS = 2000
const REAL_BOX = /Requesting permission for:([\s\S]*?)Run this command\?/g
async function commandInRealAgysBox(page: Page, agyTab: string): Promise<string | undefined> {
  const boxes = [...(await terminalText(page, agyTab)).matchAll(REAL_BOX)]
  return /touch \S+/.exec(boxes.at(-1)?.[1] ?? '')?.[0]
}

const FOUR_FILES = ['plum-a', 'plum-b', 'plum-c', 'plum-d']

// AGY§10 AGY§16
export async function realAgysAsksOfOneReplyAreAnsweredOneByOne(
  tab: AskedTab,
  made: (files: string[]) => string[],
  theNo: string
): Promise<void> {
  const { page, agyTab } = tab
  const ran = (): string[] => made(FOUR_FILES)
  const nextInTheBox = async (gone: string[]): Promise<string> => {
    let file = ''
    await expect
      .poll(async () => {
        const [named] = await rowOfTab(page, agyTab).locator('.ws-tab-act').allInnerTexts()
        const inTheBox = await commandInRealAgysBox(page, agyTab)
        file = inTheBox?.slice('touch '.length) ?? ''
        return named === `Wants to run: ${inTheBox}` && !gone.includes(file)
          ? 'the row names the box'
          : `row: ${named}\n${(await terminalText(page, agyTab)).slice(-A_SCREENFUL)}`
      }, within)
      .toBe('the row names the box')
    await rowNamesTheAsk(tab, `Wants to run: touch ${file}`)
    return file
  }

  const calls = FOUR_FILES.map((file) => `run_command: touch ${file}`).join(' | ')
  await typeIn(page, agyTab, `at_once: ${calls}`)
  await typeIn(page, agyTab, '\r')

  let rightAnswersRefused = 0
  const takes = async (file: string, reply: string): Promise<void> => {
    rightAnswersRefused += await theAskNamedTakes(tab, `Wants to run: touch ${file}`, reply)
  }

  const first = await nextInTheBox([])
  expect(ran()).toEqual([])
  await takes(first, 'yes')
  await expect.poll(ran, within).toEqual([first])

  const second = await nextInTheBox([first])
  const forTheSecond = await howToAnswerIt(tab)
  await typeIn(page, agyTab, YES_KEY)
  await expect.poll(ran, within).toEqual([first, second].sort())

  const third = await nextInTheBox([first, second])
  const forTheThird = await aYesForNoOpenAskIsRefused(
    page,
    tab.senderTab,
    forTheSecond,
    `touch ${third}`
  ).finally(async () => {
    await page.waitForTimeout(A_COMMAND_ALLOWED_BY_MISTAKE_HAS_RUN_BY_MS)
    console.log(`late yes, with a yes for ${first} and ${second} alone: ${ran().join(' ')} ran`)
  })
  expect(ran()).toEqual([first, second].sort())
  expect(await nextInTheBox([first, second])).toBe(third)
  await isTaken(tab, forTheThird, theNo)

  const fourth = await nextInTheBox([first, second, third])
  expect(ran()).toEqual([first, second].sort())
  await takes(fourth, 'yes')
  await expect.poll(ran, within).toEqual(FOUR_FILES.filter((file) => file !== third))
  await expect(rowOfTab(page, agyTab)).toHaveClass(/\bst-waiting\b/, within)
  expect(ran()).toEqual(FOUR_FILES.filter((file) => file !== third))
  console.log(`right answers refused: ${rightAnswersRefused} of 2`)
}
