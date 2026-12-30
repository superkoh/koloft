import { describe, expect, it, vi } from 'vitest'
import {
  CronRunner,
  type RunnerDeps
} from '../../../../src/plugins/scheduled-tasks/main/cronRunner'
import {
  cronVerb,
  formatList,
  formatShow,
  parseCronArgs,
  CRON_NEEDS_A_WORKSPACE,
  type CronVerbDeps
} from '../../../../src/plugins/scheduled-tasks/main/cronVerb'
import { EXIT_USAGE, NOT_PINNED } from '../../../../src/core/command'
import type { BackendId, CronJob, SessionInfo } from '../../../../src/shared/types'

const NOW = new Date(2026, 8, 2, 10, 0, 0, 0)
const HERE = '/ws/here'
const ELSEWHERE = '/ws/elsewhere'

function job(over: Partial<CronJob> = {}): CronJob {
  return {
    id: 'j1',
    workspacePath: HERE,
    name: 'nightly',
    task: 'Run the tests',
    schedule: { kind: 'daily', at: '02:00' },
    permission: 'same',
    enabled: true,
    createdAt: NOW.getTime(),
    history: [],
    ...over
  }
}

function runnerWith(jobs: CronJob[]): CronRunner {
  const deps = {
    now: () => NOW.getTime(),
    bootTime: NOW.getTime(),
    store: { load: () => ({ jobs, notes: {} }), save: () => {} },
    isPinned: (p: string) => p === HERE || p === ELSEWHERE,
    gitDirExists: () => false,
    inbox: {
      register: () => ({
        post: () => ({ status: 'created' as const, id: 'c1', warnings: [] }),
        withdraw: () => false,
        remove: () => false,
        list: () => [],
        markSynced: () => {},
        unregister: () => {}
      })
    },
    push: () => {}
  } as unknown as RunnerDeps
  return new CronRunner(deps)
}

function cron(
  jobs: CronJob[],
  over: Partial<CronVerbDeps> & { backend?: BackendId } = {}
): {
  run: (...args: string[]) => ReturnType<ReturnType<typeof cronVerb>>
  runner: CronRunner
  toasts: string[]
} {
  const runner = runnerWith(jobs)
  const toasts: string[] = []
  const verb = cronVerb({
    runner: () => runner,
    pinnedWorkspaceOf: () => HERE,
    resolveWorkspace: async (ref) =>
      ref === 'elsewhere'
        ? { ok: true, value: ELSEWHERE }
        : { ok: false, error: `no workspace "${ref}"` },
    toast: (t) => toasts.push(t),
    now: () => NOW,
    ...over
  })
  const session: SessionInfo = {
    tabId: 'tab-1',
    backendId: over.backend ?? 'claude',
    host: 'local',
    sessionId: 'tab-1-session',
    title: 'Fix login',
    cwd: HERE,
    treeRoot: HERE,
    alive: true,
    updatedAt: 1
  }
  return { run: (...args) => verb(args, { tabId: 'tab-1', cwd: HERE, session }), runner, toasts }
}

function parsedPatch(args: string[]): unknown {
  const r = parseCronArgs(args)
  if (!r.ok) throw new Error(r.error)
  return r.value.patch
}

function parseError(args: string[]): string {
  const r = parseCronArgs(args)
  if (r.ok) throw new Error('parsed')
  return r.error
}

describe('koloft cron: reading the command line', () => {
  it('add turns every option into the task fields and joins the words after -- into the task', () => {
    const r = parseCronArgs([
      'add',
      '--name',
      'nightly',
      '--daily',
      '02:00',
      '--backend',
      'codex',
      '--model',
      'gpt-5',
      '--effort',
      'high',
      '--permission',
      'acceptEdits',
      '--when-done',
      'close',
      '--',
      'Run',
      'the tests'
    ])
    expect(r).toEqual({
      ok: true,
      value: {
        sub: 'add',
        ref: undefined,
        patch: {
          name: 'nightly',
          schedule: { kind: 'daily', at: '02:00' },
          backend: 'codex',
          model: 'gpt-5',
          effort: 'high',
          permission: 'acceptEdits',
          autoClose: true,
          task: 'Run the tests'
        }
      }
    })
  })

  it('the three time options map onto the Schedule kinds; weekly days are sorted, deduped, and all seven mean daily', () => {
    expect(parsedPatch(['edit', '1', '--every', '30m'])).toEqual({
      schedule: { kind: 'every', n: 30, unit: 'minutes' }
    })
    expect(parsedPatch(['edit', '1', '--every', '2h'])).toEqual({
      schedule: { kind: 'every', n: 2, unit: 'hours' }
    })
    expect(parsedPatch(['edit', '1', '--weekly', 'fri,Mon,wed,mon@09:00'])).toEqual({
      schedule: { kind: 'weekly', days: [1, 3, 5], at: '09:00' }
    })
    expect(parsedPatch(['edit', '1', '--weekly', 'sun,mon,tue,wed,thu,fri,sat@07:30'])).toEqual({
      schedule: { kind: 'daily', at: '07:30' }
    })
  })

  it('--once takes a day and a time, and --after a wait like --every', () => {
    expect(parsedPatch(['edit', '1', '--once', '2026-10-25@14:00'])).toEqual({
      schedule: { kind: 'once', date: '2026-10-25', at: '14:00' }
    })
    expect(parsedPatch(['edit', '1', '--after', '45m'])).toEqual({
      schedule: { kind: 'after', n: 45, unit: 'minutes' }
    })
    expect(parseError(['edit', '1', '--once', '14:00'])).toMatch(/--once like 2026-10-25@14:00/)
    expect(parseError(['edit', '1', '--after', '2d'])).toMatch(/--after like 30m/)
    expect(parseError(['edit', '1', '--once', '2026-10-25@14:00', '--after', '2h'])).toMatch(
      /only one/
    )
  })

  it('a task name with spaces given without quotes is the run of words before an option or --, and a word after an option that follows the name is still refused', () => {
    expect(parseCronArgs(['run', 'nightly', 'tests'])).toEqual({
      ok: true,
      value: { sub: 'run', ref: 'nightly tests', patch: {} }
    })
    expect(parseCronArgs(['edit', 'nightly', 'tests', '--daily', '03:00'])).toEqual({
      ok: true,
      value: {
        sub: 'edit',
        ref: 'nightly tests',
        patch: { schedule: { kind: 'daily', at: '03:00' } }
      }
    })
    expect(parseCronArgs(['edit', 'nightly', 'tests', '--', 'Run', 'it'])).toEqual({
      ok: true,
      value: { sub: 'edit', ref: 'nightly tests', patch: { task: 'Run it' } }
    })
    expect(parseError(['edit', 'nightly', '--daily', '03:00', 'tests'])).toMatch(
      /did not expect "tests"/
    )
  })

  it('a malformed command is refused with a reason, before anything is saved', () => {
    expect(parseError([])).toMatch(/say what to do/)
    expect(parseError(['make'])).toMatch(/no "make" command/)
    expect(parseError(['edit', '1', '--colour', 'red'])).toMatch(/no --colour option/)
    expect(parseError(['edit', '1', '--model'])).toMatch(/--model needs a value/)
    expect(parseError(['edit', '1', '--model', '--', 'x'])).toMatch(/--model needs a value/)
    expect(parseError(['edit', '1', '--daily', '09:00', '--every', '2h'])).toMatch(/only one/)
    expect(parseError(['edit', '1', '--every', '30s'])).toMatch(/--every like 30m/)
    expect(parseError(['edit', '1', '--weekly', 'mon,funday@09:00'])).toMatch(
      /"funday" is not a day/
    )
    expect(parseError(['edit', '1', '--weekly', 'mon'])).toMatch(/--weekly like/)
    expect(parseError(['edit', '1', '--backend', 'gemini'])).toMatch(/claude, codex or agy/)
    expect(parseError(['edit', '1', '--effort', 'huge'])).toMatch(/--effort is one of/)
    expect(parseError(['edit', '1', '--permission', 'root'])).toMatch(/--permission is one of/)
    expect(parseError(['edit', '1', '--when-done', 'quit'])).toMatch(/--when-done is one of/)
    expect(parseError(['edit', '1'])).toMatch(/say what to change/)
    expect(parseError(['edit', '--daily', '09:00'])).toMatch(/say which task/)
    expect(parseError(['show', '1', '--daily', '09:00'])).toMatch(/takes no options/)
    expect(parseError(['list', 'extra'])).toMatch(/did not expect "extra"/)
    expect(parseError(['add', '--daily', '09:00', '--', 'x'])).toMatch(/--name/)
    expect(parseError(['add', '--name', 'n', '--', 'x'])).toMatch(/when it runs/)
    expect(parseError(['add', '--name', 'n', '--daily', '09:00'])).toMatch(/after --/)
    expect(parseError(['add', '--name', 'n', '--daily', '09:00', 'Run it'])).toMatch(
      /did not expect "Run it"/
    )
  })
})

describe('koloft cron: changing tasks', () => {
  it('edit changes only the parts given and keeps model, effort, permission, when done, task and off state', async () => {
    const kept = job({
      model: 'opus',
      effort: 'max',
      permission: 'skipAll',
      autoClose: true,
      enabled: false
    })
    const c = cron([kept])
    const reply = await c.run('edit', 'nightly', '--daily', '03:00')
    expect(reply.exit).toBe(0)
    expect(c.runner.state().jobs[0]).toMatchObject({
      id: 'j1',
      name: 'nightly',
      task: 'Run the tests',
      schedule: { kind: 'daily', at: '03:00' },
      model: 'opus',
      effort: 'max',
      permission: 'skipAll',
      autoClose: true,
      enabled: false
    })
    await c.run('edit', 'nightly', '--when-done', 'open')
    expect('autoClose' in c.runner.state().jobs[0]).toBe(false)
  })

  it('saves an --effort as given, never refusing or dropping one, as the run checks it against the accounts’ lists', async () => {
    const c = cron([job({ backend: 'agy', effort: 'xhigh' })], { backend: 'agy' })
    expect(
      (await c.run('add', '--name', 'n2', '--daily', '04:00', '--effort', 'medium', '--', 'Go'))
        .exit
    ).toBe(0)
    expect(c.runner.state().jobs.find((j) => j.name === 'n2')).toMatchObject({ effort: 'medium' })
    expect((await c.run('edit', 'nightly', '--name', 'renamed')).exit).toBe(0)
    expect(c.runner.state().jobs[0]).toMatchObject({ name: 'renamed', effort: 'xhigh' })
    expect(
      (await c.run('edit', 'renamed', '--model', 'gemini-4-argon-low', '--effort', 'high')).exit
    ).toBe(0)
    expect(c.runner.state().jobs[0]).toMatchObject({ model: 'gemini-4-argon-low', effort: 'high' })
  })

  it('takes xhigh for Gemini 4 Neon', async () => {
    const c = cron([job({ backend: 'agy' })], { backend: 'agy' })
    expect(
      (await c.run('edit', 'nightly', '--model', 'gemini-4-neon', '--effort', 'xhigh')).exit
    ).toBe(0)
    expect(c.runner.state().jobs[0]).toMatchObject({ model: 'gemini-4-neon', effort: 'xhigh' })
  })

  it('takes medium for Gemini 4 Carbon', async () => {
    const c = cron([job({ backend: 'agy' })], { backend: 'agy' })
    expect(
      (await c.run('edit', 'nightly', '--model', 'gemini-4-carbon', '--effort', 'medium')).exit
    ).toBe(0)
    expect(c.runner.state().jobs[0]).toMatchObject({ model: 'gemini-4-carbon', effort: 'medium' })
  })

  it('reaches only the caller workspace: another workspace’s task is neither listed nor found by name or number', async () => {
    const c = cron([job({ id: 'other', workspacePath: ELSEWHERE, name: 'theirs' })])
    const listed = await c.run('list')
    expect(listed.text).not.toMatch(/theirs/)
    expect((await c.run('rm', 'theirs')).exit).not.toBe(0)
    expect((await c.run('off', '1')).exit).not.toBe(0)
    expect(c.runner.state().jobs[0]).toMatchObject({ id: 'other', enabled: true })
  })

  it('--workspace reaches another workspace’s tasks, also from a session with no workspace of its own like the butler', async () => {
    const c = cron([job({ id: 'other', workspacePath: ELSEWHERE, name: 'theirs' })], {
      pinnedWorkspaceOf: () => undefined
    })
    expect((await c.run('list', '--workspace', 'elsewhere')).text).toMatch(/theirs/)
    expect((await c.run('off', 'theirs', '--workspace', 'elsewhere')).exit).toBe(0)
    expect(c.runner.state().jobs[0]).toMatchObject({ id: 'other', enabled: false })
    expect(await c.run('list', '--workspace', 'nowhere')).toEqual({
      text: 'koloft cron: no workspace "nowhere"',
      exit: 1
    })
  })

  it('refuses every command while the workspace is not pinned', async () => {
    const c = cron([job()], { pinnedWorkspaceOf: () => undefined })
    expect(await c.run('list')).toEqual({ text: CRON_NEEDS_A_WORKSPACE, exit: 1 })
    expect(CRON_NEEDS_A_WORKSPACE).toMatch(new RegExp(`^${NOT_PINNED} .*--workspace`))
  })

  it('add saves an enabled task in the caller workspace on "Same as my other sessions" whatever its backend, and toasts who did it', async () => {
    const c = cron([], { backend: 'codex' })
    const reply = await c.run('add', '--name', 'lint', '--every', '2h', '--', 'Run lint')
    expect(reply.exit).toBe(0)
    expect(c.runner.state().jobs[0]).toMatchObject({
      workspacePath: HERE,
      name: 'lint',
      task: 'Run lint',
      backend: 'codex',
      permission: 'same',
      enabled: true
    })
    expect(c.toasts).toEqual([expect.stringMatching(/Fix login.*lint/)])
  })

  it('a value the task dialog would reject comes back as that same error, and nothing is saved', async () => {
    const c = cron([])
    const reply = await c.run('add', '--name', 'lint', '--daily', '9am', '--', 'Run lint')
    expect(reply).toMatchObject({ exit: 1, text: expect.stringMatching(/Use a time like 09:00/) })
    expect(c.runner.state().jobs).toEqual([])
    expect(c.toasts).toEqual([])
  })

  it('rm, on and off change the task and each shows a toast naming the session and the task', async () => {
    const c = cron([job(), job({ id: 'j2', name: 'weekly' })])
    await c.run('off', '2')
    expect(c.runner.state().jobs[1].enabled).toBe(false)
    await c.run('on', 'weekly')
    expect(c.runner.state().jobs[1].enabled).toBe(true)
    await c.run('rm', 'nightly')
    expect(c.runner.state().jobs.map((j) => j.id)).toEqual(['j2'])
    expect(c.toasts).toEqual([
      expect.stringMatching(/Fix login.*weekly/),
      expect.stringMatching(/Fix login.*weekly/),
      expect.stringMatching(/Fix login.*nightly/)
    ])
  })

  it('a once task whose time has passed is not switched on, and says how to give it a new time; editing in a new time switches it on', async () => {
    const c = cron([
      job({ schedule: { kind: 'once', date: '2026-09-02', at: '09:00' }, enabled: false })
    ])
    const reply = await c.run('on', '1')
    expect(reply).toMatchObject({ exit: 1, text: expect.stringMatching(/edit 1 --once/) })
    expect(c.runner.state().jobs[0].enabled).toBe(false)
    expect((await c.run('edit', '1', '--name', 'Renamed')).exit).toBe(0)
    expect(c.runner.state().jobs[0]).toMatchObject({ name: 'Renamed', enabled: false })
    expect((await c.run('edit', '1', '--once', '2026-09-03@09:00')).exit).toBe(0)
    expect(c.runner.state().jobs[0].enabled).toBe(true)
  })

  it('finds a task whose name has spaces by its unquoted words, not a task named by only the first of them', async () => {
    const c = cron([job({ name: 'Nightly' }), job({ id: 'j2', name: 'Nightly tests' })])
    expect((await c.run('show', 'Nightly', 'tests')).text).toMatch(/^2\. Nightly tests\nId: j2/)
  })

  it.each([
    ['for want of an account', 'no-account', 'the reason the account check gave'],
    ['as its machine does not answer', 'unreachable', 'devbox cannot be reached: ssh timed out'],
    ['because no account has its model', 'model', 'No Codex account has Luna (set in: this task)'],
    ['as its folder is gone', 'folder-missing', 'the folder is missing: /srv/app on devbox'],
    ['as its worktree could not be made', 'failed', 'fatal: No space left on device']
  ] as const)('run refused %s answers with the real reason', async (_case, reason, why) => {
    const c = cron([job()])
    vi.spyOn(c.runner, 'runNow').mockResolvedValue({ ok: false, reason, why })
    const reply = await c.run('run', '1')
    expect(reply).toMatchObject({ exit: 1, text: `koloft cron: nightly did not start: ${why}` })
    expect(reply.text).not.toContain('exited before it started')
  })

  it('a bad command line exits with the usage code', async () => {
    expect((await cron([]).run('add')).exit).toBe(EXIT_USAGE)
  })

  it('an unknown or missing subcommand is answered with the subcommands there are, exit code 2', async () => {
    expect(await cron([]).run('frob')).toEqual({
      exit: 2,
      text: 'koloft cron: there is no "frob" command: use list, show, add, edit, rm, on, off, run. Run "koloft help" to see how.'
    })
    expect(await cron([]).run()).toEqual({
      exit: 2,
      text: 'koloft cron: say what to do: use list, show, add, edit, rm, on, off, run. Run "koloft help" to see how.'
    })
  })
})

describe('koloft cron: one-time tasks that ran and left the list', () => {
  const ran = (id: string, name: string, over: Partial<CronJob> = {}): CronJob =>
    job({
      id,
      name,
      schedule: { kind: 'once', date: '2026-09-02', at: '09:00' },
      enabled: false,
      leftTheList: true,
      history: [
        { dueAt: new Date(2026, 8, 2, 9, 0).getTime(), state: 'finished', sessionId: `s-${id}` }
      ],
      ...over
    })

  it('list leaves them out while every other task keeps the number it had, and the number of one that left still finds it, so a number read before it ran never means another task', async () => {
    const c = cron([
      job({ name: 'first' }),
      ran('gone', 'one shot'),
      job({ id: 'j3', name: 'second' })
    ])
    const { text } = await c.run('list')
    expect(text.split('\n').map((l) => l.split(' · ')[0])).toEqual(['1. first', '3. second'])
    expect((await c.run('show', '2')).text).toMatch(/^2\. one shot\nId: gone\n/)
    expect((await c.run('edit', '3', '--name', 'renamed')).text).toMatch(
      /^Changed task 3\. renamed/
    )
    expect(await c.run('rm', '2')).toEqual({
      text: 'Removed one shot and its history.',
      exit: 0
    })
  })

  it('show, run, edit and rm still find one by its name or its id; a new time puts it back on the list, and rm says its history goes too', async () => {
    const c = cron([job({ name: 'first' }), ran('gone', 'one shot'), ran('again', 'second shot')])
    for (const ref of ['one shot', 'gone'])
      expect((await c.run('show', ref)).text).toMatch(/\nId: gone\n[^]*session s-gone/)
    const runNow = vi.spyOn(c.runner, 'runNow').mockResolvedValue({ ok: true })
    await c.run('run', 'one shot')
    await c.run('run', 'gone')
    expect(runNow.mock.calls).toEqual([['gone'], ['gone']])

    expect((await c.run('edit', 'again', '--once', '2026-09-03@09:00')).text).toMatch(
      /^Changed task 3\. second shot/
    )
    expect((await c.run('list')).text).toMatch(/\n3\. second shot · /)

    expect(await c.run('rm', 'one shot')).toEqual({
      text: 'Removed one shot and its history.',
      exit: 0
    })
    expect(c.runner.state().jobs.map((j) => j.id)).toEqual(['j1', 'again'])
  })

  it('a name also on the list means the listed task; shared only by several that left, it is refused with the id of each, newest first', async () => {
    const twice = [ran('older', 'report'), ran('newer', 'report')]
    const c = cron([...twice, job({ id: 'listed', name: 'report' })])
    expect((await c.run('show', 'report')).text).toMatch(/\nId: listed\n/)

    const refused = await cron(twice).run('rm', 'report')
    expect(refused.exit).toBe(1)
    expect(refused.text).toMatch(/newer, older/)
    expect((await cron(twice).run('show', 'older')).text).toMatch(/\nId: older\n/)
  })
})

describe('koloft cron: printing tasks', () => {
  it('list gives one line per task with number, name, schedule, on or off, next run and last result', () => {
    const text = formatList(
      [
        job({ history: [{ dueAt: new Date(2026, 8, 2, 2, 0).getTime(), state: 'closed' }] }),
        job({ id: 'j2', name: 'weekly', enabled: false })
      ],
      [],
      NOW
    )
    const [first, second] = text.split('\n')
    expect(first).toMatch(
      /^1\. nightly · Every day at 2:00 · on · next tomorrow 02:00 · last run today 02:00/
    )
    expect(second).toMatch(/^2\. weekly · .* · off · .*never run/)
  })

  it('list names an earlier run still open after the last result', () => {
    const text = formatList(
      [job({ history: [{ dueAt: new Date(2026, 8, 2, 9, 30).getTime(), state: 'finished' }] })],
      [
        {
          jobId: 'j1',
          tabId: 't1',
          state: 'done',
          dueAt: new Date(2026, 8, 2, 9, 0).getTime(),
          startedAt: new Date(2026, 8, 2, 9, 0).getTime()
        }
      ],
      NOW
    )
    expect(text).toMatch(
      / · last run today 09:30 · done — closed itself · earlier run today 09:00 · done — waiting for you$/
    )
  })

  it('show prints the task, its settings and its recent runs, each with its full local time and the session it ran in', () => {
    const text = formatShow(
      job({
        model: 'opus',
        task: 'Run the tests\nand report',
        history: [
          {
            dueAt: new Date(2026, 8, 2, 2, 0).getTime(),
            state: 'failed',
            note: 'no usable account'
          },
          {
            dueAt: new Date(2026, 8, 1, 2, 0).getTime(),
            state: 'skipped',
            count: 2,
            until: new Date(2026, 8, 1, 3, 0).getTime()
          },
          {
            dueAt: new Date(2025, 11, 31, 2, 0).getTime(),
            state: 'finished',
            sessionId: 'codex:%2Fhome%2Fcodex:s-1'
          }
        ]
      }),
      1,
      [],
      NOW
    )
    expect(text).toContain('Id: j1')
    expect(text).toContain('opus')
    expect(text).toContain('When done: open')
    expect(text).toContain('    Run the tests\n    and report')
    const zone = '[+-]\\d\\d:\\d\\d'
    const runs = text.split('Recent runs:\n')[1].split('\n')
    expect(runs[0]).toMatch(
      new RegExp(`^ {4}2026-09-02T02:00${zone} · Could not start — no usable account$`)
    )
    expect(runs[1]).toMatch(
      new RegExp(`^ {4}2026-09-01T02:00${zone} → 2026-09-01T03:00${zone} · Skipped 2 times`)
    )
    expect(runs[2]).toMatch(
      new RegExp(`^ {4}2025-12-31T02:00${zone} · session s-1 · Done — closed itself$`)
    )
  })

  it('show prints the newest 20 past runs of a task that keeps more', () => {
    const history: CronJob['history'] = Array.from({ length: 30 }, (_, i) => ({
      dueAt: new Date(2026, 8, 2, 9, 59 - i).getTime(),
      state: 'closed'
    }))
    const runs = formatShow(job({ history }), 1, [], NOW).split('Recent runs:\n')[1].split('\n')
    expect(runs).toHaveLength(20)
    expect(runs[0]).toContain('T09:59')
    expect(runs[19]).toContain('T09:40')
  })
})
