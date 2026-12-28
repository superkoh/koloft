import type { Page } from '@playwright/test'
import { expect } from './app'
import { koloftInSession, koloftRunIn } from './remoteTab'

const AN_ASK_IS_SHOWN_WITHIN_MS = 60_000
const THE_COMMAND_IT_PRINTS = /Toanswerit:koloftsessionanswer(\S+?)--ask(\w+)<answer>/g

export const withoutLineWraps = (text: string): string => text.replace(/\s+/g, '')

export function commandToAnswerIn(printed: string): string | undefined {
  const last = [...withoutLineWraps(printed).matchAll(THE_COMMAND_IT_PRINTS)].at(-1)
  return last && `session answer ${last[1]} --ask ${last[2]}`
}

export async function howToAnswer(page: Page, readerTab: string, id: string): Promise<string> {
  let command: string | undefined
  await expect
    .poll(
      async () =>
        (command = commandToAnswerIn(
          (await koloftRunIn(page, readerTab, `session screen ${id}`)).said
        )),
      { timeout: AN_ASK_IS_SHOWN_WITHIN_MS }
    )
    .toBeTruthy()
  return command!
}

export async function howTheButlerAnswers(page: Page, id: string): Promise<string> {
  const butler = (await page.evaluate(() => window.api.sessions.list())).find((s) => s.overseer)
  return howToAnswer(page, butler!.tabId, id)
}

export async function answerAsItsScreenSays(
  page: Page,
  readerTab: string,
  id: string,
  reply: string
): Promise<string> {
  return koloftInSession(page, readerTab, `${await howToAnswer(page, readerTab, id)} ${reply}`)
}

export async function aYesForNoOpenAskIsRefused(
  page: Page,
  readerTab: string,
  command: string,
  waitsNow: string
): Promise<string> {
  const { exit, said } = await koloftRunIn(page, readerTab, `${command} yes`)
  expect(exit, said).toBe('1')
  expect(said).toContain(withoutLineWraps(waitsNow))
  const commandThatWorks = commandToAnswerIn(said)
  expect(commandThatWorks, said).toBeTruthy()
  expect(commandThatWorks).not.toBe(command)
  return commandThatWorks!
}
