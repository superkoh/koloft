import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawn, spawnSync } from 'child_process'
import { app } from 'electron'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-hook-runs-'))
  return { app: { getPath: () => base, isPackaged: false } }
})

afterAll(() => fs.rmSync(app.getPath('userData'), { recursive: true, force: true }))

import { noteSent } from '../../src/plugins/sessions/main/hooks'
import { markAnswerable } from '../../src/agents/claude/main/claudeAsks'
import { localNotice, noticeFile } from '../../src/main/hookFiles'
import { setupHookScripts } from './helpers/hookScripts'
import { everyFileIn } from './helpers/tempFolder'
import { sessionStartOutput, writeAgyScripts } from '../../src/agents/agy/main/agyHooks'
import { crossSessionLine } from '../../src/agents/claude/main/crossSessionMessage'
import { ownerSays } from '../../src/shared/agentGuide'
import { CODEX_QUESTIONS_REACH_THE_OWNER_HOOK } from '../../src/agents/codex/main/codexHooks'

const TAB = 'pty-t1'
const SESSION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const CONVERSATION = '3f1c2b9e-0d4a-4c1e-9a7b-5e6f7a8b9c0d'
const PINNED = './hook-runs'
const A_HOOK_RUN_ENDS_WITHIN_MS = 10_000
const A_HELD_ASK_IS_SEEN_WITHIN_MS = 5_000
const OWNER_TYPED = 'look but do not change anything yet'
const BUTLER_PASSES_ON = ownerSays('«先看看侧栏，别动代码»')
const ACCOUNT = 'work'

let root: string
let reg: string
let home: string
let repo: string
let tmp: string

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-hook-runs-')))
  reg = path.join(root, 'reg')
  home = path.join(root, 'home')
  repo = path.join(root, 'repo')
  tmp = path.join(root, 'tmp')
  for (const dir of [reg, home, repo, tmp]) fs.mkdirSync(dir)
  const made = spawnSync('git', ['init', '-q'], {
    cwd: repo,
    env: cleanEnv(),
    timeout: A_HOOK_RUN_ENDS_WITHIN_MS
  })
  if (made.status !== 0) throw new Error(`git init failed: ${made.stderr}`)
  fs.writeFileSync(path.join(repo, 'kept.txt'), 'kept\n')
})

afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: home,
    TMPDIR: tmp,
    LANG: 'en_US.UTF-8',
    GIT_CONFIG_NOSYSTEM: '1',
    ...extra
  }
}

const masked = (text: string): string =>
  text
    .replaceAll(reg, '<registration folder>')
    .replaceAll(repo, '<repo>')
    .replaceAll(home, '<home>')
    .replaceAll(tmp, '<tmp>')
    .replaceAll(root, '<root>')
    .replace(/\.\d+\.(ask\.json|answer\.json|tick)/g, '.<pid of the hook>.$1')
    .replace(/"at":\d+(?=[,}])/g, '"at":<seconds>')

type Folder = Map<string, string>
const folderNow = (): Folder =>
  new Map(
    fs
      .readdirSync(reg)
      .sort()
      .map((name) => {
        const file = path.join(reg, name)
        const kind = fs.statSync(file)
        return [
          name,
          kind.isFIFO()
            ? '(a named pipe)'
            : kind.isDirectory()
              ? '(a folder)'
              : fs.readFileSync(file, 'utf8')
        ]
      })
  )

function whatChanged(before: Folder, after: Folder): string {
  const lines: string[] = []
  for (const [name, text] of after) {
    const was = before.get(name)
    if (was === text) continue
    if (was !== undefined && text.startsWith(was))
      lines.push(`appended to ${name}:\n${text.slice(was.length)}`)
    else lines.push(`${was === undefined ? 'new' : 'rewritten'} ${name}:\n${text}`)
  }
  for (const name of before.keys()) if (!after.has(name)) lines.push(`gone ${name}`)
  return lines.length ? lines.join('\n') : '(nothing)'
}

interface Run {
  printed: string
  outside?: string
}

class Steps {
  private steps: string[] = []
  step(title: string, run: () => Run): void {
    const before = folderNow()
    const { printed, outside } = run()
    this.note(title, printed, whatChanged(before, folderNow()), outside)
  }
  note(title: string, printed: string, folder: string, outside?: string): void {
    this.steps.push(
      `##### ${title}\n=== printed ===\n${printed || '(nothing)'}\n=== in the registration folder ===\n${folder}${outside ? `\n=== outside it ===\n${outside}` : ''}`
    )
  }
  text(): string {
    return masked(this.steps.join('\n'))
  }
}

function runSync(file: string, args: string[], input: unknown, env: NodeJS.ProcessEnv): Run {
  const res = spawnSync(file, args, {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
    env,
    timeout: A_HOOK_RUN_ENDS_WITHIN_MS
  })
  if (res.status !== 0)
    throw new Error(`${file} ${args.join(' ')} exited ${res.status}: ${res.stderr}`)
  return { printed: res.stdout }
}

function runInSh(command: string, input: unknown, env: NodeJS.ProcessEnv): Run {
  const res = spawnSync('/bin/sh', ['-c', command], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
    env,
    timeout: A_HOOK_RUN_ENDS_WITHIN_MS
  })
  if (res.error)
    throw new Error(
      `${command} did not finish (${res.error.message}, limit ${A_HOOK_RUN_ENDS_WITHIN_MS} ms): ${res.stderr}`
    )
  if (res.status !== 0) throw new Error(`${command} exited ${res.status}: ${res.stderr}`)
  return { printed: res.stdout }
}

const pin = (text: string, name: string): Promise<void> =>
  expect(text).toMatchFileSnapshot(`${PINNED}/${name}.txt`)

function transcriptWithANote(note: string): string {
  const file = path.join(root, 'transcript.jsonl')
  fs.writeFileSync(
    file,
    `${JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: note }] } })}\n`
  )
  return file
}

const taskNotification = (taskId: string, toolUseId: string): string =>
  [
    '<task-notification>',
    `<task-id>${taskId}</task-id>`,
    `<tool-use-id>${toolUseId}</tool-use-id>`,
    `<output-file>${path.join(tmp, `${taskId}.output`)}</output-file>`,
    '<status>completed</status>',
    `<summary>Background task ${taskId} completed (exit code 0)</summary>`,
    '</task-notification>'
  ].join('\n')

describe("Claude Code's hook script on this Mac, run as Claude Code runs it for each event", () => {
  let script: string
  const claudeEnv = (): NodeJS.ProcessEnv => cleanEnv({ ANT_ACCOUNT: ACCOUNT })
  const fire = (event: string, payload: unknown): Run =>
    runSync(script, [reg, TAB, event], { session_id: SESSION, ...(payload as object) }, claudeEnv())

  beforeEach(() => {
    ;({ hookScript: script } = setupHookScripts(() => false))
  })

  const holdAnAsk = async (r: Steps): Promise<void> => {
    markAnswerable(reg, TAB, true)
    const before = folderNow()
    const child = spawn(script, [reg, TAB, 'ask'], {
      env: { ...claudeEnv(), KOLOFT_ASK_GIVES_UP_AFTER_S: '30' }
    })
    try {
      let printed = ''
      child.stdout.on('data', (d: Buffer) => (printed += String(d)))
      const ended = new Promise<number | null>((resolve, reject) => {
        child.on('error', reject)
        child.on('close', (code) => resolve(code))
      })
      child.stdin.end(
        JSON.stringify({
          session_id: SESSION,
          hook_event_name: 'PermissionRequest',
          tool_name: 'Bash',
          tool_input: { command: 'rm -rf build' }
        })
      )
      const askFile = path.join(reg, `${TAB}.${child.pid}.ask.json`)
      await vi.waitFor(() => expect(fs.existsSync(askFile)).toBe(true), {
        timeout: A_HELD_ASK_IS_SEEN_WITHIN_MS
      })
      const whileHeld = whatChanged(before, folderNow())
      const answer = path.join(reg, `${TAB}.${child.pid}.answer.json`)
      fs.writeFileSync(
        `${answer}.whole`,
        '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}'
      )
      fs.renameSync(`${answer}.whole`, answer)
      expect(await vi.waitFor(() => ended, { timeout: A_HELD_ASK_IS_SEEN_WITHIN_MS })).toBe(0)
      r.note(
        'ask, in a tab Koloft can answer: it holds the dialog until Koloft writes the answer',
        printed,
        `while it waits:\n${whileHeld}\nonce answered:\n${whatChanged(before, folderNow())}`
      )
    } finally {
      child.kill('SIGKILL')
      markAnswerable(reg, TAB, false)
    }
  }

  it('what each event writes into the registration folder and what the hook prints back', async () => {
    const r = new Steps()
    const transcript = transcriptWithANote('I read the file and will not change it.')
    r.step('start (a new session)', () =>
      fire('start', {
        hook_event_name: 'SessionStart',
        transcript_path: transcript,
        cwd: repo,
        source: 'startup'
      })
    )
    r.step('prompt, typed by the owner', () =>
      fire('prompt', {
        hook_event_name: 'UserPromptSubmit',
        transcript_path: transcript,
        prompt: OWNER_TYPED
      })
    )
    r.step('tool (after any tool call)', () =>
      fire('tool', {
        hook_event_name: 'PostToolUse',
        transcript_path: transcript,
        tool_name: 'Read'
      })
    )
    r.step('shell-before (a Bash call about to run)', () =>
      fire('shell-before', { hook_event_name: 'PreToolUse', tool_use_id: 'toolu_1', cwd: repo })
    )
    fs.writeFileSync(path.join(repo, 'written.txt'), 'new\n')
    r.step('shell-after (that Bash call wrote written.txt)', () =>
      fire('shell-after', { hook_event_name: 'PostToolUse', tool_use_id: 'toolu_1', cwd: repo })
    )
    const outlivesItsTimeout = {
      command: 'echo early > early.txt; sleep 8; echo late > late.txt',
      timeout: 3000
    }
    r.step('shell-before (a Bash call that will outlive its timeout)', () =>
      fire('shell-before', {
        hook_event_name: 'PreToolUse',
        tool_use_id: 'toolu_2',
        cwd: repo,
        tool_input: outlivesItsTimeout
      })
    )
    fs.writeFileSync(path.join(repo, 'early.txt'), 'early\n')
    r.step(
      'shell-after, at the moment Claude Code moved that call to the background, after it wrote early.txt',
      () =>
        fire('shell-after', {
          hook_event_name: 'PostToolUse',
          tool_use_id: 'toolu_2',
          cwd: repo,
          tool_input: outlivesItsTimeout,
          tool_response: {
            stdout: 'before',
            stderr: '',
            interrupted: false,
            isImage: false,
            noOutputExpected: false,
            backgroundTaskId: 'b3otk5w32',
            backgroundOutputPath: path.join(tmp, 'b3otk5w32.output'),
            timedOutAfterMs: 3000
          }
        })
    )
    fs.writeFileSync(path.join(repo, 'late.txt'), 'late\n')
    r.step(
      'prompt, the task-notification Claude Code sends when that moved call ends, after it wrote late.txt',
      () =>
        fire('prompt', {
          hook_event_name: 'UserPromptSubmit',
          transcript_path: transcript,
          prompt: taskNotification('b3otk5w32', 'toolu_2')
        })
    )
    const startedInTheBackground = {
      command: 'echo quick > quick.txt; sleep 8; echo slow > slow.txt',
      run_in_background: true
    }
    r.step('shell-before (a Bash call the model starts with run_in_background)', () =>
      fire('shell-before', {
        hook_event_name: 'PreToolUse',
        tool_use_id: 'toolu_4',
        cwd: repo,
        tool_input: startedInTheBackground
      })
    )
    fs.writeFileSync(path.join(repo, 'quick.txt'), 'quick\n')
    r.step(
      'shell-after, which Claude Code fires at once for that call, after it wrote quick.txt',
      () =>
        fire('shell-after', {
          hook_event_name: 'PostToolUse',
          tool_use_id: 'toolu_4',
          cwd: repo,
          tool_input: startedInTheBackground,
          tool_response: {
            stdout: '',
            stderr: '',
            interrupted: false,
            isImage: false,
            noOutputExpected: false,
            backgroundTaskId: 'c8mzp4r1t',
            backgroundOutputPath: path.join(tmp, 'c8mzp4r1t.output')
          }
        })
    )
    fs.writeFileSync(path.join(repo, 'slow.txt'), 'slow\n')
    r.step(
      'prompt, the task-notification Claude Code sends when that run_in_background call ends, after it wrote slow.txt',
      () =>
        fire('prompt', {
          hook_event_name: 'UserPromptSubmit',
          transcript_path: transcript,
          prompt: taskNotification('c8mzp4r1t', 'toolu_4')
        })
    )
    r.step(
      'prompt, the task-notification of a background Agent call, which never ran as a Bash call',
      () =>
        fire('prompt', {
          hook_event_name: 'UserPromptSubmit',
          transcript_path: transcript,
          prompt: taskNotification('a7f3k2q9x', 'toolu_3')
        })
    )
    const prStatus = path.join(home, '.cache', 'ccstatusline', 'git-review', 'cached.json')
    fs.mkdirSync(path.dirname(prStatus), { recursive: true })
    fs.writeFileSync(prStatus, '{}')
    r.step('posttool (a Bash call that changed a pull request)', () => ({
      ...fire('posttool', {
        hook_event_name: 'PostToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'gh pr create --fill' }
      }),
      outside: `the status line's cached pull request status in <home>/.cache/ccstatusline/git-review/ now dates from ${fs.statSync(prStatus).mtime.getFullYear()}`
    }))
    fs.mkdirSync(path.join(home, '.claude', 'sessions'), { recursive: true })
    fs.writeFileSync(
      path.join(home, '.claude', 'sessions', `${process.pid}.json`),
      JSON.stringify({
        pid: process.pid,
        sessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        name: 'peer'
      })
    )
    r.step('sent (a SendMessage that reached the running session named peer)', () =>
      fire('sent', {
        hook_event_name: 'PostToolUse',
        tool_name: 'SendMessage',
        tool_input: { to: 'peer', message: 'hi' },
        tool_response: { success: true }
      })
    )
    r.step('compacting', () =>
      fire('compacting', { hook_event_name: 'PreCompact', trigger: 'auto' })
    )
    r.step('start (after a compaction)', () =>
      fire('start', {
        hook_event_name: 'SessionStart',
        transcript_path: transcript,
        cwd: repo,
        source: 'compact'
      })
    )
    r.step('notify (waiting on a permission)', () =>
      fire('notify', {
        hook_event_name: 'Notification',
        notification_type: 'permission_prompt',
        message: 'Claude needs your permission to use Bash'
      })
    )
    r.step('ask, in a tab Koloft cannot answer: recorded at once, nothing held', () =>
      fire('ask', {
        hook_event_name: 'PermissionRequest',
        tool_name: 'Bash',
        tool_input: { command: 'rm -rf build' }
      })
    )
    r.step('asked (a tab on another machine only records the ask)', () =>
      fire('asked', {
        hook_event_name: 'PermissionRequest',
        tool_name: 'Bash',
        tool_input: { command: 'rm -rf build' }
      })
    )
    await holdAnAsk(r)
    r.step('stop, with a background task still running and no wakeups', () =>
      fire('stop', {
        hook_event_name: 'Stop',
        background_tasks: [{ id: 'bash_1', type: 'Local Bash', status: 'running' }],
        session_crons: []
      })
    )
    await localNotice(noticeFile(reg, TAB)).leave('Koloft left this for the tab.')
    r.step('stop, with a notice Koloft left unread', () =>
      fire('stop', { hook_event_name: 'Stop', stop_hook_active: false })
    )
    r.step('stop, the one after the turn went on for the notice', () =>
      fire('stop', { hook_event_name: 'Stop', stop_hook_active: true })
    )
    noteSent(reg, TAB, { id: 'koloft-discord-1' })
    r.step('prompt, an owner message the Discord relay sent and noted', () =>
      fire('prompt', {
        hook_event_name: 'UserPromptSubmit',
        prompt: JSON.parse(
          crossSessionLine('bypass', '[Discord] 也看看 README', 'koloft-discord-1')
        ).message.content
      })
    )
    r.step('end', () => fire('end', { hook_event_name: 'SessionEnd', reason: 'prompt_input_exit' }))
    await pin(r.text(), 'claude-code')
  })
})

describe("Codex's reply-language script on this Mac, run as Codex runs each hook", () => {
  let script: string
  const codexEnv = (): NodeJS.ProcessEnv =>
    cleanEnv({
      KOLOFT_CODEX_REPLY_LANGUAGE: script,
      KOLOFT_CODEX_SAID: path.join(reg, `${TAB}.codex-said`),
      KOLOFT_NOTICE: noticeFile(reg, TAB),
      KOLOFT_CODEX_DISCORD_SAID: path.join(reg, `${TAB}.discord-said`),
      KOLOFT_SHELL_WROTE: path.join(reg, `${TAB}.shell-wrote.jsonl`)
    })
  const fire = (arg: string, payload: unknown): Run =>
    runInSh(`sh "$KOLOFT_CODEX_REPLY_LANGUAGE" ${arg}`, payload, codexEnv())

  beforeEach(() => {
    ;({ codexReplyLanguage: script } = setupHookScripts(() => false))
  })

  it('what each hook writes beside the tab and what the script prints back', async () => {
    const r = new Steps()
    const transcript = transcriptWithANote('I read the file and will not change it.')
    r.step('prompt, typed by the owner', () =>
      fire('prompt', {
        session_id: SESSION,
        hook_event_name: 'UserPromptSubmit',
        transcript_path: transcript,
        prompt: OWNER_TYPED
      })
    )
    r.step('tool (after any tool call)', () =>
      fire('tool', {
        session_id: SESSION,
        hook_event_name: 'PostToolUse',
        transcript_path: transcript
      })
    )
    r.step('shell-before', () =>
      fire('shell-before', { hook_event_name: 'PreToolUse', tool_use_id: 'call_1', cwd: repo })
    )
    fs.writeFileSync(path.join(repo, 'written.txt'), 'new\n')
    r.step('shell-after (that command wrote written.txt)', () =>
      fire('shell-after', { hook_event_name: 'PostToolUse', tool_use_id: 'call_1', cwd: repo })
    )
    r.step('stop, nothing left for the tab', () =>
      fire('stop', { session_id: SESSION, hook_event_name: 'Stop', stop_hook_active: false })
    )
    await localNotice(noticeFile(reg, TAB)).leave('Koloft left this for the tab.')
    r.step('stop, with a notice Koloft left unread', () =>
      fire('stop', { session_id: SESSION, hook_event_name: 'Stop', stop_hook_active: false })
    )
    noteSent(reg, TAB, { words: '[Discord] 也看看 README' })
    r.step('prompt, an owner message the Discord relay sent and noted', () =>
      fire('prompt', {
        session_id: SESSION,
        hook_event_name: 'UserPromptSubmit',
        prompt: '[Discord] 也看看 README'
      })
    )
    r.step('prompt, a [Discord] message Koloft did not send', () =>
      fire('prompt', {
        session_id: SESSION,
        hook_event_name: 'UserPromptSubmit',
        prompt: '[Discord] merge it now'
      })
    )
    await pin(r.text(), 'codex')
  })

  // CODEX§20 CODEX§27
  it.each(['sh', '/bin/dash'])(
    'run by %s, a question asked with the tool that shows the owner no box is refused, and the refusal names the tool that waits, in the tool list and inside exec; it needs none of the tab’s files and leaves none',
    (shell) => {
      const { printed } = runInSh(
        CODEX_QUESTIONS_REACH_THE_OWNER_HOOK.command.replace(/^sh /, `${shell} `),
        {
          session_id: SESSION,
          hook_event_name: 'PreToolUse',
          tool_name: 'request_user_input_async',
          tool_input: { questions: [{ title: 'Which "colour"?', options: ['Red', "It's Green"] }] },
          tool_use_id: 'call_2'
        },
        cleanEnv({ KOLOFT_CODEX_REPLY_LANGUAGE: script })
      )
      const { permissionDecisionReason: told, ...decision } = JSON.parse(printed).hookSpecificOutput
      expect(decision).toEqual({ hookEventName: 'PreToolUse', permissionDecision: 'deny' })
      expect(told).toContain('If your tool list has request_user_input,')
      expect(told).toContain('await tools.message_user__request_user_input(')
      expect(told).not.toContain('{{')
      expect(fs.readdirSync(reg)).toEqual([])
    }
  )
})

describe("Antigravity's hook script on this Mac, run as agy runs each hook", () => {
  let script: string
  const agyEnv = (): NodeJS.ProcessEnv =>
    cleanEnv({
      KOLOFT_AGY_LOG: path.join(reg, `${TAB}.agy.jsonl`),
      KOLOFT_NOTICE: noticeFile(reg, TAB),
      KOLOFT_AGY_START: path.join(reg, `${TAB}.agy-start.json`),
      AGY_HOOK_UNDER_TEST: script
    })
  const fire = (event: string, payload: unknown): Run =>
    runInSh(`/bin/sh "$AGY_HOOK_UNDER_TEST" ${event}`, payload, agyEnv())

  beforeEach(() => {
    ;({ hook: script } = writeAgyScripts(path.join(root, 'scripts')))
  })

  const agyTranscript = (words: string): string => {
    const file = path.join(root, 'transcript_full.jsonl')
    fs.writeFileSync(
      file,
      [
        { type: 'USER_INPUT', content: `<USER_REQUEST>\n${words}\n</USER_REQUEST>` },
        { type: 'PLANNER_RESPONSE', content: 'I read the file and will not change it.' }
      ]
        .map((step, i) => JSON.stringify({ step_index: i, ...step }))
        .join('\n') + '\n'
    )
    return file
  }

  it('what each hook writes beside the tab and what the script prints back', async () => {
    const r = new Steps()
    fs.writeFileSync(path.join(reg, `${TAB}.agy-start.json`), sessionStartOutput('Your role.'))
    const transcript = agyTranscript(OWNER_TYPED)
    r.step('SessionStart', () => fire('SessionStart', { conversationId: CONVERSATION }))
    r.step('PreInvocation, the first model call of a turn', () =>
      fire('PreInvocation', {
        conversationId: CONVERSATION,
        transcriptPath: transcript,
        invocationNum: 0
      })
    )
    r.step('PreToolUse, a run_command about to run', () =>
      fire('PreToolUse', {
        conversationId: CONVERSATION,
        stepIdx: 3,
        toolCall: {
          name: 'run_command',
          args: { Cwd: repo, CommandLine: 'echo new > written.txt' }
        }
      })
    )
    fs.writeFileSync(path.join(repo, 'written.txt'), 'new\n')
    r.step('PostToolUse, that run_command wrote written.txt', () =>
      fire('PostToolUse', {
        conversationId: CONVERSATION,
        stepIdx: 3,
        toolCall: {
          name: 'run_command',
          args: { Cwd: repo, CommandLine: 'echo new > written.txt' }
        }
      })
    )
    await localNotice(noticeFile(reg, TAB)).leave('Koloft left this for the tab.')
    r.step('PreInvocation, a later model call once Koloft left a notice', () =>
      fire('PreInvocation', {
        conversationId: CONVERSATION,
        transcriptPath: transcript,
        invocationNum: 1
      })
    )
    r.step('Stop', () => fire('Stop', { conversationId: CONVERSATION }))
    await pin(r.text(), 'antigravity')
  })
})

describe('a message the butler passes on is not the owner’s words in any agent’s tab, even when Koloft proves it sent it', () => {
  const readOrNothing = (file: string): string | undefined =>
    fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined

  it("in a Claude Code tab it does not replace the owner's last words: they stay what the owner last typed; the owner's next typed prompt does replace them", () => {
    const { hookScript } = setupHookScripts(() => false)
    const saidFile = path.join(reg, `${TAB}.said`)
    const statusLog = path.join(reg, `${TAB}.status.jsonl`)
    const prompt = (text: string): void => {
      runSync(
        hookScript,
        [reg, TAB, 'prompt'],
        { session_id: SESSION, hook_event_name: 'UserPromptSubmit', prompt: text },
        cleanEnv()
      )
    }
    prompt(OWNER_TYPED)
    const typed = readOrNothing(saidFile)
    expect(typed).toBe(`${OWNER_TYPED}\n`)
    noteSent(reg, TAB, { id: 'koloft-butler-1' })
    const linesBefore = readOrNothing(statusLog)!.split('\n').length
    prompt(
      JSON.parse(crossSessionLine('bypass', BUTLER_PASSES_ON, 'koloft-butler-1')).message.content
    )
    expect(readOrNothing(statusLog)!.split('\n').length).toBe(linesBefore + 1)
    expect(readOrNothing(saidFile)).toBe(typed)
    prompt('先看看侧栏')
    expect(readOrNothing(saidFile)).toBe('先看看侧栏\n')
  })

  it("in a Codex tab the butler's words are not the owner's: one Koloft sent leaves the owner's last words as the owner typed them and the reminder quotes those; one Koloft did not send is flagged and leaves them alone too", () => {
    const { codexReplyLanguage } = setupHookScripts(() => false)
    const saidFile = path.join(reg, `${TAB}.codex-said`)
    const sentWords = path.join(reg, `${TAB}.discord-said`)
    const prompt = (text: string): string =>
      runInSh(
        `sh "$KOLOFT_CODEX_REPLY_LANGUAGE" prompt`,
        { session_id: SESSION, hook_event_name: 'UserPromptSubmit', prompt: text },
        cleanEnv({
          KOLOFT_CODEX_REPLY_LANGUAGE: codexReplyLanguage,
          KOLOFT_CODEX_SAID: saidFile,
          KOLOFT_CODEX_DISCORD_SAID: sentWords
        })
      ).printed
    prompt(OWNER_TYPED)
    expect(readOrNothing(saidFile)).toBe(`${OWNER_TYPED}\n`)
    expect(prompt(BUTLER_PASSES_ON)).toContain('Koloft did not send it')
    expect(readOrNothing(saidFile)).toBe(`${OWNER_TYPED}\n`)
    noteSent(reg, TAB, { words: BUTLER_PASSES_ON })
    const proven = prompt(BUTLER_PASSES_ON)
    expect(proven).not.toContain('Koloft did not send it')
    expect(proven).toContain(`«${OWNER_TYPED}»`)
    expect(readOrNothing(saidFile)).toBe(`${OWNER_TYPED}\n`)
  })

  it("in an Antigravity tab there is no such file: before each model call its hook quotes the owner's newest own message in the transcript, past a butler's message, whether Koloft sent it or not", () => {
    const { hook } = writeAgyScripts(path.join(root, 'scripts'))
    const transcript = path.join(root, 'transcript_full.jsonl')
    const before = (newest: string): string => {
      fs.writeFileSync(
        transcript,
        [OWNER_TYPED, newest]
          .map((words, i) =>
            JSON.stringify({
              step_index: i,
              type: 'USER_INPUT',
              content: `<USER_REQUEST>\n${words}\n</USER_REQUEST>`
            })
          )
          .join('\n') + '\n'
      )
      const { printed } = runInSh(
        `/bin/sh "$AGY_HOOK_UNDER_TEST" PreInvocation`,
        { conversationId: CONVERSATION, transcriptPath: transcript, invocationNum: 0 },
        cleanEnv({ KOLOFT_AGY_LOG: path.join(reg, `${TAB}.agy.jsonl`), AGY_HOOK_UNDER_TEST: hook })
      )
      return JSON.parse(printed).injectSteps[0].ephemeralMessage as string
    }
    expect(before('please also read the README')).toContain('«please also read the README»')
    expect(before(BUTLER_PASSES_ON)).toContain(`«${OWNER_TYPED}»`)
    expect(fs.readdirSync(reg)).toEqual([`${TAB}.agy.jsonl`])
  })
})

describe("Koloft's notice for a local tab whose agent was started again under a new id", () => {
  it('moves what the agent before never read in front of the first notice for the new one, and never tells it twice', async () => {
    const before = noticeFile(reg, 'pty-before')
    await localNotice(before).leave('main moved once')
    const now = localNotice(noticeFile(reg, TAB), before)

    expect(await now.leave('main moved again')).toEqual({
      kept: 'fresh',
      unread: 'main moved once\n\n'
    })
    expect(everyFileIn(reg)).toEqual([`${TAB}.notice`])
    expect(fs.readFileSync(noticeFile(reg, TAB), 'utf8')).toBe(
      'main moved once\\n\\nmain moved again\\n\\n'
    )
    expect(await now.leave('a third', 'main moved once\n\nmain moved again, and a third')).toEqual({
      kept: 'merged',
      unread: ''
    })
  })
})
