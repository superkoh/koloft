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
const PROGRAM_IN_RAW_MODE = 'raw-and-not-reading'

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
    'closing a tab whose program never read a big paste drops what was still to be written: nothing more goes to its fd number, no pty write error is logged, and its exit is still reported',
    async () => {
      const realWrite = fs.write as unknown as (...args: unknown[]) => void
      let tabClosed = false
      const fdsTheProgramLeftFull = new Set<number>()
      const writesAfterTheTabClosed: number[] = []
      vi.spyOn(fs, 'write').mockImplementation(((fd: number, ...rest: unknown[]) => {
        if (tabClosed) writesAfterTheTabClosed.push(fd)
        const done = rest.pop() as (error: NodeJS.ErrnoException | null, ...more: unknown[]) => void
        realWrite(fd, ...rest, (error: NodeJS.ErrnoException | null, ...more: unknown[]) => {
          if (error?.code === 'EAGAIN') fdsTheProgramLeftFull.add(fd)
          done(error, ...more)
        })
      }) as unknown as typeof fs.write)
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        const ptys = new PtyManager(terminalsOfThisProcess())
        const { id } = ptys.create({
          executable: '/bin/sh',
          argv: ['-c', `stty raw -echo; printf ${PROGRAM_IN_RAW_MODE}; exec sleep 1000`],
          koloftShim: false,
          kind: 'shell',
          cwd: os.tmpdir()
        })
        await new Promise<void>((resolve) => {
          let said = ''
          const onData = (e: { id: string; data: string }): void => {
            if (e.id !== id) return
            said += e.data
            if (!said.includes(PROGRAM_IN_RAW_MODE)) return
            ptys.off('data', onData)
            resolve()
          }
          ptys.on('data', onData)
        })

        await ptys.paste(id, A_PASTE_FAR_BIGGER_THAN_WHAT_A_TERMINAL_HOLDS)
        await expect.poll(() => fdsTheProgramLeftFull.size).toBeGreaterThan(0)

        const gone = ended(ptys, id)
        tabClosed = true
        ptys.kill(id)
        await gone
        await new Promise((resolve) =>
          setTimeout(resolve, NODE_PTYS_RETRIES_WOULD_HAVE_FAILED_WITHIN_MS)
        )

        expect({
          writesToItsFdNumber: writesAfterTheTabClosed.filter((fd) =>
            fdsTheProgramLeftFull.has(fd)
          ),
          ptyWriteErrorsLogged: logged.mock.calls.filter((call) =>
            String(call[0]).includes('Unhandled pty write error')
          )
        }).toEqual({ writesToItsFdNumber: [], ptyWriteErrorsLogged: [] })
      } finally {
        vi.restoreAllMocks()
      }
    }
  )
})
