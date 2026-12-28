import fs from 'fs'
import path from 'path'
import { aYesForNoOpenAskIsRefused, commandToAnswerIn, howToAnswer } from './answerByCode'
import { expect } from './app'
import type { CodexTabWithASender } from './codexQueue'
import { koloftRunIn, rowOfTab, typeIn } from './remoteTab'

const within = { timeout: 60_000 }
const YES_KEY = 'y'

export async function aYesForAnAskTheOwnerAnsweredRunsNothingOfTheNext(
  { page, codexTab, codexId, senderTab }: CodexTabWithASender,
  folder: string
): Promise<void> {
  const row = rowOfTab(page, codexTab)
  const made = (): string[] =>
    ['ran-first', 'ran-second'].filter((file) => fs.existsSync(path.join(folder, file)))
  const asksToRun = async (command: string): Promise<void> => {
    await typeIn(page, codexTab, `approve and run ${command}\r`)
    await expect(row).toHaveClass(/\bst-approval\b/, within)
    await expect(row.locator('.ws-tab-act')).toHaveText(`Wants to run: ${command}`, within)
  }

  await asksToRun('touch ran-first')
  expect(
    (await koloftRunIn(page, senderTab, `session list --workspace ${path.basename(folder)}`)).said
  ).toContain(`seeitandhowtoanswerit:koloftsessionscreen${codexId}`)
  const forTheFirst = await howToAnswer(page, senderTab, codexId)
  expect(
    commandToAnswerIn((await koloftRunIn(page, senderTab, `session read ${codexId}`)).said)
  ).toBe(forTheFirst)
  expect(
    await aYesForNoOpenAskIsRefused(page, senderTab, `session answer ${codexId}`, 'touch ran-first')
  ).toBe(forTheFirst)
  expect(made()).toEqual([])

  await typeIn(page, codexTab, YES_KEY)
  await expect.poll(made, within).toEqual(['ran-first'])
  await expect(row).toHaveClass(/\bst-waiting\b/, within)

  await asksToRun('touch ran-second')
  const forTheSecond = await aYesForNoOpenAskIsRefused(
    page,
    senderTab,
    forTheFirst,
    'touch ran-second'
  )
  await expect(row).toHaveClass(/\bst-approval\b/)
  expect(made()).toEqual(['ran-first'])

  expect((await koloftRunIn(page, senderTab, `${forTheSecond} yes`)).exit).toBe('0')
  await expect.poll(made, within).toEqual(['ran-first', 'ran-second'])
  await expect(row).toHaveClass(/\bst-waiting\b/, within)
}
