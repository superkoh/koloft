import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { inspectTaskProcs, isTaskOutputOf } from '../../src/agents/claude/main/taskProcs'
import { makeExec } from '../../src/main/taskProcs'
import { parseProcessTable, parsePsDuration, type ProcessTable } from '../../src/main/processTable'

const SID = 'sid'
const TASKS = `/tmp/claude-502/proj/${SID}/tasks`
const SNAP = '/Users/me/.claude/shell-snapshots/snapshot-zsh-1.sh'

const OWN_STOP_HOOK_IN_FLIGHT =
  ' 4800  4242  4800       00:00 0:00.00 /bin/sh -c /x/hooks/sessionstart.sh /x/reg pty-1 stop'

// CC§8
const PS = [
  '    1     0     1 12-03:20:11 0:00.00 /sbin/launchd',
  ' 4242     1  4242    01:02:03 0:00.00 /Users/me/.local/bin/claude --settings x.json',
  ' 4300  4242  4300       05:00 0:00.05 /bin/zsh -c source ' + SNAP + ' && eval "sleep 100"',
  ' 4301  4300  4300       05:00 0:01.50 sleep 100',
  ' 4400  4242  4400 01-02:00:00 0:00.10 /bin/zsh -c source ' +
    SNAP +
    ' && eval "python3 -m http.server"',
  ' 4401  4400  4400 01-02:00:00 0:02.40 python3 -m http.server 4179',
  ' 4500  4242  4500       00:01 0:00.00 /bin/zsh -c source ' + SNAP + ' && eval "git status"',
  ' 4600  4242  4242       00:03 0:00.00 node /Users/me/.ndot/ndot-mcp.mjs',
  ' 4700  4242  4242       10:00 0:00.00 caffeinate -i -t 300',
  ' 4900  4242  4900       00:30 0:00.02 sh jobs.sh',
  ' 4901  4900  4900       00:30 0:00.70 node run.mjs',
  OWN_STOP_HOOK_IN_FLIGHT
].join('\n')

const STARTED = 'Sat Oct 17 01:29:13 2026'

function tableOf(ps: string): ProcessTable | null {
  const rows = ps
    .split('\n')
    .map((line) => line.replace(/^(\s*\d+\s+\d+\s+\d+)(\s+\S+\s+\S+)/, `$1 S$2 ${STARTED}`))
  return parseProcessTable(rows.join('\n'), 0)
}

const pidsAsked = (args: string[]): string[] => args[args.indexOf('-p') + 1].split(',')

function onlyOfPidsAsked(lsof: string, args: string[]): string {
  const asked = new Set(pidsAsked(args))
  return lsof
    .split(/^(?=p\d)/m)
    .filter((ofOnePid) => asked.has(ofOnePid.split('\n')[0].slice(1)))
    .join('')
}

const LSOF_FAILED = ''

function stub(outputs: { ps?: string; files?: string; listen?: string }): {
  table: ProcessTable | null
  exec: (cmd: string, args: string[]) => Promise<string>
  calls: string[][]
} {
  const calls: string[][] = []
  return {
    table: tableOf(outputs.ps ?? PS),
    calls,
    exec: async (cmd, args) => {
      calls.push([cmd, ...args])
      if (args.includes('-iTCP')) return onlyOfPidsAsked(outputs.listen ?? '', args)
      if (outputs.files === LSOF_FAILED) return ''
      return onlyOfPidsAsked(`p${process.pid}\nfcwd\nar\nn/\n${outputs.files ?? ''}`, args)
    }
  }
}

const inspect = (
  s: ReturnType<typeof stub>,
  root = 4242,
  isOurs = isTaskOutputOf(SID, [])
): ReturnType<typeof inspectTaskProcs> => inspectTaskProcs(s.table, root, isOurs, s.exec)

describe('taskProcs', () => {
  it('parses ps etime in every shape it comes in', () => {
    expect(parsePsDuration('05:00')).toBe(5 * 60_000)
    expect(parsePsDuration('01:02:03')).toBe((3600 + 120 + 3) * 1000)
    expect(parsePsDuration('01-02:00:00')).toBe(26 * 3600 * 1000)
    expect(parsePsDuration('garbage')).toBe(0)
  })

  it('parses ps cpu time in every shape it comes in (minutes run past 59)', () => {
    expect(parsePsDuration('0:02.96')).toBe(2960)
    expect(parsePsDuration('1659:13.75')).toBe((1659 * 60 + 13.75) * 1000)
    expect(parsePsDuration('01:02:03')).toBe((3600 + 120 + 3) * 1000)
    expect(parsePsDuration('1-00:00:01')).toBe((24 * 3600 + 1) * 1000)
    expect(parsePsDuration('garbage')).toBe(0)
  })

  it('maps each command claude runs, foreground ones and one that replaced its shell (`exec sh jobs.sh`) too, to its task by the output file it holds, reports one whose child listens and the CPU of each program under it, and looks for listening sockets under those commands only, never under hooks or MCP servers', async () => {
    const s = stub({
      files: [
        'p4300',
        'f1',
        'aw',
        `n${TASKS}/bsleep.output`,
        'p4400',
        'f1',
        'aw',
        `n${TASKS}/bsrv.output`,
        'p4500',
        'f1',
        'aw',
        `n${TASKS}/bgit.output`,
        'p4800',
        'f1',
        'aw',
        'n->0x9f1b2c',
        'p4900',
        'f1',
        'aw',
        `n${TASKS}/bjobs.output`
      ].join('\n'),
      listen: 'p4401\nf12\n'
    })
    const r = await inspect(s)
    expect(r).not.toBeNull()
    expect([...r!.shells.keys()].sort()).toEqual(['bgit', 'bjobs', 'bsleep', 'bsrv'])
    expect(r!.shells.get('bsleep')).toEqual({
      pid: 4300,
      ageMs: 5 * 60_000,
      listening: false,
      cpuMsByPid: new Map([
        [4300, 50],
        [4301, 1500]
      ]),
      outputBytes: 0
    })
    expect(r!.shells.get('bsrv')).toEqual({
      pid: 4400,
      ageMs: 26 * 3600_000,
      listening: true,
      cpuMsByPid: new Map([
        [4400, 100],
        [4401, 2400]
      ]),
      outputBytes: 0
    })
    expect(r!.shells.get('bgit')?.pid).toBe(4500)
    expect(r!.shells.get('bjobs')).toEqual({
      pid: 4900,
      ageMs: 30_000,
      listening: false,
      cpuMsByPid: new Map([
        [4900, 20],
        [4901, 700]
      ]),
      outputBytes: 0
    })
    const listenCall = s.calls.find((c) => c.includes('-iTCP'))!
    expect(pidsAsked(listenCall).sort()).toEqual([
      '4300',
      '4301',
      '4400',
      '4401',
      '4500',
      '4900',
      '4901'
    ])
  })

  // CC§8
  it('finds a command by the task output it writes on whatever descriptor its redirects left it (saved on 10 or more by `for …; done > log 2>&1`, only stderr after `exec cmd > log`), its fd 1 first, never by a task output it reads', async () => {
    const s = stub({
      files: [
        'p4300',
        'fcwd',
        'ar',
        'n/Users/me/proj',
        'f0',
        'ar',
        `n${TASKS}/bother.output`,
        'f1',
        'aw',
        'n/tmp/rollout.log',
        'f2',
        'aw',
        'n/tmp/rollout.log',
        'f11',
        'ar',
        `n${TASKS}/bother.output`,
        'f12',
        'aw',
        `n${TASKS}/bloop.output`,
        'p4400',
        'f0',
        'au',
        `n${TASKS}/bother.output`,
        'f1',
        'aw',
        `n${TASKS}/bsrv.output`,
        'p4900',
        'f1',
        'aw',
        'n/tmp/jobs.log',
        'f2',
        'aw',
        `n${TASKS}/bjobs.output`
      ].join('\n')
    })
    const r = await inspect(s)
    expect([...r!.shells].map(([task, { pid }]) => [task, pid])).toEqual([
      ['bloop', 4300],
      ['bsrv', 4400],
      ['bjobs', 4900]
    ])
  })

  it('answers null — unknown, never "nothing running" — when ps fails or the root is not a claude', async () => {
    expect(await inspect(stub({ ps: '' }))).toBeNull()
    expect(await inspect(stub({}), 9999)).toBeNull()
  })

  it('a run cut short by its deadline answers nothing, not the part it managed to print, while a plain non-zero exit keeps its output', async () => {
    const exec = makeExec(150)
    expect(await exec('sh', ['-c', 'echo partial; sleep 3'])).toBe('')
    expect(await exec('sh', ['-c', 'echo kept; exit 1'])).toBe('kept\n')
  })

  it('answers null when lsof prints nothing for live tool shells, as it then failed', async () => {
    expect(await inspect(stub({ files: LSOF_FAILED }))).toBeNull()
  })

  it('a claude with no tool shells is an empty view: with no lsof asked when it has no child, and when all it ran, a hook, ended before lsof looked', async () => {
    const claude = ' 4242     1  4242 01:00 0:00.00 /Users/me/.local/bin/claude\n'
    const s = stub({ ps: claude })
    const r = await inspect(s)
    expect(r).toEqual({ at: 0, shells: new Map() })
    expect(s.calls).toEqual([])
    expect(await inspect(stub({ ps: claude + OWN_STOP_HOOK_IN_FLIGHT }))).toEqual(r)
  })

  it('asks lsof once per process table for the tool shells of every claude in it, however many tabs read that table', async () => {
    const s = stub({
      ps: [
        PS,
        ' 5242     1  5242    01:00:00 0:00.00 /Users/me/.local/bin/claude',
        ' 5300  5242  5300       02:00 0:00.01 /bin/zsh -c source ' + SNAP + ' && eval "sleep 50"'
      ].join('\n'),
      files: [
        'p4300',
        'f1',
        'aw',
        `n${TASKS}/bsleep.output`,
        'p5300',
        'f1',
        'aw',
        `n/tmp/claude-502/proj/other/tasks/bnap.output`
      ].join('\n')
    })
    const [mine, theirs] = await Promise.all([
      inspect(s),
      inspect(s, 5242, isTaskOutputOf('other', []))
    ])
    expect([...mine!.shells.keys()]).toEqual(['bsleep'])
    expect([...theirs!.shells.keys()]).toEqual(['bnap'])
    expect(s.calls.filter((c) => !c.includes('-iTCP'))).toHaveLength(1)
    expect(s.calls.filter((c) => c.includes('-sTCP:LISTEN'))).toHaveLength(1)
  })

  it('reports how much a shell has printed by the size of its output file', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taskprocs-'))
    const tasks = path.join(dir, SID, 'tasks')
    fs.mkdirSync(tasks, { recursive: true })
    fs.writeFileSync(path.join(tasks, 'bsleep.output'), '[1/9] first test\n')
    try {
      const r = await inspect(stub({ files: `p4300\nf1\naw\nn${tasks}/bsleep.output\n` }))
      expect(r!.shells.get('bsleep')?.outputBytes).toBe(17)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  // CC§8
  it('an output file in another session tasks dir is one of ours only when Claude lists its task, as after a /clear', async () => {
    const other = '/tmp/claude-502/proj/other-sid/tasks'
    const s = stub({
      files: `p4300\nf1\naw\nn${other}/bx.output\np4400\nf1\naw\nn${other}/bkept.output\n`
    })
    const r = await inspect(s, 4242, isTaskOutputOf(SID, [{ id: 'bkept', type: 'shell' }]))
    expect([...r!.shells.keys()]).toEqual(['bkept'])
  })

  // CC§5
  it('finds the session shells under a claude the tab did not start, as when ← moved the conversation into Claude background service and the tab shows its agents view, never that claude itself, which leads its own group and reads the output', async () => {
    const s = stub({
      ps: [
        '    1     0     1 12-03:20:11 0:00.00 /sbin/launchd',
        ' 4242     1  4242    01:02:03 0:00.00 /Users/me/.local/bin/claude --settings x.json',
        ' 6000     1  6000       03:00 0:00.00 /Users/me/.local/share/claude/ClaudeCode.app/Contents/MacOS/claude --bg-pty-host /tmp/cc-daemon-502/h/pty/sid.sock',
        ' 6001  6000  6001       03:00 0:00.20 /Users/me/.local/share/claude/versions/2.1.339 --session-id sid --fork-session --settings x.json',
        ' 6100  6001  6100       02:00 0:00.01 /bin/zsh -c source ' + SNAP + ' && eval "sleep 900"',
        ' 6101  6100  6100       02:00 0:00.00 sleep 900'
      ].join('\n'),
      files: [
        'p6001',
        'f12',
        'ar',
        `n${TASKS}/bsleep.output`,
        'p6100',
        'f1',
        'aw',
        `n${TASKS}/bsleep.output`
      ].join('\n')
    })
    const r = await inspect(s)
    expect([...r!.shells.keys()]).toEqual(['bsleep'])
    expect(r!.shells.get('bsleep')?.pid).toBe(6100)
  })

  it('nothing else that writes a task output is taken for a command of the session: not a forked subshell, not a program inside a tool shell, leading its own group or under a .claude path, not a program left behind by a tool shell that ended nor the child it detached, not a stray no claude started', async () => {
    const s = stub({
      ps: [
        PS,
        ' 4310  4300  4300       04:00 0:00.01 /bin/zsh -c source ' + SNAP + ' && eval "sleep 100"',
        ' 4320  4300  4300       04:00 0:00.01 node /Users/me/p/.claude/worktrees/w/scripts/run.mjs',
        ' 4321  4320  4321       04:00 0:00.01 /bin/sh -c eval "make"',
        ' 4330     1  4299       04:00 0:00.01 node /Users/me/p/.claude/worktrees/w/scripts/serve.mjs',
        ' 4331  4330  4331       04:00 0:00.01 node worker.mjs',
        ' 4340  2000  4340       04:00 0:00.01 sh jobs.sh'
      ].join('\n'),
      files: [
        ...['p4300', 'p4310', 'p4320', 'p4321'].flatMap((p) => [
          p,
          'f1',
          'aw',
          `n${TASKS}/bsleep.output`
        ]),
        ...['p4330', 'p4331'].flatMap((p) => [p, 'f1', 'aw', `n${TASKS}/bleft.output`]),
        'p4340',
        'f1',
        'aw',
        `n${TASKS}/bstray.output`
      ].join('\n')
    })
    const r = await inspect(s)
    expect([...r!.shells.keys()]).toEqual(['bsleep'])
    expect(r!.shells.get('bsleep')?.pid).toBe(4300)
  })

  it('a claude started from inside another claude tool shell still has its own tool shells seen', async () => {
    const s = stub({
      ps: [
        ' 9000     1  9000 01:00 0:00.00 /Users/me/.local/bin/claude',
        ' 9100  9000  9100 01:00 0:00.00 /bin/zsh -c source ' +
          SNAP +
          ' && eval "npx playwright test"',
        ' 4242  9100  9100 00:50 0:00.00 /Users/me/.local/bin/claude --settings x.json',
        ' 4300  4242  4300 00:10 0:00.01 /bin/zsh -c source ' + SNAP + ' && eval "sleep 100"'
      ].join('\n'),
      files: [
        'p9100',
        'f1',
        'aw',
        'n/tmp/claude-502/proj/outer/tasks/bouter.output',
        'p4300',
        'f1',
        'aw',
        `n${TASKS}/bsleep.output`
      ].join('\n')
    })
    const r = await inspect(s)
    expect(r!.shells.get('bsleep')?.pid).toBe(4300)
  })

  it('answers null when lsof prints nothing for the tool shells of claudes outside the tab, as its session may run there', async () => {
    const s = stub({
      ps: [
        ' 4242     1  4242 01:00 0:00.00 /Users/me/.local/bin/claude',
        ' 6001     1  6001 01:00 0:00.00 /Users/me/.local/share/claude/versions/2.1.339 --session-id sid',
        ' 6100  6001  6100 00:01 0:00.00 /bin/zsh -c source ' + SNAP + ' && eval "sleep 900"'
      ].join('\n'),
      files: LSOF_FAILED
    })
    expect(await inspect(s)).toBeNull()
  })

  it('counts a shell under any folder slug, since -w and EnterWorktree sessions put tasks/ under different ones', async () => {
    const s = stub({
      files: [
        'p4300',
        'f1',
        'aw',
        `n/tmp/claude-502/proj/${SID}/tasks/bsleep.output`,
        'p4400',
        'f1',
        'aw',
        `n/tmp/claude-502/proj--claude-worktrees-w/${SID}/tasks/bsrv.output`
      ].join('\n')
    })
    const r = await inspect(s)
    expect([...r!.shells.keys()].sort()).toEqual(['bsleep', 'bsrv'])
  })
})
