import { describe, it, expect, afterEach } from 'vitest'
import { spawn, type ChildProcess } from 'child_process'
import fs from 'fs'
import path from 'path'
import { stopToolShellHere, whyNotStopped } from '../../src/agents/claude/main/stopShell'
import { tempFolderGoneAfterTheTest } from './helpers/tempFolder'

const SID = 'sid-1'
const started: ChildProcess[] = []

const groupAlive = (pid: number): boolean => {
  try {
    process.kill(-pid, 0)
    return true
  } catch {
    return false
  }
}

// CC§8
function toolShell(taskId: string): { pid: number; output: string } {
  const root = tempFolderGoneAfterTheTest('stop-shell-')
  const tasks = path.join(root, SID, 'tasks')
  fs.mkdirSync(tasks, { recursive: true })
  const output = path.join(tasks, `${taskId}.output`)
  const fd = fs.openSync(output, 'w')
  const child = spawn(
    '/bin/sh',
    ['-c', `: ${root}/shell-snapshots/snapshot-sh.sh; sleep 30 & sleep 30; :`],
    { detached: true, stdio: ['ignore', fd, fd] }
  )
  fs.closeSync(fd)
  started.push(child)
  return { pid: child.pid!, output }
}

const settled = (): Promise<void> => new Promise((r) => setTimeout(r, 300))

afterEach(() => {
  for (const child of started.splice(0)) if (groupAlive(child.pid!)) process.kill(-child.pid!)
})

describe('stopping a background command of Claude Code', () => {
  it('ends the shell of that task with every program under it', async () => {
    const shell = toolShell('b1')
    await settled()
    expect(await stopToolShellHere([String(shell.pid), SID, 'b1'])).toBe(0)
    expect(groupAlive(shell.pid)).toBe(false)
  })

  it('leaves a process alone that no longer writes that task, and says the command had ended', async () => {
    const shell = toolShell('b2')
    await settled()
    const code = await stopToolShellHere([String(shell.pid), SID, 'another-task'])
    expect(whyNotStopped(code)).toBe('That command had already ended.')
    expect(groupAlive(shell.pid)).toBe(true)
  })
})
