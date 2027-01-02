process.env.TZ = 'America/Los_Angeles'

import { afterEach, describe, it, expect, onTestFinished, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import { pathToFileURL } from 'url'
import { agySessionKey } from '../../../../src/agents/agy/main/agySessionKey'
import {
  agyTranscript,
  annotationFile,
  type SummaryRow
} from '../../../../src/agents/agy/main/agyStore'
import type { AgyMachineLaunch, AgyMachinePlan } from '../../../../src/agents/agy/main/agyTab'
import type { Machine } from '../../../../src/main/host/machine'
import type { SessionEvent } from '../../../../src/shared/sessionEvent'
import { PLACEHOLDER_TITLES } from '../../../../src/shared/types'
import {
  appendConversation,
  ownerTyped,
  writeSummaries,
  type StepFixture
} from '../../helpers/agyStore'

vi.mock('../../../../src/main/cliRuntime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/main/cliRuntime')>()),
  resolveCliRuntime: (await import('../../helpers/cliRuntimeStandIn')).mocks.runtime
}))

vi.mock('../../../../src/agents/agy/main/agyMachine', () => ({
  launchAgy: async (_on: Machine, spec: AgyMachineLaunch): Promise<AgyMachinePlan> => {
    machine.launches.push(spec)
    return {
      attach: machine.attach,
      tmuxName: spec.resumeId ? `k-${spec.resumeId}` : `m-${spec.tabId}-t`,
      spawnCwd: home,
      shell: '/bin/zsh',
      launchCommand: () => 'ssh devbox',
      resized: () => undefined
    }
  },
  readAgyConfig: async () => machine.config,
  agyHeldElsewhere: async () => machine.held,
  agyConversationTitle: async (_on: Machine, id: string) => {
    machine.titleReads++
    if (machine.linkBreaksDuringTitleReads) throw new Error('devbox: Connection reset by peer')
    return (
      machine.titles[id] ??
      (machine.rows as { conversation_id?: string; title?: string }[]).find(
        (r) => r.conversation_id === id && r.title
      )?.title
    )
  },
  agyConversations: async () => machine.rows as SummaryRow[],
  agySend: async () => undefined
}))

import {
  A,
  B,
  CHILD,
  b64,
  state,
  REMOTE_WS,
  LISTED_TITLE_READ_SETTLES_MS,
  TITLE_LANDS_AFTER_THE_TURN_MS,
  STANDING_CRON,
  TIMER,
  killTask,
  daemon,
  command,
  home,
  repo,
  gemini,
  sessions,
  runtime,
  fake,
  machine,
  mirror,
  streamFrame,
  events,
  tabEnv,
  say,
  sent,
  hook,
  title,
  hooksTaken,
  launch,
  boundTab,
  koloftUpdatedWhileTheTabRanOn,
  FLASH_HIGH_AS_AGY_REPORTS_IT,
  callsAroundTheFlashPriceRise,
  namedWithNoVersion,
  MADE_AT_STEP,
  writesBeforeTheResume,
  storedMember,
  useAgySessions
} from '../../helpers/agySessions'

useAgySessions()

describe('AgySessions turns (AGY§8 AGY§10 AGY§12)', () => {
  it("turns agy's status frames into a turn starting, an approval or a question waiting, and the turn ending", async () => {
    const id = await boundTab()
    say(id, state('working'))
    expect(runtime.statusOf(id)).toBe('working')
    say(id, state('blocked', `:kind=permission:msg=${b64('Approve RunCommand: ls')}`))
    say(id, state('blocked', `:kind=question:msg=${b64('Which fruit?')}`))
    say(id, state('error', `:msg=${b64('Error 500')}`))
    const shown = vi
      .mocked(sessions['deps'].events)
      .mock.calls.map(([, e]) => e)
      .filter((e) => ['prompt', 'notify', 'stop'].includes(e.type))
    expect(shown).toEqual([
      { type: 'stop' },
      { type: 'prompt' },
      { type: 'notify', need: 'approval' },
      { type: 'notify', need: 'input' },
      { type: 'stop', failed: 'Error 500' }
    ])
    await vi.waitFor(() =>
      expect(events('turn-ended')).toContainEqual({
        type: 'turn-ended',
        turn: expect.objectContaining({ cutShort: 'failed', error: 'Error 500' })
      })
    )
  })

  it('names a new conversation with the title agy makes up for it in its list, without waiting for a /rename', async () => {
    const id = await boundTab()
    writeSummaries(gemini, [
      {
        conversation_id: A,
        title: 'Tidy the readme',
        workspace_uris: JSON.stringify([pathToFileURL(repo).href])
      }
    ])
    say(id, state('working'))
    say(id, state('done'))
    await vi.waitFor(() => expect(sessions.list()[0].title).toBe('Tidy the readme'))
    expect(sessions.rows(repo)[0].title).toBe('Tidy the readme')
  })

  it('takes the title agy makes up even when it reaches agy’s list a few seconds after a short turn ends', async () => {
    const id = await boundTab()
    say(id, state('working'))
    say(id, state('done'))
    await new Promise((resolve) => setTimeout(resolve, TITLE_LANDS_AFTER_THE_TURN_MS))
    writeSummaries(gemini, [
      {
        conversation_id: A,
        title: 'Tidy the readme',
        workspace_uris: JSON.stringify([pathToFileURL(repo).href])
      }
    ])
    await vi.waitFor(() => expect(sessions.list()[0].title).toBe('Tidy the readme'), {
      timeout: 3000
    })
  })

  it('picks up a title that lands more than a second into the first turn without waiting for the turn to end, even from annotations while step_count is still 0', async () => {
    const id = await boundTab()
    say(id, state('working'))
    await new Promise((resolve) => setTimeout(resolve, TITLE_LANDS_AFTER_THE_TURN_MS))
    writeSummaries(gemini, [
      {
        conversation_id: A,
        title: '',
        step_count: 0,
        workspace_uris: JSON.stringify([pathToFileURL(repo).href])
      }
    ])
    const ann = annotationFile(gemini, A)
    fs.mkdirSync(path.dirname(ann), { recursive: true })
    fs.writeFileSync(ann, 'title:"First turn title"')
    await vi.waitFor(() => expect(sessions.list()[0].title).toBe('First turn title'), {
      timeout: 3000
    })
    expect(sessions.rows(repo)[0].title).toBe('First turn title')
  })

  it('syncs a placeholder live title when refreshHistory reads a real title, without clobbering an already-known title with a preview', async () => {
    await boundTab()
    await new Promise((resolve) => setTimeout(resolve, 20))
    writeSummaries(gemini, [
      {
        conversation_id: A,
        title: 'Refreshed title',
        workspace_uris: JSON.stringify([pathToFileURL(repo).href])
      }
    ])
    await sessions.refreshHistory()
    expect(sessions.rows(repo)[0].title).toBe('Refreshed title')
    expect(sessions.list()[0].title).toBe('Refreshed title')

    await new Promise((resolve) => setTimeout(resolve, 20))
    writeSummaries(gemini, [
      {
        conversation_id: A,
        title: '',
        preview: 'first prompt preview text',
        workspace_uris: JSON.stringify([pathToFileURL(repo).href])
      }
    ])
    await sessions.refreshHistory()
    expect(sessions.rows(repo)[0].title).toBe('Refreshed title')
    expect(sessions.list()[0].title).toBe('Refreshed title')
  })

  it('picks up a remote Antigravity conversation title mid-turn through agyConversationTitle and does not restart the working chase on repeat working state updates', async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    const log = path.join(mirror, `${id}.agy.jsonl`)
    fs.writeFileSync(
      log,
      [
        JSON.stringify({ conversation_id: A, agent_state: 'working' }),
        JSON.stringify({ conversation_id: A, agent_state: 'working' })
      ].join('\n') + '\n'
    )
    sessions.mirrorPulled('devbox')
    expect(sessions.list()[0]?.nativeSessionId).toBe(A)
    await new Promise((resolve) => setTimeout(resolve, TITLE_LANDS_AFTER_THE_TURN_MS))
    const readsBeforeTitle = machine.titleReads
    expect(readsBeforeTitle).toBeGreaterThanOrEqual(1)
    expect(readsBeforeTitle).toBeLessThanOrEqual(2)
    machine.titles[A] = 'Remote first turn title'
    await vi.waitFor(() => expect(sessions.list()[0].title).toBe('Remote first turn title'), {
      timeout: 3000
    })
  })

  describe('a title that reaches the machine late (AGY§8)', () => {
    const PAST_THE_QUICK_READS_MS = 20_000
    const A_SLOW_READ_COMES_WITHIN_MS = 60_000
    const QUICK_READS_COME_EVERY_MS = 1000
    const LONG_AFTER_MS = 10 * 60_000
    const SLOW_READS_AFTER_THE_QUICK_ONES_AT_MOST = 20
    const SLOW_READS_LAST_ABOUT_MS = 10 * 60_000
    const A_READ_SETTLES_WITHIN_MS = 500
    const A_TITLE_LANDS_AFTER_THE_TURN_MS = 5000
    const THE_LINK_IS_BACK_AFTER_MS = 3000
    const LONGER_THAN_THE_SLOW_READS_LAST_MS = 30 * 60_000

    async function remoteTabWorkingWithFakeTimers(): Promise<string> {
      const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      fs.writeFileSync(
        path.join(mirror, `${id}.agy.jsonl`),
        JSON.stringify({ conversation_id: A, agent_state: 'working' }) + '\n'
      )
      sessions.mirrorPulled('devbox')
      expect(sessions.list()[0]?.nativeSessionId).toBe(A)
      return id
    }

    function remoteTurnEnds(tabId: string, conversationId = A): void {
      fs.appendFileSync(
        path.join(mirror, `${tabId}.agy.jsonl`),
        [
          { event: 'PreInvocation', input: { conversationId } },
          { event: 'Stop', input: { conversationId, fullyIdle: true } }
        ]
          .map((line) => JSON.stringify(line) + '\n')
          .join('')
      )
      sessions.mirrorPulled('devbox')
    }

    async function readsWithin(ms: number, afterThis = (): void => {}): Promise<number> {
      const before = machine.titleReads
      afterThis()
      await vi.advanceTimersByTimeAsync(ms)
      return machine.titleReads - before
    }

    it('a remote tab still showing the default name keeps reading the title from the machine at a slow pace after the quick reads find none, runs nothing on the machine while it is out of reach, however long, and takes the title the machine has once it is back, then reads no more', async () => {
      try {
        await remoteTabWorkingWithFakeTimers()
        await vi.advanceTimersByTimeAsync(PAST_THE_QUICK_READS_MS)
        expect(sessions.list()[0].title).toBe(PLACEHOLDER_TITLES.agy)
        const afterTheQuickReads = machine.titleReads
        await vi.advanceTimersByTimeAsync(A_SLOW_READ_COMES_WITHIN_MS)
        const slowReads = machine.titleReads - afterTheQuickReads
        expect(slowReads).toBeGreaterThanOrEqual(1)
        expect(slowReads).toBeLessThan(A_SLOW_READ_COMES_WITHIN_MS / QUICK_READS_COME_EVERY_MS / 10)

        machine.connected = false
        const whenTheLinkWentDown = machine.titleReads
        await vi.advanceTimersByTimeAsync(LONGER_THAN_THE_SLOW_READS_LAST_MS)
        machine.titles[A] = 'Late title'
        await vi.advanceTimersByTimeAsync(A_SLOW_READ_COMES_WITHIN_MS)
        expect(machine.titleReads).toBe(whenTheLinkWentDown)
        expect(sessions.list()[0].title).toBe(PLACEHOLDER_TITLES.agy)
        machine.connected = true
        await vi.advanceTimersByTimeAsync(A_SLOW_READ_COMES_WITHIN_MS)
        expect(sessions.list()[0].title).toBe('Late title')

        const whenNamed = machine.titleReads
        await vi.advanceTimersByTimeAsync(LONG_AFTER_MS)
        expect(machine.titleReads).toBe(whenNamed)
      } finally {
        vi.useRealTimers()
      }
    })

    it('a remote tab the reachable machine never names starts the quick then at most 20 slow reads over when its first turn ends, and after that reads once at the end of each later turn, also of one that ends while the slow reads still run, and takes a title the machine has by then', async () => {
      try {
        const id = await remoteTabWorkingWithFakeTimers()
        const aTurnEnds = (): void => remoteTurnEnds(id)
        await vi.advanceTimersByTimeAsync(SLOW_READS_LAST_ABOUT_MS * 0.8)
        expect(await readsWithin(PAST_THE_QUICK_READS_MS, aTurnEnds)).toBeGreaterThan(1)

        const slowReadsInTheFirstHalf = await readsWithin(SLOW_READS_LAST_ABOUT_MS / 2)
        expect(await readsWithin(PAST_THE_QUICK_READS_MS, aTurnEnds)).toBe(1)
        const slowReads =
          slowReadsInTheFirstHalf + (await readsWithin(LONGER_THAN_THE_SLOW_READS_LAST_MS))
        expect(slowReads).toBeGreaterThan(SLOW_READS_AFTER_THE_QUICK_ONES_AT_MOST / 2)
        expect(slowReads).toBeLessThanOrEqual(SLOW_READS_AFTER_THE_QUICK_ONES_AT_MOST)
        expect(await readsWithin(LONGER_THAN_THE_SLOW_READS_LAST_MS)).toBe(0)

        expect(await readsWithin(LONGER_THAN_THE_SLOW_READS_LAST_MS, aTurnEnds)).toBe(1)
        expect(sessions.list()[0].title).toBe(PLACEHOLDER_TITLES.agy)
        machine.titles[A] = 'Late title'
        expect(await readsWithin(A_READ_SETTLES_WITHIN_MS, aTurnEnds)).toBe(1)
        expect(sessions.list()[0].title).toBe('Late title')
      } finally {
        vi.useRealTimers()
      }
    })

    it('a remote tab that moves on from a conversation the machine never named to a new one still takes the title of the new one a few seconds after its first turn ends', async () => {
      try {
        const id = await remoteTabWorkingWithFakeTimers()
        remoteTurnEnds(id)
        await vi.advanceTimersByTimeAsync(PAST_THE_QUICK_READS_MS)
        fs.appendFileSync(
          path.join(mirror, `${id}.agy.jsonl`),
          JSON.stringify({ conversation_id: B, agent_state: 'working' }) + '\n'
        )
        sessions.mirrorPulled('devbox')
        expect(sessions.list()[0].nativeSessionId).toBe(B)
        remoteTurnEnds(id, B)
        await vi.advanceTimersByTimeAsync(A_TITLE_LANDS_AFTER_THE_TURN_MS)
        machine.titles[B] = 'Late title'
        await vi.advanceTimersByTimeAsync(PAST_THE_QUICK_READS_MS - A_TITLE_LANDS_AFTER_THE_TURN_MS)
        expect(sessions.list()[0].title).toBe('Late title')
      } finally {
        vi.useRealTimers()
      }
    })

    it.each([
      {
        fact: 'the machine was out of reach',
        setLinkDown: (down: boolean) => (machine.connected = !down)
      },
      {
        fact: 'the ssh command of each read failed',
        setLinkDown: (down: boolean) => (machine.linkBreaksDuringTitleReads = down)
      }
    ])(
      'a remote tab whose reads after a turn found no title only because $fact still takes a title that lands a few seconds after its next turn ends',
      async ({ setLinkDown }) => {
        try {
          const id = await remoteTabWorkingWithFakeTimers()
          remoteTurnEnds(id)
          setLinkDown(true)
          await vi.advanceTimersByTimeAsync(PAST_THE_QUICK_READS_MS)
          setLinkDown(false)
          remoteTurnEnds(id)
          await vi.advanceTimersByTimeAsync(A_TITLE_LANDS_AFTER_THE_TURN_MS)
          machine.titles[A] = 'Late title'
          await vi.advanceTimersByTimeAsync(
            PAST_THE_QUICK_READS_MS - A_TITLE_LANDS_AFTER_THE_TURN_MS
          )
          expect(sessions.list()[0].title).toBe('Late title')
        } finally {
          vi.useRealTimers()
        }
      }
    )

    it("a remote tab known to have no title tries a later turn's one read again each second while its ssh command fails, but not without end, stops at the first read the machine answers, and takes the title if it is there", async () => {
      try {
        const id = await remoteTabWorkingWithFakeTimers()
        const aTurnEndsWhileTheLinkBreaks = (): void => {
          machine.linkBreaksDuringTitleReads = true
          remoteTurnEnds(id)
        }
        remoteTurnEnds(id)
        await vi.advanceTimersByTimeAsync(LONGER_THAN_THE_SLOW_READS_LAST_MS)

        aTurnEndsWhileTheLinkBreaks()
        await vi.advanceTimersByTimeAsync(PAST_THE_QUICK_READS_MS)
        expect(await readsWithin(LONG_AFTER_MS)).toBe(0)

        aTurnEndsWhileTheLinkBreaks()
        await vi.advanceTimersByTimeAsync(THE_LINK_IS_BACK_AFTER_MS)
        machine.linkBreaksDuringTitleReads = false
        expect(await readsWithin(LONG_AFTER_MS)).toBe(1)
        expect(sessions.list()[0].title).toBe(PLACEHOLDER_TITLES.agy)

        machine.titles[A] = 'Late title'
        aTurnEndsWhileTheLinkBreaks()
        await vi.advanceTimersByTimeAsync(THE_LINK_IS_BACK_AFTER_MS)
        expect(sessions.list()[0].title).toBe(PLACEHOLDER_TITLES.agy)
        machine.linkBreaksDuringTitleReads = false
        await vi.advanceTimersByTimeAsync(QUICK_READS_COME_EVERY_MS)
        expect(sessions.list()[0].title).toBe('Late title')
      } finally {
        vi.useRealTimers()
      }
    })

    it('a remote tab that ends while it still shows the default name reads its title from the machine no more', async () => {
      try {
        const id = await remoteTabWorkingWithFakeTimers()
        await vi.advanceTimersByTimeAsync(PAST_THE_QUICK_READS_MS)
        await sessions.stop(id)
        const whenEnded = machine.titleReads
        await vi.advanceTimersByTimeAsync(LONG_AFTER_MS)
        expect(machine.titleReads).toBe(whenEnded)
      } finally {
        vi.useRealTimers()
      }
    })

    it("a remote tab that gets a name another way while it waits for the machine's title, from the first prompt the machine lists, reads the title from the machine no more", async () => {
      try {
        await remoteTabWorkingWithFakeTimers()
        await vi.advanceTimersByTimeAsync(PAST_THE_QUICK_READS_MS)
        machine.rows = [
          {
            conversation_id: A,
            title: '',
            preview: 'Tidy the readme',
            workspace_uris: JSON.stringify(['file:///home/me/proj']),
            last_modified_time: '2026-10-16 08:00:00+00:00',
            step_count: 2,
            born: 1_700_000_000_000
          }
        ]
        await expect(sessions.relistMachine('devbox')).resolves.toBe(true)
        expect(sessions.list()[0].title).not.toBe(PLACEHOLDER_TITLES.agy)
        await vi.advanceTimersByTimeAsync(A_SLOW_READ_COMES_WITHIN_MS)
        const whenNamed = machine.titleReads
        await vi.advanceTimersByTimeAsync(LONG_AFTER_MS)
        expect(machine.titleReads).toBe(whenNamed)
      } finally {
        vi.useRealTimers()
      }
    })

    async function secondsPass(ms: number): Promise<void> {
      for (let passed = 0; passed < ms; passed += QUICK_READS_COME_EVERY_MS) {
        await vi.advanceTimersByTimeAsync(QUICK_READS_COME_EVERY_MS)
        await new Promise((resolve) => setImmediate(resolve))
      }
    }

    function agyListsALateTitleHere(): void {
      writeSummaries(gemini, [
        {
          conversation_id: A,
          title: 'Late title',
          workspace_uris: JSON.stringify([pathToFileURL(repo).href])
        }
      ])
    }

    it('a local tab stops reading the title once the quick reads find none, as before', async () => {
      const id = await boundTab()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        say(id, state('working'))
        await secondsPass(PAST_THE_QUICK_READS_MS)
        agyListsALateTitleHere()
        await secondsPass(A_SLOW_READ_COMES_WITHIN_MS * 2)
        expect(sessions.list()[0].title).toBe(PLACEHOLDER_TITLES.agy)
      } finally {
        vi.useRealTimers()
      }
    })

    it('a local tab whose reads after a turn found no title reads once at the end of each later turn: a title listed seconds after one is taken when the next one ends', async () => {
      const id = await boundTab()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const aTurnRuns = (): void => {
        say(id, state('working'))
        say(id, state('done'))
      }
      try {
        aTurnRuns()
        await secondsPass(PAST_THE_QUICK_READS_MS)
        aTurnRuns()
        await secondsPass(A_TITLE_LANDS_AFTER_THE_TURN_MS)
        agyListsALateTitleHere()
        await secondsPass(PAST_THE_QUICK_READS_MS)
        expect(sessions.list()[0].title).toBe(PLACEHOLDER_TITLES.agy)
        aTurnRuns()
        await secondsPass(QUICK_READS_COME_EVERY_MS)
        expect(sessions.list()[0].title).toBe('Late title')
      } finally {
        vi.useRealTimers()
      }
    })
  })

  // AGY§16
  it('a launch given a name keeps it over the title agy makes up, even once agy tells its title script that title, and renames the conversation in agy to it once agy has listed its own', async () => {
    fake.apiAnswers = true
    const { id } = await launch({ name: 'Docs pass' })
    title(id, { conversation_id: A })
    say(id, state('idle'))
    say(id, state('working'))
    title(id, { conversation_id: A, agent_state: 'working', conversation_title: 'Tidy the readme' })
    say(id, state('done'))
    const listed = (rowTitle: string): void =>
      writeSummaries(gemini, [
        {
          conversation_id: A,
          title: rowTitle,
          workspace_uris: JSON.stringify([pathToFileURL(repo).href])
        }
      ])
    listed('Tidy the readme')
    await vi.waitFor(
      () =>
        expect(sent('UpdateConversationAnnotations')).toContainEqual({
          cascadeId: A,
          annotations: { title: 'Docs pass' },
          mergeAnnotations: true
        }),
      { timeout: 3000 }
    )
    expect(sessions.list()[0].title).toBe('Docs pass')
    listed('Docs pass')
    say(id, state('working'))
    say(id, state('done'))
    await sessions.refreshHistory()
    await vi.waitFor(() => expect(sessions.rows(repo)[0].title).toBe('Docs pass'))
    expect(sessions.list()[0].title).toBe('Docs pass')
  })

  it('a launch given a name keeps it when agy first tells its title script the title it made up on the input that ends its first turn', async () => {
    fake.apiAnswers = true
    const { id } = await launch({ name: 'Docs pass' })
    title(id, { conversation_id: A })
    say(id, state('idle'))
    say(id, state('working'))
    title(id, { conversation_id: A, agent_state: 'working' })
    title(id, { conversation_id: A, conversation_title: 'Tidy the readme' })
    writeSummaries(gemini, [
      {
        conversation_id: A,
        title: 'Tidy the readme',
        workspace_uris: JSON.stringify([pathToFileURL(repo).href])
      }
    ])
    say(id, state('done'))
    await vi.waitFor(
      () =>
        expect(sent('UpdateConversationAnnotations')).toContainEqual({
          cascadeId: A,
          annotations: { title: 'Docs pass' },
          mergeAnnotations: true
        }),
      { timeout: 3000 }
    )
    expect(sessions.list()[0].title).toBe('Docs pass')
  })

  it("the owner's own /rename in agy before Koloft has renamed the conversation wins over the name given at launch", async () => {
    fake.apiAnswers = true
    const { id } = await launch({ name: 'Docs pass' })
    title(id, { conversation_id: A })
    say(id, state('idle'))
    title(id, { conversation_id: A, conversation_title: 'My own title' })
    writeSummaries(gemini, [
      {
        conversation_id: A,
        title: 'My own title',
        workspace_uris: JSON.stringify([pathToFileURL(repo).href])
      }
    ])
    say(id, state('working'))
    say(id, state('done'))
    await new Promise((resolve) => setTimeout(resolve, LISTED_TITLE_READ_SETTLES_MS))
    expect(sessions.list()[0].title).toBe('My own title')
    await sessions.refreshHistory()
    expect(sessions.rows(repo)[0].title).toBe('My own title')
    expect(sent('UpdateConversationAnnotations')).toEqual([])
  })

  it('a name given at launch is dropped once /clear moves the tab to a new conversation, which takes the title agy makes up', async () => {
    fake.apiAnswers = true
    const { id } = await launch({ name: 'Docs pass' })
    title(id, { conversation_id: A })
    say(id, state('idle'))
    title(id, { conversation_id: B })
    say(id, state('idle'))
    writeSummaries(gemini, [
      {
        conversation_id: B,
        title: 'Next thing',
        workspace_uris: JSON.stringify([pathToFileURL(repo).href])
      }
    ])
    say(id, state('working'))
    say(id, state('done'))
    await vi.waitFor(() => expect(sessions.list()[0].title).toBe('Next thing'), { timeout: 3000 })
    expect(sent('UpdateConversationAnnotations')).toEqual([])
  })

  it("hands on a finished turn's reply with the owner's own words, and its tokens and cost for the model agy reports", async () => {
    const id = await boundTab()
    appendConversation(gemini, A, [
      { type: 'USER_INPUT', content: ownerTyped('fix the docs') },
      {
        type: 'PLANNER_RESPONSE',
        content: 'Fixed.',
        input_tokens: 1000,
        output_tokens: 200,
        cache_read_tokens: 500
      }
    ])
    say(id, state('working') + state('done', `:msg=${b64('Fixed.')}`))
    await vi.waitFor(() => expect(events('usage')).toHaveLength(1))
    const [ended] = events('turn-ended') as Extract<SessionEvent, { type: 'turn-ended' }>[]
    expect(ended.turn.said.map((s) => s.text)).toEqual(['fix the docs'])
    expect(ended.turn.reply).toBe('Fixed.')
    const [{ usage }] = events('usage') as Extract<SessionEvent, { type: 'usage' }>[]
    expect(usage).toMatchObject({
      inTok: 1000,
      outTok: 200,
      cacheReadTok: 500,
      cacheWriteTok: 0,
      ctxPct: 0.12,
      model: FLASH_HIGH_AS_AGY_REPORTS_IT.id
    })
    expect(usage.costUsd).toBeCloseTo((1000 * 0.75 + 200 * 3.75 + 500 * 0.075) / 1e6, 10)
    const costFile = tabEnv(id).KOLOFT_AGY_COST!
    await vi.waitFor(() => expect(fs.readFileSync(costFile, 'utf8')).toBe(String(usage.costUsd)))
  })

  // AGY§8 AGY§21
  describe('what a session cost, by the version each model call names', () => {
    const NEON_LOW = namedWithNoVersion('Neon', 'low')
    const HYDROGEN_HIGH = namedWithNoVersion('Hydrogen', 'high')
    const FLASH_LOW = namedWithNoVersion('Flash', 'low')
    const FLASH_WITH_NO_PRICE = 'gemini-3.7-flash-low'
    const NEON_CALL_USD = (1000 * 3 + 200 * 15 + 500 * 0.15) / 1e6
    const HYDROGEN_CALL_USD = (1000 * 1.5 + 200 * 7.5 + 500 * 0.075) / 1e6
    const FLASH_3_8_CALL_USD = (1000 * 0.75 + 200 * 3.75 + 500 * 0.075) / 1e6
    const OPUS_HIGH = {
      id: 'Claude Opus 5.5 (High)',
      display_name: 'Claude Opus 5.5 (High)',
      effort: 'high'
    }
    const OPUS_5_5_CALL_USD = (1000 * 4 + 200 * 20 + 500 * 0.2) / 1e6

    const callOn = (model?: string): StepFixture => ({
      type: 'PLANNER_RESPONSE',
      content: 'Done.',
      ...(model ? { model } : {}),
      input_tokens: 1000,
      output_tokens: 200,
      cache_read_tokens: 500
    })

    async function costAfterATurn(
      id: string,
      model: typeof NEON_LOW,
      calls: StepFixture[]
    ): Promise<number | undefined> {
      const before = events('usage').length
      title(id, { conversation_id: A, model })
      await hooksTaken(id)
      appendConversation(gemini, A, [
        { type: 'USER_INPUT', content: ownerTyped('fix the docs') },
        ...calls
      ])
      say(id, state('working') + state('done', `:msg=${b64('Done.')}`))
      await vi.waitFor(() => expect(events('usage')).toHaveLength(before + 1))
      const { usage } = events('usage').at(-1) as Extract<SessionEvent, { type: 'usage' }>
      return usage.costUsd
    }

    const shownOnTheStatusLine = (id: string): string => {
      const file = tabEnv(id).KOLOFT_AGY_COST!
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
    }

    it('a model agy names with no version costs what the version its calls ran on costs, and once a turn runs on a version with no price the session shows no cost, not the one from before it', async () => {
      const id = await boundTab()
      const cost = await costAfterATurn(id, NEON_LOW, [callOn('gemini-4-neon-low')])
      expect(cost).toBeCloseTo(NEON_CALL_USD, 10)
      await vi.waitFor(() => expect(shownOnTheStatusLine(id)).toBe(String(cost)))

      expect(await costAfterATurn(id, FLASH_LOW, [callOn(FLASH_WITH_NO_PRICE)])).toBeUndefined()
      await vi.waitFor(() => expect(shownOnTheStatusLine(id)).toBe(''))
    })

    it('after a /model pick between two models agy names with no version, each call costs what the version it ran on costs', async () => {
      const id = await boundTab()
      await costAfterATurn(id, NEON_LOW, [callOn('gemini-4-neon-low')])
      expect(
        await costAfterATurn(id, HYDROGEN_HIGH, [callOn('gemini-4-hydrogen-high')])
      ).toBeCloseTo(NEON_CALL_USD + HYDROGEN_CALL_USD, 10)
    })

    it.each([
      { ran: 'no call says which version ran', calls: [callOn()] },
      {
        ran: 'an earlier call does not say which version ran',
        calls: [callOn(), callOn('gemini-4-neon-low')]
      }
    ])('a model agy names with no version shows no cost when $ran', async ({ calls }) => {
      const id = await boundTab()
      expect(await costAfterATurn(id, NEON_LOW, calls)).toBeUndefined()
      expect(shownOnTheStatusLine(id)).toBe('')
    })

    it.each([
      {
        named: FLASH_HIGH_AS_AGY_REPORTS_IT,
        ranOn: 'gemini-3.8-flash-high',
        callUsd: FLASH_3_8_CALL_USD
      },
      { named: OPUS_HIGH, ranOn: 'claude-opus-5-5-high', callUsd: OPUS_5_5_CALL_USD }
    ])(
      'a model agy names with its version, $named.id, prices the whole session even when an earlier call, made before an agy update, does not say which version ran',
      async ({ named, ranOn, callUsd }) => {
        const id = await boundTab()
        expect(await costAfterATurn(id, named, [callOn(), callOn(ranOn)])).toBeCloseTo(
          2 * callUsd,
          10
        )
      }
    )

    it.each([
      { says: 'names the version it ran on', ranOn: 'gemini-3.8-flash-high' },
      { says: 'does not say which version ran', ranOn: undefined }
    ])(
      'a Gemini 3.8 Flash session that runs across local midnight of 2027-01-01 costs the old price for the answers made before it plus the new price for those made from it on, when each call $says',
      async ({ ranOn }) => {
        const id = await boundTab()
        const { lastSecondBefore, atMidnight, oldUsd, newUsd } = callsAroundTheFlashPriceRise(ranOn)
        expect(
          await costAfterATurn(id, FLASH_HIGH_AS_AGY_REPORTS_IT, [lastSecondBefore])
        ).toBeCloseTo(oldUsd, 10)
        const across = await costAfterATurn(id, FLASH_HIGH_AS_AGY_REPORTS_IT, [atMidnight])
        expect(across).toBeCloseTo(oldUsd + newUsd, 10)
        await vi.waitFor(() => expect(shownOnTheStatusLine(id)).toBe(String(across)))
      }
    )

    it('a session whose first turn fails before the model answers once shows no cost, not $0', async () => {
      const id = await boundTab()
      appendConversation(gemini, A, [{ type: 'USER_INPUT', content: ownerTyped('fix the docs') }])
      say(id, state('working') + state('error', `:msg=${b64('Error 500')}`))
      await vi.waitFor(() => expect(events('usage')).toHaveLength(1))
      expect(events('usage')[0]).not.toHaveProperty('usage.costUsd')
      expect(shownOnTheStatusLine(id)).toBe('')
    })
  })

  // ADR-0031 AGY§12
  it("tells the model the language of the owner's latest words before each model call, so agy replies in it", async () => {
    const id = await boundTab()
    appendConversation(gemini, A, [
      { type: 'USER_INPUT', content: ownerTyped('先别改代码，帮我查一下') }
    ])
    const out = hook(id, 'PreInvocation', { transcriptPath: agyTranscript(gemini, A) })
    expect(JSON.parse(out).injectSteps[0].ephemeralMessage).toMatch(/^The user writes Chinese\. /)
  })

  it('lists each file agy wrote or edited, with its added and removed lines, and not a file it only read', async () => {
    const id = await boundTab()
    const made = path.join(repo, 'new.md')
    fs.writeFileSync(made, 'a\nb\nc\n')
    hook(id, 'PostToolUse', { toolCall: { name: 'view_file', args: { AbsolutePath: made } } })
    hook(id, 'PostToolUse', {
      toolCall: {
        name: 'write_to_file',
        args: { TargetFile: made, CodeContent: JSON.stringify('a\nb\nc\n') }
      }
    })
    await vi.waitFor(() => expect(sessions.list()[0].files).toHaveLength(1))
    const edited = path.join(repo, 'old.md')
    fs.writeFileSync(edited, 'y\nz\nw\n')
    appendConversation(gemini, A, [
      {
        type: 'GENERIC',
        content: `Edited file://${edited}\n[diff_block_start]\n@@ -1,2 +1,3 @@\n-x\n+y\n+z\n w\n[diff_block_end]`
      }
    ])
    hook(id, 'PostToolUse', {
      toolCall: { name: 'replace_file_content', args: { TargetFile: JSON.stringify(edited) } }
    })
    await vi.waitFor(() => expect(sessions.list()[0].files).toHaveLength(2))
    const files = Object.fromEntries(sessions.list()[0].files!.map((f) => [f.src, f]))
    expect(files[made]).toMatchObject({ access: 'wrote', added: 3 })
    expect(files[edited]).toMatchObject({ access: 'wrote', added: 2, removed: 1 })
    expect(sessions.list()[0]).toMatchObject({ lastWritten: edited, liveWrites: 2 })
  })

  // AGY§13
  it("lists a file agy 1.4.7 wrote with write_file, from its Path, with the Content's lines as added", async () => {
    const id = await boundTab()
    const made = path.join(repo, 'made.txt')
    fs.writeFileSync(made, 'one\ntwo\n')
    hook(id, 'PostToolUse', {
      toolCall: { name: 'write_file', args: { Path: made, Content: 'one\ntwo\n' } }
    })
    await vi.waitFor(() => expect(sessions.list()[0].files).toHaveLength(1))
    expect(sessions.list()[0].files![0]).toMatchObject({ src: made, access: 'wrote', added: 2 })
    expect(sessions.list()[0]).toMatchObject({ lastWritten: made, liveWrites: 1 })
  })

  // AGY§13
  it('lists a file agy 1.4.7 edited with edit_file, from its Path, counting only the lines where Target and Replacement differ', async () => {
    const id = await boundTab()
    const edited = path.join(repo, 'edited.txt')
    fs.writeFileSync(edited, 'one\nTWO\n2b\nthree')
    hook(id, 'PostToolUse', {
      toolCall: {
        name: 'edit_file',
        args: { Path: edited, Target: 'one\ntwo\nthree', Replacement: 'one\nTWO\n2b\nthree' }
      }
    })
    await vi.waitFor(() => expect(sessions.list()[0].files).toHaveLength(1))
    expect(sessions.list()[0].files![0]).toMatchObject({
      src: edited,
      access: 'wrote',
      added: 2,
      removed: 1
    })
    expect(sessions.list()[0]).toMatchObject({ lastWritten: edited, liveWrites: 1 })
  })

  // AGY§13
  it('does not list a write or edit that agy reports as failed', async () => {
    const id = await boundTab()
    const missed = path.join(repo, 'missed.txt')
    const made = path.join(repo, 'made.txt')
    fs.writeFileSync(made, 'one\n')
    hook(id, 'PostToolUse', {
      toolCall: { name: 'edit_file', args: { Path: missed, Target: 'absent', Replacement: 'x' } },
      error: 'target not found'
    })
    hook(id, 'PostToolUse', {
      toolCall: { name: 'write_file', args: { Path: made, Content: 'one\n' } },
      error: ''
    })
    await vi.waitFor(() => expect(sessions.list()[0].files).toHaveLength(1))
    expect(sessions.list()[0].files![0]).toMatchObject({ src: made })
    expect(sessions.list()[0]).toMatchObject({ lastWritten: made, liveWrites: 1 })
  })

  // AGY§8
  it("a resumed conversation lists the files it wrote before, with their lines, from agy's transcript and as no live write; a write agy reports as failed and a read stay out", async () => {
    const made = path.join(repo, 'made.txt')
    const edited = path.join(repo, 'edited.md')
    fs.writeFileSync(made, 'one\ntwo\n')
    fs.writeFileSync(edited, 'y\nz\nw\n')
    appendConversation(gemini, A, writesBeforeTheResume(made, edited, path.join(repo, 'gone.txt')))
    storedMember(A)
    const { id } = await sessions.resume({ sessionId: agySessionKey(A), cwd: repo })
    title(id, { conversation_id: A })
    say(id, state('idle'))
    await vi.waitFor(() => expect(sessions.list()[0].files).toHaveLength(2))
    const files = Object.fromEntries(sessions.list()[0].files!.map((f) => [f.src, f]))
    expect(files[made]).toMatchObject({ access: 'wrote', added: 2 })
    expect(files[edited]).toMatchObject({ access: 'wrote', added: 2, removed: 1 })
    expect(sessions.list()[0]).toMatchObject({ liveWrites: 0, lastWritten: undefined })
  })

  // AGY§8 AGY§12
  it('a write the resumed tab makes while its transcript is read is counted once, by the step agy gives it, and adds to the lines the file had before; the last file written is the live one', async () => {
    const made = path.join(repo, 'made.txt')
    const edited = path.join(repo, 'edited.md')
    fs.writeFileSync(made, 'one\ntwo\n')
    fs.writeFileSync(edited, 'y\nz\nW\n')
    appendConversation(gemini, A, writesBeforeTheResume(made, edited, path.join(repo, 'gone.txt')))
    storedMember(A)
    const { id } = await sessions.resume({ sessionId: agySessionKey(A), cwd: repo })
    title(id, { conversation_id: A })
    say(id, state('idle'))
    hook(id, 'PostToolUse', {
      stepIdx: MADE_AT_STEP,
      error: '',
      toolCall: { name: 'write_file', args: { Path: made, Content: 'one\ntwo\n' } }
    })
    hook(id, 'PostToolUse', {
      stepIdx: 12,
      error: '',
      toolCall: { name: 'edit_file', args: { Path: edited, Target: 'w', Replacement: 'W' } }
    })
    await vi.waitFor(() => expect(sessions.list()[0]).toMatchObject({ liveWrites: 2 }))
    await vi.waitFor(() =>
      expect(sessions.list()[0].files?.find((f) => f.src === edited)).toMatchObject({
        added: 3,
        removed: 2
      })
    )
    expect(sessions.list()[0].files?.find((f) => f.src === made)).toMatchObject({ added: 2 })
    expect(sessions.list()[0].lastWritten).toBe(edited)
  })

  it('shows work agy keeps doing after its turn, such as a subagent, until a Stop says it is fully idle', async () => {
    const id = await boundTab()
    hook(id, 'Stop', { fullyIdle: false, terminationReason: 'NO_TOOL_CALL' })
    await vi.waitFor(() => expect(sessions.list()[0].background).toHaveLength(1))
    expect(sessions.list()[0].background![0]).toMatchObject({ kind: 'agent', state: 'working' })
    hook(id, 'Stop', { fullyIdle: true, terminationReason: 'NO_TOOL_CALL' })
    await vi.waitFor(() => expect(sessions.list()[0].background).toBeUndefined())
  })

  it("names each command agy left running in the background after its turn, in place of the plain Background work, until it ends; one that finished inside the turn or was declined, so agy's own task list lacks it, never shows, and one the list has stays through the next turn even if no model call followed it", async () => {
    fake.apiAnswers = true
    const id = await boundTab()
    hook(id, 'PreToolUse', { toolCall: command('sleep 45; echo done'), stepIdx: 2 })
    hook(id, 'PreInvocation', { invocationNum: 1 })
    hook(id, 'PreToolUse', { toolCall: command('echo fast'), stepIdx: 4 })
    hook(id, 'PostToolUse', { toolCall: command('echo fast'), stepIdx: 4, error: '' })
    hook(id, 'PreInvocation', { invocationNum: 2 })
    hook(id, 'Stop', { fullyIdle: false, terminationReason: 'NO_TOOL_CALL' })
    hook(id, 'PreInvocation', { invocationNum: 0 })
    hook(id, 'PreToolUse', { toolCall: command('rm -rf build'), stepIdx: 6 })
    fake.backgroundTasks = { tasks: [{ conversationId: A, task: { taskId: `${A}/task-2` } }] }
    title(id, { conversation_id: A, agent_state: 'idle', task_count: 1 })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        {
          id: `${A}/task-2`,
          kind: 'command',
          label: 'sleep 45; echo done',
          state: 'working',
          stoppable: true
        }
      ])
    )
    hook(id, 'PostToolUse', { toolCall: command('sleep 45; echo done'), stepIdx: 2, error: '' })
    await vi.waitFor(() => expect(sessions.list()[0].background).toBeUndefined())
    hook(id, 'PreToolUse', { toolCall: command('npm test'), stepIdx: 10 })
    fake.backgroundTasks = { tasks: [{ conversationId: A, task: { taskId: `${A}/task-10` } }] }
    title(id, { conversation_id: A, agent_state: 'idle', task_count: 1 })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toMatchObject([{ label: 'npm test' }])
    )
    hook(id, 'PreInvocation', { invocationNum: 0 })
    await hooksTaken(id)
    expect(sessions.list()[0].background).toMatchObject([{ label: 'npm test' }])
  })

  it("shows a command agy runs as a daemon as a parked server once the turn is over and agy's own task list has it, through /clear, until it exits, agy kills it or the list loses it, as after a kill from /tasks, which no hook reports; a command still asking, which agy's list lacks, is not one", async () => {
    fake.apiAnswers = true
    const id = await boundTab()
    const listed = (...steps: number[]): void => {
      fake.backgroundTasks = {
        tasks: steps.map((n) => ({ conversationId: A, task: { taskId: `${A}/task-${n}` } }))
      }
    }
    const serverIds = (): string[] => (sessions.list()[0].background ?? []).map((item) => item.id)
    const turnOver = async (conversationId: string, asks: number): Promise<void> => {
      title(id, { conversation_id: conversationId, agent_state: 'idle', task_count: 1 })
      await vi.waitFor(() => expect(sent('ListBackgroundTasks')).toHaveLength(asks))
      await hooksTaken(id)
    }
    hook(id, 'PreToolUse', { toolCall: daemon('python3 -m http.server 8077'), stepIdx: 2 })
    hook(id, 'PreToolUse', { toolCall: daemon('npm run watch'), stepIdx: 4 })
    hook(id, 'PreToolUse', {
      toolCall: { name: 'run_command', args: { CommandLine: 'sleep 25', WaitMsBeforeAsync: 500 } },
      stepIdx: 6
    })
    title(id, { conversation_id: A, agent_state: 'tool_use', tool_confirmation_pending: true })
    await hooksTaken(id)
    expect(sessions.list()[0].background).toBeUndefined()
    listed(2, 4)
    await turnOver(A, 1)
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        {
          id: `${A}/task-2`,
          kind: 'server',
          label: 'python3 -m http.server 8077',
          state: 'waiting'
        },
        {
          id: `${A}/task-4`,
          kind: 'server',
          label: 'npm run watch',
          state: 'waiting'
        }
      ])
    )
    expect(runtime.statusOf(id)).toBe('waiting')
    title(id, { conversation_id: B })
    say(id, state('idle'))
    await vi.waitFor(() => expect(sessions.list()[0].nativeSessionId).toBe(B))
    expect(serverIds()).toHaveLength(2)
    hook(id, 'PostToolUse', { conversationId: A, toolCall: daemon('x'), stepIdx: 2 })
    await hooksTaken(id)
    expect(serverIds()).toEqual([`${A}/task-4`])
    hook(id, 'PreToolUse', { conversationId: B, toolCall: daemon('npm run dev'), stepIdx: 3 })
    hook(id, 'PostToolUse', {
      conversationId: B,
      stepIdx: 5,
      error: '',
      toolCall: killTask('task-3')
    })
    listed(4)
    await turnOver(B, 3)
    expect(serverIds()).toEqual([`${A}/task-4`])
    listed()
    await turnOver(B, 4)
    await vi.waitFor(() => expect(sessions.list()[0].background).toBeUndefined())
  })

  it('keeps a tab that set a standing cron, which agy reports fully idle, from closing as idle until the cron has fired for the last time', async () => {
    const id = await boundTab()
    hook(id, 'Stop', { fullyIdle: true, terminationReason: 'NO_TOOL_CALL' })
    await hooksTaken(id)
    expect(await runtime.stillWorking(id)).toBe(false)
    hook(id, 'PreToolUse', { toolCall: STANDING_CRON, stepIdx: 2 })
    hook(id, 'PreInvocation', { invocationNum: 1 })
    hook(id, 'Stop', { fullyIdle: true, terminationReason: 'NO_TOOL_CALL' })
    await hooksTaken(id)
    expect(await runtime.stillWorking(id)).toBe(true)
    hook(id, 'PostToolUse', { toolCall: STANDING_CRON, stepIdx: 2 })
    await hooksTaken(id)
    expect(await runtime.stillWorking(id)).toBe(false)
  })

  it('keeps holding the tab for a timer after /clear moves it on, since the timer still fires in the old conversation, and lets go once it has', async () => {
    const id = await boundTab()
    hook(id, 'PreToolUse', { toolCall: TIMER, stepIdx: 2 })
    hook(id, 'Stop', { fullyIdle: false, terminationReason: 'NO_TOOL_CALL' })
    await hooksTaken(id)
    title(id, { conversation_id: B })
    say(id, state('idle'))
    await vi.waitFor(() => expect(sessions.list()[0].nativeSessionId).toBe(B))
    expect(await runtime.stillWorking(id)).toBe(true)
    hook(id, 'PostToolUse', { toolCall: TIMER, stepIdx: 2 })
    await hooksTaken(id)
    expect(await runtime.stillWorking(id)).toBe(false)
  })

  it('lets go of a standing cron agy killed, by its full or its short task id, and not after a kill that failed', async () => {
    const id = await boundTab()
    hook(id, 'Stop', { fullyIdle: true, terminationReason: 'NO_TOOL_CALL' })
    hook(id, 'PreToolUse', { toolCall: STANDING_CRON, stepIdx: 2 })
    hook(id, 'PreInvocation', { invocationNum: 1 })
    hook(id, 'PreToolUse', { toolCall: STANDING_CRON, stepIdx: 5 })
    hook(id, 'PreInvocation', { invocationNum: 2 })
    hook(id, 'PostToolUse', {
      stepIdx: 8,
      error: 'no such task',
      toolCall: killTask(`${A}/task-2`)
    })
    hook(id, 'PostToolUse', { stepIdx: 9, error: '', toolCall: killTask(`${A}/task-2`) })
    await hooksTaken(id)
    expect(await runtime.stillWorking(id)).toBe(true)
    hook(id, 'PostToolUse', { stepIdx: 10, error: '', toolCall: killTask('task-5') })
    await hooksTaken(id)
    expect(await runtime.stillWorking(id)).toBe(false)
  })

  it('tracks concurrent command, subagent, and non-daemon schedule without suppressing subagents or timers, and prunes declined schedule calls', async () => {
    const id = await boundTab()
    say(id, state('working'))
    hook(id, 'PreToolUse', { toolCall: command('sleep 30'), stepIdx: 2 })
    hook(id, 'PreInvocation', { invocationNum: 1 })
    hook(id, 'PreToolUse', {
      stepIdx: 3,
      toolCall: {
        name: 'invoke_subagent',
        args: { Subagents: [{ TypeName: 'self', Role: 'Verify tests', Prompt: 'Run unit tests' }] }
      }
    })
    hook(id, 'SessionStart', { conversationId: CHILD })
    hook(id, 'PreToolUse', { toolCall: TIMER, stepIdx: 4 })
    hook(id, 'Stop', { fullyIdle: false, terminationReason: 'NO_TOOL_CALL' })
    say(id, state('done'))
    expect(runtime.statusOf(id)).toBe('working')
    expect(runtime.turnOver(id)).toBe(true)
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: CHILD, kind: 'agent', label: 'Verify tests', state: 'working' },
        {
          id: `${A}/task-2`,
          kind: 'command',
          label: 'sleep 30',
          state: 'working',
          stoppable: true
        },
        { id: `${A}/task-4`, kind: 'monitor', label: 'Timer (30m): Look again', state: 'waiting' }
      ])
    )
    hook(id, 'PostToolUse', { toolCall: command('sleep 30'), stepIdx: 2, error: '' })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: CHILD, kind: 'agent', label: 'Verify tests', state: 'working' },
        { id: `${A}/task-4`, kind: 'monitor', label: 'Timer (30m): Look again', state: 'waiting' }
      ])
    )
    hook(id, 'PreInvocation', { invocationNum: 0 })
    hook(id, 'PreToolUse', { toolCall: STANDING_CRON, stepIdx: 6 })
    hook(id, 'PreInvocation', { invocationNum: 0 })
    await hooksTaken(id)
    expect(sessions.list()[0].background?.some((b) => b.id === `${A}/task-6`)).toBe(false)

    hook(id, 'Stop', { conversationId: CHILD, fullyIdle: true })
    hook(id, 'PostToolUse', { toolCall: TIMER, stepIdx: 4 })
    await vi.waitFor(() => expect(sessions.list()[0].background).toBeUndefined())
    expect(await runtime.stillWorking(id)).toBe(false)
  })

  it('tracks manage_subagents kill/kill_all, send_message wakeups, swarm teammates, and standing daemon cron monitors', async () => {
    const id = await boundTab()
    const CHILD2 = 'd5e6f7a8-b9c0-4d1e-8f2a-3b4c5d6e7f8a'
    hook(id, 'PreToolUse', {
      stepIdx: 1,
      toolCall: {
        name: 'invoke_subagent',
        args: {
          Subagents: [
            { TypeName: 'teamwork_explorer', Role: 'Survey 1', Prompt: 'Read' },
            { TypeName: 'teamwork_worker', Role: 'Worker 1', Prompt: 'Edit' }
          ]
        }
      }
    })
    const SCOUT = 'e6f7a8b9-c0d1-4e2f-8a3b-4c5d6e7f8a9b'
    hook(id, 'SessionStart', { conversationId: CHILD })
    hook(id, 'SessionStart', { conversationId: CHILD2 })
    hook(id, 'PreToolUse', { toolCall: STANDING_CRON, stepIdx: 2 })
    hook(id, 'PreToolUse', {
      stepIdx: 20,
      toolCall: { name: 'swarm', args: { action: 'add', name: 'scout', brief: 'Survey' } }
    })
    hook(id, 'PostToolUse', {
      stepIdx: 20,
      error: '',
      toolCall: { name: 'swarm', args: { action: 'add', name: 'scout' } }
    })
    hook(id, 'SessionStart', { conversationId: SCOUT })
    hook(id, 'PreToolUse', {
      conversationId: SCOUT,
      stepIdx: 1,
      toolCall: { name: 'swarm_wait', args: { since: 1 } }
    })
    hook(id, 'Stop', { conversationId: SCOUT, fullyIdle: true })
    hook(id, 'Stop', { fullyIdle: false })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: CHILD, kind: 'agent', label: 'teamwork_explorer: Survey 1', state: 'working' },
        { id: CHILD2, kind: 'agent', label: 'teamwork_worker: Worker 1', state: 'working' },
        {
          id: `${A}/task-2`,
          kind: 'monitor',
          label: 'Cron (0 * * * *): Check the build',
          state: 'waiting'
        },
        { id: 'teammates', kind: 'teammate', label: '1 idle', state: 'waiting' }
      ])
    )
    hook(id, 'PostToolUse', {
      stepIdx: 3,
      error: '',
      toolCall: { name: 'manage_subagents', args: { Action: 'kill', ConversationIds: [CHILD] } }
    })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background?.some((b) => b.id === CHILD)).toBe(false)
    )
    hook(id, 'PreToolUse', {
      stepIdx: 4,
      toolCall: { name: 'post_message', args: { text: '@scout resume' } }
    })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background?.find((b) => b.id === SCOUT)).toEqual({
        id: SCOUT,
        kind: 'agent',
        label: 'scout',
        state: 'working'
      })
    )
    hook(id, 'PostToolUse', {
      stepIdx: 5,
      error: '',
      toolCall: { name: 'manage_subagents', args: { Action: 'kill_all' } }
    })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        {
          id: `${A}/task-2`,
          kind: 'monitor',
          label: 'Cron (0 * * * *): Check the build',
          state: 'waiting'
        }
      ])
    )
    say(id, state('done'))
    expect(runtime.statusOf(id)).toBe('waiting')
  })

  it('drains hook log before emitting stop on OSC 7501 done so status never flickers working -> waiting -> working', async () => {
    const id = await boundTab()
    const transitions: string[] = []
    runtime.on('status', ({ next }) => transitions.push(next))
    say(id, state('working'))
    hook(id, 'PreToolUse', { toolCall: command('sleep 20'), stepIdx: 2 })
    hook(id, 'PreInvocation', { invocationNum: 1 })
    hook(id, 'Stop', { fullyIdle: false })
    say(id, state('done'))
    expect(transitions).toEqual(['working'])
    expect(runtime.statusOf(id)).toBe('working')
    expect(runtime.turnOver(id)).toBe(true)
  })

  it('reconstructs rich TaskSnapshot items from ListBackgroundTasks and handles StreamAgentStateUpdates compaction, tasks, and Esc fullyIdle recovery', async () => {
    fake.apiAnswers = true
    let pushStream!: (msg: unknown) => void
    fake.streamHandler = (res) => {
      res.writeHead(200, { 'content-type': 'application/connect+json' })
      pushStream = (msg) => res.write(streamFrame(msg))
    }
    const id = await boundTab()
    say(id, state('working'))
    await vi.waitFor(() => expect(pushStream).toBeDefined())
    pushStream({
      update: {
        conversationId: A,
        status: 'CASCADE_RUN_STATUS_RUNNING',
        activeHook: { hookName: 'context_summary' }
      }
    })
    await vi.waitFor(() => expect(events('compacting')).toHaveLength(1))
    pushStream({
      update: {
        conversationId: A,
        status: 'CASCADE_RUN_STATUS_IDLE',
        fullyIdle: true,
        backgroundTasksUpdate: {
          totalLength: 1,
          backgroundTasks: [
            {
              taskSnapshot: {
                taskId: `${A}/task-9`,
                toolName: 'run_command',
                description: 'vite dev',
                isDaemon: true,
                startTime: Date.now() - 120_000
              }
            }
          ]
        }
      }
    })
    await vi.waitFor(() => expect(events('compacted')).toHaveLength(1))
    expect(sessions.list()[0].background).toMatchObject([
      { id: `${A}/task-9`, kind: 'server', label: 'vite dev', state: 'waiting' }
    ])
    expect(sessions.list()[0].background![0].ageMs).toBeGreaterThanOrEqual(120_000)

    pushStream({
      update: {
        conversationId: A,
        status: 'CASCADE_RUN_STATUS_IDLE',
        fullyIdle: false,
        backgroundTasksUpdate: { totalLength: 0, backgroundTasks: [] }
      }
    })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        {
          id: 'agy-background',
          kind: 'agent',
          label: 'Active background task',
          state: 'working'
        }
      ])
    )

    pushStream({
      update: {
        conversationId: A,
        status: 'CASCADE_RUN_STATUS_IDLE',
        fullyIdle: true,
        backgroundTasksUpdate: { totalLength: 0, backgroundTasks: [] }
      }
    })
    await vi.waitFor(() => expect(sessions.list()[0].background).toBeUndefined())
  })

  it('falls back to local conversation_summaries parent_conversation_id to attribute child hooks whose SessionStart was missed', async () => {
    const id = await boundTab()
    writeSummaries(gemini, [
      { conversation_id: A, workspace_uris: JSON.stringify([pathToFileURL(repo).href]) },
      {
        conversation_id: CHILD,
        workspace_uris: JSON.stringify([pathToFileURL(repo).href]),
        parent_conversation_id: A
      }
    ])
    hook(id, 'PreInvocation', { conversationId: CHILD, invocationNum: 0 })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: CHILD, kind: 'agent', label: 'Subagent', state: 'working' }
      ])
    )
    hook(id, 'Stop', { conversationId: CHILD, fullyIdle: true })
    await vi.waitFor(() => expect(sessions.list()[0].background).toBeUndefined())
  })

  it('clears working teamwork children on Stop(fullyIdle: true) and StreamAgentStateUpdates(CASCADE_RUN_STATUS_IDLE) while keeping parked teammates, and exits working without 7501 idle', async () => {
    fake.apiAnswers = true
    let pushStream!: (msg: unknown) => void
    fake.streamHandler = (res) => {
      res.writeHead(200, { 'content-type': 'application/connect+json' })
      pushStream = (msg) => res.write(streamFrame(msg))
    }
    const id = await boundTab()
    const CHILD2 = 'd5e6f7a8-b9c0-4d1e-8f2a-3b4c5d6e7f8a'
    await vi.waitFor(() => expect(pushStream).toBeDefined())
    say(id, state('working'))
    hook(id, 'PreToolUse', {
      stepIdx: 1,
      toolCall: {
        name: 'invoke_subagent',
        args: { Subagents: [{ TypeName: 'teamwork_worker', Role: 'Worker 1' }] }
      }
    })
    const SCOUT = 'e6f7a8b9-c0d1-4e2f-8a3b-4c5d6e7f8a9b'
    hook(id, 'SessionStart', { conversationId: CHILD })
    hook(id, 'PreToolUse', {
      stepIdx: 10,
      toolCall: { name: 'swarm', args: { action: 'add', name: 'scout', brief: 'Watch' } }
    })
    hook(id, 'PostToolUse', {
      stepIdx: 10,
      error: '',
      toolCall: { name: 'swarm', args: { action: 'add', name: 'scout' } }
    })
    hook(id, 'SessionStart', { conversationId: SCOUT })
    hook(id, 'PreToolUse', {
      conversationId: SCOUT,
      stepIdx: 1,
      toolCall: { name: 'swarm_wait', args: { since: 1 } }
    })
    hook(id, 'Stop', { conversationId: SCOUT, fullyIdle: true })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: CHILD, kind: 'agent', label: 'teamwork_worker: Worker 1', state: 'working' },
        { id: 'teammates', kind: 'teammate', label: '1 idle', state: 'waiting' }
      ])
    )
    hook(id, 'Stop', { fullyIdle: true })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: 'teammates', kind: 'teammate', label: '1 idle', state: 'waiting' }
      ])
    )
    say(id, state('done'))
    expect(runtime.statusOf(id)).toBe('waiting')

    say(id, state('working'))
    hook(id, 'PreToolUse', {
      stepIdx: 2,
      toolCall: {
        name: 'invoke_subagent',
        args: { Subagents: [{ TypeName: 'teamwork_worker', Role: 'Worker 2' }] }
      }
    })
    hook(id, 'SessionStart', { conversationId: CHILD2 })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background?.some((b) => b.id === CHILD2)).toBe(true)
    )
    pushStream({
      update: {
        conversationId: A,
        status: 'CASCADE_RUN_STATUS_IDLE',
        fullyIdle: true,
        backgroundTasksUpdate: { totalLength: 0, backgroundTasks: [] }
      }
    })
    await vi.waitFor(() => expect(runtime.statusOf(id)).toBe('waiting'))
    expect(sessions.list()[0].background).toEqual([
      { id: 'teammates', kind: 'teammate', label: '1 idle', state: 'waiting' }
    ])
  })

  it('a turn that ended reaching the stream only after the terminal has started the next one leaves that next turn working until the stream shows it running and then idle', async () => {
    fake.apiAnswers = true
    let pushStream!: (msg: unknown) => void
    fake.streamHandler = (res) => {
      res.writeHead(200, { 'content-type': 'application/connect+json' })
      pushStream = (msg) => res.write(streamFrame(msg))
    }
    const id = await boundTab()
    await vi.waitFor(() => expect(pushStream).toBeDefined())
    const running = { update: { conversationId: A, status: 'CASCADE_RUN_STATUS_RUNNING' } }
    say(id, state('working'))
    pushStream(running)
    say(id, state('done'))
    say(id, state('working'))
    expect(runtime.statusOf(id)).toBe('working')

    pushStream(running)
    pushStream({
      update: {
        conversationId: A,
        status: 'CASCADE_RUN_STATUS_IDLE',
        fullyIdle: true,
        backgroundTasksUpdate: {
          totalLength: 1,
          backgroundTasks: [
            {
              taskSnapshot: {
                taskId: `${A}/task-9`,
                toolName: 'run_command',
                description: 'vite dev',
                isDaemon: true,
                startTime: Date.now()
              }
            }
          ]
        }
      }
    })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toMatchObject([{ id: `${A}/task-9` }])
    )
    expect(runtime.statusOf(id)).toBe('working')

    pushStream(running)
    pushStream({
      update: {
        conversationId: A,
        status: 'CASCADE_RUN_STATUS_IDLE',
        fullyIdle: true,
        backgroundTasksUpdate: { totalLength: 0, backgroundTasks: [] }
      }
    })
    await vi.waitFor(() => expect(runtime.statusOf(id)).toBe('waiting'))
  })

  it('a turn whose reply came while a command still ran in the background, which agy then carries on by itself once that command ends with no status frame of its own, shows working again until its done', async () => {
    fake.apiAnswers = true
    let pushStream!: (msg: unknown) => void
    fake.streamHandler = (res) => {
      res.writeHead(200, { 'content-type': 'application/connect+json' })
      pushStream = (msg) => res.write(streamFrame(msg))
    }
    const id = await boundTab()
    await vi.waitFor(() => expect(pushStream).toBeDefined())
    const running = { update: { conversationId: A, status: 'CASCADE_RUN_STATUS_RUNNING' } }
    say(id, state('working'))
    pushStream(running)
    pushStream({ update: { conversationId: A, status: 'CASCADE_RUN_STATUS_IDLE' } })
    await vi.waitFor(() => expect(runtime.statusOf(id)).not.toBe('working'))

    pushStream({
      update: { conversationId: A, status: 'CASCADE_RUN_STATUS_IDLE', backgroundTasksUpdate: {} }
    })
    pushStream(running)
    await vi.waitFor(() => expect(runtime.statusOf(id)).toBe('working'))

    pushStream({
      update: { conversationId: A, status: 'CASCADE_RUN_STATUS_IDLE', fullyIdle: true }
    })
    say(id, state('done'))
    await vi.waitFor(() => expect(runtime.statusOf(id)).toBe('waiting'))

    const daemon = {
      totalLength: 1,
      backgroundTasks: [
        {
          taskSnapshot: {
            taskId: `${A}/task-9`,
            toolName: 'run_command',
            description: 'vite dev',
            isDaemon: true,
            startTime: Date.now()
          }
        }
      ]
    }
    say(id, state('working'))
    pushStream({
      update: {
        conversationId: A,
        status: 'CASCADE_RUN_STATUS_RUNNING',
        backgroundTasksUpdate: daemon
      }
    })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toMatchObject([{ id: `${A}/task-9` }])
    )
    say(id, state('done'))
    say(id, state('working'))
    const seen: string[] = []
    runtime.on('status', (e) => e.tabId === id && seen.push(e.next))
    pushStream({
      update: {
        conversationId: A,
        status: 'CASCADE_RUN_STATUS_IDLE',
        fullyIdle: true,
        backgroundTasksUpdate: daemon
      }
    })
    pushStream({
      update: {
        conversationId: A,
        status: 'CASCADE_RUN_STATUS_RUNNING',
        backgroundTasksUpdate: { totalLength: 0, backgroundTasks: [] }
      }
    })
    await vi.waitFor(() => expect(sessions.list()[0].background).toBeUndefined())
    expect(seen).toEqual([])
    expect(runtime.statusOf(id)).toBe('working')
  })

  it('a next turn the stream shows running before the terminal has even ended the last one is still ended by its own stream IDLE', async () => {
    fake.apiAnswers = true
    let pushStream!: (msg: unknown) => void
    fake.streamHandler = (res) => {
      res.writeHead(200, { 'content-type': 'application/connect+json' })
      pushStream = (msg) => res.write(streamFrame(msg))
    }
    const id = await boundTab()
    await vi.waitFor(() => expect(pushStream).toBeDefined())
    say(id, state('working'))
    pushStream({ update: { conversationId: A, status: 'CASCADE_RUN_STATUS_RUNNING' } })
    pushStream({
      update: {
        conversationId: A,
        status: 'CASCADE_RUN_STATUS_IDLE',
        fullyIdle: true,
        backgroundTasksUpdate: {
          totalLength: 1,
          backgroundTasks: [
            {
              taskSnapshot: {
                taskId: `${A}/task-9`,
                toolName: 'run_command',
                description: 'vite dev',
                isDaemon: true,
                startTime: Date.now()
              }
            }
          ]
        }
      }
    })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toMatchObject([{ id: `${A}/task-9` }])
    )
    pushStream({
      update: {
        conversationId: A,
        status: 'CASCADE_RUN_STATUS_RUNNING',
        backgroundTasksUpdate: { totalLength: 0, backgroundTasks: [] }
      }
    })
    await vi.waitFor(() => expect(sessions.list()[0].background).toBeUndefined())
    say(id, state('done'))
    say(id, state('working'))
    expect(runtime.statusOf(id)).toBe('working')

    pushStream({
      update: { conversationId: A, status: 'CASCADE_RUN_STATUS_IDLE', fullyIdle: true }
    })
    await vi.waitFor(() => expect(runtime.statusOf(id)).toBe('waiting'))
  })

  // AGY§12 AGY§22
  it('a local Stop hook with terminationReason ERROR carries its error onto the stream IDLE stop before OSC 7501 error lands', async () => {
    fake.apiAnswers = true
    let pushStream!: (msg: unknown) => void
    fake.streamHandler = (res) => {
      res.writeHead(200, { 'content-type': 'application/connect+json' })
      pushStream = (msg) => res.write(streamFrame(msg))
    }
    const id = await boundTab()
    await vi.waitFor(() => expect(pushStream).toBeDefined())
    say(id, state('working'))
    pushStream({ update: { conversationId: A, status: 'CASCADE_RUN_STATUS_RUNNING' } })
    await vi.waitFor(() => expect(runtime.statusOf(id)).toBe('working'))

    hook(id, 'Stop', {
      conversationId: A,
      terminationReason: 'ERROR',
      error: 'Error 429: quota exceeded',
      fullyIdle: true
    })
    pushStream({
      update: { conversationId: A, status: 'CASCADE_RUN_STATUS_IDLE', fullyIdle: true }
    })
    await vi.waitFor(() => expect(runtime.statusOf(id)).toBe('waiting'))
    expect(runtime.failedTurn(id)).toBe('Error 429: quota exceeded')
  })

  // AGY§8 AGY§22
  it('turn-ended carries lastReply as the text after the last tool call for both normal and failed turns', async () => {
    const id = await boundTab()
    appendConversation(gemini, A, [
      { type: 'USER_INPUT', content: ownerTyped('work') },
      {
        type: 'PLANNER_RESPONSE',
        content: 'Checking files.',
        tool_calls: [{ name: 'read_file', args: { Path: '/repo/a.ts' } }]
      },
      { type: 'GENERIC', status: 'DONE', content: 'ok' },
      { type: 'PLANNER_RESPONSE', content: 'Final answer.' }
    ])
    say(id, state('working'))
    say(id, state('done'))
    await vi.waitFor(() => expect(events('turn-ended')).toHaveLength(1))
    expect(events('turn-ended')[0]).toMatchObject({
      type: 'turn-ended',
      turn: { reply: 'Checking files.\n\nFinal answer.' },
      lastReply: 'Final answer.'
    })

    appendConversation(gemini, A, [
      { type: 'USER_INPUT', content: ownerTyped('fail') },
      {
        type: 'PLANNER_RESPONSE',
        content: 'Step 1.',
        tool_calls: [{ name: 'read_file', args: { Path: '/repo/a.ts' } }]
      },
      { type: 'GENERIC', status: 'DONE', content: 'ok' },
      {
        type: 'PLANNER_RESPONSE',
        content: 'Step 2.',
        tool_calls: [{ name: 'write_file', args: { Path: '/repo/b.ts' } }]
      },
      { type: 'GENERIC', status: 'DONE', content: 'ok' }
    ])
    say(id, state('working'))
    say(id, state('error', `:msg=${b64('Error 500')}`))
    await vi.waitFor(() => expect(events('turn-ended')).toHaveLength(2))
    expect(events('turn-ended')[1]).toMatchObject({
      type: 'turn-ended',
      turn: { reply: 'Step 1.\n\nStep 2.', cutShort: 'failed', error: 'Error 500' },
      lastReply: 'Step 2.'
    })
  })

  // AGY§8 AGY§22
  describe('a next turn that begins while the transcript of the one that just ended is still being read, on this Mac', () => {
    const asked = (words: string): StepFixture => ({
      type: 'USER_INPUT',
      content: ownerTyped(words)
    })
    const answered = (words: string): StepFixture => ({ type: 'PLANNER_RESPONSE', content: words })
    const DONE = state('done')
    const FAILED = state('error', `:msg=${b64('Error 500')}`)

    async function endsWithItsReadHeld(id: string, end: string): Promise<() => void> {
      const transcript = agyTranscript(gemini, A)
      const { stat } = fs.promises
      let letGo!: () => void
      const held = new Promise<void>((resolve) => (letGo = resolve))
      const spy = vi.spyOn(fs.promises, 'stat').mockImplementation((async (
        ...args: Parameters<typeof stat>
      ) => {
        if (args[0] === transcript) await held
        return stat(...args)
      }) as typeof stat)
      const readGoesOn = (): void => {
        spy.mockRestore()
        letGo()
      }
      onTestFinished(readGoesOn)
      say(id, end)
      await vi.waitFor(() => expect(spy.mock.calls.map(([file]) => file)).toContain(transcript))
      return readGoesOn
    }

    it.each([
      { how: 'ended normally', end: DONE, asFailed: {} },
      { how: 'failed', end: FAILED, asFailed: { cutShort: 'failed', error: 'Error 500' } }
    ])(
      'the turn that $how is reported once, as one read after the next began, and the running one only when it ends, once and whole',
      async ({ end, asFailed }) => {
        const id = await boundTab()
        appendConversation(gemini, A, [asked('first'), answered('First answer.')])
        say(id, state('working'))
        const readGoesOn = await endsWithItsReadHeld(id, end)
        appendConversation(gemini, A, [asked('second'), answered('Working on it...')])
        say(id, state('working'))
        readGoesOn()
        await vi.waitFor(() => expect(events('usage')).toHaveLength(1))
        const first = {
          type: 'turn-ended',
          turn: expect.objectContaining({ reply: 'First answer.', ...asFailed }),
          endedAfterTheNextBegan: true
        }
        expect(events('turn-ended')).toEqual([first])

        appendConversation(gemini, A, [answered('All fixed.')])
        say(id, DONE)
        await vi.waitFor(() => expect(events('usage')).toHaveLength(2))
        expect(events('turn-ended')).toEqual([
          first,
          {
            type: 'turn-ended',
            turn: expect.objectContaining({ reply: 'Working on it...\n\nAll fixed.' })
          }
        ])
        expect(events('turn-ended')[1]).not.toHaveProperty('turn.cutShort')
      }
    )

    it('a turn that failed is reported at once with its own words when the next has begun but its prompt is not in the transcript yet', async () => {
      const id = await boundTab()
      appendConversation(gemini, A, [asked('first'), answered('Got this far.')])
      say(id, state('working'))
      const readGoesOn = await endsWithItsReadHeld(id, FAILED)
      say(id, state('working'))
      readGoesOn()
      await vi.waitFor(() => expect(events('usage')).toHaveLength(1))
      expect(events('turn-ended')).toEqual([
        {
          type: 'turn-ended',
          turn: expect.objectContaining({
            reply: 'Got this far.',
            cutShort: 'failed',
            error: 'Error 500'
          }),
          endedAfterTheNextBegan: true
        }
      ])
    })

    it.each([
      {
        where: 'is not in the transcript yet',
        during: [],
        after: [asked('second'), answered('All fixed.')],
        whole: 'All fixed.'
      },
      {
        where: 'is in the transcript already',
        during: [asked('second'), answered('Working on it...')],
        after: [answered('All fixed.')],
        whole: 'Working on it...\n\nAll fixed.'
      }
    ])(
      'a turn that failed after one the owner cancelled keeps its error on its own words, and the next waits for its own end, when the next has begun and its prompt $where',
      async ({ during, after, whole }) => {
        const id = await boundTab()
        appendConversation(gemini, A, [asked('cancelled'), answered('Cancelled part.')])
        say(id, state('working'))
        say(id, state('idle'))
        appendConversation(gemini, A, [asked('first'), answered('Got this far.')])
        say(id, state('working'))
        const readGoesOn = await endsWithItsReadHeld(id, FAILED)
        appendConversation(gemini, A, during)
        say(id, state('working'))
        readGoesOn()
        await vi.waitFor(() => expect(events('usage')).toHaveLength(1))
        expect(events('turn-ended')).toMatchObject([
          { turn: { reply: 'Cancelled part.' } },
          { turn: { reply: 'Got this far.', cutShort: 'failed', error: 'Error 500' } }
        ])
        expect(events('turn-ended')[0]).not.toHaveProperty('turn.cutShort')

        appendConversation(gemini, A, after)
        say(id, DONE)
        await vi.waitFor(() => expect(events('usage')).toHaveLength(2))
        expect(events('turn-ended').slice(2)).toEqual([
          { type: 'turn-ended', turn: expect.objectContaining({ reply: whole }) }
        ])
      }
    )

    it('the turn open when Koloft closed that ended while it was closed is reported once Koloft is back, as one read after the next began, and the one running now, which keeps writing, only when it ends', async () => {
      const id = await boundTab()
      appendConversation(gemini, A, [asked('first')])
      hook(id, 'PreInvocation')
      const transcript = agyTranscript(gemini, A)
      const { stat } = fs.promises
      const beforeEachRead = vi.spyOn(fs.promises, 'stat')
      onTestFinished(() => beforeEachRead.mockRestore())
      await koloftUpdatedWhileTheTabRanOn(
        id,
        (facts) => facts,
        () => {
          appendConversation(gemini, A, [answered('First answer.'), asked('second')])
          hook(id, 'Stop', { fullyIdle: true })
          hook(id, 'PreInvocation')
          beforeEachRead.mockImplementation((async (...args: Parameters<typeof stat>) => {
            if (args[0] === transcript) appendConversation(gemini, A, [answered('Still on it.')])
            return stat(...args)
          }) as typeof stat)
        }
      )
      await vi.waitFor(() => expect(events('usage')).toHaveLength(1))
      const first = {
        type: 'turn-ended',
        turn: expect.objectContaining({ reply: 'First answer.' }),
        endedAfterTheNextBegan: true
      }
      expect(events('turn-ended')).toEqual([first])
      expect(runtime.statusOf(id)).toBe('working')

      beforeEachRead.mockRestore()
      appendConversation(gemini, A, [answered('All fixed.')])
      say(id, DONE)
      await vi.waitFor(() => expect(events('usage')).toHaveLength(2))
      expect(events('turn-ended')).toEqual([
        first,
        {
          type: 'turn-ended',
          turn: expect.objectContaining({
            reply: expect.stringMatching(/^Still on it\.[^]*All fixed\.$/)
          })
        }
      ])
    })
  })

  // AGY§8 AGY§22
  describe('a model at capacity', () => {
    const A_LOOK_COMES_WITHIN_MS = 1_000
    const SEVERAL_TRIES = 3
    const TRIES_ARE_AT_MOST_APART_MS = 28_000
    const A_WAIT_WITH_NO_NEWS_IS_OVER_WITHIN_MS = 45_000
    const OVERLOADED = 'The model is overloaded. Please try again later.'
    const QUOTA_USED_UP =
      'You exceeded your current quota, please check your plan and billing details.'
    const WAITS = { type: 'model-busy', busy: true, tell: true }
    const WAITS_AGAIN = { type: 'model-busy', busy: true, tell: false }
    const IS_OVER = { type: 'model-busy', busy: false, tell: false }

    const failedTry = (error: string, error_code?: number): StepFixture => ({
      type: 'ERROR_MESSAGE',
      status: 'DONE',
      error: `API error (attempt 1): ${error}`,
      error_code
    })
    const BUSY_TRY = failedTry(
      `Error 503, Message: ${OVERLOADED}, Status: UNAVAILABLE, Details: []`,
      503
    )
    const ANSWER: StepFixture = { type: 'PLANNER_RESPONSE', status: 'DONE', content: 'Here it is.' }

    interface Tab {
      id: string
      turnStarts: () => void
      turnEnds: () => void
      writes: (...steps: StepFixture[]) => void
      looksAfter: (ms: number) => Promise<void>
    }
    const onlyWhatTheLooksRead = (): void => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    }
    const tabHere = (id: string): Tab => ({
      id,
      turnStarts: () => say(id, state('working')),
      turnEnds: () => say(id, state('done')),
      writes: (...steps) => appendConversation(gemini, A, steps),
      looksAfter: async (ms) => {
        await vi.advanceTimersByTimeAsync(ms)
      }
    })
    async function localTab(before: StepFixture[] = []): Promise<Tab> {
      onlyWhatTheLooksRead()
      if (before.length) {
        appendConversation(gemini, A, before)
        storedMember(A)
        const { id } = await sessions.resume({ sessionId: agySessionKey(A), cwd: repo })
        title(id, { conversation_id: A })
        say(id, state('idle'))
        return tabHere(id)
      }
      return tabHere(await boundTab())
    }
    async function remoteTab(before: StepFixture[] = []): Promise<Tab> {
      onlyWhatTheLooksRead()
      const mirroredGemini = path.join(home, 'mirror-gemini')
      const sessionId = agySessionKey(A, 'devbox')
      const waitForTheNextPull: (() => void)[] = []
      sessions['deps'].remote.nextPull = () =>
        new Promise((pulled) => waitForTheNextPull.push(pulled))
      const pullEnds = async (): Promise<void> => {
        const waited = waitForTheNextPull.splice(0)
        sessions.mirrorPulled('devbox')
        waited.forEach((pulled) => pulled())
        await vi.advanceTimersByTimeAsync(0)
      }
      if (before.length)
        sessions.store.upsertMember({
          id: A,
          key: sessionId,
          workspacePath: REMOTE_WS,
          cwd: REMOTE_WS,
          title: 'Remote',
          createdAt: 1,
          updatedAt: 1
        })
      const { id } = before.length
        ? await sessions.resume({ sessionId, cwd: REMOTE_WS })
        : await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
      const logSays = (line: unknown): void =>
        fs.appendFileSync(path.join(mirror, `${id}.agy.jsonl`), JSON.stringify(line) + '\n')
      logSays({ conversation_id: A, agent_state: 'working' })
      await pullEnds()
      if (before.length) appendConversation(mirroredGemini, A, before)
      return {
        id,
        turnStarts: () => logSays({ event: 'PreInvocation', input: { conversationId: A } }),
        turnEnds: () => logSays({ event: 'Stop', input: { conversationId: A, fullyIdle: true } }),
        writes: (...steps) => appendConversation(mirroredGemini, A, steps),
        looksAfter: async (ms) => {
          await vi.advanceTimersByTimeAsync(ms)
          await pullEnds()
        }
      }
    }
    const told = (): SessionEvent[] => events('model-busy')
    async function localTabWithAStream(): Promise<Tab & { streams: (update: object) => void }> {
      fake.apiAnswers = true
      let pushStream: ((msg: unknown) => void) | undefined
      fake.streamHandler = (res) => {
        res.writeHead(200, { 'content-type': 'application/connect+json' })
        pushStream = (msg) => res.write(streamFrame(msg))
      }
      const tab = await localTab()
      await vi.waitFor(() => expect(pushStream).toBeDefined())
      return {
        ...tab,
        streams: (update) => pushStream!({ update: { conversationId: A, ...update } })
      }
    }
    const daemonsOnTheStream = {
      backgroundTasks: [
        {
          taskSnapshot: {
            taskId: `${A}/task-9`,
            toolName: 'run_command',
            description: 'vite dev',
            isDaemon: true
          }
        }
      ]
    }
    const streamedStep = (type: string, status: string): object => ({
      status: 'CASCADE_RUN_STATUS_RUNNING',
      executorLoopStatus: 'CASCADE_RUN_STATUS_RUNNING',
      mainTrajectoryUpdate: {
        stepsUpdate: {
          indices: [2],
          steps: [{ type: `CORTEX_STEP_TYPE_${type}`, status: `CORTEX_STEP_STATUS_${status}` }]
        }
      }
    })

    afterEach(() => vi.useRealTimers())

    it.each([
      ['1.6.4 with an API key', BUSY_TRY],
      [
        '1.6.4 with a Google sign-in',
        failedTry(
          `transport error (Unavailable, HTTP 503): ${OVERLOADED}: UNAVAILABLE (code 503): ${OVERLOADED}`,
          503
        )
      ],
      ['1.5.10 with a Google sign-in', failedTry(`UNAVAILABLE (code 503): ${OVERLOADED}`)],
      [
        '1.5.10 with an API key',
        failedTry(`Error 503, Message: ${OVERLOADED}, Status: UNAVAILABLE, Details: []`)
      ]
    ])('is told as agy %s words it', async (_agy, busyTry) => {
      const { turnStarts, writes, looksAfter } = await localTab()
      turnStarts()
      writes(busyTry)
      await looksAfter(A_LOOK_COMES_WITHIN_MS)
      expect(told()).toEqual([WAITS])
      expect(sessions.list()[0].modelBusy).toBe(true)
    })

    it.each([
      [
        'a used-up quota with an API key',
        failedTry(
          `Error 429, Message: ${QUOTA_USED_UP}, Status: RESOURCE_EXHAUSTED, Details: []`,
          429
        )
      ],
      [
        'a used-up quota with a Google sign-in',
        failedTry(
          `transport error (ResourceExhausted, HTTP 429): ${QUOTA_USED_UP}: RESOURCE_EXHAUSTED (code 429): ${QUOTA_USED_UP}`,
          429
        )
      ],
      [
        'a dropped connection',
        failedTry(
          'doRequest: error sending request: Post "http://127.0.0.1:35549/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse": EOF',
          2
        )
      ]
    ])('is not what %s says; a busy try after it is', async (_what, otherTry) => {
      const { turnStarts, writes, looksAfter } = await localTab()
      turnStarts()
      writes(otherTry)
      await looksAfter(A_LOOK_COMES_WITHIN_MS)
      expect(told()).toEqual([])
      writes(BUSY_TRY)
      await looksAfter(A_LOOK_COMES_WITHIN_MS)
      expect(told()).toEqual([WAITS])
    })

    it.each([
      ['local', localTab],
      ['remote', remoteTab]
    ])(
      'in a %s tab is told once however many tries fail, is over once the model answers, and shows again untold when the same turn meets it again',
      async (_where, start) => {
        const { turnStarts, writes, looksAfter } = await start()
        turnStarts()
        for (let tries = 0; tries < SEVERAL_TRIES; tries++) {
          writes(BUSY_TRY)
          await looksAfter(TRIES_ARE_AT_MOST_APART_MS)
        }
        expect(told()).toEqual([WAITS])
        writes(ANSWER)
        await looksAfter(A_LOOK_COMES_WITHIN_MS)
        expect(told()).toEqual([WAITS, IS_OVER])
        writes(BUSY_TRY)
        await looksAfter(A_LOOK_COMES_WITHIN_MS)
        expect(told()).toEqual([WAITS, IS_OVER, WAITS_AGAIN])
      }
    )

    it('is over some time after the last failed try, as agy writes nothing while a long answer comes, and shows again untold when the same turn meets it again', async () => {
      const { turnStarts, writes, looksAfter } = await localTab()
      turnStarts()
      writes(BUSY_TRY)
      await looksAfter(A_LOOK_COMES_WITHIN_MS)
      await looksAfter(A_WAIT_WITH_NO_NEWS_IS_OVER_WITHIN_MS)
      expect(told()).toEqual([WAITS, IS_OVER])
      writes(BUSY_TRY)
      await looksAfter(A_LOOK_COMES_WITHIN_MS)
      expect(told()).toEqual([WAITS, IS_OVER, WAITS_AGAIN])
    })

    // AGY§16
    it('is over on this Mac as soon as the stream shows the model answering, before the transcript has the answer; a failed try on the stream does not end it', async () => {
      const { id, turnStarts, writes, looksAfter, streams } = await localTabWithAStream()
      turnStarts()
      writes(BUSY_TRY)
      await looksAfter(A_LOOK_COMES_WITHIN_MS)
      streams({
        ...streamedStep('ERROR_MESSAGE', 'DONE'),
        backgroundTasksUpdate: { totalLength: 1, ...daemonsOnTheStream }
      })
      await vi.waitFor(() => expect(sessions.list()[0].background).toHaveLength(1))
      expect(told()).toEqual([WAITS])
      streams(streamedStep('PLANNER_RESPONSE', 'GENERATING'))
      await vi.waitFor(() => expect(told()).toEqual([WAITS, IS_OVER]))
      expect(runtime.statusOf(id)).toBe('working')
    })

    // AGY§16
    it.each([
      ['a while later', A_LOOK_COMES_WITHIN_MS],
      ['at once', 0]
    ])(
      'is told again in the turn that starts %s after one that ended with a command still running, which only the stream tells',
      async (_when, betweenTurnsMs) => {
        const { id, turnStarts, writes, looksAfter, streams } = await localTabWithAStream()
        turnStarts()
        streams({ status: 'CASCADE_RUN_STATUS_RUNNING' })
        writes(BUSY_TRY)
        await looksAfter(A_LOOK_COMES_WITHIN_MS)
        writes(ANSWER)
        await looksAfter(A_LOOK_COMES_WITHIN_MS)
        expect(told()).toEqual([WAITS, IS_OVER])
        streams({ status: 'CASCADE_RUN_STATUS_IDLE' })
        await vi.waitFor(() => expect(runtime.statusOf(id)).toBe('waiting'))
        await looksAfter(betweenTurnsMs)
        turnStarts()
        writes(BUSY_TRY)
        await looksAfter(A_LOOK_COMES_WITHIN_MS)
        expect(told()).toEqual([WAITS, IS_OVER, WAITS])
      }
    )

    it.each([
      ['answers', state('done')],
      ['fails', state('error', `:msg=${b64('Error 503')}`)],
      ['is stopped', state('idle')]
    ])(
      'is over when the turn %s; the next turn starts without it and tells its own',
      async (_how, turnEnds) => {
        const { id, turnStarts, writes, looksAfter } = await localTab()
        turnStarts()
        writes(BUSY_TRY)
        await looksAfter(A_LOOK_COMES_WITHIN_MS)
        say(id, turnEnds)
        expect(told()).toEqual([WAITS, IS_OVER])
        turnStarts()
        await looksAfter(A_LOOK_COMES_WITHIN_MS)
        expect(told()).toEqual([WAITS, IS_OVER])
        writes(BUSY_TRY)
        await looksAfter(A_LOOK_COMES_WITHIN_MS)
        expect(told()).toEqual([WAITS, IS_OVER, WAITS])
      }
    )

    // AGY§16
    it("goes on, untold, through a subagent's ask while more tries fail, and after the owner answers it", async () => {
      const { id, turnStarts, writes, looksAfter } = await localTab()
      turnStarts()
      writes(BUSY_TRY)
      await looksAfter(A_LOOK_COMES_WITHIN_MS)
      say(id, state('blocked', `:kind=permission:msg=${b64('Approve subagent action')}`))
      expect(runtime.turn(id)).toBe('approval')
      for (let tries = 0; tries < SEVERAL_TRIES; tries++) {
        writes(BUSY_TRY)
        await looksAfter(TRIES_ARE_AT_MOST_APART_MS)
      }
      say(id, state('working'))
      await looksAfter(A_LOOK_COMES_WITHIN_MS)
      expect(told()).toEqual([WAITS])
      expect(sessions.list()[0].modelBusy).toBe(true)
    })

    it('is over once the model comes back with a tool call that asks the owner first, so the row does not say it while the approved tool runs', async () => {
      const { id, turnStarts, writes, looksAfter } = await localTab()
      turnStarts()
      writes(BUSY_TRY)
      await looksAfter(A_LOOK_COMES_WITHIN_MS)
      writes({ type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: {} }] })
      say(id, state('blocked', `:kind=permission:msg=${b64('Approve RunCommand: npm test')}`))
      await looksAfter(A_LOOK_COMES_WITHIN_MS)
      say(id, state('working'))
      await looksAfter(A_LOOK_COMES_WITHIN_MS)
      expect(told()).toEqual([WAITS, IS_OVER])
    })

    it.each([
      ['local', localTab],
      ['remote', remoteTab]
    ])(
      'in a %s tab whose answer broke off halfway and came whole at the next try, the turn ends with only the whole answer',
      async (_where, start) => {
        const { turnStarts, turnEnds, writes, looksAfter } = await start()
        turnStarts()
        writes(
          { type: 'USER_INPUT', content: ownerTyped('work') },
          {
            type: 'PLANNER_RESPONSE',
            status: 'ERROR',
            error: 'unexpected EOF',
            error_code: 2,
            content: 'Here it '
          },
          failedTry('unexpected EOF', 2)
        )
        await looksAfter(A_LOOK_COMES_WITHIN_MS)
        writes(ANSWER)
        turnEnds()
        await looksAfter(A_LOOK_COMES_WITHIN_MS)
        await looksAfter(A_LOOK_COMES_WITHIN_MS)
        await vi.waitFor(() => expect(events('turn-ended')).toHaveLength(1))
        expect(events('turn-ended')).toMatchObject([{ turn: { reply: 'Here it is.' } }])
      }
    )

    it.each([
      ['local', localTab],
      ['remote', remoteTab]
    ])(
      'in a resumed %s conversation is not told from the busy tries of its history, only from a new one',
      async (_where, start) => {
        const { turnStarts, writes, looksAfter } = await start([
          { type: 'USER_INPUT', content: ownerTyped('work') },
          BUSY_TRY
        ])
        turnStarts()
        await looksAfter(A_LOOK_COMES_WITHIN_MS)
        expect(told()).toEqual([])
        writes(BUSY_TRY)
        await looksAfter(A_LOOK_COMES_WITHIN_MS)
        expect(told()).toEqual([WAITS])
      }
    )
  })
})
