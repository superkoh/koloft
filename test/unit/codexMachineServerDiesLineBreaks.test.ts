import fs from 'fs'
import path from 'path'
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { describe, expect, it, vi } from 'vitest'
import { read, useCodexMachines, type Machine } from './helpers/codexOnAMachine'
import {
  A_REPLACED_SERVER_ANSWERS_WITHIN,
  aTabWithATurnBehindIt,
  lineTo,
  NEVER_REPLACED,
  passTime,
  startAgainThere,
  startThere,
  type TabThere
} from './helpers/codexTabOnAMachine'
import type { ServerStartedAgain } from '../../src/agents/codex/main/codexMachine'

useCodexMachines()

// CODEX§34 ADR-0039
describe('when the app-server on the machine dies under an open tab, the relay', () => {
  // PLATFORM§33
  it('tries again when the machine could not be reached for the start of the new server, and the prompt typed before that is still answered once', async () => {
    let startsTried = 0
    const { tab } = await aTabWithATurnBehindIt((m) => ({
      startServerAgain: async () => (++startsTried === 1 ? 'machine-unreached' : startAgainThere(m))
    }))
    await tab.killTheServer()
    tab.type('after')
    await vi.waitFor(() => expect(tab.answersTo('after')).toBe(1), A_REPLACED_SERVER_ANSWERS_WITHIN)
    expect(tab.timesTheMachineGot('turn/start', 'after')).toBe(1)
    expect(tab.replaced).toEqual(['none'])
    expect(tab.errors).toEqual([])
  }, 30_000)

  // PLATFORM§33
  it('says a turn was cut off, too, when the ssh line broke under the start of the new server after that server was up, so Koloft never heard that it started', async () => {
    let startsTried = 0
    const { tab } = await aTabWithATurnBehindIt((m) => ({
      startServerAgain: async () => {
        const started = await startAgainThere(m)
        return ++startsTried === 1 ? 'machine-unreached' : started
      }
    }))
    tab.type('hold this turn')
    await vi.waitFor(() => expect(tab.turnsStarted()).toBe(2))
    await tab.killTheServer()
    passTime()
    await vi.waitFor(
      () => expect(tab.timesTheMachineGot('thread/resume')).toBe(1),
      A_REPLACED_SERVER_ANSWERS_WITHIN
    )
    await vi.waitFor(() => expect(tab.replaced).toEqual(['cut off']))
    expect(tab.servers()).toHaveLength(2)
    expect(tab.errors).toEqual([])
  }, 30_000)

  const aShortTurnRunsAndEndsUnseen = async (
    { m, tab }: { m: Machine; tab: TabThere },
    asItRuns: () => void
  ): Promise<void> => {
    fs.writeFileSync(path.join(m.home, 'fake-codex-busy-ms'), '500')
    tab.type('/busy')
    await vi.waitFor(() => expect(tab.turnsStarted()).toBe(2))
    asItRuns()
    const thread = path.join(m.koloft, 'sessions', `${tab.threadId}.json`)
    await vi.waitFor(() => expect(JSON.parse(read(thread)).turns).toHaveLength(2), {
      timeout: 10_000
    })
    expect(tab.answersTo('/busy')).toBe(0)
  }

  // PLATFORM§33
  it('says a turn may have ended when the ssh line broke while it ran, as when the Mac sleeps, and the server was gone once the machine was reached again; the screen that joins again finds the thread idle and gets its next prompt answered', async () => {
    let macSleeps = false
    let line: ChildProcessWithoutNullStreams | undefined
    const opened = await aTabWithATurnBehindIt((m) => ({
      connect: () =>
        (line = macSleeps ? spawn('/bin/sh', ['-c', 'exit 255'], { stdio: 'pipe' }) : lineTo(m))
    }))
    const { tab } = opened
    await aShortTurnRunsAndEndsUnseen(opened, () => {
      macSleeps = true
      line!.kill('SIGKILL')
    })
    await tab.killTheServer()
    macSleeps = false
    await vi.waitFor(
      () => expect(tab.replaced).toEqual(['may have ended']),
      A_REPLACED_SERVER_ANSWERS_WITHIN
    )
    tab.upstream.newScreen()
    await tab.joinAScreen()
    expect(await tab.resumeOnTheScreen()).toMatchObject({
      result: { thread: { status: { type: 'idle' } } }
    })
    tab.type('after')
    await vi.waitFor(() => expect(tab.answersTo('after')).toBe(1), A_REPLACED_SERVER_ANSWERS_WITHIN)
    expect(tab.timesTheMachineGot('turn/start', '/busy')).toBe(1)
    expect(tab.errors).toEqual([])
  }, 30_000)

  it('says no turn ran when the last one ended while the screen was away, as the thread the screen then opened was idle, so the prompt typed after the server died is answered once on the same screen', async () => {
    const opened = await aTabWithATurnBehindIt()
    const { tab } = opened
    await aShortTurnRunsAndEndsUnseen(opened, () => tab.upstream.newScreen())
    await tab.joinAScreen()
    expect(await tab.resumeOnTheScreen()).toMatchObject({
      result: { thread: { status: { type: 'idle' } } }
    })
    await tab.killTheServer()
    tab.type('after')
    await vi.waitFor(() => expect(tab.answersTo('after')).toBe(1), A_REPLACED_SERVER_ANSWERS_WITHIN)
    expect(tab.replaced).toEqual(['none'])
    expect(tab.timesTheMachineGot('turn/start', 'after')).toBe(1)
    expect(tab.errors).toEqual([])
  }, 30_000)

  // ADR-0039
  it('connects again and has the held prompt answered, with no new server and none reported, when the server it took for dead turns out to run: its script, told to start it again, says so, where a plain start of it is a success', async () => {
    let line: ChildProcessWithoutNullStreams | undefined
    let theNextLineEndsByItself = false
    const answers: ServerStartedAgain[] = []
    const { m, tab } = await aTabWithATurnBehindIt((m) => ({
      connect: () => {
        line = theNextLineEndsByItself
          ? spawn('/bin/sh', ['-c', 'exit 1'], { stdio: 'pipe' })
          : lineTo(m)
        theNextLineEndsByItself = false
        return line
      },
      startServerAgain: async () => {
        const answer = await startAgainThere(m)
        answers.push(answer)
        return answer
      }
    }))
    theNextLineEndsByItself = true
    line!.kill('SIGKILL')
    tab.type('after')
    await vi.waitFor(() => expect(tab.answersTo('after')).toBe(1), A_REPLACED_SERVER_ANSWERS_WITHIN)
    expect(answers).toEqual(['still-runs'])
    expect((await startThere(m)).code).toBe(0)
    expect(tab.servers()).toHaveLength(1)
    expect(tab.replaced).toEqual(NEVER_REPLACED)
    expect(tab.errors).toEqual([])
  }, 30_000)

  // PLATFORM§33
  it('starts none when only the ssh line broke, however often a new line ends with ssh’s 255 or with no exit code: the server that never died answers the next prompt', async () => {
    const brokenLines = ['exit 255', 'kill -9 $$']
    let line: ChildProcessWithoutNullStreams | undefined
    const { tab } = await aTabWithATurnBehindIt((m) => ({
      connect: () => {
        const broken = line && brokenLines.shift()
        line = broken ? spawn('/bin/sh', ['-c', broken], { stdio: 'pipe' }) : lineTo(m)
        return line
      }
    }))
    line!.kill('SIGKILL')
    tab.type('after')
    await vi.waitFor(() => expect(tab.answersTo('after')).toBe(1), A_REPLACED_SERVER_ANSWERS_WITHIN)
    expect(brokenLines).toEqual([])
    expect(tab.servers()).toHaveLength(1)
    expect(tab.replaced).toEqual(NEVER_REPLACED)
    expect(tab.errors).toEqual([])
  }, 30_000)
})
