import { describe, it, expect, afterEach } from 'vitest'
import { execFileSync, spawn, type ChildProcess } from 'child_process'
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
function toolShell(
  taskId: string,
  command = 'sleep 30 & sleep 30; :',
  access: 'r' | 'w' = 'w'
): { pid: number; output: string } {
  const root = tempFolderGoneAfterTheTest('stop-shell-')
  const tasks = path.join(root, SID, 'tasks')
  fs.mkdirSync(tasks, { recursive: true })
  const output = path.join(tasks, `${taskId}.output`)
  fs.writeFileSync(output, '')
  const fd = fs.openSync(output, access)
  const child = spawn('/bin/sh', ['-c', `: ${root}/shell-snapshots/snapshot-sh.sh; ${command}`], {
    detached: true,
    stdio: ['ignore', fd, fd]
  })
  fs.closeSync(fd)
  started.push(child)
  return { pid: child.pid!, output }
}

const settled = (): Promise<void> => new Promise((r) => setTimeout(r, 300))

afterEach(() => {
  for (const child of started.splice(0)) if (groupAlive(child.pid!)) process.kill(-child.pid!)
})

describe('stopping a background command of Claude Code', () => {
  it.each([
    ['the shell of that task with every program under it', undefined],
    ['a program that took the place of that shell (`exec sh jobs.sh`)', 'exec sleep 30']
  ])('ends %s', async (_what, command) => {
    const shell = toolShell('b1', command)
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

  it('leaves a program inside the command alone, which writes the same output but does not lead its own process group', async () => {
    const shell = toolShell('b3', 'sleep 30; :')
    await settled()
    const inside = execFileSync('pgrep', ['-P', String(shell.pid)], { encoding: 'utf8' }).trim()
    const code = await stopToolShellHere([inside, SID, 'b3'])
    expect(whyNotStopped(code)).toBe('That command had already ended.')
    expect(groupAlive(shell.pid)).toBe(true)
  })

  // CC§8
  it('leaves a process alone that leads its own group but only reads that output, as Claude itself does', async () => {
    const reader = toolShell('b4', 'exec sleep 30', 'r')
    await settled()
    const code = await stopToolShellHere([String(reader.pid), SID, 'b4'])
    expect(whyNotStopped(code)).toBe('That command had already ended.')
    expect(groupAlive(reader.pid)).toBe(true)
  })
})
