import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { describe, expect, it, vi } from 'vitest'
import { PtyManager } from '../../src/main/ptyManager'
import {
  linesIn,
  numberedLines,
  terminalsOfThisProcess,
  whereNumberedLinesGoWrong
} from './helpers/realTerminals'

const TERMINALS_OF_EACH_KIND = 20
const A_CLOSED_TERMINAL_LETS_GO_OF_ITS_PTY_WITHIN_MS = 5000
const A_PASTE_FAR_BIGGER_THAN_WHAT_A_TERMINAL_HOLDS = 'x'.repeat(64 * 1024)
const NODE_PTYS_RETRIES_WOULD_HAVE_FAILED_WITHIN_MS = 1000
const A_FULL_TERMINAL_IS_WRITTEN_TO_AGAIN_WITHIN_MS = 5000
const A_TAB_THAT_DOES_NOT_WAIT_FOR_THE_SLOW_WRITE_IS_GONE_WITHIN_MS = 2000
const A_PROGRAM_TOLD_TO_END_IS_GONE_WITHIN_MS = 15_000
const LINES_OF_A_FEW_HUNDRED_KB = 20_000
const TRIES_SO_THAT_ONE_MEETS_NO_BUSY_MOMENT = 3
const A_WAIT_THE_USER_WOULD_NOTICE_MS = 500
const PROGRAM_IN_RAW_MODE = 'raw-mode'
const TYPED_INTO_THE_OTHER_TERMINAL = 'its-own-text'

function ptysThisProcessHolds(): number {
  let listed: string
  try {
    listed = execFileSync('/usr/sbin/lsof', ['-n', '-P', '-p', String(process.pid)], {
      encoding: 'utf8'
    })
  } catch (error) {
    listed = String((error as { stdout?: string }).stdout ?? '')
  }
  return listed.split('\n').filter((line) => line.includes('/dev/ptmx')).length
}

function ended(ptys: PtyManager, id: string): Promise<void> {
  return new Promise((resolve) => {
    const onExit = (e: { id: string }): void => {
      if (e.id !== id) return
      ptys.off('exit', onExit)
      resolve()
    }
    ptys.on('exit', onExit)
  })
}

function says(ptys: PtyManager, id: string, words: string): Promise<string> {
  return new Promise((resolve) => {
    let said = ''
    const onData = (e: { id: string; data: string }): void => {
      if (e.id !== id) return
      said += e.data
      if (!said.includes(words)) return
      ptys.off('data', onData)
      resolve(said)
    }
    ptys.on('data', onData)
  })
}

function programIsGone(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return false
  } catch {
    return true
  }
}

interface RawModeTab {
  id: string
  pid: number
  gone: Promise<void>
}

interface TabThatEndsByItself extends RawModeTab {
  endByItself(): Promise<void>
}

interface TabsWithASlowWrite {
  ptys: PtyManager
  openInRawMode(then: string): Promise<RawModeTab>
  openThatEndsByItself(lastWords?: string): Promise<TabThatEndsByItself>
  pasteUntilAWriteIsHeldBack(tab: RawModeTab): Promise<void>
  runTheSlowWrite(): void
  noteWritesFromNowOn(): void
  notedWritesToAFullTerminal(): number[]
  codesOfLoggedWriteErrors(): (string | undefined)[]
}

async function withASlowWrite(run: (tabs: TabsWithASlowWrite) => Promise<void>): Promise<void> {
  const realWrite = fs.write as unknown as (...args: unknown[]) => void
  let noting = false
  const fdsTheProgramLeftFull = new Set<number>()
  const notedWrites: number[] = []
  const slowWritesOnTheirWay: (() => void)[] = []
  let slowWriteHasRun = false
  const runTheSlowWrite = (): void => {
    slowWriteHasRun = true
    for (const write of slowWritesOnTheirWay.splice(0)) write()
  }
  vi.spyOn(fs, 'write').mockImplementation(((fd: number, ...rest: unknown[]) => {
    if (noting) notedWrites.push(fd)
    const done = rest.pop() as (error: NodeJS.ErrnoException | null, ...more: unknown[]) => void
    const write = (): void =>
      realWrite(fd, ...rest, (error: NodeJS.ErrnoException | null, ...more: unknown[]) => {
        if (error?.code === 'EAGAIN') fdsTheProgramLeftFull.add(fd)
        done(error, ...more)
      })
    if (fdsTheProgramLeftFull.has(fd) && !slowWriteHasRun) slowWritesOnTheirWay.push(write)
    else write()
  }) as unknown as typeof fs.write)
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-raw-mode-'))
  const ptys = new PtyManager(terminalsOfThisProcess())
  const opened: Pick<RawModeTab, 'id' | 'gone'>[] = []
  const openInRawMode = async (then: string): Promise<RawModeTab> => {
    const { id } = ptys.create({
      executable: '/bin/sh',
      argv: ['-c', `stty raw -echo; printf ${PROGRAM_IN_RAW_MODE}; ${then}`],
      koloftShim: false,
      kind: 'shell',
      cwd: dir
    })
    const gone = ended(ptys, id)
    opened.push({ id, gone })
    await says(ptys, id, PROGRAM_IN_RAW_MODE)
    return { id, pid: ptys.pidOf(id)!, gone }
  }
  try {
    await run({
      ptys,
      openInRawMode,
      openThatEndsByItself: async (lastWords = ':') => {
        const mayEnd = path.join(dir, `may-end-${opened.length}`)
        const tab = await openInRawMode(
          `until [ -e '${mayEnd}' ]; do sleep 0.05; done; ${lastWords}; exit 0`
        )
        const endByItself = async (): Promise<void> => {
          fs.writeFileSync(mayEnd, '')
          await vi.waitUntil(() => programIsGone(tab.pid), {
            timeout: A_PROGRAM_TOLD_TO_END_IS_GONE_WITHIN_MS,
            interval: 5
          })
        }
        return { ...tab, endByItself }
      },
      pasteUntilAWriteIsHeldBack: async ({ id }) => {
        await ptys.paste(id, A_PASTE_FAR_BIGGER_THAN_WHAT_A_TERMINAL_HOLDS)
        await vi.waitUntil(() => slowWritesOnTheirWay.length > 0, {
          timeout: A_FULL_TERMINAL_IS_WRITTEN_TO_AGAIN_WITHIN_MS
        })
      },
      runTheSlowWrite,
      noteWritesFromNowOn: () => (noting = true),
      notedWritesToAFullTerminal: () => notedWrites.filter((fd) => fdsTheProgramLeftFull.has(fd)),
      codesOfLoggedWriteErrors: () =>
        logged.mock.calls
          .filter(([message]) => String(message).includes('Unhandled pty write error'))
          .map(([, error]) => (error as NodeJS.ErrnoException).code)
    })
  } finally {
    runTheSlowWrite()
    for (const { id } of opened) ptys.kill(id)
    await Promise.all(opened.map(({ gone }) => gone))
    vi.restoreAllMocks()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

async function theNextTerminalGetsOnlyItsOwnText(
  { ptys, openInRawMode, runTheSlowWrite, notedWritesToAFullTerminal }: TabsWithASlowWrite,
  endingTab: RawModeTab
): Promise<void> {
  await Promise.race([
    endingTab.gone,
    new Promise((resolve) =>
      setTimeout(resolve, A_TAB_THAT_DOES_NOT_WAIT_FOR_THE_SLOW_WRITE_IS_GONE_WITHIN_MS)
    )
  ])
  const other = await openInRawMode('exec cat')
  const otherSays = says(ptys, other.id, TYPED_INTO_THE_OTHER_TERMINAL)
  runTheSlowWrite()
  await endingTab.gone
  ptys.write(other.id, TYPED_INTO_THE_OTHER_TERMINAL)
  const saidByTheOtherTerminal = await otherSays
  await new Promise((resolve) => setTimeout(resolve, NODE_PTYS_RETRIES_WOULD_HAVE_FAILED_WITHIN_MS))

  expect({ saidByTheOtherTerminal, writesToItsFdNumber: notedWritesToAFullTerminal() }).toEqual({
    saidByTheOtherTerminal: TYPED_INTO_THE_OTHER_TERMINAL,
    writesToItsFdNumber: []
  })
}

describe('PtyManager with real terminals', () => {
  it.skipIf(process.platform !== 'darwin')(
    'terminals that exit on their own or that Koloft closes leave no pty held by Koloft, so a long-running Koloft never runs out of ptys',
    async () => {
      const ptys = new PtyManager(terminalsOfThisProcess())
      const before = ptysThisProcessHolds()
      const open = (program: string, ...argv: string[]): string =>
        ptys.create({
          executable: program,
          argv,
          koloftShim: false,
          kind: 'shell',
          cwd: os.tmpdir()
        }).id

      for (let i = 0; i < TERMINALS_OF_EACH_KIND; i++) {
        const id = open('/bin/echo', 'done')
        await ended(ptys, id)
      }
      for (let i = 0; i < TERMINALS_OF_EACH_KIND; i++) {
        const id = open('/bin/sleep', '30')
        const gone = ended(ptys, id)
        ptys.kill(id)
        await gone
      }
      ptys.reapDead()

      await expect
        .poll(ptysThisProcessHolds, { timeout: A_CLOSED_TERMINAL_LETS_GO_OF_ITS_PTY_WITHIN_MS })
        .toBe(before)
    }
  )

  it.skipIf(process.platform !== 'darwin')(
    'closing a tab whose program never read a big paste drops what was still to be written, also when one slow write is already on its way: that write reaches no closed terminal and none opened afterwards, nothing more goes to its fd number, no pty write error is logged, and its exit is still reported',
    () =>
      withASlowWrite(async (tabs) => {
        const tab = await tabs.openInRawMode('exec sleep 1000')
        await tabs.pasteUntilAWriteIsHeldBack(tab)
        tabs.noteWritesFromNowOn()
        tabs.ptys.kill(tab.id)
        await theNextTerminalGetsOnlyItsOwnText(tabs, tab)
        expect(tabs.codesOfLoggedWriteErrors()).toEqual([])
      })
  )

  it.skipIf(process.platform !== 'darwin')(
    'a program that ends by itself without having read a big paste takes what was still to be written with it, also when one slow write is already on its way: that write reaches no terminal opened afterwards, nothing more goes to its fd number, at most that one write is logged, as refused by its own ended terminal, and its exit is still reported',
    () =>
      withASlowWrite(async (tabs) => {
        const tab = await tabs.openThatEndsByItself()
        await tabs.pasteUntilAWriteIsHeldBack(tab)
        tabs.noteWritesFromNowOn()
        await tab.endByItself()
        await theNextTerminalGetsOnlyItsOwnText(tabs, tab)
        expect([[], ['EIO']]).toContainEqual(tabs.codesOfLoggedWriteErrors())
      })
  )

  it.skipIf(process.platform !== 'darwin')(
    'a program that prints a few hundred KB and ends by itself while a big paste still waits to be written has every line of it shown before its tab ends',
    () =>
      withASlowWrite(async (tabs) => {
        const tab = await tabs.openThatEndsByItself(numberedLines(LINES_OF_A_FEW_HUNDRED_KB))
        let lastWords = ''
        tabs.ptys.on('data', ({ id, data }: { id: string; data: string }) => {
          if (id === tab.id) lastWords += data
        })
        let linesShownWhenItEnded: number | undefined
        const gone = tab.gone.then(() => (linesShownWhenItEnded = linesIn(lastWords)))
        await tabs.pasteUntilAWriteIsHeldBack(tab)
        tabs.runTheSlowWrite()
        await tab.endByItself()
        await gone
        expect(whereNumberedLinesGoWrong(lastWords)).toBeUndefined()
        expect(linesShownWhenItEnded).toBe(LINES_OF_A_FEW_HUNDRED_KB)
      })
  )

  it.skipIf(process.platform !== 'darwin').each([
    { waiting: 'nothing', paste: false },
    { waiting: 'a big paste', paste: true }
  ])(
    'a tab whose program ends by itself while $waiting waits to be written ends right along with it',
    async ({ paste }) => {
      const waits: number[] = []
      for (let i = 0; i < TRIES_SO_THAT_ONE_MEETS_NO_BUSY_MOMENT; i++) {
        await withASlowWrite(async (tabs) => {
          const tab = await tabs.openThatEndsByItself()
          if (paste) await tabs.pasteUntilAWriteIsHeldBack(tab)
          tabs.runTheSlowWrite()
          await tab.endByItself()
          const programGoneAt = performance.now()
          await tab.gone
          waits.push(performance.now() - programGoneAt)
        })
      }
      expect(Math.min(...waits)).toBeLessThan(A_WAIT_THE_USER_WOULD_NOTICE_MS)
    }
  )
})
