import fs from 'fs'
import path from 'path'
import { spawn, type ChildProcess } from 'child_process'
import type { Page } from '@playwright/test'
import { aYesForNoOpenAskIsRefused, howToAnswer } from './answerByCode'
import { expect, test } from './app'
import { addKeychainEntry, seedSettings, type E2EEnv } from './env'
import { terminalText } from './p1'
import { koloftRunIn, rowOfTab, typeIn } from './remoteTab'

export const MODEL_ASKING_SEVERAL_AT_ONCE = path.join(
  __dirname,
  '..',
  'fixtures',
  'fake-model-asking-several-at-once.js'
)

export const CODEX_ROOM_FOR_EVERY_HELPER_SINCE_THE_MODEL_CLOSES_NONE =
  '\n[agents]\nmax_threads = 100\n'

type Call = 'run' | 'write' | 'read' | 'helper' | 'look'
type Answer = 'yes' | 'no'
type Step = Answer | 'ask it for one more command'

interface Round {
  reply: Call[]
  steps: Step[]
  everyAskWaitsBeforeAnAnswer?: true
  model?: 'as slow as a real one'
}

interface WayToAskForSeveral {
  asksFor: string
  rounds: Round[]
}

const ONLY_YES: Answer[] = ['yes', 'yes', 'yes']
const A_NO_ON_THE_WAY: Answer[] = ['yes', 'no', 'yes']
const EIGHT_ROUNDS = [
  ONLY_YES,
  A_NO_ON_THE_WAY,
  ONLY_YES,
  ['no', 'yes', 'yes'] satisfies Answer[],
  ONLY_YES,
  A_NO_ON_THE_WAY,
  ONLY_YES,
  ONLY_YES
]
const quickRounds = (reply: Call[], answersOfEach = EIGHT_ROUNDS): Round[] =>
  answersOfEach.map((steps) => ({ reply, steps }))
const allWaiting = (reply: Call[], steps: Step[]): Round => ({
  reply,
  steps,
  everyAskWaitsBeforeAnAnswer: true
})
const allWaitingOnASlowModel = (reply: Call[], steps: Step[]): Round => ({
  ...allWaiting(reply, steps),
  model: 'as slow as a real one'
})

export const roundsMs = ({ rounds }: WayToAskForSeveral): number => rounds.length * 60_000

const COMMANDS_AND_A_NEW_FILE: WayToAskForSeveral = {
  asksFor: 'commands and a new file',
  rounds: quickRounds(['run', 'run', 'write', 'look'])
}
const COMMANDS_OF_HELPERS_AND_ITS_OWN = 'commands of helpers it starts and one of its own'
const TWO_HELPERS_AND_ITSELF: Call[] = ['helper', 'helper', 'run']
const ALL_WAITING_ON_A_SLOW_MODEL = [
  allWaitingOnASlowModel(TWO_HELPERS_AND_ITSELF, ONLY_YES),
  allWaitingOnASlowModel(['helper', 'run'], ['yes', 'yes'])
]

export const WAYS_CLAUDE_CODE_ASKS_FOR_SEVERAL: WayToAskForSeveral[] = [
  COMMANDS_AND_A_NEW_FILE,
  {
    asksFor: 'files to read outside the project',
    rounds: quickRounds(['read', 'read', 'read'])
  },
  {
    asksFor: COMMANDS_OF_HELPERS_AND_ITS_OWN,
    rounds: [...quickRounds(TWO_HELPERS_AND_ITSELF), ...ALL_WAITING_ON_A_SLOW_MODEL]
  }
]

export const WAYS_CODEX_ASKS_FOR_SEVERAL: WayToAskForSeveral[] = [
  COMMANDS_AND_A_NEW_FILE,
  {
    asksFor: COMMANDS_OF_HELPERS_AND_ITS_OWN,
    rounds: [
      ...quickRounds(
        TWO_HELPERS_AND_ITSELF,
        EIGHT_ROUNDS.map(() => ONLY_YES)
      ),
      ...ALL_WAITING_ON_A_SLOW_MODEL
    ]
  },
  {
    asksFor: `${COMMANDS_OF_HELPERS_AND_ITS_OWN}, one of which gets a no, and then for something new while an old one waits`,
    rounds: [allWaiting, allWaitingOnASlowModel].flatMap((round) => [
      round(TWO_HELPERS_AND_ITSELF, A_NO_ON_THE_WAY),
      round(['helper', 'helper'], ['no', 'ask it for one more command', 'yes', 'yes'])
    ])
  }
]

const NAMES = ['one', 'two', 'three']
const A_PROMPT_TYPED_IS_IN_THE_BOX_MS = 1_000
const LOOKS_APART_MS = 1_000
const WITHIN = { timeout: 45_000, intervals: [LOOKS_APART_MS] }
const TURN_OVER = 'its turn is over'
const A_HELPER_MAY_STILL_ASK_FOR_MS = 6_000
const A_KEY_A_BOX_JUST_DRAWN_DROPPED = 'butthesessionstillwaitsforit'
const BOXES_THAT_MAY_DROP_A_KEY_IN_ONE_CASE = 1

export const everyFileToRead = (): [string, string][] =>
  EIGHT_ROUNDS.flatMap((_, i) =>
    NAMES.map((name): [string, string] => [`${name}-${i + 1}.txt`, `text of ${name}-${i + 1}`])
  )

export interface RealSessionAsking {
  page: Page
  tabId: string
  sessionId: string
  answeringTab: string
  filesOutside: () => string[]
  transcripts: () => string
}

const CLAUDE_ADDS_WHILE_IT_WRITES_A_FILE = /\.tmp\.\d+\.[0-9a-f]+$/

function whatRanOrWasRead(s: RealSessionAsking): string[] {
  const made = s
    .filesOutside()
    .filter((file) => !file.endsWith('.txt'))
    .map((file) => file.replace(CLAUDE_ADDS_WHILE_IT_WRITES_A_FILE, ''))
  const read = [...s.transcripts().matchAll(/text of (\w+-\d+)/g)].map((m) => m[1])
  return [...new Set([...made, ...read])].sort()
}

async function whatItsRowSays(s: RealSessionAsking, unanswered: string[]): Promise<string> {
  const row = rowOfTab(s.page, s.tabId)
  const says = (await row.locator('.ws-tab-act').allInnerTexts()).join()
  const session = (await s.page.evaluate(() => window.api.sessions.list())).find(
    (one) => one.tabId === s.tabId
  )
  if (session?.status !== 'approval')
    return session?.turnOver ? TURN_OVER : `it does not wait, and its row says “${says}”`
  return (
    unanswered.find((name) => new RegExp(`\\b${name}\\b`).test(says)) ??
    `it waits, and its row says “${says}”`
  )
}

async function itsRowSettlesOn(
  s: RealSessionAsking,
  unanswered: string[],
  orElse: string[],
  when: string
): Promise<string> {
  const wanted = [...unanswered, ...orElse]
  let last = ''
  let since = 0
  await expect
    .poll(
      async () => {
        const now = await whatItsRowSays(s, unanswered)
        if (now !== last) since = Date.now()
        const mustStayFor =
          now === TURN_OVER && unanswered.length ? A_HELPER_MAY_STILL_ASK_FOR_MS : LOOKS_APART_MS
        const settled = Date.now() - since >= mustStayFor && wanted.includes(now)
        last = now
        return settled ? 'settled' : now
      },
      { ...WITHIN, message: `${when}, the row names one of ${wanted.join(', ')}` }
    )
    .toBe('settled')
  return last
}

async function everyAskWaits(s: RealSessionAsking, asks: string[], when: string): Promise<void> {
  await expect
    .poll(() => asks.filter((name) => !s.filesOutside().includes(`asked-${name}.txt`)), {
      ...WITHIN,
      message: `${when}, every ask waits before the next answer; these were never asked`
    })
    .toEqual([])
}

async function emptyItSoItsHistoryNeverFillsUp(page: Page, tabId: string): Promise<void> {
  await page.evaluate((id) => {
    const terms = (window as unknown as { __koloftTerms: Record<string, { clear(): void }> })
      .__koloftTerms
    terms[id].clear()
  }, tabId)
}

export async function eachAnswerReachesTheAskTheRowNames(
  s: RealSessionAsking,
  { rounds }: WayToAskForSeveral
): Promise<void> {
  const story: string[] = []
  const saidYes: string[] = []
  const sentTwice: string[] = []
  let answered = 0
  const nothingElseRan = (when: string): void =>
    expect(whatRanOrWasRead(s), `${when}, only what got a yes ran or was read`).toEqual(
      [...saidYes].sort()
    )
  try {
    for (const [i, { reply, steps, everyAskWaitsBeforeAnAnswer, model }] of rounds.entries()) {
      const round = `round ${i + 1}`
      const slowly = model ? '+slow ' : ''
      const calls = reply.map((call, k) => ({ call, name: `${NAMES[k]}-${i + 1}` }))
      const orders = calls.map(({ call, name }) =>
        call === 'look' ? '+look=README.md' : `+${call}=${name}`
      )
      let unanswered = calls.filter(({ call }) => call !== 'look').map(({ name }) => name)
      await emptyItSoItsHistoryNeverFillsUp(s.page, s.answeringTab)
      const ofHelpers = calls.filter(({ call }) => call === 'helper').map(({ name }) => name)
      await typeIn(s.page, s.tabId, slowly + orders.join(' '))
      await s.page.waitForTimeout(A_PROMPT_TYPED_IS_IN_THE_BOX_MS)
      await typeIn(s.page, s.tabId, '\r')

      let when = `${round}, once the model asked`
      let aNoMayHaveEndedTheTurn: string[] = []
      let over: { name: string; howItWasAnswered: string } | undefined
      for (const step of steps) {
        if (everyAskWaitsBeforeAnAnswer) await everyAskWaits(s, unanswered, when)
        const named = await itsRowSettlesOn(s, unanswered, aNoMayHaveEndedTheTurn, when)
        if (named === TURN_OVER) {
          story.push(`${when}: ${TURN_OVER}, never answered: ${unanswered.join(', ')}`)
          break
        }
        nothingElseRan(when)
        if (step === 'ask it for one more command') {
          const more = `${NAMES[calls.length]}-${i + 1}`
          const send = `session send ${s.sessionId} ${slowly}+run=${more}`
          const { exit, said } = await koloftRunIn(s.page, s.answeringTab, send)
          when = `${round}, asked for ${more} while ${named} waits`
          story.push(`${when}: exit ${exit}`)
          expect(exit, `${when}: ${said}`).toBe('0')
          unanswered.push(more)
          continue
        }
        const answer = step
        let howItIsAnswered: string
        if (over) {
          howItIsAnswered = await aYesForNoOpenAskIsRefused(
            s.page,
            s.answeringTab,
            over.howItWasAnswered,
            named
          )
          const late = `${when}, a late yes for ${over.name} while ${named} waits`
          nothingElseRan(late)
          story.push(`${late}: refused`)
        } else howItIsAnswered = await howToAnswer(s.page, s.answeringTab, s.sessionId)
        const answerFromOutside = (): Promise<{ exit: string; said: string }> =>
          koloftRunIn(s.page, s.answeringTab, `${howItIsAnswered} ${answer}`)
        let { exit, said } = await answerFromOutside()
        when = `${round}, after the ${answer} for ${named}`
        if (said.includes(A_KEY_A_BOX_JUST_DRAWN_DROPPED)) {
          story.push(`${when}: not taken, sent again`)
          sentTwice.push(named)
          expect(
            await itsRowSettlesOn(s, unanswered, [], when),
            `${when} was not taken, the row still names it`
          ).toBe(named)
          nothingElseRan(when)
          ;({ exit, said } = await answerFromOutside())
        }
        story.push(`${when}: exit ${exit}`)
        expect(exit, `${when}: ${said}`).toBe('0')
        answered++
        over = { name: named, howItWasAnswered: howItIsAnswered }
        unanswered = unanswered.filter((name) => name !== named)
        if (answer === 'yes') {
          await expect
            .poll(() => whatRanOrWasRead(s).length, { ...WITHIN, message: `${when}, it runs` })
            .toBeGreaterThan(saidYes.length)
          saidYes.push(named)
          nothingElseRan(when)
        }
        const onlyItsOwn = ![named, ...unanswered].some((name) => ofHelpers.includes(name))
        aNoMayHaveEndedTheTurn = answer === 'no' && onlyItsOwn ? [TURN_OVER] : []
      }
      await itsRowSettlesOn(s, [], [TURN_OVER], when)
      nothingElseRan(when)
      story.push(`${round}: over`)
    }
    expect(
      sentTwice.length,
      `${sentTwice.length} of ${answered} right answers had to be sent twice (${sentTwice.join(', ')}); a box just drawn may drop a key now and then, at most ${BOXES_THAT_MAY_DROP_A_KEY_IN_ONE_CASE} in a case`
    ).toBeLessThanOrEqual(BOXES_THAT_MAY_DROP_A_KEY_IN_ONE_CASE)
  } catch (e) {
    for (const [name, tabId] of [
      ['asking', s.tabId],
      ['answering', s.answeringTab]
    ])
      await test
        .info()
        .attach(`${name}-terminal`, { body: await terminalText(s.page, tabId).catch(String) })
    throw e
  } finally {
    await test.info().attach('answers', { body: story.join('\n') })
  }
}

export function startModelAskingSeveralAtOnce(port: number, outside: string): ChildProcess {
  return spawn(process.execPath, [MODEL_ASKING_SEVERAL_AT_ONCE, String(port), outside], {
    stdio: 'ignore'
  })
}

export function filesToReadIn(env: E2EEnv): string {
  const outside = path.join(env.home, 'outside')
  fs.mkdirSync(outside)
  for (const [file, text] of everyFileToRead()) fs.writeFileSync(path.join(outside, file), text)
  return outside
}

// CC§14
export const claudeTellsWhatItAsksFor = (outside: string) => ({
  PermissionRequest: [
    {
      hooks: [
        {
          type: 'command',
          command: `touch "${outside}/asked-$(grep -oE '(${NAMES.join('|')})-[0-9]+' | head -1).txt"`
        }
      ]
    }
  ]
})

// CC§7
export function signClaudeInToAStandInModel(env: E2EEnv, port: number): void {
  addKeychainEntry(env, 'koloft-dev-custom-endpoint', 'stand-in', 'not-a-real-token')
  seedSettings(env, {
    hintsOff: true,
    skipPermissions: false,
    sessionsAskWhatIsNext: false,
    accounts: [
      {
        name: 'stand-in',
        kind: 'custom',
        enabled: true,
        fable: 'unknown',
        status: 'ok',
        addedAt: 1,
        baseUrl: `http://127.0.0.1:${port}`
      }
    ]
  })
}
