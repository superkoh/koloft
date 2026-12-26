import { describe, it, expect } from 'vitest'
import { spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ownedByThisRun, removeFoldersLeftByEndedRuns } from '../../src/main/leftovers'
import { scanLeftovers, stopLeftover } from '../../src/main/leftoverProcesses'
import { CODEX_TMP_FOLDER } from '../../src/agents/codex/main/codexLeftovers'
import { codexSessionKey } from '../../src/agents/codex/main/codexSessionKey'
import { agySessionKey } from '../../src/agents/agy/main/agySessionKey'
import { parseProcessTable } from '../../src/main/processTable'
import { LIVE_PID_NOT_OURS_TO_SIGNAL } from './helpers/pidNotOursToSignal'

const SID = '1b6fa18b-8f8d-44ae-8ff1-718bb0f9556d'
const OTHER = 'bfa0a674-0000-4000-8000-000000000000'
const THREAD = '01a239d9-1783-7613-9ca9-0145fb095b64'
const CONVERSATION = 'ef284e74-050e-460e-80a2-36ede8a6ec6c'
const QEMU =
  '/Users/me/Library/Android/sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64 -avd nb'
const VITE = '/usr/local/bin/node /w/node_modules/.bin/vite --port 5173'
const SERVE = '/usr/local/bin/node /w/server.js'

// CC§9 CODEX§10 AGY§25 PLATFORM§3
const PROCS: { pid: number; ppid: number; command: string; env: string }[] = [
  { pid: 1, ppid: 0, command: '/sbin/launchd', env: '' },
  { pid: 7541, ppid: 1, command: QEMU, env: `CLAUDECODE=1 CLAUDE_CODE_SESSION_ID=${SID}` },
  { pid: 8000, ppid: 6451, command: '/bin/zsh -c sleep 900', env: `CLAUDE_CODE_SESSION_ID=${SID}` },
  { pid: 8100, ppid: 1, command: '/usr/sbin/cfprefsd agent', env: 'HOME=/Users/me' },
  {
    pid: 8200,
    ppid: 1,
    command: 'adb -L tcp:5037 fork-server',
    env: `CLAUDE_CODE_SESSION_ID=${OTHER}`
  },
  {
    pid: 8300,
    ppid: 1,
    command: VITE,
    env: `CODEX_CI=1 CODEX_SESSION_ID=${THREAD} CODEX_THREAD_ID=${THREAD}`
  },
  {
    pid: 8400,
    ppid: 1,
    command: SERVE,
    env: `ANTIGRAVITY_AGENT=1 ANTIGRAVITY_CONVERSATION_ID=${CONVERSATION}`
  },
  { pid: 8500, ppid: 1, command: 'redis-server', env: `CLAUDE_CODE_SESSION_ID=${THREAD}` }
]

const LINE_BREAKING_ENV = 'LESS_TERMCAP_mb=\u001b[1;31m\nPS2=> \n  1234 not-a-pid'

const STARTED = 'Sat Oct 17 01:29:13 2026'
const psRow = (pid: number, ppid: number, command: string): string =>
  ` ${pid} ${ppid} ${pid} S 00:05 0:00.10 ${STARTED} ${command}`
const TABLE = parseProcessTable(PROCS.map((p) => psRow(p.pid, p.ppid, p.command)).join('\n'), 0)

const asked: string[][] = []
const exec = async (_cmd: string, args: string[]): Promise<string> => {
  asked.push(args)
  const pids = args[args.length - 1].split(',').map(Number)
  const withPpid = args[2] === 'ppid=,command='
  return (
    PROCS.filter((p) => pids.includes(p.pid))
      .map(
        (p) =>
          ` ${withPpid ? p.ppid : p.pid} ${p.command} HOME=/Users/me ${LINE_BREAKING_ENV} ${p.env}`
      )
      .join('\n') + '\n'
  )
}

describe('programs a session left running on their own', () => {
  it('are the ones launchd adopted that still name the session in its own agent’s variable, listed under that session’s row by their clean command line', async () => {
    const found = await scanLeftovers(TABLE, exec)
    expect(found).toEqual({
      [SID]: [{ pid: 7541, command: QEMU }],
      [OTHER]: [{ pid: 8200, command: 'adb -L tcp:5037 fork-server' }],
      [THREAD]: [{ pid: 8500, command: 'redis-server' }],
      [codexSessionKey(THREAD)]: [{ pid: 8300, command: VITE }],
      [agySessionKey(CONVERSATION)]: [{ pid: 8400, command: SERVE }]
    })
  })

  it('reads the environment only of the adopted processes, never the whole table', async () => {
    asked.length = 0
    await scanLeftovers(TABLE, exec)
    expect(asked[0]).toEqual(['eww', '-o', 'pid=,command=', '-p', '7541,8100,8200,8300,8400,8500'])
  })

  it('stops one only while it is still that session’s leftover (a reused pid, another session, or the same id in another agent’s variable is refused)', async () => {
    const killed: number[] = []
    const kill = (pid: number): void => void killed.push(pid)
    expect(await stopLeftover(SID, 7541, exec, kill)).toBe(true)
    expect(await stopLeftover(SID, 8200, exec, kill)).toBe(false)
    expect(await stopLeftover(SID, 8000, exec, kill)).toBe(false)
    expect(await stopLeftover(SID, 9999, exec, kill)).toBe(false)
    expect(await stopLeftover(codexSessionKey(THREAD), 8300, exec, kill)).toBe(true)
    expect(await stopLeftover(codexSessionKey(THREAD), 8500, exec, kill)).toBe(false)
    expect(await stopLeftover(THREAD, 8300, exec, kill)).toBe(false)
    expect(await stopLeftover(agySessionKey(CONVERSATION), 8400, exec, kill)).toBe(true)
    expect(await stopLeftover(codexSessionKey(CONVERSATION), 8400, exec, kill)).toBe(false)
    expect(killed).toEqual([7541, 8300, 8400])
  })
})

describe('Codex tab folders left by a Koloft run that has ended are removed, a live run’s are kept', () => {
  it('removes only a folder named after a run that is gone, never one whose run is alive but not this one’s to signal; an older Koloft’s folder, which names no run, is kept even when its id starts with digits', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'leftover-folders-'))
    const endedRun = spawnSync('true').pid
    const names = {
      live: `koloft-cx-${ownedByThisRun('AbC123')}`,
      liveOpen: `koloft-cx-open-${ownedByThisRun('0f0e')}`,
      liveNotOursToSignal: `koloft-cx-${LIVE_PID_NOT_OURS_TO_SIGNAL}-AbC123`,
      ended: `koloft-cx-${endedRun}-AbC123`,
      endedOpen: `koloft-cx-open-${endedRun}-0f0e`,
      olderKoloft: 'koloft-cx-ZzOld1',
      olderKoloftOpen: 'koloft-cx-open-12345678-1234-4abc-8def-1234567890ab',
      someoneElse: 'other-folder'
    }
    for (const name of Object.values(names)) fs.mkdirSync(path.join(tmp, name))

    removeFoldersLeftByEndedRuns(tmp, CODEX_TMP_FOLDER)

    expect(fs.readdirSync(tmp).sort()).toEqual(
      [
        names.live,
        names.liveOpen,
        names.liveNotOursToSignal,
        names.olderKoloft,
        names.olderKoloftOpen,
        names.someoneElse
      ].sort()
    )
    fs.rmSync(tmp, { recursive: true, force: true })
  })
})
