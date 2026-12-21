import { execFileSync } from 'child_process'
import os from 'os'
import { describe, expect, it } from 'vitest'
import { PtyManager } from '../../src/main/ptyManager'

const TERMINALS_OF_EACH_KIND = 20
const A_CLOSED_TERMINAL_LETS_GO_OF_ITS_PTY_WITHIN_MS = 5000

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
      const ptys = new PtyManager()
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
})
