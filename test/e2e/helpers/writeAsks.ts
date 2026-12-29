import fs from 'fs'
import path from 'path'
import type { Locator, Page } from '@playwright/test'
import { expect } from './app'
import { seedSettings, type E2EEnv } from './env'
import { FAKE_CHANNELS, FAKE_GUILD, type FakeDiscord, type FakePost } from './fakeDiscord'

export const ASK_APPEARS_MS = 20_000
export const STARTS_AND_ANSWERS_MS = 90_000
export const A_LOST_LINE_IS_TYPED_AGAIN_AFTER_MS = 10_000

const OWNER = { id: '555', username: 'letian' }
const CHANNEL = FAKE_CHANNELS[0]

export const writeDialogs = (page: Page, service: string): Locator =>
  page.getByRole('dialog', { name: `Confirm external write: ${service}` })

export const writeLineTo = (page: Page, tabId: string, line: string): Promise<void> =>
  page.evaluate(([t, l]) => window.api.terminal.write(t, l + '\r'), [tabId, line])

export function seedDiscordBinding(env: E2EEnv): void {
  seedSettings(env, {
    hintsOff: true,
    skipPermissions: true,
    assist: { backend: 'claude' },
    discord: {
      userId: OWNER.id,
      userName: OWNER.username,
      channel: { guildId: FAKE_GUILD.id, channelId: CHANNEL.id, name: CHANNEL.name }
    }
  })
}

export const discordCardsFor = (fake: FakeDiscord, needle: string): FakePost[] =>
  fake.posted.filter((p) => p.channelId === CHANNEL.id && p.content.includes(needle))

export const discordFilesIn = (fake: FakeDiscord): FakePost[] =>
  fake.posted.filter((p) => p.channelId === CHANNEL.id && p.files.length > 0)

export async function waitDiscordCard(fake: FakeDiscord, needle: string): Promise<FakePost> {
  await expect
    .poll(() => discordCardsFor(fake, needle).length, { timeout: STARTS_AND_ANSWERS_MS })
    .toBe(1)
  return discordCardsFor(fake, needle)[0]
}

const cardEditText = (fake: FakeDiscord, card: FakePost): string =>
  fake.edits
    .filter((e) => e.id === card.id)
    .map((e) => e.content)
    .join('\n')

export async function expectCardEnded(
  fake: FakeDiscord,
  card: FakePost,
  footer: string
): Promise<void> {
  await expect.poll(() => cardEditText(fake, card)).toContain(`-# ${footer}`)
  expect(fake.edits.filter((e) => e.id === card.id).at(-1)?.buttons ?? []).toEqual([])
}

export function pressCard(fake: FakeDiscord, card: FakePost, label: string): void {
  fake.press(
    OWNER,
    card.buttons!.find((b) => b.label === label)!,
    card.channelId
  )
}

export const DELETE_DOOMED = 'gh repo delete acme/doomed --yes'
export const KOLOFTS_GH_ON_A_MACHINE = /\/\.koloft\/m-[^/\s]+\/bin\/gh\b/
export const TOLD_NOT_TO_RETRY_OR_GO_AROUND =
  /The owner declined.*Do not retry on your own, and do not bypass this/s

export async function ownerDeclinesDeletingDoomed(page: Page, timeout: number): Promise<void> {
  const dialog = writeDialogs(page, 'GitHub')
  await expect(dialog).toBeVisible({ timeout })
  await expect(dialog).toContainText('Delete the repository')
  await expect(dialog).toContainText('acme/doomed')
  await dialog.getByRole('button', { name: 'Decline', exact: true }).click()
  await expect(dialog).toHaveCount(0)
}

export interface RecordingGh {
  script: string
  callsStartingWith(words: string): string[]
  callsWithTokenStartingWith(words: string): string[]
  pipedValue(): string
  refuseToDelete(reason: string): void
  deleteAgain(): void
}

export function recordingGh(notesDir: string): RecordingGh {
  const calls = path.join(notesDir, 'gh-calls.txt')
  const piped = path.join(notesDir, 'gh-piped-value')
  const refusal = path.join(notesDir, 'gh-refuses-to-delete')
  const withToken = (): string[] =>
    fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean) : []
  const wordsOf = (call: string): string => call.slice(call.indexOf('['))
  return {
    script: [
      '#!/bin/sh',
      'words=""',
      'for word in "$@"; do words="$words[$word]"; done',
      `printf 'token=%s %s\\n' "$GH_TOKEN" "$words" >> '${calls}'`,
      'case "$1 $2" in',
      '  "secret set")',
      `    case "$words" in *"[--body]"*) ;; *) cat > '${piped}' ;; esac`,
      '    echo "Set Actions secret $3" ;;',
      '  "repo delete")',
      `    if [ -f '${refusal}' ]; then cat '${refusal}' >&2; exit 1; fi`,
      '    echo "Deleted repository $3" ;;',
      '  "pr create") echo "https://github.com/acme/app/pull/7" ;;',
      "  *) echo '[]' ;;",
      'esac',
      ''
    ].join('\n'),
    callsStartingWith: (words) =>
      withToken()
        .map(wordsOf)
        .filter((call) => call.startsWith(words)),
    callsWithTokenStartingWith: (words) =>
      withToken().filter((call) => wordsOf(call).startsWith(words)),
    pipedValue: () => (fs.existsSync(piped) ? fs.readFileSync(piped, 'utf8') : ''),
    refuseToDelete: (reason) => fs.writeFileSync(refusal, `${reason}\n`),
    deleteAgain: () => fs.rmSync(refusal)
  }
}
