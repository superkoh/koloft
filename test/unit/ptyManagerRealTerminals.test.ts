import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import { describe, expect, it, vi } from 'vitest'
import { PtyManager } from '../../src/main/ptyManager'
import { terminalsOfThisProcess } from './helpers/realTerminals'

const TERMINALS_OF_EACH_KIND = 20
const A_CLOSED_TERMINAL_LETS_GO_OF_ITS_PTY_WITHIN_MS = 5000
const A_PASTE_FAR_BIGGER_THAN_WHAT_A_TERMINAL_HOLDS = 'x'.repeat(64 * 1024)
const NODE_PTYS_RETRIES_WOULD_HAVE_FAILED_WITHIN_MS = 1000
const A_FULL_TERMINAL_IS_WRITTEN_TO_AGAIN_WITHIN_MS = 5000
const A_TAB_THAT_DOES_NOT_WAIT_FOR_THE_SLOW_WRITE_IS_GONE_WITHIN_MS = 2000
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
    async () => {
      const realWrite = fs.write as unknown as (...args: unknown[]) => void
      let tabClosed = false
      const fdsTheProgramLeftFull = new Set<number>()
      const writesAfterTheTabClosed: number[] = []
      const slowWritesOnTheirWay: (() => void)[] = []
      let slowWriteHasRun = false
      const runTheSlowWrite = (): void => {
        slowWriteHasRun = true
        for (const run of slowWritesOnTheirWay.splice(0)) run()
      }
      vi.spyOn(fs, 'write').mockImplementation(((fd: number, ...rest: unknown[]) => {
        if (tabClosed) writesAfterTheTabClosed.push(fd)
        const done = rest.pop() as (error: NodeJS.ErrnoException | null, ...more: unknown[]) => void
        const run = (): void =>
          realWrite(fd, ...rest, (error: NodeJS.ErrnoException | null, ...more: unknown[]) => {
            if (error?.code === 'EAGAIN') fdsTheProgramLeftFull.add(fd)
            done(error, ...more)
          })
        if (fdsTheProgramLeftFull.has(fd) && !slowWriteHasRun) slowWritesOnTheirWay.push(run)
        else run()
      }) as unknown as typeof fs.write)
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
      const ptys = new PtyManager(terminalsOfThisProcess())
      const opened: { id: string; gone: Promise<void> }[] = []
      const openInRawMode = async (then: string): Promise<(typeof opened)[number]> => {
        const { id } = ptys.create({
          executable: '/bin/sh',
          argv: ['-c', `stty raw -echo; printf ${PROGRAM_IN_RAW_MODE}; exec ${then}`],
          koloftShim: false,
          kind: 'shell',
          cwd: os.tmpdir()
        })
        const terminal = { id, gone: ended(ptys, id) }
        opened.push(terminal)
        await says(ptys, id, PROGRAM_IN_RAW_MODE)
        return terminal
      }
      try {
        const tab = await openInRawMode('sleep 1000')
        await ptys.paste(tab.id, A_PASTE_FAR_BIGGER_THAN_WHAT_A_TERMINAL_HOLDS)
        await vi.waitUntil(() => slowWritesOnTheirWay.length > 0, {
          timeout: A_FULL_TERMINAL_IS_WRITTEN_TO_AGAIN_WITHIN_MS
        })

        tabClosed = true
        ptys.kill(tab.id)
        await Promise.race([
          tab.gone,
          new Promise((resolve) =>
            setTimeout(resolve, A_TAB_THAT_DOES_NOT_WAIT_FOR_THE_SLOW_WRITE_IS_GONE_WITHIN_MS)
          )
        ])
        const other = await openInRawMode('cat')
        const otherSays = says(ptys, other.id, TYPED_INTO_THE_OTHER_TERMINAL)
        runTheSlowWrite()
        await tab.gone
        ptys.write(other.id, TYPED_INTO_THE_OTHER_TERMINAL)
        const saidByTheOtherTerminal = await otherSays
        await new Promise((resolve) =>
          setTimeout(resolve, NODE_PTYS_RETRIES_WOULD_HAVE_FAILED_WITHIN_MS)
        )

        expect({
          saidByTheOtherTerminal,
          writesToItsFdNumber: writesAfterTheTabClosed.filter((fd) =>
            fdsTheProgramLeftFull.has(fd)
          ),
          ptyWriteErrorsLogged: logged.mock.calls.filter((call) =>
            String(call[0]).includes('Unhandled pty write error')
          )
        }).toEqual({
          saidByTheOtherTerminal: TYPED_INTO_THE_OTHER_TERMINAL,
          writesToItsFdNumber: [],
          ptyWriteErrorsLogged: []
        })
      } finally {
        runTheSlowWrite()
        for (const { id } of opened) ptys.kill(id)
        await Promise.all(opened.map(({ gone }) => gone))
        vi.restoreAllMocks()
      }
    }
  )
})
