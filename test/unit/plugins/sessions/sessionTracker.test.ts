import { describe, it, expect, beforeAll, afterAll, afterEach, onTestFinished, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import type { ClaudeSessionInfo as SessionInfo } from '../../../../src/agents/claude/main/claudeSessionInfo'
import { encodeCwd } from '@shared/cwdKey'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-run-state-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

type SessionTracker = import('../../../../src/agents/claude/main/sessionTracker').SessionTracker
let trackerWiredAsTheAppWiresIt: typeof import('../../helpers/claudeRunState').trackerWiredAsTheAppWiresIt
let runtimeOf: typeof import('../../helpers/claudeRunState').runtimeOf
let scratchpadDirFor: typeof import('../../../../src/agents/claude/main/sessionTracker').scratchpadDirFor
let classifyUserPrompt: typeof import('../../../../src/agents/claude/main/sessionTracker').classifyUserPrompt
let transcriptTurns: typeof import('../../../../src/agents/claude/main/sessionTracker').transcriptTurns
let lastTurnsOfLines: typeof import('../../../../src/agents/claude/main/sessionTracker').lastTurnsOfLines
let TRANSCRIPT_TAIL_FIRST_READ_BYTES: number
let home: string
let projectsRoot: string
const RELOCATE_SETTLE_STRETCHED_PAST_THE_500MS_FILE_POLL_MS = '2000'
const TURN_TEXT_WAIT_SHORTENED_MS = 1500
const READ_PIECE_SMALLER_THAN_ONE_RECORD_BYTES = '100'

beforeAll(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-tracker-home-'))
  process.env.HOME = home
  process.env.KOLOFT_RELOCATE_SETTLE_MS = RELOCATE_SETTLE_STRETCHED_PAST_THE_500MS_FILE_POLL_MS
  process.env.KOLOFT_TURN_TEXT_WAIT_MS = String(TURN_TEXT_WAIT_SHORTENED_MS)
  process.env.KOLOFT_APPEND_READ_CHUNK_BYTES = READ_PIECE_SMALLER_THAN_ONE_RECORD_BYTES
  projectsRoot = path.join(home, '.claude', 'projects')
  ;({
    scratchpadDirFor,
    classifyUserPrompt,
    transcriptTurns,
    lastTurnsOfLines,
    TRANSCRIPT_TAIL_FIRST_READ_BYTES
  } = await import('../../../../src/agents/claude/main/sessionTracker'))
  ;({ trackerWiredAsTheAppWiresIt, runtimeOf } = await import('../../helpers/claudeRunState'))
})

afterAll(() => {
  fs.rmSync(home, { recursive: true, force: true })
})

const trackers: SessionTracker[] = []
afterEach(() => {
  for (const t of trackers) for (const s of t.list()) t.untrack(s.tabId)
  trackers.length = 0
})

function newTracker(): SessionTracker {
  const t = trackerWiredAsTheAppWiresIt()
  trackers.push(t)
  return t
}

function makeWorkspace(files: Record<string, string>): string {
  const cwd = fs.mkdtempSync(path.join(home, 'ws-'))
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(cwd, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content)
  }
  return fs.realpathSync(cwd)
}

function writeJsonl(cwd: string, sessionId: string, lines: unknown[]): string {
  const dir = path.join(projectsRoot, encodeCwd(cwd))
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, sessionId + '.jsonl')
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  return file
}

function writeSubagentJsonl(
  cwd: string,
  sessionId: string,
  name: string,
  lines: unknown[]
): string {
  const dir = path.join(projectsRoot, encodeCwd(cwd), sessionId, 'subagents')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, name)
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  return file
}

const HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS = 15000

function waitFor(
  tracker: SessionTracker,
  pred: (s: SessionInfo) => boolean,
  timeoutMs = HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS
): Promise<SessionInfo> {
  return new Promise((resolve, reject) => {
    const done = (s: SessionInfo): void => {
      clearTimeout(to)
      tracker.off('update', onUpdate)
      resolve(s)
    }
    const onUpdate = (list: SessionInfo[]): void => {
      const m = list.find(pred)
      if (m) done(m)
    }
    const to = setTimeout(() => {
      tracker.off('update', onUpdate)
      reject(new Error('timed out waiting for session update'))
    }, timeoutMs)
    tracker.on('update', onUpdate)
    const cur = (tracker as unknown as { list(): SessionInfo[] }).list().find(pred)
    if (cur) done(cur)
  })
}

function repoWithWorktree(name: string): { repo: string; wt: string } {
  const repo = makeWorkspace({})
  fs.mkdirSync(path.join(repo, '.git', 'worktrees', name), { recursive: true })
  const wt = path.join(repo, '.claude', 'worktrees', name)
  fs.mkdirSync(wt, { recursive: true })
  fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(repo, '.git', 'worktrees', name)}\n`)
  return { repo, wt }
}

const SID = '11111111-1111-4111-8111-111111111111'

describe('SessionTracker — touched files never block the main process', () => {
  it('lists a file the session read under its real path without a blocking stat or realpath of it', async () => {
    const cwd = makeWorkspace({ 'seen.md': '# seen\n' })
    const real = fs.realpathSync(path.join(cwd, 'seen.md'))
    const blockingStat = vi.spyOn(fs, 'statSync')
    const blockingReal = vi.spyOn(fs, 'realpathSync')
    const tracker = newTracker()
    tracker.track('tabNB', cwd)
    const file = writeJsonl(cwd, SID, [
      {
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'seen.md' } }] },
        cwd
      }
    ])
    tracker.bindSession('tabNB', file, SID, cwd)
    const s = await waitFor(tracker, (x) => x.tabId === 'tabNB' && x.files.length === 1)
    const touchedSeen = [...blockingStat.mock.calls, ...blockingReal.mock.calls]
      .map((c) => String(c[0]))
      .filter((p) => p.endsWith('seen.md'))
    blockingStat.mockRestore()
    blockingReal.mockRestore()
    expect(s.files[0].src).toBe(real)
    expect(touchedSeen).toEqual([])
  })
})

describe('SessionTracker — file extraction from tool_use', () => {
  it('tags writes vs reads, sums line deltas, tracks last-touched/last-written, and counts only live writes, shell writes to a real file included', async () => {
    const cwd = makeWorkspace({
      'hello.js': 'function hi(){}\n',
      'README.md': '# readme\n'
    })
    const tracker = newTracker()
    tracker.track('tabA', cwd)
    const file = writeJsonl(cwd, SID, [
      { type: 'user', message: { role: 'user', content: 'Add a hello function' }, cwd },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'ok' },
            {
              type: 'tool_use',
              name: 'Write',
              input: { file_path: 'hello.js', content: 'a\nb\nc\n' }
            }
          ]
        },
        cwd
      },
      {
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'README.md' } }]
        },
        cwd
      }
    ])
    tracker.bindSession('tabA', file, SID, cwd)

    const s = await waitFor(tracker, (x) => x.tabId === 'tabA' && x.files.length >= 2)
    const wrote = s.files.find((f) => f.label === 'hello.js')
    const read = s.files.find((f) => f.label === 'README.md')
    expect(wrote?.access).toBe('wrote')
    expect(wrote?.added).toBe(3)
    expect(read?.access).toBe('read')
    expect(s.lastWritten).toMatch(/hello\.js$/)
    expect(s.lastTouched).toMatch(/README\.md$/)
    expect(s.liveWrites ?? 0).toBe(0)

    fs.appendFileSync(
      file,
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', name: 'Write', input: { file_path: 'hello.js', content: 'd\n' } }
          ]
        },
        timestamp: new Date().toISOString(),
        cwd
      }) + '\n'
    )
    const s2 = await waitFor(tracker, (x) => x.tabId === 'tabA' && (x.liveWrites ?? 0) > 0)
    expect(s2.liveWrites).toBe(1)

    // CC§2
    const bash = (command: string): string =>
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', id: 'b' + command.length, name: 'Bash', input: { command } }
          ]
        },
        timestamp: new Date().toISOString(),
        cwd
      }) + '\n'
    fs.appendFileSync(file, bash('npm test > /dev/null 2>&1') + bash("printf 'hi\\n' >> hello.js"))
    const s3 = await waitFor(tracker, (x) => x.tabId === 'tabA' && (x.liveWrites ?? 0) > 1)
    expect(s3.liveWrites).toBe(2)
    expect(s3.lastWritten).toMatch(/hello\.js$/)

    const made = path.join(cwd, 'made.txt')
    fs.writeFileSync(made, 'from a shell command\n')
    tracker.noteShellWrites('tabA', [made])
    const s4 = await waitFor(
      tracker,
      (x) => x.tabId === 'tabA' && !!x.lastWritten?.endsWith('made.txt')
    )
    expect(s4.liveWrites).toBe(3)
    expect(s4.files.find((f) => f.label === 'made.txt')?.access).toBe('wrote')
  })
})

describe('SessionTracker — title resolution priority', () => {
  it('falls back to the first user prompt when no ai-title / sidecar', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabT1', cwd)
    const file = writeJsonl(cwd, SID, [
      { type: 'user', message: { content: 'Fix the parser bug' }, cwd }
    ])
    tracker.bindSession('tabT1', file, SID, cwd)
    const s = await waitFor(tracker, (x) => x.tabId === 'tabT1' && x.title === 'Fix the parser bug')
    expect(s.title).toBe('Fix the parser bug')
  })

  it('ai-title beats the first prompt; sidecar <id>.title beats ai-title', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabT2', cwd)
    const file = writeJsonl(cwd, SID, [
      { type: 'user', message: { content: 'first prompt text' }, cwd },
      { type: 'ai-title', aiTitle: 'AI generated title' }
    ])
    tracker.bindSession('tabT2', file, SID, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabT2' && x.title === 'AI generated title')

    fs.writeFileSync(file.replace(/\.jsonl$/, '.title'), 'Sidecar Name\n')
    const s = await waitFor(tracker, (x) => x.tabId === 'tabT2' && x.title === 'Sidecar Name')
    expect(s.title).toBe('Sidecar Name')
  })

  it('a sidecar <id>.title is never polled on its own: it is read at bind and on the 5 s rescan, so one written or renamed later still shows', async () => {
    const watchFile = vi.spyOn(fs, 'watchFile')
    onTestFinished(() => watchFile.mockRestore())
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabT2s', cwd)
    const file = writeJsonl(cwd, SID, [{ type: 'user', message: { content: 'first' }, cwd }])
    const sidecar = file.replace(/\.jsonl$/, '.title')
    tracker.bindSession('tabT2s', file, SID, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabT2s' && x.title === 'first')

    fs.writeFileSync(sidecar, 'Sidecar Name\n')
    await waitFor(tracker, (x) => x.tabId === 'tabT2s' && x.title === 'Sidecar Name')
    fs.writeFileSync(sidecar, 'Renamed\n')
    await waitFor(tracker, (x) => x.tabId === 'tabT2s' && x.title === 'Renamed')
    expect(watchFile.mock.calls.map(([p]) => p)).toEqual([file])
  })

  it('a session name (custom-title, from --name or /rename) beats the first prompt, the latest one wins, and the sidecar still beats it', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabT2n', cwd)
    const file = writeJsonl(cwd, SID, [
      { type: 'custom-title', customTitle: 'rental-watch' },
      { type: 'user', message: { content: '租房监控更新：进入 /Users/x/rental-watch，严格' }, cwd }
    ])
    tracker.bindSession('tabT2n', file, SID, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabT2n' && x.title === 'rental-watch')

    fs.appendFileSync(
      file,
      JSON.stringify({ type: 'custom-title', customTitle: '改名后的标题' }) + '\n'
    )
    await waitFor(tracker, (x) => x.tabId === 'tabT2n' && x.title === '改名后的标题')

    fs.writeFileSync(file.replace(/\.jsonl$/, '.title'), 'Sidecar Name\n')
    const s = await waitFor(tracker, (x) => x.tabId === 'tabT2n' && x.title === 'Sidecar Name')
    expect(s.title).toBe('Sidecar Name')
  })

  it('slash-command prompts use <command-args>; isMeta lines are skipped for the title', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabT3', cwd)
    const file = writeJsonl(cwd, SID, [
      {
        type: 'user',
        isMeta: true,
        message: { content: 'Base directory for this skill ...' },
        cwd
      },
      {
        type: 'user',
        message: {
          content: '<command-name>/review</command-name>\n<command-args>the PR diff</command-args>'
        },
        cwd
      }
    ])
    tracker.bindSession('tabT3', file, SID, cwd)
    const s = await waitFor(tracker, (x) => x.tabId === 'tabT3' && x.title === 'the PR diff')
    expect(s.title).toBe('the PR diff')
  })

  // CC§9
  it('the message-first command wrapper (newer claude) still titles by <command-args>', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabT8', cwd)
    const file = writeJsonl(cwd, SID, [
      {
        type: 'user',
        message: {
          content:
            '<command-message>deep-research</command-message>\n<command-name>/deep-research</command-name>\n<command-args>research the best ghostty config</command-args>'
        },
        cwd
      }
    ])
    tracker.bindSession('tabT8', file, SID, cwd)
    const s = await waitFor(
      tracker,
      (x) => x.tabId === 'tabT8' && x.title === 'research the best ghostty config'
    )
    expect(s.title).not.toContain('<command-')
  })

  it('an argless command session is titled by the command name, never the wrapper XML', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabT9', cwd)
    const file = writeJsonl(cwd, SID, [
      {
        type: 'user',
        message: {
          content:
            '<command-message>release-dmg</command-message>\n<command-name>/release-dmg</command-name>'
        },
        cwd
      }
    ])
    tracker.bindSession('tabT9', file, SID, cwd)
    const s = await waitFor(tracker, (x) => x.tabId === 'tabT9' && x.title === '/release-dmg')
    expect(s.title).toBe('/release-dmg')
  })

  it('an argless command never blocks the real first prompt from titling the session', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabT10', cwd)
    const file = writeJsonl(cwd, SID, [
      {
        type: 'user',
        message: {
          content: '<command-message>model</command-message>\n<command-name>/model</command-name>'
        },
        cwd
      },
      { type: 'user', message: { content: 'fix the login crash' }, cwd }
    ])
    tracker.bindSession('tabT10', file, SID, cwd)
    const s = await waitFor(
      tracker,
      (x) => x.tabId === 'tabT10' && x.title === 'fix the login crash'
    )
    expect(s.title).toBe('fix the login crash')
  })

  it('a command WITH args must not pin the title either: the real first prompt takes over', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabT10b', cwd)
    const file = writeJsonl(cwd, SID, [
      {
        type: 'user',
        message: {
          content:
            '<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>opus</command-args>'
        },
        cwd
      },
      { type: 'user', message: { content: 'fix the login crash' }, cwd }
    ])
    tracker.bindSession('tabT10b', file, SID, cwd)
    const s = await waitFor(
      tracker,
      (x) => x.tabId === 'tabT10b' && x.title === 'fix the login crash'
    )
    expect(s.title).toBe('fix the login crash')
  })

  it('classifyUserPrompt routes wrapper args / plain text / argless name to distinct slots', () => {
    expect(
      classifyUserPrompt('<command-name>/model</command-name>\n<command-args>opus</command-args>')
    ).toEqual({ genuine: true, title: null, commandArgs: 'opus', commandName: null })
    expect(
      classifyUserPrompt(
        '<command-message>model</command-message>\n<command-name>/model</command-name>'
      )
    ).toEqual({ genuine: false, title: null, commandArgs: null, commandName: '/model' })
    expect(classifyUserPrompt('fix the login crash')).toEqual({
      genuine: true,
      title: 'fix the login crash',
      commandArgs: null,
      commandName: null
    })
  })

  it('a genuine prompt that merely starts with a <command-…> token is not a wrapper', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabT11', cwd)
    const file = writeJsonl(cwd, SID, [
      {
        type: 'user',
        message: { content: '<command-line> parsing in bash is broken, please fix' },
        cwd
      }
    ])
    tracker.bindSession('tabT11', file, SID, cwd)
    const s = await waitFor(tracker, (x) => x.tabId === 'tabT11' && x.title !== 'Claude session')
    expect(s.title).toBe('<command-line> parsing in bash is broken, please fix')
  })

  // CC§2
  it('a skill/command invoked with an image-only argument is not titled `[Image #1]`', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabT4', cwd)
    const file = writeJsonl(cwd, SID, [
      {
        type: 'user',
        message: {
          content: '<command-name>/goal</command-name>\n<command-args>[Image #1]</command-args>'
        },
        cwd
      },
      { type: 'user', message: { content: 'why is the event list wrong' }, cwd }
    ])
    tracker.bindSession('tabT4', file, SID, cwd)
    const s = await waitFor(
      tracker,
      (x) => x.tabId === 'tabT4' && x.title === 'why is the event list wrong'
    )
    expect(s.title).toBe('why is the event list wrong')
    expect(s.title).not.toContain('[Image')
  })

  // CC§2 CC§8
  it('a live session opened by /goal whose next plain user line is a background task’s notice is titled by the command’s args, not the notice', async () => {
    const args = 'make the control session drive worker sessions, then open a PR'
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabT435', cwd)
    const file = writeJsonl(cwd, SID, [
      {
        type: 'user',
        userType: 'external',
        version: '2.1.295',
        message: {
          role: 'user',
          content: `<command-name>/goal</command-name>\n            <command-message>goal</command-message>\n            <command-args>${args}</command-args>`
        },
        cwd
      },
      {
        type: 'user',
        message: {
          role: 'user',
          content: `<local-command-stdout>Goal set: ${args}</local-command-stdout>`
        },
        cwd
      },
      {
        type: 'user',
        origin: {
          kind: 'task-notification',
          producer: 'session-task',
          runId: '0mv0t1som-054cd057'
        },
        version: '2.1.295',
        message: {
          role: 'user',
          content:
            '<task-notification>\n<task-id>a36ec0ae0498f615b</task-id>\n<tool-use-id>toolu_01XPzwyfzjUKUPL9iepJvBN9</tool-use-id>\n<status>completed</status>\n<summary>Agent "Simplify review: simplification" finished</summary>\n</task-notification>'
        },
        cwd
      },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Noted.' }] }, cwd }
    ])
    tracker.bindSession('tabT435', file, SID, cwd)
    const s = await waitFor(tracker, (x) => x.tabId === 'tabT435' && x.title !== 'Claude session')
    expect(s.title).toBe(args.slice(0, 60))
  })

  it('strips inline image placeholders, keeping the real prompt text as the title', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabT5', cwd)
    const file = writeJsonl(cwd, SID, [
      {
        type: 'user',
        message: {
          content: [
            { type: 'text', text: '[Image #1] [Image #2] why do stale events still show' },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'xx' } }
          ]
        },
        cwd
      }
    ])
    tracker.bindSession('tabT5', file, SID, cwd)
    const s = await waitFor(
      tracker,
      (x) => x.tabId === 'tabT5' && x.title === 'why do stale events still show'
    )
    expect(s.title).toBe('why do stale events still show')
  })

  it('a pasted-image-only prompt is skipped so the next genuine prompt titles the session', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabT6', cwd)
    const file = writeJsonl(cwd, SID, [
      {
        type: 'user',
        message: {
          content: [
            { type: 'text', text: '[Image #1]' },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'xx' } }
          ]
        },
        cwd
      },
      { type: 'user', message: { content: 'debug the docker containers' }, cwd }
    ])
    tracker.bindSession('tabT6', file, SID, cwd)
    const s = await waitFor(
      tracker,
      (x) => x.tabId === 'tabT6' && x.title === 'debug the docker containers'
    )
    expect(s.title).toBe('debug the docker containers')
    expect(s.title).not.toContain('[Image')
  })

  it('an image pasted mid-text does not inject a spurious space into the title', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabT7', cwd)
    const file = writeJsonl(cwd, SID, [
      {
        type: 'user',
        message: {
          content: [
            { type: 'text', text: '你好[Image #1]世界' },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'xx' } }
          ]
        },
        cwd
      }
    ])
    tracker.bindSession('tabT7', file, SID, cwd)
    const s = await waitFor(tracker, (x) => x.tabId === 'tabT7' && x.title === '你好世界')
    expect(s.title).toBe('你好世界')
  })
})

describe('SessionTracker — binding', () => {
  it('never guesses: a jsonl already sitting in the cwd’s project dir stays unbound until the hook reports', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    const file = writeJsonl(cwd, SID, [{ type: 'user', message: { content: 'hi' }, cwd }])
    tracker.track('tabF', cwd)
    await new Promise((r) => setTimeout(r, 300))
    expect(tracker.list().find((x) => x.tabId === 'tabF')!.jsonlPath).toBeNull()
    tracker.bindSession('tabF', file, SID, cwd)
    const s = await waitFor(tracker, (x) => x.tabId === 'tabF' && x.jsonlPath === file)
    expect(s.sessionId).toBe(SID)
    expect(path.dirname(file)).toBe(path.join(projectsRoot, encodeCwd(cwd)))
  })

  it('adopts the hook-reported worktree cwd over the launch cwd', async () => {
    const launchCwd = makeWorkspace({})
    const worktreeCwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabW', launchCwd)
    const file = writeJsonl(worktreeCwd, SID, [
      { type: 'user', message: { content: 'x' }, cwd: worktreeCwd }
    ])
    tracker.bindSession('tabW', file, SID, worktreeCwd)
    const s = await waitFor(tracker, (x) => x.tabId === 'tabW' && x.cwd === worktreeCwd)
    expect(s.cwd).toBe(worktreeCwd)
  })

  describe("treeRoot pinning (file panel root): the checkout the session was established in, never re-rooted by the TUI cd'ing around", () => {
    function makeRepo(): string {
      const repo = makeWorkspace({})
      fs.mkdirSync(path.join(repo, '.git'))
      return repo
    }

    it('keeps treeRoot at the bind-time root while jsonl cwd drift moves cwd', async () => {
      const ws = makeWorkspace({})
      const driftWs = makeWorkspace({})
      const tracker = newTracker()
      tracker.track('tabTR1', ws)
      const file = writeJsonl(ws, SID, [{ type: 'user', message: { content: 'hi' }, cwd: ws }])
      tracker.bindSession('tabTR1', file, SID, ws)
      await waitFor(tracker, (x) => x.tabId === 'tabTR1' && x.jsonlPath === file)
      fs.appendFileSync(file, JSON.stringify({ type: 'assistant', cwd: driftWs }) + '\n')
      const s = await waitFor(tracker, (x) => x.tabId === 'tabTR1' && x.cwd === driftWs)
      expect(s.treeRoot).toBe(ws)
    })

    it('pins the bound cwd VERBATIM — a subdir workspace keeps its subdir root (D5, no walk-up)', async () => {
      const repo = makeRepo()
      const sub = path.join(repo, 'src')
      fs.mkdirSync(sub)
      const tracker = newTracker()
      tracker.track('tabTR2', sub)
      const file = writeJsonl(sub, SID, [{ type: 'user', message: { content: 'x' }, cwd: sub }])
      tracker.bindSession('tabTR2', file, SID, sub)
      const s = await waitFor(tracker, (x) => x.tabId === 'tabTR2' && x.jsonlPath === file)
      expect(s.cwd).toBe(sub)
      expect(s.treeRoot).toBe(sub)
    })

    it('a -w launch: provisional repo root, re-pinned to the hook-reported worktree, immune to drifting back', async () => {
      const { repo, wt } = repoWithWorktree('feat')
      const tracker = newTracker()
      tracker.track('tabTR3', repo)
      expect(tracker.list().find((x) => x.tabId === 'tabTR3')!.treeRoot).toBe(repo)
      const file = writeJsonl(wt, SID, [{ type: 'user', message: { content: 'x' }, cwd: wt }])
      tracker.bindSession('tabTR3', file, SID, wt)
      const s1 = await waitFor(tracker, (x) => x.tabId === 'tabTR3' && x.cwd === wt)
      expect(s1.treeRoot).toBe(wt)
      fs.appendFileSync(file, JSON.stringify({ type: 'assistant', cwd: repo }) + '\n')
      const s2 = await waitFor(tracker, (x) => x.tabId === 'tabTR3' && x.cwd === repo)
      expect(s2.treeRoot).toBe(wt)
    })

    it('hook without a cwd: the first jsonl-logged cwd finalizes the pin, later drift does not', async () => {
      const launchCwd = makeWorkspace({})
      const realWs = makeWorkspace({})
      const driftWs = makeWorkspace({})
      const tracker = newTracker()
      tracker.track('tabTR4', launchCwd)
      const file = writeJsonl(realWs, SID, [
        { type: 'user', message: { content: 'x' }, cwd: realWs }
      ])
      tracker.bindSession('tabTR4', file, SID)
      const s1 = await waitFor(tracker, (x) => x.tabId === 'tabTR4' && x.cwd === realWs)
      expect(s1.treeRoot).toBe(realWs)
      fs.appendFileSync(file, JSON.stringify({ type: 'assistant', cwd: driftWs }) + '\n')
      const s2 = await waitFor(tracker, (x) => x.tabId === 'tabTR4' && x.cwd === driftWs)
      expect(s2.treeRoot).toBe(realWs)
    })

    it('hook without a cwd, first jsonl cwd equal to launch: still finalized there, drift ignored', async () => {
      const ws = makeWorkspace({})
      const driftWs = makeWorkspace({})
      const tracker = newTracker()
      tracker.track('tabTR5', ws)
      const file = writeJsonl(ws, SID, [{ type: 'user', message: { content: 'x' }, cwd: ws }])
      tracker.bindSession('tabTR5', file, SID)
      const firstLineParsed = (x: SessionInfo): boolean => x.tabId === 'tabTR5' && x.title === 'x'
      await waitFor(tracker, firstLineParsed)
      fs.appendFileSync(file, JSON.stringify({ type: 'assistant', cwd: driftWs }) + '\n')
      const s = await waitFor(tracker, (x) => x.tabId === 'tabTR5' && x.cwd === driftWs)
      expect(s.treeRoot).toBe(ws)
    })

    it('a /clear rebind re-pins to the hook cwd — a session restarted elsewhere is not chained to the old root', async () => {
      const wsA = makeWorkspace({})
      const wsB = makeWorkspace({})
      const SID2 = '22222222-2222-4222-8222-222222222222'
      const tracker = newTracker()
      tracker.track('tabTR6', wsA)
      const fileA = writeJsonl(wsA, SID, [{ type: 'user', message: { content: 'x' }, cwd: wsA }])
      tracker.bindSession('tabTR6', fileA, SID, wsA, '', 'startup')
      await waitFor(tracker, (x) => x.tabId === 'tabTR6' && x.jsonlPath === fileA)
      const fileB = writeJsonl(wsB, SID2, [{ type: 'user', message: { content: 'y' }, cwd: wsB }])
      tracker.bindSession('tabTR6', fileB, SID2, wsB, '', 'clear')
      const s = await waitFor(tracker, (x) => x.tabId === 'tabTR6' && x.sessionId === SID2)
      expect(s.treeRoot).toBe(wsB)
    })

    it('a compact SessionStart fires MID-TURN and must never re-pin (its cwd may be drift)', async () => {
      const wsA = makeWorkspace({})
      const wsB = makeWorkspace({})
      const tracker = newTracker()
      tracker.track('tabTR7', wsA)
      const file = writeJsonl(wsA, SID, [{ type: 'user', message: { content: 'x' }, cwd: wsA }])
      tracker.bindSession('tabTR7', file, SID, wsA, '', 'startup')
      await waitFor(tracker, (x) => x.tabId === 'tabTR7' && x.jsonlPath === file)
      tracker.bindSession('tabTR7', file, SID, wsB, '', 'compact')
      const s = await waitFor(tracker, (x) => x.tabId === 'tabTR7' && x.cwd === wsB)
      expect(s.treeRoot).toBe(wsA)
    })

    it('hook without a cwd pins the NEWEST replayed cwd, not the transcript’s oldest history', async () => {
      const launchCwd = makeWorkspace({})
      const oldWs = makeWorkspace({})
      const newWs = makeWorkspace({})
      const tracker = newTracker()
      tracker.track('tabTR8', launchCwd)
      const file = writeJsonl(oldWs, SID, [
        { type: 'user', message: { content: 'x' }, cwd: oldWs },
        { type: 'assistant', cwd: newWs }
      ])
      tracker.bindSession('tabTR8', file, SID)
      const s = await waitFor(tracker, (x) => x.tabId === 'tabTR8' && x.cwd === newWs)
      expect(s.treeRoot).toBe(newWs)
    })

    it('re-homes the pin when the pinned dir no longer exists (worktree removed under a live session)', async () => {
      const wsA = makeWorkspace({})
      const wsB = makeWorkspace({})
      const tracker = newTracker()
      tracker.track('tabTR9', wsA)
      const file = writeJsonl(wsA, SID, [{ type: 'user', message: { content: 'x' }, cwd: wsA }])
      tracker.bindSession('tabTR9', file, SID, wsA)
      await waitFor(tracker, (x) => x.tabId === 'tabTR9' && x.jsonlPath === file)
      fs.rmSync(wsA, { recursive: true, force: true })
      fs.appendFileSync(file, JSON.stringify({ type: 'assistant', cwd: wsB }) + '\n')
      const s = await waitFor(tracker, (x) => x.tabId === 'tabTR9' && x.cwd === wsB)
      expect(s.treeRoot).toBe(wsB)
    })

    it('a tab on another machine keeps its root while the session cds — that root is not on this Mac to check', async () => {
      const rcwd = '/home/koh/api'
      const mirror = path.join(home, 'remote', 'pinbox', 'projects')
      const file = path.join(mirror, encodeCwd(rcwd), SID + '.jsonl')
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(
        file,
        JSON.stringify({ type: 'user', message: { content: 'x' }, cwd: rcwd }) + '\n'
      )
      const tracker = newTracker()
      tracker.track('tabTR10', rcwd, { host: 'pinbox', projectsRoot: mirror, tmuxName: `k-${SID}` })
      tracker.bindSession('tabTR10', '', SID, rcwd)
      await waitFor(tracker, (x) => x.tabId === 'tabTR10' && x.title === 'x')
      fs.appendFileSync(file, JSON.stringify({ type: 'assistant', cwd: rcwd + '/sub' }) + '\n')
      const s = await waitFor(tracker, (x) => x.tabId === 'tabTR10' && x.cwd === rcwd + '/sub')
      expect(s.treeRoot).toBe(rcwd)
    })

    it('places the transcript of a tab on another machine both in that machine’s home, for a session there, and in the copy mirrored to this Mac', async () => {
      const rcwd = '/home/koh/api'
      const mirror = path.join(home, 'remote', 'pinbox', 'projects')
      const tracker = newTracker()
      tracker.track('tabTR11', rcwd, { host: 'pinbox', projectsRoot: mirror, tmuxName: `k-${SID}` })
      tracker.bindSession('tabTR11', '', SID, rcwd)
      expect(tracker.transcriptPlaces(SID)).toEqual({
        onThisMac: path.join(mirror, encodeCwd(rcwd), `${SID}.jsonl`),
        onMachine: `~/.claude/projects/${encodeCwd(rcwd)}/${SID}.jsonl`
      })
    })
  })

  describe('aliveTabFor (F7 force-close): what it resolves is what gets killed', () => {
    it('resolves a bound session id to its live tab', async () => {
      const cwd = makeWorkspace({})
      const tracker = newTracker()
      tracker.track('tabAT1', cwd)
      const file = writeJsonl(cwd, SID, [{ type: 'user', message: { content: 'hi' }, cwd }])
      tracker.bindSession('tabAT1', file, SID, cwd)
      await waitFor(tracker, (x) => x.tabId === 'tabAT1' && x.sessionId === SID)
      expect(tracker.aliveTabFor(SID)).toBe('tabAT1')
    })

    it('stops resolving once the tab is no longer alive', async () => {
      const cwd = makeWorkspace({})
      const tracker = newTracker()
      tracker.track('tabAT2', cwd)
      const file = writeJsonl(cwd, SID, [{ type: 'user', message: { content: 'hi' }, cwd }])
      tracker.bindSession('tabAT2', file, SID, cwd)
      await waitFor(tracker, (x) => x.tabId === 'tabAT2' && x.sessionId === SID)
      tracker.setAlive('tabAT2', false)
      expect(tracker.aliveTabFor(SID)).toBeNull()
    })

    it('a tab whose claude was killed stops reading its transcript but keeps its row, while a live tab beside it keeps reading', async () => {
      const PAST_ONE_5S_SUBAGENT_SCAN_MS = 5600
      const tracker = newTracker()
      const [liveWs, deadWs, drift] = [makeWorkspace({}), makeWorkspace({}), makeWorkspace({})]
      const live = writeJsonl(liveWs, SID, [
        { type: 'user', message: { content: 'hi' }, cwd: liveWs }
      ])
      const deadSid = '22222222-2222-4222-8222-222222222222'
      const dead = writeJsonl(deadWs, deadSid, [
        { type: 'user', message: { content: 'hi' }, cwd: deadWs }
      ])
      tracker.track('tabKL1', liveWs)
      tracker.bindSession('tabKL1', live, SID, liveWs)
      tracker.track('tabKL2', deadWs)
      tracker.bindSession('tabKL2', dead, deadSid, deadWs)
      await waitFor(tracker, (x) => x.tabId === 'tabKL2' && x.title === 'hi')
      tracker.setAlive('tabKL2', false)

      fs.appendFileSync(dead, JSON.stringify({ type: 'assistant', cwd: drift }) + '\n')
      fs.appendFileSync(live, JSON.stringify({ type: 'assistant', cwd: drift }) + '\n')
      await waitFor(tracker, (x) => x.tabId === 'tabKL1' && x.cwd === drift)
      await new Promise((r) => setTimeout(r, PAST_ONE_5S_SUBAGENT_SCAN_MS))

      const row = tracker.list().find((x) => x.tabId === 'tabKL2')
      expect(row).toMatchObject({ sessionId: deadSid, alive: false, cwd: deadWs })
    })

    it('returns null for a session nothing is bound to', () => {
      const cwd = makeWorkspace({})
      const tracker = newTracker()
      tracker.track('tabAT3', cwd)
      expect(tracker.aliveTabFor(SID)).toBeNull()
    })

    it('never resolves the empty id — an unbound tab carries sessionId ""', () => {
      const cwd = makeWorkspace({})
      const tracker = newTracker()
      tracker.track('tabAT4', cwd)
      expect(tracker.list().find((x) => x.tabId === 'tabAT4')!.sessionId).toBe('')
      expect(tracker.aliveTabFor('')).toBeNull()
    })
  })
})

describe('SessionTracker — run-state', () => {
  it('bindSession seeds waiting; setStatus transitions are reflected + emitted', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabS', cwd)
    const file = writeJsonl(cwd, SID, [{ type: 'user', message: { content: 'go' }, cwd }])
    tracker.bindSession('tabS', file, SID, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabS' && x.status === 'waiting')

    tracker.setStatus('tabS', 'working')
    await waitFor(tracker, (x) => x.tabId === 'tabS' && x.status === 'working')

    tracker.setStatus('tabS', 'approval')
    const s = await waitFor(tracker, (x) => x.tabId === 'tabS' && x.status === 'approval')
    expect(s.status).toBe('approval')
  })

  it('setStatus emits a prev→next transition event (the attention layer feeds on it)', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabT', cwd)
    const file = writeJsonl(cwd, SID, [{ type: 'user', message: { content: 'go' }, cwd }])
    const transitions: { tabId: string; prev?: string; next: string }[] = []
    runtimeOf(tracker).on('status', (t: { tabId: string; prev?: string; next: string }) =>
      transitions.push(t)
    )
    tracker.bindSession('tabT', file, SID, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabT' && x.status === 'waiting')

    tracker.setStatus('tabT', 'working')
    tracker.setStatus('tabT', 'working')
    tracker.setStatus('tabT', 'waiting')
    const relevant = transitions.filter((t) => t.tabId === 'tabT')
    expect(relevant.at(-2)).toMatchObject({ prev: 'waiting', next: 'working' })
    expect(relevant.at(-1)).toMatchObject({ prev: 'working', next: 'waiting' })
    expect(relevant.filter((t) => t.next === 'working').length).toBe(1)
  })

  it('an image-only prompt still signals user activity and resumes a stale run-state dot', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabS2', cwd)
    const file = writeJsonl(cwd, SID, [
      { type: 'user', message: { content: 'initial prompt' }, cwd },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'done' }] }, cwd }
    ])
    tracker.bindSession('tabS2', file, SID, cwd)
    await waitFor(
      tracker,
      (x) => x.tabId === 'tabS2' && x.status === 'waiting' && x.title === 'initial prompt'
    )

    fs.appendFileSync(
      file,
      JSON.stringify({
        type: 'user',
        message: {
          content: [
            { type: 'text', text: '[Image #1]' },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'xx' } }
          ]
        },
        cwd
      }) + '\n'
    )
    const s = await waitFor(tracker, (x) => x.tabId === 'tabS2' && x.status === 'working')
    expect(s.status).toBe('working')
  })

  // CC§12 CC§14
  it("while claude's terminal shows a dialog the row waits on you whatever a hook or the transcript says, goes back to its own turn once the dialog leaves, works again once it is answered whatever a hook made of it, and a permission hook read just after the dialog closed is not taken", async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    let justClosed = false
    tracker.dialogJustClosed = () => justClosed
    tracker.track('tabD', cwd)
    const file = writeJsonl(cwd, SID, [{ type: 'user', message: { content: 'go' }, cwd }])
    tracker.bindSession('tabD', file, SID, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabD' && x.status === 'waiting' && !!x.title)

    runtimeOf(tracker).showDialog('tabD', true)
    expect(runtimeOf(tracker).statusOf('tabD')).toBe('approval')
    runtimeOf(tracker).showDialog('tabD', false)
    expect(runtimeOf(tracker).statusOf('tabD')).toBe('waiting')

    tracker.receive('tabD', { type: 'prompt' })
    runtimeOf(tracker).showDialog('tabD', true)
    expect(runtimeOf(tracker).statusOf('tabD')).toBe('approval')
    tracker.receive('tabD', { type: 'prompt' })
    fs.appendFileSync(
      file,
      JSON.stringify({
        type: 'assistant',
        timestamp: new Date().toISOString(),
        message: {
          id: 'msg_dialog',
          model: 'claude-opus-4-8',
          content: [
            { type: 'tool_use', id: 'toolu_dialog', name: 'Bash', input: { command: 'ls' } }
          ],
          usage: { input_tokens: 1, output_tokens: 1 }
        },
        cwd
      }) + '\n'
    )
    await waitFor(tracker, (x) => x.tabId === 'tabD' && !!x.usage)
    expect(runtimeOf(tracker).statusOf('tabD')).toBe('approval')

    tracker.receive('tabD', { type: 'notify', need: 'approval' })
    justClosed = true
    runtimeOf(tracker).showDialog('tabD', false)
    expect(runtimeOf(tracker).statusOf('tabD')).toBe('approval')
    tracker.dialogAnswered('tabD')
    expect(runtimeOf(tracker).statusOf('tabD')).toBe('working')
    tracker.receive('tabD', { type: 'notify', need: 'approval' })
    expect(runtimeOf(tracker).statusOf('tabD')).toBe('working')

    justClosed = false
    tracker.receive('tabD', { type: 'notify', need: 'approval' })
    expect(runtimeOf(tracker).statusOf('tabD')).toBe('approval')

    await tracker.reportTurnEnd('tabD')
    expect(runtimeOf(tracker).statusOf('tabD')).toBe('waiting')
    tracker.dialogAnswered('tabD')
    expect(runtimeOf(tracker).statusOf('tabD')).toBe('working')
  })

  // CC§2
  it('an assistant record flushed just after Stop does not bounce a waiting dot', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabS3', cwd)
    const file = writeJsonl(cwd, SID, [{ type: 'user', message: { content: 'go' }, cwd }])
    tracker.bindSession('tabS3', file, SID, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabS3' && x.status === 'waiting' && !!x.title)
    tracker.setStatus('tabS3', 'working')
    await tracker.reportTurnEnd('tabS3')
    expect(tracker.list().find((x) => x.tabId === 'tabS3')?.status).toBe('waiting')

    fs.appendFileSync(
      file,
      JSON.stringify({
        type: 'assistant',
        timestamp: new Date().toISOString(),
        message: {
          id: 'msg_tail',
          model: 'claude-opus-4-8',
          content: [{ type: 'text', text: 'all done' }],
          usage: { input_tokens: 1, output_tokens: 1 }
        },
        cwd
      }) + '\n'
    )
    const s = await waitFor(tracker, (x) => x.tabId === 'tabS3' && !!x.usage)
    expect(s.status).toBe('waiting')
  })
})

// CC§2
describe('SessionTracker — a session that moved: EnterWorktree / ExitWorktree rename the transcript and fire no hook', () => {
  function moveTranscript(from: string, toCwd: string): string {
    const dir = path.join(projectsRoot, encodeCwd(toCwd))
    fs.mkdirSync(dir, { recursive: true })
    const to = path.join(dir, path.basename(from))
    fs.renameSync(from, to)
    return to
  }

  const relocated = (dir: string): Record<string, unknown> => ({
    type: 'relocated',
    sessionId: SID,
    relocatedCwd: dir
  })
  const wtState = (wt: string | null): Record<string, unknown> => ({
    type: 'worktree-state',
    sessionId: SID,
    worktreeSession: wt
      ? { originalCwd: 'x', worktreePath: wt, worktreeName: path.basename(wt) }
      : null
  })
  const spend = (inTok: number): Record<string, unknown> => ({
    type: 'assistant',
    timestamp: new Date().toISOString(),
    message: {
      role: 'assistant',
      model: 'claude-opus-4-8',
      content: [{ type: 'text', text: 'ok' }],
      usage: { input_tokens: inTok, output_tokens: 0 }
    }
  })
  const append = (file: string, lines: Record<string, unknown>[]): void =>
    fs.appendFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')

  it('follows the transcript into the worktree, keeping the cursor, the spend and the scratchpad', async () => {
    const { repo, wt } = repoWithWorktree('feat')
    const tracker = newTracker()
    tracker.track('tabM1', repo)
    const file = writeJsonl(repo, SID, [
      { type: 'user', message: { content: 'hi' }, cwd: repo },
      spend(100)
    ])
    tracker.bindSession('tabM1', file, SID, repo)
    const before = await waitFor(tracker, (x) => x.tabId === 'tabM1' && x.usage?.inTok === 100)
    expect(before.treeRoot).toBe(repo)
    const scratchpad = before.scratchpadDir

    const moved = moveTranscript(file, wt)
    append(moved, [relocated(wt), wtState(wt), spend(5)])

    const after = await waitFor(tracker, (x) => x.tabId === 'tabM1' && x.treeRoot === wt)
    expect(after.jsonlPath).toBe(moved)
    expect(after.treeRoot).toBe(wt)
    expect(after.worktree).toBe('feat')
    expect(after.usage!.inTok).toBe(105)
    expect(after.scratchpadDir).toBe(scratchpad)
    expect(scratchpadDirFor(moved)).not.toBe(scratchpad)
  })

  it('follows it back out, where no line ever carries a directory again, with no notice: leaving the worktree is how a session closes it (R4)', async () => {
    const { repo, wt } = repoWithWorktree('back')
    const tracker = newTracker()
    const events: { tabId: string; dir: string; backendId: string }[] = []
    tracker.on('relocated', (e: { tabId: string; dir: string; backendId: string }) =>
      events.push(e)
    )
    tracker.track('tabM2', wt)
    const file = writeJsonl(wt, SID, [{ type: 'user', message: { content: 'hi' }, cwd: wt }])
    tracker.bindSession('tabM2', file, SID, wt)
    const before = await waitFor(tracker, (x) => x.tabId === 'tabM2' && x.treeRoot === wt)
    expect(before.worktree).toBe('back')

    const moved = moveTranscript(file, repo)
    append(moved, [relocated(repo), wtState(null)])

    const after = await waitFor(tracker, (x) => x.tabId === 'tabM2' && x.treeRoot === repo)
    expect(after.worktree).toBeUndefined()
    expect(after.cwd).toBe(wt)
    expect(events).toEqual([])
  })

  it('a resume launched from the repo root, whose SessionStart names that root, is rooted in the worktree its last worktree-state says Claude Code re-entered', async () => {
    const { repo, wt } = repoWithWorktree('resumed')
    const tracker = newTracker()
    tracker.track('tabM6', repo)
    const file = writeJsonl(repo, SID, [
      wtState(wt),
      { type: 'user', message: { content: 'hi' }, cwd: wt },
      wtState(wt)
    ])
    tracker.bindSession('tabM6', file, SID, repo, '', 'resume')

    const s = await waitFor(tracker, (x) => x.tabId === 'tabM6' && x.treeRoot === wt)
    expect(s.worktree).toBe('resumed')
  })

  it('coalesces a burst of moves: one landing, one notice (R8)', async () => {
    const { repo, wt } = repoWithWorktree('burst')
    const other = repoWithWorktree('burst2')
    const tracker = newTracker()
    const events: { tabId: string; dir: string; backendId: string }[] = []
    tracker.on('relocated', (e: { tabId: string; dir: string; backendId: string }) =>
      events.push(e)
    )
    tracker.track('tabM3', repo)
    const file = writeJsonl(repo, SID, [{ type: 'user', message: { content: 'hi' }, cwd: repo }])
    tracker.bindSession('tabM3', file, SID, repo)
    await waitFor(tracker, (x) => x.tabId === 'tabM3' && x.jsonlPath === file)

    // CC§2
    const first = moveTranscript(file, wt)
    append(first, [relocated(wt), wtState(wt)])
    const waitFirstMoveSeenSoTheSecondHasSomethingToCoalesceWith = (): ReturnType<typeof waitFor> =>
      waitFor(tracker, (x) => x.tabId === 'tabM3' && x.jsonlPath === first)
    await waitFirstMoveSeenSoTheSecondHasSomethingToCoalesceWith()
    expect(events).toEqual([])
    const second = moveTranscript(first, other.wt)
    append(second, [relocated(other.wt), wtState(other.wt)])

    const after = await waitFor(tracker, (x) => x.tabId === 'tabM3' && x.treeRoot === other.wt)
    expect(after.jsonlPath).toBe(second)
    expect(events).toEqual([{ tabId: 'tabM3', dir: other.wt, backendId: 'claude' }])
  })

  it('a deleted transcript is not answered with a same-id copy in another bucket (R2)', async () => {
    const { repo, wt } = repoWithWorktree('stray')
    const tracker = newTracker()
    tracker.track('tabM4', repo)
    const file = writeJsonl(repo, SID, [{ type: 'user', message: { content: 'mine' }, cwd: repo }])
    tracker.bindSession('tabM4', file, SID, repo)
    await waitFor(tracker, (x) => x.tabId === 'tabM4' && x.title === 'mine')

    const dir = path.join(projectsRoot, encodeCwd(wt))
    fs.mkdirSync(dir, { recursive: true })
    const stray = path.join(dir, SID + '.jsonl')
    fs.copyFileSync(file, stray)
    fs.appendFileSync(stray, JSON.stringify({ type: 'ai-title', aiTitle: 'not mine' }) + '\n')
    fs.rmSync(file)

    await new Promise((r) => setTimeout(r, 2500))
    const s = tracker.list().find((x) => x.tabId === 'tabM4')!
    expect(s.jsonlPath).toBe(file)
    expect(s.title).toBe('mine')
    expect(s.treeRoot).toBe(repo)
  })

  it('a plain cd into another checkout moves nothing: the file never moved (R1)', async () => {
    const { repo, wt } = repoWithWorktree('cdonly')
    const tracker = newTracker()
    tracker.track('tabM5', repo)
    const file = writeJsonl(repo, SID, [{ type: 'user', message: { content: 'hi' }, cwd: repo }])
    tracker.bindSession('tabM5', file, SID, repo)
    await waitFor(tracker, (x) => x.tabId === 'tabM5' && x.jsonlPath === file)

    append(file, [{ type: 'assistant', cwd: wt }])
    const s = await waitFor(tracker, (x) => x.tabId === 'tabM5' && x.cwd === wt)
    expect(s.treeRoot).toBe(repo)
    expect(s.worktree).toBeUndefined()
  })

  it('re-reads from the top when the file is smaller than the cursor (R3)', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabM6', cwd)
    const file = writeJsonl(cwd, SID, [
      { type: 'ai-title', aiTitle: 'the long one' },
      { type: 'user', message: { content: 'x' }, cwd },
      spend(100)
    ])
    tracker.bindSession('tabM6', file, SID, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabM6' && x.title === 'the long one')

    // CC§2
    fs.writeFileSync(file, JSON.stringify({ type: 'ai-title', aiTitle: 'the stub' }) + '\n')
    const s = await waitFor(tracker, (x) => x.tabId === 'tabM6' && x.title === 'the stub')
    expect(s.usage).toBeUndefined()
  })

  it('a relative path keeps meaning the file under the directory it was read in (R12)', async () => {
    const a = makeWorkspace({ 'notes.md': 'A\n' })
    const b = makeWorkspace({ 'notes.md': 'B\n' })
    const tracker = newTracker()
    tracker.track('tabM7', a)
    const file = writeJsonl(a, SID, [
      {
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'notes.md' } }]
        },
        cwd: a
      }
    ])
    tracker.bindSession('tabM7', file, SID, a)
    await waitFor(tracker, (x) => x.tabId === 'tabM7' && x.files.length === 1)

    append(file, [{ type: 'assistant', cwd: b }])
    const s = await waitFor(tracker, (x) => x.tabId === 'tabM7' && x.cwd === b)
    expect(s.files.map((f) => f.src)).toEqual([path.join(a, 'notes.md')])
    expect(s.lastTouched).toBe(path.join(a, 'notes.md'))
  })
})

describe('SessionTracker — per-session usage', () => {
  const asst = (o: {
    id: string
    req: string
    model: string
    in: number
    out: number
    cw: number
    cr: number
    ts?: string
    cwd: string
  }): Record<string, unknown> => ({
    type: 'assistant',
    requestId: o.req,
    timestamp: o.ts ?? new Date().toISOString(),
    message: {
      role: 'assistant',
      id: o.id,
      model: o.model,
      content: [{ type: 'text', text: 'ok' }],
      usage: {
        input_tokens: o.in,
        output_tokens: o.out,
        cache_creation_input_tokens: o.cw,
        cache_read_input_tokens: o.cr
      }
    },
    cwd: o.cwd
  })

  it('captures the hook-reported account (info-card metadata)', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabUM', cwd)
    const rec = asst({
      id: 'mv',
      req: 'rv',
      model: 'claude-opus-4-8',
      in: 1,
      out: 1,
      cw: 0,
      cr: 0,
      cwd
    })
    const file = writeJsonl(cwd, SID, [rec])
    tracker.bindSession('tabUM', file, SID, cwd, 'acct-x')

    const s = await waitFor(tracker, (x) => x.tabId === 'tabUM' && !!x.usage)
    expect(s.account).toBe('acct-x')
  })

  it('rebinding to a DIFFERENT session resets the accumulators', async () => {
    const cwd = makeWorkspace({})
    const SID_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const SID_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    const tracker = newTracker()
    tracker.track('tabU6', cwd)
    const fileA = writeJsonl(cwd, SID_A, [
      asst({ id: 'ma', req: 'ra', model: 'claude-opus-4-8', in: 500, out: 500, cw: 0, cr: 0, cwd })
    ])
    tracker.bindSession('tabU6', fileA, SID_A, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabU6' && x.usage?.inTok === 500)

    const fileB = writeJsonl(cwd, SID_B, [
      asst({ id: 'mb', req: 'rb', model: 'claude-opus-4-8', in: 7, out: 7, cw: 0, cr: 0, cwd })
    ])
    tracker.bindSession('tabU6', fileB, SID_B, cwd)

    const s = await waitFor(
      tracker,
      (x) => x.tabId === 'tabU6' && x.sessionId === SID_B && x.usage?.inTok === 7
    )
    expect(s.usage!.inTok).toBe(7)
    expect(s.usage!.outTok).toBe(7)
  })

  const spend = (cwd: string, who: string, n: number, tok: number): unknown[] =>
    Array.from({ length: n }, (_, i) =>
      asst({
        id: `m${who}${i}`,
        req: 'r',
        model: 'claude-opus-4-8',
        in: tok,
        out: tok,
        cw: 0,
        cr: 0,
        cwd
      })
    )

  function swapWhenThirdPieceOfIsRead(file: string, swap: () => void): void {
    const realOpen = fs.promises.open
    let pieces = 0
    const open = vi.spyOn(fs.promises, 'open').mockImplementation((...args) => {
      if (args[0] === file && ++pieces === 3) swap()
      return realOpen(...args)
    })
    onTestFinished(() => open.mockRestore())
  }

  it('a session swapped in while a long transcript is still being read in pieces shows only the new session', async () => {
    const cwd = makeWorkspace({})
    const SID_A = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    const SID_B = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
    const prompt = (text: string): unknown => ({ type: 'user', message: { content: text }, cwd })
    const fileA = writeJsonl(cwd, SID_A, [prompt('about A'), ...spend(cwd, 'a', 20, 500)])
    const fileB = writeJsonl(cwd, SID_B, [prompt('about B'), ...spend(cwd, 'b', 40, 7)])
    const tracker = newTracker()
    tracker.track('tabU7', cwd)
    swapWhenThirdPieceOfIsRead(fileA, () => tracker.bindSession('tabU7', fileB, SID_B, cwd))
    tracker.bindSession('tabU7', fileA, SID_A, cwd)

    const s = await waitFor(
      tracker,
      (x) => x.tabId === 'tabU7' && x.sessionId === SID_B && x.usage?.inTok === 7 * 40
    )
    expect(s.title).toBe('about B')
    expect(s.usage!.outTok).toBe(7 * 40)
  })

  it('a session swapped in while a long sub-agent transcript of the old one is still being read never counts its spend', async () => {
    const cwd = makeWorkspace({})
    const SID_A = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
    const SID_B = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
    const fileA = writeJsonl(cwd, SID_A, spend(cwd, 'a', 1, 1))
    const subOfA = writeSubagentJsonl(cwd, SID_A, 'agent-long.jsonl', spend(cwd, 'sub', 20, 500))
    const fileB = writeJsonl(cwd, SID_B, spend(cwd, 'b', 40, 7))
    const tracker = newTracker()
    tracker.track('tabU8', cwd)
    swapWhenThirdPieceOfIsRead(subOfA, () => tracker.bindSession('tabU8', fileB, SID_B, cwd))
    tracker.bindSession('tabU8', fileA, SID_A, cwd)

    const s = await waitFor(
      tracker,
      (x) => x.tabId === 'tabU8' && x.sessionId === SID_B && x.usage?.inTok === 7 * 40
    )
    expect(s.usage!.outTok).toBe(7 * 40)
  })

  // CC§8
  it('folds subagent-transcript spend into the session totals but not its context (#1)', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabSA', cwd)
    const file = writeJsonl(cwd, SID, [
      asst({
        id: 'main',
        req: 'rmain',
        model: 'claude-opus-4-8',
        in: 10,
        out: 20,
        cw: 0,
        cr: 40_000,
        cwd
      })
    ])
    writeSubagentJsonl(cwd, SID, 'agent-x.jsonl', [
      asst({
        id: 'sub',
        req: 'rsub',
        model: 'claude-opus-4-8',
        in: 4632,
        out: 1,
        cw: 10_478,
        cr: 0,
        cwd
      })
    ])
    tracker.bindSession('tabSA', file, SID, cwd)

    const s = await waitFor(tracker, (x) => x.tabId === 'tabSA' && x.usage?.inTok === 4642)
    expect(s.usage!.inTok).toBe(4642)
    const mainCost = (10 * 5 + 20 * 25 + 40_000 * 0.5) / 1_000_000
    const subCost = (4632 * 5 + 1 * 25 + 10_478 * 6.25) / 1_000_000
    expect(s.usage!.costUsd).toBeCloseTo(mainCost + subCost, 9)
    expect(s.usage!.ctxTokens).toBe(40_010)
  })

  it('folds subagent spend when ONLY the subagent transcript grows (idle main jsonl), so the cost never freezes while a background Task runs', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabSP', cwd)
    const file = writeJsonl(cwd, SID, [
      asst({ id: 'main', req: 'rm', model: 'claude-opus-4-8', in: 10, out: 5, cw: 0, cr: 0, cwd })
    ])
    tracker.bindSession('tabSP', file, SID, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabSP' && x.usage?.inTok === 10)

    writeSubagentJsonl(cwd, SID, 'agent-late.jsonl', [
      asst({ id: 'late', req: 'rl', model: 'claude-opus-4-8', in: 777, out: 1, cw: 0, cr: 0, cwd })
    ])
    const s = await waitFor(tracker, (x) => x.tabId === 'tabSP' && x.usage?.inTok === 787, 15_000)
    expect(s.usage!.inTok).toBe(787)
  }, 20_000)

  // CC§2
  it('a sidechain record in the MAIN jsonl adds cost but not context/model', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabSC', cwd)
    const main = asst({
      id: 'm1',
      req: 'r1',
      model: 'claude-opus-4-8',
      in: 10,
      out: 5,
      cw: 0,
      cr: 40_000,
      cwd
    })
    const side = asst({
      id: 's1',
      req: 'rs1',
      model: 'claude-haiku-4-5',
      in: 4000,
      out: 2,
      cw: 0,
      cr: 0,
      cwd
    })
    ;(side as Record<string, unknown>).isSidechain = true
    const file = writeJsonl(cwd, SID, [main, side])
    tracker.bindSession('tabSC', file, SID, cwd)

    const s = await waitFor(tracker, (x) => x.tabId === 'tabSC' && x.usage?.inTok === 4010)
    expect(s.usage!.model).toBe('claude-opus-4-8')
    expect(s.usage!.ctxTokens).toBe(40_010)
    const mainCost = (10 * 5 + 5 * 25 + 40_000 * 0.5) / 1_000_000
    const sideCost = (4000 * 1 + 2 * 5) / 1_000_000
    expect(s.usage!.costUsd).toBeCloseTo(mainCost + sideCost, 10)
  })
})

// CC§1
describe('SessionTracker — compact SessionStart (auto-compaction fires mid-turn)', () => {
  it("source='compact' does not reseed waiting — no phantom working→waiting edge, which would raise a false turn-done banner", async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.track('tabCP', cwd)
    const file = writeJsonl(cwd, SID, [{ type: 'user', message: { content: 'go' }, cwd }])
    tracker.bindSession('tabCP', file, SID, cwd, '', 'startup')
    await waitFor(tracker, (x) => x.tabId === 'tabCP' && x.status === 'waiting')
    tracker.setStatus('tabCP', 'working')
    await waitFor(tracker, (x) => x.tabId === 'tabCP' && x.status === 'working')

    const transitions: { prev?: string; next: string }[] = []
    runtimeOf(tracker).on('status', (t: { prev?: string; next: string }) => transitions.push(t))
    tracker.bindSession('tabCP', file, SID, cwd, '', 'compact')
    expect(tracker.list().find((s) => s.tabId === 'tabCP')!.status).toBe('working')
    expect(transitions).toEqual([])

    tracker.bindSession('tabCP', file, SID, cwd, '', 'clear')
    expect(tracker.list().find((s) => s.tabId === 'tabCP')!.status).toBe('waiting')
  })
})

// CC§2
describe('scratchpadDirFor — Claude Code per-session scratchpad', () => {
  afterEach(() => {
    delete process.env.KOLOFT_SCRATCHPAD_BASE
  })

  it('composes <base>/<slug>/<sessionId>/scratchpad from the transcript path', () => {
    process.env.KOLOFT_SCRATCHPAD_BASE = '/tmp/koloft-test-claude-uid'
    expect(
      scratchpadDirFor('/somewhere/.claude/projects/-Users-me-Projects-proj/abc-123.jsonl')
    ).toBe('/tmp/koloft-test-claude-uid/-Users-me-Projects-proj/abc-123/scratchpad')
  })

  it('defaults the base to the resolved /tmp/claude-<uid>, the spelling canonFile gives session files too', () => {
    expect(scratchpadDirFor('/h/.claude/projects/-p/sid.jsonl')).toBe(
      `${fs.realpathSync('/tmp')}/claude-${process.getuid!()}/-p/sid/scratchpad`
    )
  })

  it('has no scratchpad before a transcript is bound', () => {
    expect(scratchpadDirFor(null)).toBe(null)
  })

  it('has no scratchpad for a path that is not a .jsonl transcript', () => {
    expect(scratchpadDirFor('/h/.claude/projects/-p/sid')).toBe(null)
  })

  it('takes the slug of the folder claude started in when the transcript sits in a worktree under it', () => {
    process.env.KOLOFT_SCRATCHPAD_BASE = '/b'
    const inWorktree = '/h/.claude/projects/-r--claude-worktrees-w/sid.jsonl'
    expect(scratchpadDirFor(inWorktree, '/r')).toBe('/b/-r/sid/scratchpad')
    expect(scratchpadDirFor(inWorktree, '/r/.claude/worktrees/w')).toBe(
      '/b/-r--claude-worktrees-w/sid/scratchpad'
    )
  })
})

// CC§2
describe('SessionTracker — scratchpad dir on the emitted session', () => {
  it('keeps the transcript slug when Claude Code cut an over-long folder slug short, since the full one would not exist', async () => {
    const base = fs.mkdtempSync(path.join(home, 'spbase-'))
    process.env.KOLOFT_SCRATCHPAD_BASE = base
    try {
      const cwd = makeWorkspace({ 'a.txt': 'a\n' })
      const otherSlug = encodeCwd(cwd).slice(0, -3) + '-ezjn6r'
      const dir = path.join(projectsRoot, otherSlug)
      fs.mkdirSync(dir, { recursive: true })
      const file = path.join(dir, SID + '.jsonl')
      fs.writeFileSync(
        file,
        JSON.stringify({ type: 'user', message: { role: 'user', content: 'hi' }, cwd }) + '\n'
      )

      const tracker = newTracker()
      tracker.track('tabSP', cwd)
      tracker.bindSession('tabSP', file, SID, cwd)
      const s = await waitFor(tracker, (x) => x.tabId === 'tabSP' && !!x.jsonlPath)
      expect(s.scratchpadDir).toBe(path.join(base, otherSlug, SID, 'scratchpad'))
    } finally {
      delete process.env.KOLOFT_SCRATCHPAD_BASE
    }
  })

  it('keeps the scratchpad under the folder claude started in when its transcript sits in a worktree of it', async () => {
    const base = fs.mkdtempSync(path.join(home, 'spbase-'))
    process.env.KOLOFT_SCRATCHPAD_BASE = base
    try {
      const { repo, wt } = repoWithWorktree('scratch-wt')
      const file = writeJsonl(wt, SID, [
        { type: 'user', message: { role: 'user', content: 'hi' }, cwd: wt }
      ])
      const tracker = newTracker()
      tracker.track('tabSPW', repo)
      tracker.bindSession('tabSPW', file, SID, wt)
      const s = await waitFor(tracker, (x) => x.tabId === 'tabSPW' && !!x.jsonlPath)
      expect(s.scratchpadDir).toBe(path.join(base, encodeCwd(repo), SID, 'scratchpad'))
    } finally {
      delete process.env.KOLOFT_SCRATCHPAD_BASE
    }
  })
})

// CC§2
describe('SessionTracker.launchedSessions — which account each running launch holds', () => {
  it('lists a pick before its tab registers, once after it does, and drops it when the tab dies unregistered', () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    tracker.setPickedAccount('tabLS1', 'koh', 'oauth')
    tracker.setPickedAccount('tabLS2', 'nb', 'oauth')
    expect(tracker.launchedSessions()).toEqual([
      { tabId: 'tabLS1', account: 'koh' },
      { tabId: 'tabLS2', account: 'nb' }
    ])

    tracker.track('tabLS1', cwd)
    tracker.setAlive('tabLS2', false)
    expect(tracker.launchedSessions()).toEqual([
      { tabId: 'tabLS1', account: 'koh', status: undefined }
    ])
  })

  it('a remote pick held under its launch key moves to its tab and counts once', () => {
    const tracker = newTracker()
    tracker.setPickedAccount('launch-sid1', 'koh', 'oauth')
    tracker.track('tabLS3', '/w', { host: 'devbox', projectsRoot: '/mirror', tmuxName: 'k-sid1' })
    tracker.movePick('launch-sid1', 'tabLS3')
    expect(tracker.launchedSessions()).toEqual([
      { tabId: 'tabLS3', account: 'koh', status: undefined }
    ])
  })

  it('keeps the kind of the picked account beside its name, so a same-name account of another kind is never taken for it', () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    const pickOf = (tabId: string) => {
      const info = tracker.infoOf(tabId)
      return { name: info?.pickedAccount, kind: info?.pickedAccountKind }
    }
    tracker.setPickedAccount('tabLS4', 'work', 'oauth')
    tracker.track('tabLS4', cwd)
    expect(pickOf('tabLS4')).toEqual({ name: 'work', kind: 'oauth' })
    tracker.setPickedAccount('tabLS4', 'work', 'custom')
    expect(pickOf('tabLS4')).toEqual({ name: 'work', kind: 'custom' })

    tracker.setPickedAccount('launch-sid2', 'work', 'oauth')
    tracker.track('tabLS5', '/w', { host: 'devbox', projectsRoot: '/mirror', tmuxName: 'k-sid2' })
    tracker.movePick('launch-sid2', 'tabLS5')
    expect(pickOf('tabLS5')).toEqual({ name: 'work', kind: 'oauth' })
  })
})

describe('SessionTracker.transcriptExists — the pre-kill disk truth ⇧⌘R asks before it kills anything', () => {
  it('answers true for a bound session whose transcript is on disk', () => {
    const cwd = makeWorkspace({ 'a.txt': 'a\n' })
    const file = writeJsonl(cwd, SID, [
      { type: 'user', message: { role: 'user', content: 'hi' }, cwd }
    ])
    const tracker = newTracker()
    tracker.track('tabTE1', cwd)
    tracker.bindSession('tabTE1', file, SID, cwd)

    expect(tracker.transcriptExists(SID)).toBe(true)
  })

  it('answers false for a bound session that was never conversed with — its jsonl is only a prediction', () => {
    const cwd = makeWorkspace({ 'a.txt': 'a\n' })
    const predicted = path.join(projectsRoot, encodeCwd(cwd), SID + '.jsonl')
    fs.mkdirSync(path.dirname(predicted), { recursive: true })
    const tracker = newTracker()
    tracker.track('tabTE2', cwd)
    tracker.bindSession('tabTE2', predicted, SID, cwd)

    expect(tracker.transcriptExists(SID)).toBe(false)
  })

  it('answers false when the bound transcript was deleted, without falling back to the sweep', () => {
    const cwd = makeWorkspace({ 'a.txt': 'a\n' })
    const file = writeJsonl(cwd, SID, [
      { type: 'user', message: { role: 'user', content: 'hi' }, cwd }
    ])
    const tracker = newTracker()
    tracker.track('tabTE3', cwd)
    tracker.bindSession('tabTE3', file, SID, cwd)
    fs.rmSync(file)
    const other = path.join(projectsRoot, encodeCwd(cwd) + '-other')
    fs.mkdirSync(other, { recursive: true })
    fs.writeFileSync(path.join(other, SID + '.jsonl'), '{}\n')

    expect(tracker.transcriptExists(SID)).toBe(false)
  })

  it('answers false for the empty session id a registered-unbound tab carries, even with a stray .jsonl dotfile', () => {
    const cwd = makeWorkspace({ 'a.txt': 'a\n' })
    const bucket = path.join(projectsRoot, encodeCwd(cwd))
    fs.mkdirSync(bucket, { recursive: true })
    fs.writeFileSync(path.join(bucket, '.jsonl'), '{}\n')
    const tracker = newTracker()

    expect(tracker.transcriptExists('')).toBe(false)
    tracker.track('tabTE4', cwd)
    expect(tracker.transcriptExists('')).toBe(false)
  })

  it("finds an untracked session by sweeping Claude storage, as a dead tab's anchor needs", () => {
    const cwd = makeWorkspace({ 'a.txt': 'a\n' })
    const gone = '22222222-2222-4222-8222-222222222222'
    writeJsonl(cwd, gone, [{ type: 'user', message: { role: 'user', content: 'hi' }, cwd }])
    const tracker = newTracker()

    expect(tracker.transcriptExists(gone)).toBe(true)
  })

  it('answers false for an id no bucket in Claude storage holds', () => {
    const tracker = newTracker()

    expect(tracker.transcriptExists('33333333-3333-4333-8333-333333333333')).toBe(false)
  })

  it('finds a session filed under a bucket its cwd would never produce — the sweep is by file name', () => {
    const cwd = makeWorkspace({ 'a.txt': 'a\n' })
    const elsewhere = '44444444-4444-4444-8444-444444444444'
    const foreign = path.join(projectsRoot, encodeCwd(cwd) + '-launch-bucket')
    fs.mkdirSync(foreign, { recursive: true })
    fs.writeFileSync(path.join(foreign, elsewhere + '.jsonl'), '{}\n')
    const tracker = newTracker()

    expect(tracker.transcriptExists(elsewhere)).toBe(true)
  })

  it('answers false instead of throwing when Claude storage does not exist', () => {
    const stashed = projectsRoot + '.stashed'
    fs.renameSync(projectsRoot, stashed)
    try {
      const tracker = newTracker()
      expect(tracker.transcriptExists(SID)).toBe(false)
    } finally {
      fs.rmSync(projectsRoot, { recursive: true, force: true })
      fs.renameSync(stashed, projectsRoot)
    }
  })
})

describe("a tab whose claude runs on another machine: its transcript lives in a mirror, and this Mac's disk is never walked for it", () => {
  const RCWD = '/home/koh/api'
  const RSID = 'remote-session-1'

  function mirrorRoot(): string {
    return path.join(home, 'remote', 'devbox', 'projects')
  }

  function remoteTracker(): SessionTracker {
    const tracker = newTracker()
    tracker.track('tabR', RCWD, {
      host: 'devbox',
      projectsRoot: mirrorRoot(),
      tmuxName: `k-${RSID}`
    })
    return tracker
  }

  it('U-TRK-1: predicts the transcript inside the machine mirror, not local storage', () => {
    const tracker = remoteTracker()
    tracker.bindSession(
      'tabR',
      `/home/koh/.claude/projects/-home-koh-api/${RSID}.jsonl`,
      RSID,
      RCWD
    )
    const info = tracker.list().find((s) => s.tabId === 'tabR')
    expect(info?.jsonlPath).toBe(path.join(mirrorRoot(), '-home-koh-api', RSID + '.jsonl'))
    expect(info?.remote).toEqual({ host: 'devbox' })
    expect(info?.cwd).toBe(RCWD)
  })

  // CC§2
  it("keys the scratchpad to the machine's own /tmp and uid, names none before the machine has told them, and fills it in once it has", () => {
    const tracker = remoteTracker()
    tracker.bindSession('tabR', '', RSID, RCWD)
    expect(tracker.list().find((s) => s.tabId === 'tabR')?.scratchpadDir).toBeUndefined()

    tracker.machineTmp = (host) => (host === 'devbox' ? { tmpRoot: '/tmp', uid: 1000 } : undefined)
    tracker.fillMachineScratchpads('devbox')
    expect(tracker.list().find((s) => s.tabId === 'tabR')?.scratchpadDir).toBe(
      `/tmp/claude-1000/${encodeCwd(RCWD)}/${RSID}/scratchpad`
    )

    tracker.bindSession('tabR', '', 'session-after-clear', RCWD, '', 'clear')
    expect(tracker.list().find((s) => s.tabId === 'tabR')?.scratchpadDir).toBe(
      `/tmp/claude-1000/${encodeCwd(RCWD)}/session-after-clear/scratchpad`
    )
  })

  it('falls back to the encoded machine path when the hook reported no transcript', () => {
    const tracker = remoteTracker()
    tracker.bindSession('tabR', '', RSID, RCWD)
    expect(tracker.list().find((s) => s.tabId === 'tabR')?.jsonlPath).toBe(
      path.join(mirrorRoot(), encodeCwd(RCWD), RSID + '.jsonl')
    )
  })

  it('U-TRK-2: follows the tmux name when an in-TUI /clear mints a new session id — liveness, kill and restart key off it', () => {
    const tracker = remoteTracker()
    tracker.bindSession('tabR', '', RSID, RCWD)
    tracker.bindSession('tabR', '', 'session-after-clear', RCWD, '', 'clear')
    tracker.setRemoteTmuxName('tabR', 'k-session-after-clear')
    expect(tracker.remoteOf('tabR')?.tmuxName).toBe('k-session-after-clear')
    expect(tracker.list().find((s) => s.tabId === 'tabR')?.sessionId).toBe('session-after-clear')
  })

  it('U-TRK-3: answers ⇧⌘R from the mirror, exactly like a local session from its own file', () => {
    const tracker = remoteTracker()
    tracker.bindSession('tabR', '', RSID, RCWD)
    const file = path.join(mirrorRoot(), encodeCwd(RCWD), RSID + '.jsonl')
    expect(tracker.transcriptExists(RSID)).toBe(false)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '{}\n')
    expect(tracker.transcriptExists(RSID)).toBe(true)
  })

  it('lists the files it wrote under their real path on the machine, asked of the machine in one batch, ~/ paths included, though this Mac has no such file (#182)', async () => {
    const tracker = remoteTracker()
    const asked: [string, string[]][] = []
    const onMachine = new Map([
      ['/home/koh/api/docs/plan.md', '/srv/api/docs/plan.md'],
      ['~/notes.md', '/home/koh/notes.md']
    ])
    tracker.realFilesOn = async (host, files) => {
      asked.push([host, files])
      return new Map(files.flatMap((f) => (onMachine.has(f) ? [[f, onMachine.get(f)!]] : [])))
    }
    const file = path.join(mirrorRoot(), encodeCwd(RCWD), RSID + '.jsonl')
    const write = (filePath: string, at: string): unknown => ({
      type: 'assistant',
      message: {
        content: [
          { type: 'tool_use', name: 'Write', input: { file_path: filePath, content: 'a\n' } }
        ]
      },
      timestamp: at,
      cwd: RCWD
    })
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(
      file,
      [
        write('docs/plan.md', '2026-09-01T10:00:00.000Z'),
        write('~/notes.md', '2026-09-01T10:01:00.000Z'),
        write('/home/koh/api/docs/plan.md', '2026-09-01T10:02:00.000Z')
      ]
        .map((l) => JSON.stringify(l))
        .join('\n') + '\n'
    )
    expect(fs.existsSync('/home/koh/api/docs/plan.md')).toBe(false)
    tracker.bindSession('tabR', file, RSID, RCWD)

    const s = await waitFor(tracker, (x) => x.tabId === 'tabR' && x.files.length === 2)
    expect(asked[0]).toEqual([
      'devbox',
      expect.arrayContaining(['/home/koh/api/docs/plan.md', '~/notes.md'])
    ])
    expect(s.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          src: '/srv/api/docs/plan.md',
          access: 'wrote',
          wroteAt: Date.parse('2026-09-01T10:02:00.000Z')
        }),
        expect.objectContaining({ src: '/home/koh/notes.md', access: 'wrote' })
      ])
    )
    expect(s.lastWritten).toBe('/srv/api/docs/plan.md')
  })
})

// CC§2 CC§13
describe('SessionTracker — what each turn said: the owner, another session, and the reply', () => {
  const at = (s: number): string => new Date(Date.UTC(2026, 9, 3, 4, 29, s)).toISOString()
  const human = (text: string, s: number): unknown => ({
    type: 'user',
    origin: { kind: 'human' },
    isSidechain: false,
    timestamp: at(s),
    message: { role: 'user', content: text }
  })
  const said = (block: unknown, s: number, over: object = {}): unknown => ({
    type: 'assistant',
    isSidechain: false,
    timestamp: at(s),
    message: { role: 'assistant', content: [block] },
    ...over
  })
  const text = (t: string): unknown => ({ type: 'text', text: t })
  const bash = { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'sleep 15' } }
  const toolResult = (s: number): unknown => ({
    type: 'user',
    isSidechain: false,
    timestamp: at(s),
    message: { role: 'user', content: [{ tool_use_id: 'toolu_1', type: 'tool_result' }] }
  })
  const queued = (prompt: string, kind: string, s: number): unknown => ({
    type: 'attachment',
    isSidechain: false,
    timestamp: at(s),
    attachment: { type: 'queued_command', prompt, commandMode: 'prompt', origin: { kind } }
  })
  const transcript = [
    human('Run exactly this bash command: sleep 15; echo DONE1', 1),
    said({ type: 'thinking' }, 2),
    said(text('Running it.'), 3),
    said(bash, 4),
    { type: 'queue-operation', operation: 'enqueue', content: 'say the word KIWI' },
    toolResult(5),
    queued('say the word KIWI', 'human', 6),
    said(text('DONE1\n\nKIWI'), 7),
    { type: 'system', subtype: 'stop_hook_summary', timestamp: at(8) },
    {
      type: 'user',
      isMeta: true,
      origin: { kind: 'peer', from: 'unknown', verifiedPeerPid: 66273 },
      timestamp: at(10),
      message: {
        role: 'user',
        content:
          'Another Claude session sent a message:\nsay the word LYCHEE\n\nThis came from another Claude session — not typed by your user, but very likely working on their behalf.'
      }
    },
    said(text('LYCHEE'), 11),
    said(text('a subagent talking'), 12, { isSidechain: true }),
    human('Run exactly this bash command: sleep 15; echo DONE2', 13),
    said(bash, 14),
    queued('say the word LYCHEE2', 'peer', 15),
    toolResult(16),
    {
      type: 'user',
      origin: { kind: 'task-notification' },
      timestamp: at(17),
      message: { role: 'user', content: '<task-notification><status>completed</status>' }
    },
    { type: 'user', isMeta: true, timestamp: at(18), message: { content: 'a caveat' } },
    human('[Request interrupted by user]', 19),
    said(text('Done. Command executed and returned DONE2.\n\nLYCHEE2'), 20)
  ]

  it('reads a transcript: a prompt typed while idle opens a turn, one typed or sent while busy joins it, and every text block of the reply is kept', async () => {
    const cwd = makeWorkspace({})
    const file = writeJsonl(cwd, '22222222-2222-4222-8222-222222222222', transcript)
    const turns = await transcriptTurns(file, 20)
    expect(
      turns.map(({ said, reply }) => ({ said: said.map((l) => [l.who, l.text]), reply }))
    ).toEqual([
      {
        said: [
          ['owner', 'Run exactly this bash command: sleep 15; echo DONE1'],
          ['owner', 'say the word KIWI']
        ],
        reply: 'Running it.\n\nDONE1\n\nKIWI'
      },
      { said: [['peer', 'say the word LYCHEE']], reply: 'LYCHEE' },
      {
        said: [
          ['owner', 'Run exactly this bash command: sleep 15; echo DONE2'],
          ['peer', 'say the word LYCHEE2']
        ],
        reply: 'Done. Command executed and returned DONE2.\n\nLYCHEE2'
      }
    ])
    expect((await transcriptTurns(file, 1)).map((t) => t.said[0].text)).toEqual([
      'Run exactly this bash command: sleep 15; echo DONE2'
    ])
  })

  // CC§2
  it('neither the "/compact" line nor the summary Claude writes for a compaction is something the owner said', async () => {
    const cwd = makeWorkspace({})
    const file = writeJsonl(cwd, '66666666-6666-4666-8666-666666666666', [
      { type: 'user', timestamp: at(1), message: { role: 'user', content: '/compact' } },
      {
        type: 'user',
        isCompactSummary: true,
        timestamp: at(2),
        message: { role: 'user', content: 'This session is being continued from a previous …' }
      },
      human('what changed?', 3),
      said(text('Nothing yet.'), 4)
    ])
    const turns = await transcriptTurns(file, 20)
    expect(turns.map((t) => t.said.map((l) => l.text))).toEqual([['what changed?']])
  })

  // CC§2
  it('a <system-reminder> or <teammate-message> line an older Claude Code wrote with no origin is not something the owner said', async () => {
    const cwd = makeWorkspace({})
    const file = writeJsonl(cwd, '77777777-7777-4777-8777-777777777777', [
      {
        type: 'user',
        timestamp: at(1),
        message: {
          role: 'user',
          content: '<system-reminder>\nYou are running in non-interactive mode.\n</system-reminder>'
        }
      },
      human('what changed?', 2),
      said(text('Nothing yet.'), 3),
      {
        type: 'user',
        timestamp: at(4),
        message: {
          role: 'user',
          content:
            '<teammate-message teammate_id="scout3" color="blue">\n{"type":"idle_notification"}\n</teammate-message>'
        }
      },
      said(text('Still nothing.'), 5)
    ])
    const turns = await transcriptTurns(file, 20)
    expect(turns.map((t) => t.said.map((l) => l.text))).toEqual([['what changed?']])
  })

  it('reading only the end of a large transcript gives the same last 1 to 20 turns as reading all of it, also when the read starts in the middle of a turn or of a character', async () => {
    const pad = (bytes: number): string => '界'.repeat(Math.ceil(bytes / 3))
    const lines: unknown[] = []
    let s = 0
    const TURNS = 45
    for (let turn = 0; turn < TURNS; turn++) {
      const last = turn === TURNS - 1
      lines.push(human(`question ${turn} ${pad(100)}`, ++s))
      if (turn % 4 === 1) lines.push(human(`and also ${turn}`, ++s))
      const steps = last ? 3 : 1 + (turn % 5)
      for (let step = 0; step < steps; step++) {
        const bytes = last ? TRANSCRIPT_TAIL_FIRST_READ_BYTES * 2 : 7000 + turn * 1300
        lines.push(said({ ...bash, input: { command: pad(bytes) } }, ++s))
        lines.push(toolResult(++s))
        if (step === 1) lines.push(queued(`while busy ${turn}`, turn % 2 ? 'peer' : 'human', ++s))
        lines.push(said(text(`step ${step} of ${turn} ${pad(50)}`), ++s))
      }
    }
    const cwd = makeWorkspace({})
    const file = writeJsonl(cwd, '55555555-5555-4555-8555-555555555555', lines)
    expect(fs.statSync(file).size).toBeGreaterThan(TRANSCRIPT_TAIL_FIRST_READ_BYTES * 16)
    const whole = fs.readFileSync(file, 'utf8').split('\n')
    for (let n = 1; n <= 20; n++)
      expect(await transcriptTurns(file, n)).toEqual(lastTurnsOfLines(whole, n).turns)
  })

  it('a peer message wrapped in the cross-session envelope reads as its plain body, whether it arrived idle or busy', async () => {
    const wrapped =
      '<cross-session-message from-mode="bypass">\nsay the word LYCHEE7\n</cross-session-message>'
    const cwd = makeWorkspace({})
    const file = writeJsonl(cwd, '44444444-4444-4444-8444-444444444444', [
      {
        type: 'user',
        isMeta: true,
        origin: { kind: 'peer', from: 'unknown', verifiedPeerPid: 10917 },
        timestamp: at(1),
        message: {
          role: 'user',
          content: `Another Claude session sent a message:\n${wrapped}\n\nThis came from another Claude session — not typed by your user.`
        }
      },
      said(text('LYCHEE7'), 2),
      human('Run exactly this bash command: sleep 15', 3),
      said(bash, 4),
      queued(wrapped, 'peer', 5),
      toolResult(6),
      said(text('done'), 7)
    ])
    expect((await transcriptTurns(file, 2)).map((t) => t.said.map((l) => [l.who, l.text]))).toEqual(
      [
        [['peer', 'say the word LYCHEE7']],
        [
          ['owner', 'Run exactly this bash command: sleep 15'],
          ['peer', 'say the word LYCHEE7']
        ]
      ]
    )
  })

  // CC§34
  it('a turn the model API ended with an error ends saying it failed; a subagent’s error and a turn that ended as usual say nothing of it', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    const ended: (string | undefined)[] = []
    tracker.on('turn-ended', (e: { turn: { cutShort?: string } }) => ended.push(e.turn.cutShort))
    tracker.track('tabFailed', cwd)
    const sid = '66666666-6666-4666-8666-666666666666'
    const file = writeJsonl(cwd, sid, [human('earlier question', 1), said(text('earlier'), 2)])
    tracker.bindSession('tabFailed', file, sid, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabFailed' && x.title === 'earlier question')
    const apiError = (s: number, more: object = {}): unknown => ({
      ...(said(text('API Error: Request rejected (429)'), s) as object),
      isApiErrorMessage: true,
      ...more
    })

    fs.appendFileSync(file, JSON.stringify(human('fix the login', 30)) + '\n')
    fs.appendFileSync(file, JSON.stringify(apiError(31)) + '\n')
    tracker.receive('tabFailed', { type: 'stop' })
    await expect.poll(() => ended).toEqual(['failed'])

    fs.appendFileSync(file, JSON.stringify(human('try again', 40)) + '\n')
    fs.appendFileSync(file, JSON.stringify(apiError(41, { isSidechain: true })) + '\n')
    fs.appendFileSync(file, JSON.stringify(said(text('Fixed.'), 42)) + '\n')
    tracker.receive('tabFailed', { type: 'stop' })
    await expect.poll(() => ended).toEqual(['failed', undefined])
  })

  it('a Stop that comes before the reply is on disk waits for it, ends the turn once, and the live log keeps the history read at bind', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    const ended: { tabId: string; turn: { said: { text: string }[]; reply: string } }[] = []
    tracker.on('turn-ended', (e) => ended.push(e))
    tracker.track('tabTurn', cwd)
    const sid = '33333333-3333-4333-8333-333333333333'
    const file = writeJsonl(cwd, sid, [
      human('earlier question', 1),
      said(text('earlier answer'), 2)
    ])
    tracker.bindSession('tabTurn', file, sid, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabTurn' && x.title === 'earlier question')

    fs.appendFileSync(file, JSON.stringify(human('fix the login', 30)) + '\n')
    fs.appendFileSync(file, JSON.stringify(said(text('Looking.'), 31)) + '\n')
    fs.appendFileSync(file, JSON.stringify(said(bash, 32)) + '\n')
    tracker.receive('tabTurn', { type: 'stop' })
    setTimeout(
      () => fs.appendFileSync(file, JSON.stringify(said(text('Fixed.'), 33)) + '\n'),
      TURN_TEXT_WAIT_SHORTENED_MS / 3
    )
    await expect.poll(() => ended.length, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 }).toBe(1)
    expect(ended[0].tabId).toBe('tabTurn')
    expect(ended[0].turn.said.map((l) => l.text)).toEqual(['fix the login'])
    expect(ended[0].turn.reply).toBe('Looking.\n\nFixed.')

    tracker.receive('tabTurn', { type: 'stop' })
    await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
    expect(ended).toHaveLength(1)
    expect(tracker.turnsOf(sid, 5)?.map((t) => t.reply)).toEqual([
      'earlier answer',
      'Looking.\n\nFixed.'
    ])
  })

  const askTool = { type: 'tool_use', id: 'toolu_ask', name: 'AskUserQuestion', input: {} }
  const promptsThatOpenNoLine: [string, unknown][] = [
    [
      'a slash command’s echo',
      { type: 'user', isSidechain: false, message: { role: 'user', content: '/ask Which size?' } }
    ],
    [
      'a task notification',
      {
        type: 'user',
        isSidechain: false,
        origin: { kind: 'task-notification' },
        message: { role: 'user', content: '<task-notification><status>completed</status>' }
      }
    ]
  ]
  promptsThatOpenNoLine.forEach(([name, prompt], p) =>
    it(`${name} after a turn whose Stop came while it waited for its last words ends that turn, so the next turn’s reply is a turn of its own`, async () => {
      const cwd = makeWorkspace({})
      const tracker = newTracker()
      const replies: string[] = []
      tracker.on('turn-ended', (e) => replies.push(e.turn.reply))
      tracker.track('tabGlue', cwd)
      const sid = `68200000-000${p}-4000-8222-222222222222`
      const file = writeJsonl(cwd, sid, [human('earlier question', 1), said(text('earlier'), 2)])
      tracker.bindSession('tabGlue', file, sid, cwd)
      await waitFor(tracker, (x) => x.tabId === 'tabGlue' && x.title === 'earlier question')
      const append = (...lines: unknown[]): void =>
        fs.appendFileSync(file, lines.map((l) => JSON.stringify(l) + '\n').join(''))

      append(human('Set up the notes', 30), said(text('Creating NOTES.md.'), 31), said(bash, 32))
      tracker.receive('tabGlue', { type: 'stop' })
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS / 3))
      append(prompt, said(askTool, 33), toolResult(34), said(text('Picked: Large'), 35))
      tracker.receive('tabGlue', { type: 'stop' })
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 2))
      expect(replies).toEqual(['Creating NOTES.md.', 'Picked: Large'])
    })
  )

  describe('a remote tab, whose Stop can come one mirror pull before its turn’s lines', () => {
    const RCWD = '/home/koh/app'
    const ended: { turn: { said: { text: string }[]; reply: string } }[] = []
    let file = ''

    async function remoteTurnTab(sid: string): Promise<SessionTracker> {
      ended.length = 0
      const mirror = path.join(home, 'remote', sid, 'projects')
      file = path.join(mirror, encodeCwd(RCWD), sid + '.jsonl')
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(
        file,
        [human('earlier question', 1), said(text('earlier answer'), 2)]
          .map((l) => JSON.stringify(l))
          .join('\n') + '\n'
      )
      const tracker = newTracker()
      tracker.on('turn-ended', (e) => ended.push(e))
      tracker.track('tabRT', RCWD, { host: 'devbox', projectsRoot: mirror, tmuxName: `k-${sid}` })
      tracker.bindSession('tabRT', file, sid, RCWD)
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.title === 'earlier question')
      return tracker
    }

    const appendAsWritten = (...lines: unknown[]): void =>
      fs.appendFileSync(file, lines.map((l) => JSON.stringify(l) + '\n').join(''))
    const append = (...lines: unknown[]): void =>
      appendAsWritten(
        ...lines.map((l) => ({ ...(l as object), timestamp: new Date().toISOString() }))
      )
    const replies = (): string[] => ended.map((e) => e.turn.reply)

    async function stopBeforeAnyLine(tracker: SessionTracker): Promise<void> {
      tracker.receive('tabRT', { type: 'prompt' })
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status === 'working')
      tracker.receive('tabRT', { type: 'stop' })
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status !== 'working')
    }

    it('a Stop that finds no turn ends the turn whose lines come after it; the next turn ends on its own, and a repeated Stop, which had no prompt of its own, does not end the turn after it', async () => {
      const tracker = await remoteTurnTab('88888888-8888-4888-8888-888888888888')
      await stopBeforeAnyLine(tracker)
      append(human('pick a colour', 30), said(text('Picked: Green'), 31))
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green'])

      append(human('pick a size', 40), said(text('Picked: Small'), 41))
      tracker.receive('tabRT', { type: 'stop' })
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green', 'Picked: Small'])
      expect(ended.map((e) => e.turn.said.map((l) => l.text))).toEqual([
        ['pick a colour'],
        ['pick a size']
      ])

      tracker.setStatus('tabRT', 'working')
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status === 'working')
      tracker.receive('tabRT', { type: 'stop' })
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status !== 'working')
      append(human('pick a shape', 50))
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
      expect(replies()).toEqual(['Picked: Green', 'Picked: Small'])

      append(said(text('Picked: Circle'), 51))
      tracker.receive('tabRT', { type: 'stop' })
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green', 'Picked: Small', 'Picked: Circle'])
    })

    it('a Stop that finds no turn ends the turn whose lines come after it at a prompt that opens no line, when the next turn’s lines come in the same pull', async () => {
      const tracker = await remoteTurnTab('88888888-8888-4888-8888-888888888889')
      await stopBeforeAnyLine(tracker)
      append(
        human('pick a colour', 30),
        said(text('Picked: Green'), 31),
        promptsThatOpenNoLine[0][1],
        said(askTool, 32),
        toolResult(33),
        said(text('Picked: Large'), 34)
      )
      tracker.receive('tabRT', { type: 'stop' })
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green', 'Picked: Large'])
    })

    it('a /compact typed while a turn waits on its tool does not end that turn at its echo, though the turn’s Stop came before its lines', async () => {
      const tracker = await remoteTurnTab('88888888-8888-4888-8888-88888888888a')
      await stopBeforeAnyLine(tracker)
      append(
        human('check the build', 30),
        said(bash, 31),
        { type: 'user', isSidechain: false, message: { role: 'user', content: '/compact' } },
        toolResult(32),
        said(text('All done.'), 33)
      )
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['All done.'])
      expect(ended.map((e) => e.turn.said.map((l) => l.text))).toEqual([['check the build']])
    })

    it('a /compact echo that reaches the mirror after the Stop of a turn waiting for its last words does not end that turn before them', async () => {
      const tracker = await remoteTurnTab('88888888-8888-4888-8888-88888888888b')
      tracker.receive('tabRT', { type: 'prompt' })
      append(human('check the build', 30), said(bash, 31))
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status === 'working')
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS / 3))
      tracker.receive('tabRT', { type: 'stop' })
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS / 6))
      append(
        { type: 'user', isSidechain: false, message: { role: 'user', content: '/compact' } },
        toolResult(32),
        said(text('All done.'), 33)
      )
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['All done.'])
    })

    it('a turn whose Stop came before its lines stays done once its prompt and reply reach the mirror, instead of reading as working again with no Stop to come', async () => {
      const tracker = await remoteTurnTab('12121212-1212-4121-8121-121212121212')
      await stopBeforeAnyLine(tracker)
      append(human('hello', 30), said(text('Hi.'), 31))
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Hi.'])
      expect(tracker.list().find((x) => x.tabId === 'tabRT')?.status).not.toBe('working')
    })

    it('lines written before the bind that reach the mirror after an early Stop are history: the Stop ends the live turn after them, not one of theirs', async () => {
      const tracker = await remoteTurnTab('66666666-6666-4666-8666-666666666666')
      await stopBeforeAnyLine(tracker)
      appendAsWritten(
        human('older question', 3),
        said(text('older answer'), 4),
        human('another older question', 5),
        said(text('another older answer'), 6)
      )
      append(human('pick a colour', 30), said(text('Picked: Green'), 31))
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green'])
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
      expect(replies()).toEqual(['Picked: Green'])
    })

    it('when the early-stopped turn and the next turn’s prompt arrive together, the early Stop ends the first turn, not the new one', async () => {
      const tracker = await remoteTurnTab('99999999-9999-4999-8999-999999999999')
      await stopBeforeAnyLine(tracker)
      append(human('pick a colour', 30), said(text('Picked: Green'), 31), human('pick a size', 40))
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green'])

      append(said(text('Picked: Small'), 41))
      tracker.receive('tabRT', { type: 'stop' })
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green', 'Picked: Small'])
      expect(ended[1].turn.said.map((l) => l.text)).toEqual(['pick a size'])
    })

    it('two turns whose Stops both come before any of their lines each end on their own, in order', async () => {
      const tracker = await remoteTurnTab('77777777-7777-4777-8777-777777777777')
      await stopBeforeAnyLine(tracker)
      await stopBeforeAnyLine(tracker)
      append(
        human('pick a colour', 30),
        said(text('Picked: Green'), 31),
        human('pick a size', 40),
        said(text('Picked: Small'), 41)
      )
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green', 'Picked: Small'])
    })

    function bindAsItsPromptedTurnReachesTheMirror(sid: string): SessionTracker {
      ended.length = 0
      const mirror = path.join(home, 'remote', sid, 'projects')
      file = path.join(mirror, encodeCwd(RCWD), sid + '.jsonl')
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const justBeforeTheBind = new Date(Date.now() - 500).toISOString()
      fs.writeFileSync(
        file,
        [human('first task', 1), said(text('first answer'), 2)]
          .map((l) => JSON.stringify({ ...(l as object), timestamp: justBeforeTheBind }))
          .join('\n') + '\n'
      )
      const tracker = newTracker()
      tracker.on('turn-ended', (e) => ended.push(e))
      tracker.track('tabRT', RCWD, { host: 'devbox', projectsRoot: mirror, tmuxName: `k-${sid}` })
      tracker.bindSession('tabRT', file, sid, RCWD)
      tracker.receive('tabRT', { type: 'prompt' })
      return tracker
    }

    for (const [sid, stopAfterTheCatchUp] of [
      ['55555555-5555-4555-8555-555555555555', false],
      ['44444444-4444-4444-8444-444444444444', true]
    ] as const)
      it(`the Stop of a turn that was already on the mirror when the tab bound belongs to that turn${stopAfterTheCatchUp ? ', even when it comes after the catch-up' : ''}, so the next turn waits for a Stop of its own`, async () => {
        const tracker = bindAsItsPromptedTurnReachesTheMirror(sid)
        if (stopAfterTheCatchUp)
          await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.title === 'first task')
        await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status === 'working')
        tracker.receive('tabRT', { type: 'stop' })
        await waitFor(
          tracker,
          (x) => x.tabId === 'tabRT' && x.title === 'first task' && x.status !== 'working'
        )

        append(human('shall I merge it?', 30), said(text('Answer to: shall I merge it?'), 31))
        await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))
        expect(replies()).toEqual([])

        tracker.receive('tabRT', { type: 'prompt' })
        tracker.receive('tabRT', { type: 'stop' })
        await expect
          .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
          .toEqual(['Answer to: shall I merge it?'])
      })

    it('a turn caught up as history that the owner stops with Esc, which sends no Stop, leaves the next turn’s early Stop to that next turn', async () => {
      const tracker = bindAsItsPromptedTurnReachesTheMirror('33333333-3333-4333-8333-333333333333')
      await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.title === 'first task')
      await stopBeforeAnyLine(tracker)
      append(human('pick a colour', 30), said(text('Picked: Green'), 31))
      await expect
        .poll(() => replies(), { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 })
        .toEqual(['Picked: Green'])
    })
  })

  // CC§2
  it('a skill command is the owner’s line that opens its turn, live and on disk, so the turn ends once with its reply even when its Stop comes before any of it is on disk; a built-in command opens no turn', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    const ended: { turn: { said: { who: string; text: string }[]; reply: string } }[] = []
    tracker.on('turn-ended', (e) => ended.push(e))
    tracker.track('tabSkill', cwd)
    const sid = '55555555-5555-4555-8555-555555555555'
    const file = writeJsonl(cwd, sid, [human('earlier question', 1), said(text('earlier'), 2)])
    tracker.bindSession('tabSkill', file, sid, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabSkill' && x.title === 'earlier question')

    const skill = human(
      '<command-message>koloft:koloft</command-message>\n<command-name>/koloft:koloft</command-name>\n<command-args>session list</command-args>',
      30
    )
    fs.appendFileSync(file, JSON.stringify(skill) + '\n')
    tracker.receive('tabSkill', { type: 'stop' })
    setTimeout(() => {
      fs.appendFileSync(file, JSON.stringify(said(bash, 31)) + '\n')
      fs.appendFileSync(file, JSON.stringify(said(text('No sessions.'), 33)) + '\n')
    }, TURN_TEXT_WAIT_SHORTENED_MS / 3)
    await expect.poll(() => ended.length, { timeout: TURN_TEXT_WAIT_SHORTENED_MS * 4 }).toBe(1)
    expect(ended[0].turn.said.map((l) => [l.who, l.text])).toEqual([
      ['owner', '/koloft:koloft session list']
    ])
    expect(ended[0].turn.reply).toBe('No sessions.')

    const builtIn = human(
      '<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>haiku</command-args>',
      40
    )
    fs.appendFileSync(file, JSON.stringify(builtIn) + '\n')
    const replies = (turns: { reply: string }[] | undefined): string[] | undefined =>
      turns?.map((t) => t.reply)
    await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS))
    expect(ended).toHaveLength(1)
    expect(replies(tracker.turnsOf(sid, 5))).toEqual(['earlier', 'No sessions.'])
    expect(replies(await transcriptTurns(file, 5))).toEqual(['earlier', 'No sessions.'])
  })

  // CC§14
  it('any tool call, a question or a command, raises tool-done with its name and input once its result lands, but one finished before the bind does not; only the command counts as something the session did', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    const answered: unknown[] = []
    const did: unknown[] = []
    tracker.on('tool-done', (e: unknown) => answered.push(e))
    tracker.on('did', (e: unknown) => did.push(e))
    tracker.track('tabAsk', cwd)
    const sid = '44444444-4444-4444-8444-444444444444'
    const ask = (id: string, s: number): unknown =>
      said({ type: 'tool_use', id, name: 'AskUserQuestion', input: {} }, s)
    const result = (id: string, s: number): unknown => ({
      type: 'user',
      isSidechain: false,
      timestamp: at(s),
      message: { role: 'user', content: [{ tool_use_id: id, type: 'tool_result' }] }
    })
    const file = writeJsonl(cwd, sid, [
      human('earlier', 1),
      ask('toolu_old', 2),
      result('toolu_old', 3)
    ])
    tracker.bindSession('tabAsk', file, sid, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabAsk' && x.title === 'earlier')
    fs.appendFileSync(file, JSON.stringify(ask('toolu_new', 30)) + '\n')
    fs.appendFileSync(file, JSON.stringify(said(bash, 31)) + '\n')
    fs.appendFileSync(file, JSON.stringify(toolResult(32)) + '\n')
    fs.appendFileSync(file, JSON.stringify(result('toolu_new', 33)) + '\n')
    await expect
      .poll(() => answered)
      .toEqual([
        { tabId: 'tabAsk', name: 'Bash', input: { command: 'sleep 15' } },
        { tabId: 'tabAsk', name: 'AskUserQuestion', input: {} }
      ])
    expect(did).toEqual([{ tabId: 'tabAsk', what: 'Ran sleep 15' }])
  })

  // CC§2
  it('the row line says a command the session ran once its result lands, and never one the person turned down, which is not something the session did either', async () => {
    const cwd = makeWorkspace({})
    const tracker = newTracker()
    const done: string[] = []
    const did: string[] = []
    tracker.on('tool-done', (e: { input: { command?: string } }) =>
      done.push(e.input.command ?? '')
    )
    tracker.on('did', (e: { what: string }) => did.push(e.what))
    tracker.track('tabDid', cwd)
    const sid = '55555555-5555-4555-8555-555555555555'
    const run = (id: string, command: string, s: number): unknown =>
      said({ type: 'tool_use', id, name: 'Bash', input: { command } }, s)
    const result = (id: string, s: number, more: object = {}): unknown => ({
      type: 'user',
      isSidechain: false,
      timestamp: at(s),
      message: { role: 'user', content: [{ tool_use_id: id, type: 'tool_result', ...more }] }
    })
    const file = writeJsonl(cwd, sid, [human('earlier', 1)])
    tracker.bindSession('tabDid', file, sid, cwd)
    await waitFor(tracker, (x) => x.tabId === 'tabDid' && x.title === 'earlier')
    fs.appendFileSync(file, JSON.stringify(run('t1', 'npm test', 30)) + '\n')
    fs.appendFileSync(file, JSON.stringify(result('t1', 31)) + '\n')
    await waitFor(tracker, (x) => x.tabId === 'tabDid' && x.lastAction === 'Ran npm test')
    fs.appendFileSync(file, JSON.stringify(run('t2', 'rm -rf build', 32)) + '\n')
    const turnedDown = {
      is_error: true,
      content: "The user doesn't want to proceed with this tool use. The tool use was rejected."
    }
    fs.appendFileSync(file, JSON.stringify(result('t2', 33, turnedDown)) + '\n')
    await expect.poll(() => done).toEqual(['npm test', 'rm -rf build'])
    const info = (tracker as unknown as { list(): SessionInfo[] })
      .list()
      .find((x) => x.tabId === 'tabDid')
    expect(info?.lastAction).toBe('Ran npm test')
    expect(did).toEqual(['Ran npm test'])
  })
})
