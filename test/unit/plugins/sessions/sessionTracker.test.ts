import { describe, it, expect, vi, onTestFinished } from 'vitest'
import fs from 'fs'
import path from 'path'
import type { ClaudeSessionInfo as SessionInfo } from '../../../../src/agents/claude/main/claudeSessionInfo'
import { encodeCwd } from '@shared/cwdKey'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-run-state-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

import {
  classifyUserPrompt,
  home,
  projectsRoot,
  newTracker,
  makeWorkspace,
  writeJsonl,
  waitFor,
  repoWithWorktree,
  SID,
  useSessionTrackers
} from '../../helpers/sessionTracker'
import { filesToldToASessionThatWroteThemAll } from '../../helpers/toldToAnotherSession'

useSessionTrackers()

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
      }) +
      '\n' +
      JSON.stringify({
        type: 'user',
        message: {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'b' + command.length, is_error: false, content: '' }
          ]
        },
        timestamp: new Date().toISOString(),
        cwd
      }) +
      '\n'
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

  // CC§2
  const callsWrite = (name: string, id: string) => ({
    type: 'assistant',
    message: {
      content: [{ type: 'tool_use', id, name: 'Write', input: { file_path: name, content: 'a\n' } }]
    }
  })
  const writeRan = (id: string) => ({
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] }
  })
  const wrote = (name: string, id = name) => [callsWrite(name, id), writeRan(id)]
  const minutesFromTheBind = (minutes: number, lines: object[]): object[] =>
    lines.map((line) => ({
      ...line,
      timestamp: new Date(Date.now() + minutes * 60_000).toISOString()
    }))
  const LAUNCHED_AT_MINUTE = -2
  const beforeTheLaunch = (...lines: object[]) => minutesFromTheBind(-3, lines)
  const betweenLaunchAndBind = (...lines: object[]) => minutesFromTheBind(-1, lines)
  const afterTheBind = (...lines: object[]) => minutesFromTheBind(1, lines)
  it.each([
    {
      session:
        'a resumed session, only the files written after the bind: a new one, one its old lines wrote too, and one whose Write was waiting for approval at the bind; not the rest of its old files',
      source: 'resume',
      transcript: () => [
        ...beforeTheLaunch(
          ...wrote('old.md'),
          ...wrote('again.md'),
          callsWrite('approved.md', 'asked')
        ),
        ...afterTheBind(writeRan('asked'), ...wrote('again.md', 'again'), ...wrote('new.md'))
      ],
      files: ['again.md', 'approved.md', 'new.md', 'old.md'],
      told: ['again.md', 'approved.md', 'new.md']
    },
    {
      session:
        'a brand-new session, every file, the one its transcript has stamped before the launch included',
      source: 'startup',
      transcript: () => [
        ...beforeTheLaunch(...wrote('first.md')),
        ...afterTheBind(...wrote('later.md'))
      ],
      files: ['first.md', 'later.md'],
      told: ['first.md', 'later.md']
    },
    {
      session:
        'a session resumed in a new tab, the file it wrote between the launch and the bind too, not the one from before the launch',
      source: 'resume',
      transcript: () => [
        ...beforeTheLaunch(...wrote('old.md')),
        ...betweenLaunchAndBind(...wrote('early.md')),
        ...afterTheBind(...wrote('new.md'))
      ],
      files: ['early.md', 'new.md', 'old.md'],
      told: ['early.md', 'new.md']
    },
    {
      session:
        'a session a tab that already held another one is switched to, not the file it wrote between the launch of the tab and the switch',
      source: 'resume',
      tabHeldAnotherSession: true,
      transcript: () => [
        ...betweenLaunchAndBind(...wrote('elsewhere.md')),
        ...afterTheBind(...wrote('new.md'))
      ],
      files: ['elsewhere.md', 'new.md'],
      told: ['new.md']
    }
  ])(
    'another open session is told, when the lines from before and after the bind are read in one look, of $session',
    async ({ source, tabHeldAnotherSession, transcript, files, told }) => {
      const cwd = makeWorkspace(Object.fromEntries(files.map((name) => [name, 'a\n'])))
      const file = writeJsonl(cwd, SID, transcript())
      const tracker = newTracker()
      const launchedAt = Date.now() + LAUNCHED_AT_MINUTE * 60_000
      const clock = vi.spyOn(Date, 'now').mockReturnValue(launchedAt)
      tracker.track('tabOld', cwd)
      clock.mockRestore()
      if (tabHeldAnotherSession) {
        const held = '22222222-2222-4222-8222-222222222222'
        tracker.bindSession('tabOld', writeJsonl(cwd, held, []), held, cwd, '', 'startup')
      }
      tracker.bindSession('tabOld', file, SID, cwd, '', source)
      const s = await waitFor(
        tracker,
        (x) => x.tabId === 'tabOld' && x.files.length === files.length && !!x.liveWrites
      )
      expect(await filesToldToASessionThatWroteThemAll(cwd, s)).toEqual(told)
    }
  )

  // CC§2
  const SKIPPED_AFTER_A_QUESTION =
    '[Tool call skipped: the turn paused before this call ran. Nothing refused it and it had no effects; re-run it if still needed.]'
  const TURNED_DOWN =
    "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed."
  const PUT_OFF_WITH_ESC =
    "The user doesn't want to take this action right now. STOP what you are doing and wait for the user to tell you how to proceed."
  const STOPPED_WITH_ESC_WHILE_RUNNING =
    TURNED_DOWN +
    '\n\nCorrection to the text above: this call was stopped while running, not refused before it ran. It may have run in part or in full, and its changes may have been written.'
  type Result = { isError: boolean; text: string; record?: Record<string, unknown> }
  const ran: Result = { isError: false, text: 'File created successfully' }
  const skipped: Result = {
    isError: true,
    text: SKIPPED_AFTER_A_QUESTION,
    record: { toolUseResult: SKIPPED_AFTER_A_QUESTION, toolDenialKind: 'cancelled' }
  }
  const turnedDown: Result = {
    isError: true,
    text: TURNED_DOWN,
    record: {
      toolUseResult: 'User rejected tool use',
      toolDenialKind: 'user-rejected',
      toolDenialBeforeRun: true
    }
  }
  const stoppedWithEscWhileRunning: Result = {
    isError: true,
    text: STOPPED_WITH_ESC_WHILE_RUNNING,
    record: {
      toolUseResult: 'User rejected tool use',
      toolDenialKind: 'user-rejected',
      toolCallEnded: 'stopped_during_run'
    }
  }
  const writeA = { name: 'Write', input: { file_path: 'a.ts', content: 'x\ny\n' } }
  const outcomes = [
    {
      outcome: 'were skipped after an answered question',
      fileTool: writeA,
      fileResult: skipped,
      bashResult: skipped,
      fileWritten: false,
      touchRan: false,
      liveWrites: 1
    },
    {
      outcome: 'were turned down by the person before they ran',
      fileTool: writeA,
      fileResult: turnedDown,
      bashResult: turnedDown,
      fileWritten: false,
      touchRan: false,
      liveWrites: 1
    },
    {
      outcome: 'ran (the file tool) and was stopped with Esc after it started (the touch)',
      fileTool: writeA,
      fileResult: ran,
      bashResult: stoppedWithEscWhileRunning,
      fileWritten: true,
      touchRan: true,
      liveWrites: 3
    },
    {
      outcome: 'was stopped with Esc after it started (the file tool) and ran (the touch)',
      fileTool: writeA,
      fileResult: stoppedWithEscWhileRunning,
      bashResult: { isError: false, text: '' },
      fileWritten: false,
      touchRan: true,
      liveWrites: 2
    },
    {
      outcome: 'ran',
      fileTool: writeA,
      fileResult: ran,
      bashResult: { isError: false, text: '' },
      fileWritten: true,
      touchRan: true,
      liveWrites: 3
    },
    {
      outcome: 'were put off with Esc (the file tool) and ran but failed (the touch)',
      fileTool: writeA,
      fileResult: { isError: true, text: PUT_OFF_WITH_ESC },
      bashResult: { isError: true, text: 'Exit code 1\ntouch: x: Permission denied' },
      fileWritten: false,
      wroteLineNotChecked: true,
      touchRan: true,
      liveWrites: 2
    },
    {
      outcome: 'failed on their own (an Edit whose old text is not there) and ran (the touch)',
      fileTool: {
        name: 'Edit',
        input: { file_path: 'a.ts', old_string: 'gone', new_string: 'new' }
      },
      fileResult: {
        isError: true,
        text: '<tool_use_error>String to replace not found in file.\nString: gone</tool_use_error>'
      },
      bashResult: { isError: false, text: '' },
      fileWritten: false,
      touchRan: true,
      liveWrites: 2
    }
  ]

  const toolResult = (id: string, r: Result, cwd: string, timestamp: string): unknown => ({
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: id, is_error: r.isError, content: r.text }]
    },
    ...r.record,
    cwd,
    timestamp
  })

  const questionThenWriteAndTouch = (
    o: (typeof outcomes)[number],
    cwd: string,
    timestamp: string
  ): unknown[] => [
    {
      type: 'assistant',
      message: {
        content: [
          {
            type: 'tool_use',
            id: 'q1',
            name: 'AskUserQuestion',
            input: {
              questions: [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }]
            }
          },
          { type: 'tool_use', id: 'w1', ...o.fileTool },
          { type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'touch x' } }
        ]
      },
      cwd,
      timestamp
    },
    toolResult(
      'q1',
      { isError: false, text: 'User has answered your questions: "Which?"="B".' },
      cwd,
      timestamp
    ),
    toolResult('w1', o.fileResult, cwd, timestamp),
    toolResult('b1', o.bashResult, cwd, timestamp),
    {
      type: 'assistant',
      message: {
        content: [
          {
            type: 'tool_use',
            id: 'm1',
            name: 'Write',
            input: { file_path: 'marker.ts', content: 'm\n' }
          }
        ]
      },
      cwd,
      timestamp
    },
    toolResult('m1', ran, cwd, timestamp)
  ]

  it.each(outcomes)(
    'a file tool and a touch read live after the bind, that $outcome: the file is written, and said as written, only when its tool ran, and the touch counts and says the session ran it unless it never ran',
    async (o) => {
      const cwd = makeWorkspace({ 'a.ts': 'old\n', x: '', 'marker.ts': '' })
      const tab = 'tabLive-' + o.outcome
      const tracker = newTracker()
      const did: string[] = []
      tracker.on('did', (e: { what: string }) => did.push(e.what))
      tracker.track(tab, cwd)
      const file = writeJsonl(cwd, SID, [
        { type: 'user', message: { role: 'user', content: 'ask me, then write' }, cwd }
      ])
      tracker.bindSession(tab, file, SID, cwd)
      await waitFor(tracker, (x) => x.tabId === tab && x.title === 'ask me, then write')
      const now = new Date().toISOString()
      fs.appendFileSync(
        file,
        questionThenWriteAndTouch(o, cwd, now)
          .map((l) => JSON.stringify(l))
          .join('\n') + '\n'
      )
      const s = await waitFor(
        tracker,
        (x) =>
          x.tabId === tab &&
          x.files.some((f) => f.label === 'marker.ts' && f.access === 'wrote') &&
          (x.liveWrites ?? 0) > 0
      )
      expect(s.files.find((f) => f.label === 'a.ts')?.access === 'wrote').toBe(o.fileWritten)
      expect(s.liveWrites).toBe(o.liveWrites)
      expect(did.includes('Ran touch x')).toBe(o.touchRan)
      if (!o.wroteLineNotChecked) expect(did.includes('Wrote a.ts')).toBe(o.fileWritten)
    }
  )

  it.each(outcomes)(
    'a file tool in the history on disk at bind, that $outcome, is listed as written only when it ran',
    async (o) => {
      const cwd = makeWorkspace({ 'a.ts': 'old\n', x: '', 'marker.ts': '' })
      const tab = 'tabHistory-' + o.outcome
      const tracker = newTracker()
      tracker.track(tab, cwd)
      const then = new Date(Date.now() - 60_000).toISOString()
      const file = writeJsonl(cwd, SID, [
        {
          type: 'user',
          message: { role: 'user', content: 'ask me, then write' },
          cwd,
          timestamp: then
        },
        ...questionThenWriteAndTouch(o, cwd, then)
      ])
      tracker.bindSession(tab, file, SID, cwd)
      const s = await waitFor(
        tracker,
        (x) =>
          x.tabId === tab && x.files.some((f) => f.label === 'marker.ts' && f.access === 'wrote')
      )
      expect(s.files.find((f) => f.label === 'a.ts')?.access === 'wrote').toBe(o.fileWritten)
    }
  )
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
