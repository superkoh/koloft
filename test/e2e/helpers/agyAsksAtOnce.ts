import fs from 'fs'
import path from 'path'
import type { Page } from '@playwright/test'
import { NO_LONGER_OPEN } from '../../../src/plugins/sessions/main/sessionAsks'
import type { AgyTabWithASender } from './agyUnread'
import { expect } from './app'
import { agyApiCalls, agyTranscriptOf } from './env'
import { terminalText } from './p1'
import { koloftInSession, koloftRunIn, rowOfTab, typeIn } from './remoteTab'

const within = { timeout: 60_000 }
const YES_KEY = '1'
const OUTSIDE_FILE_WORD = 'zebra-quilt-41'

type AskedTab = Pick<AgyTabWithASender, 'page' | 'agyTab' | 'agyId' | 'senderTab'>

const oneRunOfText = (text: string): string => text.replace(/\s+/g, '')

export async function rowNamesTheAsk({ page, agyTab }: AskedTab, words: string): Promise<void> {
  const row = rowOfTab(page, agyTab)
  await expect(row.locator('.ws-tab-act')).toHaveText(words, within)
  await expect(row).toHaveClass(/\bst-approval\b/, within)
}

async function looksAtIt({ page, agyId, senderTab }: AskedTab): Promise<void> {
  expect(await koloftInSession(page, senderTab, `session screen ${agyId}`)).toBe('0')
}

export async function looksAndAnswers(tab: AskedTab, reply: string): Promise<void> {
  await looksAtIt(tab)
  const { page, agyId, senderTab } = tab
  const { exit, said } = await koloftRunIn(page, senderTab, `session answer ${agyId} ${reply}`)
  expect(exit, said).toBe('0')
}

async function aYesForAnAskAlreadyGoneIsRefused({
  page,
  agyId,
  senderTab
}: AskedTab): Promise<void> {
  const { exit, said } = await koloftRunIn(page, senderTab, `session answer ${agyId} yes`)
  expect(exit).toBe('1')
  expect(said).toContain(oneRunOfText(NO_LONGER_OPEN))
}

const answersAgyGot = ({ env, home }: AgyTabWithASender): unknown[] =>
  agyApiCalls(env, home)
    .filter((c) => c.method === 'HandleCascadeUserInteraction' && c.authorized)
    .map((c) => c.body)

// AGY§10 AGY§16
export async function asksOpenAtOnceAreEachNamedAndAnswered(
  tab: AgyTabWithASender,
  folder: string
): Promise<void> {
  const { page, env, home, agyTab, agyId } = tab
  const made = (): string[] =>
    ['by-subagent', 'one', 'three', 'two'].filter((f) => fs.existsSync(path.join(folder, f)))
  const said = (): string => agyTranscriptOf(env, agyId, path.join(home, '.gemini'))
  fs.writeFileSync(path.join(folder, '..', 'agy-outside.txt'), `${OUTSIDE_FILE_WORD}\n`)

  await typeIn(
    page,
    agyTab,
    '/at-once subagent_runs: touch by-subagent | run_command: touch one | run_command: touch two | read_file: ../agy-outside.txt | run_command: touch three\r'
  )
  await rowNamesTheAsk(tab, 'Wants to run: touch two')
  expect(made()).toEqual([])
  await looksAndAnswers(tab, 'yes')
  await expect.poll(made, within).toEqual(['two'])

  await rowNamesTheAsk(tab, 'Wants to run: touch one')
  await looksAtIt(tab)
  await typeIn(page, agyTab, YES_KEY)
  await expect.poll(made, within).toEqual(['one', 'two'])
  await rowNamesTheAsk(tab, 'Wants to read: agy-outside.txt')
  await aYesForAnAskAlreadyGoneIsRefused(tab)
  await rowNamesTheAsk(tab, 'Wants to read: agy-outside.txt')

  await looksAndAnswers(tab, 'use the readme instead')
  await rowNamesTheAsk(tab, 'Wants to run: touch three')
  await looksAndAnswers(tab, 'no')
  await rowNamesTheAsk(tab, 'Wants to run: touch by-subagent')
  await expect
    .poll(said, within)
    .toContain(
      'Denied: ../agy-outside.txt. The user said to do this instead: use the readme instead'
    )
  expect(await terminalText(page, agyTab)).not.toContain(OUTSIDE_FILE_WORD)
  expect(made()).toEqual(['one', 'two'])
  await looksAndAnswers(tab, 'yes')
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

  await typeIn(
    page,
    agyTab,
    '/at-once-together run_command: touch lowest | run_command: touch lowest-is-not-this\r'
  )
  for (const file of ['lowest', 'lowest-is-not-this']) {
    await rowNamesTheAsk(tab, `Wants to run: touch ${file}`)
    expect(fs.existsSync(path.join(folder, file))).toBe(false)
    await looksAndAnswers(tab, 'yes')
    await expect.poll(() => fs.existsSync(path.join(folder, file)), within).toBe(true)
  }
  await expect(rowOfTab(page, agyTab)).toHaveClass(/\bst-waiting\b/, within)

  const same = path.join(folder, 'same')
  const timesRun = (): number =>
    fs.existsSync(same) ? fs.readFileSync(same, 'utf8').trim().split('\n').length : 0
  await typeIn(
    page,
    agyTab,
    '/at-once run_command: echo hi >> same | run_command: echo hi >> same\r'
  )
  for (const times of [1, 2]) {
    await rowNamesTheAsk(tab, 'Wants to run: echo hi >> same')
    await looksAndAnswers(tab, 'yes')
    await expect.poll(timesRun, within).toBe(times)
  }
  await expect(rowOfTab(page, agyTab)).toHaveClass(/\bst-waiting\b/, within)
}

const A_SCREENFUL = 4000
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
        const named = await rowOfTab(page, agyTab).locator('.ws-tab-act').innerText()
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

  const first = await nextInTheBox([])
  expect(ran()).toEqual([])
  await looksAndAnswers(tab, 'yes')
  await expect.poll(ran, within).toEqual([first])

  const second = await nextInTheBox([first])
  await looksAtIt(tab)
  await typeIn(page, agyTab, YES_KEY)
  await expect.poll(ran, within).toEqual([first, second].sort())

  const third = await nextInTheBox([first, second])
  await aYesForAnAskAlreadyGoneIsRefused(tab)
  expect(await nextInTheBox([first, second])).toBe(third)
  await looksAndAnswers(tab, theNo)

  await nextInTheBox([first, second, third])
  expect(ran()).toEqual([first, second].sort())
  await looksAndAnswers(tab, 'yes')
  await expect.poll(ran, within).toEqual(FOUR_FILES.filter((file) => file !== third))
  await expect(rowOfTab(page, agyTab)).toHaveClass(/\bst-waiting\b/, within)
  expect(ran()).toEqual(FOUR_FILES.filter((file) => file !== third))
}
