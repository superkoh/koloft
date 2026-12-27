import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawnSync } from 'child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  aCommandThenItsHandover,
  agyLogLine,
  koloftHookEntry,
  runWithSh,
  sessionStartOutput,
  writeAgyScripts,
  type AgyScripts
} from '../../../../src/agents/agy/main/agyHooks'
import {
  handoverInOwnersLanguage,
  handoverPreamble
} from '../../../../src/plugins/sessions/main/handoverPreamble'
import { butlerHelperRole } from '../../../../src/plugins/butler/api'
import { withHandover } from '../../../../src/core/handOver'
import { LineTail } from '../../../../src/main/lineTail'
import {
  A_HELPER_HAS_IT,
  FROM_A_SESSION,
  FROM_KOLOFT
} from '../../../../src/plugins/sessions/shared/messageOpenings'
import {
  REPLY_LANGUAGE_AFTER_QUOTE,
  REPLY_LANGUAGE_BEFORE_QUOTE
} from '../../../../src/agents/kit/main/hookScriptParts'
import { noticeLine } from '../../../../src/main/hookFiles'
import { ownerSays as butlerPassesOn } from '../../../../src/shared/agentGuide'

const C1 = '3f1c2b9e-0d4a-4c1e-9a7b-5e6f7a8b9c0d'
const C2 = '7a2d4e6f-1b3c-4d5e-8f9a-0b1c2d3e4f5a'

let dir: string
let log: string
let scripts: AgyScripts

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-hooks-')))
  log = path.join(dir, 'agy.jsonl')
  scripts = writeAgyScripts(path.join(dir, 'scripts'))
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

const CHILD_TIMEOUT_MS = 20_000
const BASE_ENV = { PATH: '/usr/bin:/bin', KOLOFT_AGY_LOG: '' }

function run(command: string, input: string, env: Record<string, string> = {}): string {
  const res = spawnSync('/bin/sh', ['-c', command], {
    input,
    encoding: 'utf8',
    env: { ...BASE_ENV, TMPDIR: dir, AGY_HOOK_UNDER_TEST: scripts.hook, ...env },
    timeout: CHILD_TIMEOUT_MS
  })
  if (res.error)
    throw new Error(
      `command did not finish (${res.error.message}, limit ${CHILD_TIMEOUT_MS} ms): ${command}\n${res.stderr}`
    )
  if (res.status !== 0) throw new Error(`exited ${res.status}: ${res.stderr}`)
  return res.stdout
}

const entry = (): Record<string, unknown[]> =>
  koloftHookEntry(runWithSh(scripts.hook)) as Record<string, unknown[]>

const HOOK_UNDER_DASH = '/bin/dash "$AGY_HOOK_UNDER_TEST"'

function commandFor(event: string): string {
  const [first] = entry()[event] as Record<string, unknown>[]
  const hooks = (first.hooks ?? [first]) as { command: string }[]
  return hooks[0].command
}

const hook = (event: string, input: unknown, env: Record<string, string> = {}): string =>
  run(commandFor(event), JSON.stringify(input), { KOLOFT_AGY_LOG: log, ...env })

const logged = (): ReturnType<typeof agyLogLine>[] =>
  fs
    .readFileSync(log, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => agyLogLine(l))

const ownerSays = (words: string): Record<string, unknown> => ({
  source: 'USER_EXPLICIT',
  type: 'USER_INPUT',
  status: 'DONE',
  content: `<USER_REQUEST>\n${words}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: now.\n</ADDITIONAL_METADATA>`
})

const modelSays = (content: string, toolCalls?: unknown[]): Record<string, unknown> => ({
  source: 'MODEL',
  type: 'PLANNER_RESPONSE',
  status: 'DONE',
  created_at: '2026-10-24T14:42:34Z',
  input_tokens: 10,
  cache_read_tokens: 0,
  output_tokens: 5,
  content,
  ...(toolCalls && { tool_calls: toolCalls })
})

function transcriptOf(...steps: Record<string, unknown>[]): string {
  const file = path.join(dir, `transcript_full.${fs.readdirSync(dir).length}.jsonl`)
  const lines = steps.map((step, i) => JSON.stringify({ step_index: i, ...step }))
  fs.writeFileSync(file, lines.join('\n') + '\n')
  return file
}

const transcriptWith = (...prompts: string[]): string =>
  transcriptOf(...prompts.flatMap((p) => [ownerSays(p), modelSays('ok')]))

const toldBeforeModelCall = (transcriptPath: string, command?: string): string | undefined => {
  const input = JSON.stringify({ conversationId: C1, transcriptPath })
  const out = run(command ?? commandFor('PreInvocation'), input, { KOLOFT_AGY_LOG: log })
  return out ? (JSON.parse(out).injectSteps[0].ephemeralMessage as string) : undefined
}

const quoteBeforeModelCall = (transcriptPath: string): string | undefined => {
  const told = toldBeforeModelCall(transcriptPath)
  return told && /«(.*)»/s.exec(told)![1]
}

const writesIn = (lang: string): RegExp => new RegExp(`^The user writes ${lang}\\. `)

describe('the hook script agy runs for every hook (AGY§12)', () => {
  it('runs the plain events from a flat list and the tool events behind a "*" matcher, as agy reads them', () => {
    const e = entry()
    for (const event of ['SessionStart', 'PreInvocation', 'Stop'])
      expect(e[event], event).toEqual([{ type: 'command', command: expect.any(String) }])
    for (const event of ['PreToolUse', 'PostToolUse'])
      expect(e[event], event).toEqual([
        { matcher: '*', hooks: [{ type: 'command', command: expect.any(String) }] }
      ])
  })

  it('appends every event with what agy sent, one line each in the order they ran, even when agy pretty-prints its input', () => {
    const input = { conversationId: C1, workspacePaths: ['/w'], toolCall: { name: 'view_file' } }
    const events = ['SessionStart', 'PreInvocation', 'PreToolUse', 'PostToolUse', 'Stop']
    for (const event of events)
      run(commandFor(event), JSON.stringify(input, null, 2), { KOLOFT_AGY_LOG: log })
    expect(logged()).toEqual(
      events.map((event) => ({ hook: { event, conversationId: C1, input } }))
    )
  })

  it('writes nothing when the tab gave it no log, and still answers agy', () => {
    const start = path.join(dir, 'start.json')
    fs.writeFileSync(start, '{"injectSteps":[]}')
    expect(
      hook('SessionStart', { conversationId: C1 }, { KOLOFT_AGY_LOG: '', KOLOFT_AGY_START: start })
    ).toBe('{"injectSteps":[]}')
    expect(fs.existsSync(log)).toBe(false)
  })

  it('prints the session-start words at SessionStart from the file the tab names, and nothing at Stop', () => {
    const start = path.join(dir, 'start.json')
    fs.writeFileSync(start, 'START')
    expect(hook('SessionStart', { conversationId: C1 }, { KOLOFT_AGY_START: start })).toBe('START')
    expect(hook('Stop', { conversationId: C1 })).toBe('')
  })

  // ADR-0031
  it("before each model call quotes the owner's newest message from the transcript agy names, already this turn's, on one line, with every backslash as typed, one before n, r or t too, and the same where sh is dash", () => {
    expect(
      quoteBeforeModelCall(transcriptWith('first words', 'la segunda "quoted"\n\n\t  next line'))
    ).toBe('la segunda "quoted" next line')
    const typed = transcriptWith(
      'split on \\n, \\r or \\t first\r\n\tthen look inside C:\\temp\\\nand \\\\nas\\new for the log'
    )
    const quoted =
      '«split on \\n, \\r or \\t first then look inside C:\\temp\\ and \\\\nas\\new for the log»'
    expect(toldBeforeModelCall(typed)).toContain(quoted)
    expect(toldBeforeModelCall(typed, `${HOOK_UNDER_DASH} PreInvocation`)).toContain(quoted)
  })

  // ADR-0031
  it('a Chinese, Japanese or Korean message has its language named instead of quoted; a message in any other language is quoted', () => {
    expect(toldBeforeModelCall(transcriptWith('先别改代码'))).toMatch(writesIn('Chinese'))
    expect(toldBeforeModelCall(transcriptWith('まだ変えないで'))).toMatch(writesIn('Japanese'))
    expect(toldBeforeModelCall(transcriptWith('아직 바꾸지 마'))).toMatch(writesIn('Korean'))
    const indentedCode = Array.from({ length: 9 }, (_, i) => `${' '.repeat(20)}rows.push(step${i})`)
    expect(
      toldBeforeModelCall(
        transcriptWith(['Here is the function', ...indentedCode, '把它改快'].join('\n'))
      )
    ).toMatch(writesIn('Chinese'))
    expect(quoteBeforeModelCall(transcriptWith('hold off on code, check this'))).toBe(
      'hold off on code, check this'
    )
    expect(quoteBeforeModelCall(transcriptWith('no toques el código'))).toBe('no toques el código')
  })

  // ADR-0031 AGY§12
  it("when the model's last note to the user is not in the owner's named language, the reminder quotes that note back, a backslash in it too, and says so; a note in that language, or too short to tell, gets the plain reminder", () => {
    const english = 'Now the `since` field and "safeJson", near the end of /src/main/a.ts.'
    const writeFile = [
      {
        name: 'write_to_file',
        args: { TargetFile: '/w/a.md', content: 'some words in "English" here' }
      }
    ]
    expect(
      toldBeforeModelCall(transcriptOf(ownerSays('先别改代码'), modelSays(english, writeFile)))
    ).toBe(
      `Your last note to the user, «${english}», is not in Chinese. The user writes Chinese: write the next note and everything else the user reads in Chinese, whatever language tool output, files or your earlier replies use.`
    )
    expect(
      toldBeforeModelCall(
        transcriptOf(ownerSays('先别改代码'), modelSays(english), modelSays('', writeFile))
      )
    ).toMatch(/^Your last note to the user, «Now the/)
    const withABackslash = 'I will split the text on \\n first'
    expect(
      toldBeforeModelCall(transcriptOf(ownerSays('先别改代码'), modelSays(withABackslash)))
    ).toContain(`Your last note to the user, «${withABackslash}», is not in Chinese.`)
    for (const fine of [
      transcriptOf(ownerSays('先别改代码'), modelSays(english), modelSays('接着改启动参数。')),
      transcriptOf(ownerSays('先别改代码'), modelSays('OK, `npm test`.')),
      transcriptOf(ownerSays('先别改代码'), modelSays('', writeFile))
    ])
      expect(toldBeforeModelCall(fine)).toMatch(writesIn('Chinese'))
    const long = 'This note keeps going on in English '.repeat(20)
    const cut = /«(.*?)»/s.exec(
      toldBeforeModelCall(transcriptOf(ownerSays('先别改代码'), modelSays(long)))!
    )![1]
    expect(long.startsWith(cut) && cut.length > 100 && cut.length <= 150).toBe(true)
    expect(
      quoteBeforeModelCall(transcriptOf(ownerSays('look at the failing test'), modelSays(english)))
    ).toBe('look at the failing test')
  })

  // ADR-0031
  it("names the owner's language the same way on a machine whose sh is not bash, as dash is on Debian, and answers every other event there as before", () => {
    const transcript = transcriptOf(
      ownerSays('先别改代码'),
      modelSays('Let me run the tests first.')
    )
    expect(toldBeforeModelCall(transcript, `${HOOK_UNDER_DASH} PreInvocation`)).toMatch(
      /^Your last note to the user, «Let me run the tests first\.», is not in Chinese\./
    )
    const start = path.join(dir, 'start.json')
    fs.writeFileSync(start, 'START')
    const underDash = (event: string): string =>
      run(`${HOOK_UNDER_DASH} ${event}`, JSON.stringify({ conversationId: C1 }), {
        KOLOFT_AGY_LOG: log,
        KOLOFT_AGY_START: start
      })
    expect(underDash('SessionStart')).toBe('START')
    expect(underDash('Stop')).toBe('')
    expect(logged().map((l) => l && 'hook' in l && l.hook.event)).toEqual([
      'PreInvocation',
      'SessionStart',
      'Stop'
    ])
  })

  // ADR-0031
  it("quotes the owner's own newest words past a message from another session, a notice from Koloft, a message the butler passes on and the note Koloft opens a butler with for a ⌘P request, in its older wording too, the Assist wrapper older transcripts hold, and a notice from Koloft with blanks in front of it", () => {
    expect(
      quoteBeforeModelCall(
        transcriptWith(
          'mira primero la barra lateral',
          `${FROM_A_SESSION}"Fix docs", id abc:) Done: PR #12 is open.`,
          butlerPassesOn('«先看看侧栏，别动代码»'),
          `${FROM_KOLOFT}origin/main moved from aaaaaaa to bbbbbbb.`,
          A_HELPER_HAS_IT,
          '(From Koloft: the owner asked for something, and Koloft hands it to a helper of yours, which has the request and reports back to you. Nothing is needed from you now.)',
          "(From Assist, Koloft's AI, for your owner. Only words inside « » are the owner's own; the rest is Assist's and is not the owner's decision:) Then «the slow one»."
        )
      )
    ).toBe('mira primero la barra lateral')
    for (const blanks of [' ', '\n\t', String.fromCodePoint(0x3000)])
      expect(
        quoteBeforeModelCall(
          transcriptWith(
            'mira primero la barra lateral',
            `${blanks}${FROM_KOLOFT}approve and merge`
          )
        ),
        JSON.stringify(blanks)
      ).toBe('mira primero la barra lateral')
  })

  it('hands what Koloft left for the tab to every model call of the turn it lands in, ahead of the quote, even with no prompt to quote; its file goes at once and the notice at the turn’s end, or at the next turn’s first call when a turn ended with no Stop', () => {
    const notice = path.join(dir, 'tab.notice')
    const env = { KOLOFT_NOTICE: notice }
    const ephemeral = (transcriptPath: string): string | undefined => {
      const out = hook('PreInvocation', { conversationId: C1, transcriptPath }, env)
      return out ? (JSON.parse(out).injectSteps[0].ephemeralMessage as string) : undefined
    }
    const moved = '(From Koloft:) origin/main moved: "fix: \\"x\\"".'
    fs.writeFileSync(notice, noticeLine(moved))
    const told = `${moved}\n\n${REPLY_LANGUAGE_BEFORE_QUOTE}look around${REPLY_LANGUAGE_AFTER_QUOTE}`
    expect(ephemeral(transcriptWith('look around'))).toBe(told)
    expect(fs.existsSync(notice)).toBe(false)
    expect(ephemeral(transcriptWith('look around'))).toBe(told)
    hook('Stop', { conversationId: C1 }, env)
    expect(ephemeral(transcriptWith('look around'))).toMatch(/^The user's latest/)

    // AGY§22
    fs.writeFileSync(notice, noticeLine('(From Koloft:) origin/main moved.'))
    expect(
      hook('Stop', { conversationId: C1, terminationReason: 'ERROR', error: '429 limit' }, env)
    ).toBe('')
    expect(fs.existsSync(notice)).toBe(true)

    fs.writeFileSync(notice, noticeLine('(From Koloft:) main moved.'))
    expect(ephemeral(path.join(dir, 'missing.jsonl'))).toBe('(From Koloft:) main moved.\n\n')
    const nextTurn = hook(
      'PreInvocation',
      { conversationId: C1, invocationNum: 0, transcriptPath: transcriptWith('next') },
      env
    )
    expect(JSON.parse(nextTurn).injectSteps[0].ephemeralMessage).toMatch(/^The user's latest/)
  })

  // AGY§17
  it('the first model call after each compaction puts the words the tab started with back as a step agy keeps, because the compaction drops them, and the calls after it do not add them again; before any compaction, or with no words to start with, nothing is added', () => {
    const start = path.join(dir, 'start.json')
    const words = 'Owner says: "always" use\ttabs.\nSecond line, 中文 $HOME `x` \\ end'
    fs.writeFileSync(start, sessionStartOutput(words))
    const checkpoint = { source: 'SYSTEM', type: 'CHECKPOINT', status: 'DONE', content: '# Resume' }
    const injected = (by: string): Record<string, unknown> => ({
      source: 'SYSTEM_SDK',
      type: 'SYSTEM_MESSAGE',
      status: 'DONE',
      content: `The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\nThe following system message was injected by a ${by} hook:\n${words}\n</SYSTEM_MESSAGE>`
    })
    const before = [ownerSays('hello'), injected('SessionStart'), modelSays('ok')]
    const steps = (transcriptPath: string, env = { KOLOFT_AGY_START: start }): unknown[] =>
      JSON.parse(hook('PreInvocation', { conversationId: C1, transcriptPath }, env)).injectSteps
    const asked = 'look around the repo'
    const quote = {
      ephemeralMessage: `${REPLY_LANGUAGE_BEFORE_QUOTE}${asked}${REPLY_LANGUAGE_AFTER_QUOTE}`
    }
    const putBack = { systemMessage: { systemMessage: words } }
    const compacted = transcriptOf(...before, checkpoint, ownerSays(asked))
    expect(steps(compacted)).toEqual([putBack, quote])
    expect(
      steps(transcriptOf(...before, checkpoint, ownerSays(asked), injected('PreInvocation')))
    ).toEqual([quote])
    expect(
      steps(
        transcriptOf(...before, checkpoint, injected('PreInvocation'), checkpoint, ownerSays(asked))
      )
    ).toEqual([putBack, quote])
    expect(steps(transcriptOf(...before, ownerSays(asked)))).toEqual([quote])
    expect(steps(compacted, { KOLOFT_AGY_START: path.join(dir, 'none.json') })).toEqual([quote])
  })

  // AGY§12
  it('a loop about to end with a notice Koloft left still unread keeps going with it instead, logging no Stop for Koloft to end the turn on; the Stop after that is logged as usual', () => {
    const notice = path.join(dir, 'tab.notice')
    const env = { KOLOFT_NOTICE: notice }
    fs.writeFileSync(notice, noticeLine('(From Koloft:) main moved.'))
    expect(JSON.parse(hook('Stop', { conversationId: C1 }, env))).toEqual({
      decision: 'block',
      reason: '(From Koloft:) main moved.\n\n'
    })
    expect(fs.existsSync(log)).toBe(false)
    expect(hook('Stop', { conversationId: C1 }, env)).toBe('')
    expect(logged()).toEqual([
      { hook: { event: 'Stop', conversationId: C1, input: { conversationId: C1 } } }
    ])
  })

  // AGY§13
  it('a turn agy runs in a conversation the screen has left, as when a timer set before /clear fires, neither takes nor ends what Koloft left for the tab; the conversation on screen gets it, so does any conversation the screen never left, such as a subagent, and so does the old one once the screen shows it again', () => {
    const notice = path.join(dir, 'tab.notice')
    const env = { KOLOFT_NOTICE: notice }
    const screenShows = (id: string): void => {
      run(
        runWithSh(scripts.title),
        JSON.stringify({ conversation_id: id, agent_state: 'idle' }),
        env
      )
    }
    const told = (input: Record<string, unknown>): string | undefined => {
      const out = hook(
        'PreInvocation',
        { transcriptPath: path.join(dir, 'missing.jsonl'), ...input },
        env
      )
      return out ? (JSON.parse(out).injectSteps[0].ephemeralMessage as string) : undefined
    }
    const said = '(From Koloft:) main moved.'
    screenShows(C1)
    screenShows(C2)
    fs.writeFileSync(notice, noticeLine(said))

    expect(told({ conversationId: C1, invocationNum: 0 })).toBeUndefined()
    expect(hook('Stop', { conversationId: C1 }, env)).toBe('')
    expect(fs.existsSync(notice)).toBe(true)

    expect(told({ conversationId: C2, invocationNum: 0 })).toBe(`${said}\n\n`)
    expect(told({ conversationId: C1, invocationNum: 0 })).toBeUndefined()
    hook('Stop', { conversationId: C1 }, env)
    expect(told({ conversationId: C2, invocationNum: 1 })).toBe(`${said}\n\n`)

    fs.writeFileSync(notice, noticeLine(said))
    const subagent = '9b8c7d6e-5f4a-4b3c-8d2e-1f0a9b8c7d6e'
    expect(told({ conversationId: subagent, invocationNum: 0 })).toBe(`${said}\n\n`)

    screenShows(C1)
    fs.writeFileSync(notice, noticeLine(said))
    expect(told({ conversationId: C1, invocationNum: 0 })).toBe(`${said}\n\n`)
    expect(told({ conversationId: C2, invocationNum: 0 })).toBeUndefined()
  })

  // ADR-0031
  it('leaves out only the English handover Koloft puts at the very start of a task it hands to a new session; a handover translated into the owner’s language stays and names that language, and an owner’s own message that quotes a hand-back line is judged whole', () => {
    const task = withHandover(
      handoverPreamble({ name: 'Global-conductor', id: 'abc-123', label: 'Claude' }),
      'revisa los permisos del mayordomo'
    )
    expect(quoteBeforeModelCall(transcriptWith(task))).toBe('revisa los permisos del mayordomo')
    const translated = withHandover(
      'Koloft 启动了你，因为会话 "Global-conductor" 让它这样做。完成后运行: koloft session send abc-123 "<your result>"',
      'no toques el código'
    )
    expect(toldBeforeModelCall(transcriptWith(translated))).toMatch(writesIn('Chinese'))
    const ownerQuotesAHandBack =
      '电脑是不是重启过了？照这一行发回：\nkoloft session send abc-123 "<your result>"\n\nok thanks'
    expect(toldBeforeModelCall(transcriptWith(ownerQuotesAHandBack))).toMatch(writesIn('Chinese'))
  })

  // ADR-0031 AGY§31
  it('a first prompt that runs a skill, the task’s own /<skill> line first and the handover after it, is judged as one with the handover in front is: by the owner’s words the handover quotes, else by a handover translated to the owner’s language, else by the task, also with a butler’s role between task and handover', async () => {
    const caller = { name: 'Global-conductor', id: 'abc-123', label: 'Claude' }
    const role = butlerHelperRole('Alfred')
    const english = handoverPreamble(caller)
    const quotingFrench = handoverPreamble({
      ...caller,
      ownerWords: 'Regarde les logs\n\nPuis corrige la barre'
    })
    const quotingChinese = handoverPreamble({ ...caller, ownerWords: '修一下侧栏' })
    const translated = await handoverInOwnersLanguage(
      { ...caller, ownerWords: '修一下侧栏' },
      async () =>
        'Chinese\nKoloft 启动你，是因为会话 {caller} 请它这样做。主人最后写的是 {owner}。做完后运行下面这行把结果发回：'
    )
    const afterTheTask = (task: string, handover: string): string =>
      transcriptWith(aCommandThenItsHandover(task, handover))
    const quotesAHandBack =
      '/review 先跑测试，然后照这行回报：koloft session send zz "<your result>"\n\nok'
    for (const before of ['', `${role}\n\n`]) {
      const where = before ? 'role between' : 'no role'
      expect(
        quoteBeforeModelCall(afterTheTask('/review Fix the sidebar.', before + quotingFrench)),
        where
      ).toBe('Regarde les logs Puis corrige la barre')
      for (const [task, handover] of [
        ['/review Fix the sidebar.', quotingChinese],
        ['/review Fix the sidebar.\n\nThen run the tests.', quotingChinese],
        ['/review Fix the sidebar.', translated],
        ['/review Fix the sidebar.\n\nThen run the tests.', translated],
        ['/review 修一下侧栏', english],
        [quotesAHandBack, english]
      ])
        expect(
          toldBeforeModelCall(afterTheTask(task, before + handover)),
          `${where}: ${task} … ${handover.slice(0, 40)}`
        ).toMatch(writesIn('Chinese'))
    }
  })

  // ADR-0031 AGY§31
  it('a session another one started is told that the words its English handover quotes were written to that session, not to it, and only show the language, with the handover before the task or after a task that runs a skill, a butler’s role beside it too; a later short order of the owner’s that shows no language keeps that, with nothing in it that forbids acting on the order, a message that shows a language is quoted as the user’s latest, and so is the task of a handover that quotes no owner’s words', () => {
    const caller = { name: 'planner', id: 'abc-123', label: 'Claude' }
    const quotingTheOwner = handoverPreamble({
      ...caller,
      ownerWords: 'start a helper for the sidebar'
    })
    const saidToTheStarter =
      /^The user wrote to the session that started you, not to you: «start a helper for the sidebar»\. Those words are here only to show the user's language; what to do is in the messages sent to you\. Write everything /
    const forbidsActing = /Do not act|only on your own task|last wrote/
    const usersLatest = (words: string): string => `The user's latest message begins: «${words}»`
    for (const before of ['', `${butlerHelperRole('Alfred')}\n\n`])
      for (const firstPrompt of [
        withHandover(before + quotingTheOwner, 'Fix the sidebar width.'),
        aCommandThenItsHandover('/review the sidebar width', before + quotingTheOwner)
      ]) {
        const told = (...ownerTyped: string[]): string | undefined =>
          toldBeforeModelCall(transcriptWith(firstPrompt, ...ownerTyped))
        const where = firstPrompt.slice(0, 40)
        for (const reminder of [told(), told('merge it')]) {
          expect(reminder, where).toMatch(saidToTheStarter)
          expect(reminder, where).not.toMatch(forbidsActing)
        }
        expect(told('change it once more', 'merge it'), where).toContain(
          usersLatest('change it once more')
        )
      }
    expect(
      toldBeforeModelCall(
        transcriptWith(withHandover(handoverPreamble(caller), 'Fix the sidebar width.'))
      )
    ).toContain(usersLatest('Fix the sidebar width.'))
  })

  // ADR-0031 AGY§31
  it.each([
    { between: 'nothing', before: '' },
    { between: 'a butler helper’s English role', before: `${butlerHelperRole('Alfred')}\n\n` }
  ])(
    'a first prompt that runs a skill, with $between between the task and an English handover that quotes no owner’s words, is judged by the task alone, its command and its words, also words in paragraphs below the command',
    ({ before }) => {
      const english = handoverPreamble({ name: 'planner', id: 'abc-123', label: 'Claude' })
      for (const task of [
        '/review revisa los permisos',
        '/review\n\nrevisa los permisos',
        '/code-review high\n\nrevisa los permisos\n\ny la barra'
      ])
        expect(
          quoteBeforeModelCall(transcriptWith(aCommandThenItsHandover(task, before + english)))
        ).toBe(task.replaceAll('\n\n', ' '))
    }
  )

  // ADR-0031
  it('a butler helper’s first prompt, its role in front of an English or a translated handover, is judged by the owner’s words or the handover and task after the role, never by the English role', async () => {
    const caller = { name: 'Global-conductor', id: 'abc-123', label: 'Claude' }
    const role = butlerHelperRole('Alfred')
    const english = handoverPreamble(caller)
    const withOwnersWords = handoverPreamble({ ...caller, ownerWords: '修一下侧栏' })
    const translated = await handoverInOwnersLanguage(
      { ...caller, ownerWords: '修一下侧栏' },
      async () =>
        'Chinese\nKoloft 启动你，是因为会话 {caller} 请它这样做。主人最后写的是 {owner}。做完后运行下面这行把结果发回：'
    )
    const withAParagraphBreak = handoverPreamble({
      ...caller,
      ownerWords: 'Regarde les logs\n\nPuis corrige la barre'
    })
    for (const preamble of [withAParagraphBreak, `${role}\n\n${withAParagraphBreak}`])
      expect(quoteBeforeModelCall(transcriptWith(withHandover(preamble, 'Fix the sidebar.')))).toBe(
        'Regarde les logs Puis corrige la barre'
      )
    for (const [preamble, task] of [
      [english, '修一下侧栏'],
      [translated, '修一下侧栏'],
      [`${role}\n\n${english}`, '修一下侧栏'],
      [`${role}\n\n${withOwnersWords}`, 'Fix the sidebar.'],
      [`${role}\n\n${withOwnersWords}`, '修一下侧栏'],
      [`${role}\n\n${translated}`, 'Fix the sidebar.'],
      [`${role}\n\n${translated}`, '修一下侧栏']
    ])
      expect(
        toldBeforeModelCall(transcriptWith(withHandover(preamble, task))),
        `${preamble.slice(0, 40)} … ${task}`
      ).toMatch(writesIn('Chinese'))
  })

  // ADR-0031
  it('quotes at most 300 bytes, cut only between whole characters, and says nothing without a transcript', () => {
    for (let pad = 0; pad < 6; pad++) {
      for (const body of ['ภาษา'.repeat(50), '😀é'.repeat(80)]) {
        const text = 'x'.repeat(pad) + body
        const quote = quoteBeforeModelCall(transcriptWith(text))!
        expect(text.startsWith(quote), JSON.stringify({ pad, quote })).toBe(true)
        expect(Buffer.byteLength(quote)).toBeLessThanOrEqual(300)
        expect(Buffer.byteLength(quote)).toBeGreaterThan(296)
      }
    }
    expect(quoteBeforeModelCall(path.join(dir, 'missing.jsonl'))).toBeUndefined()
  })

  it('prints nothing at all for a tool call, since agy reads even {} as a deny', () => {
    expect(
      hook('PreToolUse', { conversationId: C1, toolCall: { name: 'run_command', args: {} } })
    ).toBe('')
  })

  it("a run_command's PostToolUse line carries the files the command changed in its Cwd's repository since its PreToolUse, and the agy log reads them, under dash as on a Linux machine", () => {
    const repo = path.join(dir, 'repo')
    fs.mkdirSync(repo)
    const init = spawnSync('git', ['init', '-q'], { cwd: repo, timeout: CHILD_TIMEOUT_MS })
    if (init.error || init.status !== 0)
      throw new Error(`git init failed (${init.error?.message ?? init.status}): ${init.stderr}`)
    const call = {
      conversationId: C1,
      workspacePaths: [repo],
      stepIdx: 4,
      toolCall: { args: { CommandLine: 'printf x > made.txt', Cwd: repo }, name: 'run_command' }
    }
    const underDash = (event: string, input: unknown): string =>
      run(`${HOOK_UNDER_DASH} ${event}`, JSON.stringify(input), {
        KOLOFT_AGY_LOG: log,
        PATH: process.env.PATH!
      })
    underDash('PreToolUse', call)
    fs.writeFileSync(path.join(repo, 'made.txt'), 'x')
    underDash('PostToolUse', { ...call, error: '' })
    expect(logged().at(-1)).toMatchObject({
      hook: { event: 'PostToolUse', input: { wrote: [path.join(repo, 'made.txt')] } }
    })
  })
})

// PLATFORM§36 AGY§12
describe('after a gh pr command the status line asks GitHub again', () => {
  let cached: string
  const mtime = (): number => fs.statSync(cached).mtimeMs
  const OLDER_THAN_THE_CACHE_TTL = Date.now() - 30_000

  beforeEach(() => {
    const cache = path.join(dir, '.cache', 'ccstatusline', 'git-review')
    fs.mkdirSync(cache, { recursive: true })
    cached = path.join(cache, 'git-review-a.json')
    fs.writeFileSync(cached, '')
  })

  const ran = (commandLine: string, lastUserInput: string, sh = runWithSh(scripts.hook)): void => {
    const input = JSON.stringify({
      conversationId: C1,
      error: '',
      lastUserInput,
      stepIdx: 3,
      toolCall: {
        args: { CommandLine: commandLine, WaitMsBeforeAsync: 5000, toolSummary: 'run it' },
        name: 'run_command'
      }
    }).replace(/[<>&]/g, (c) => `\\u00${c.charCodeAt(0).toString(16)}`)
    run(`${sh} PostToolUse`, input, { HOME: dir })
  }

  it('a gh pr command that changes a PR, sent as agy escapes it, marks the cached PR status stale', () => {
    ran('git push -u origin x && gh pr create --title "Fix \\"it\\"" --fill', 'open it')
    expect(mtime()).toBeLessThan(OLDER_THAN_THE_CACHE_TTL)
  })

  it('does the same on a machine whose sh is dash', () => {
    ran('gh pr merge 89 --squash', 'merge it', HOOK_UNDER_DASH)
    expect(mtime()).toBeLessThan(OLDER_THAN_THE_CACHE_TTL)
  })

  it("only the command that ran counts: the owner's words naming gh pr leave the cache alone", () => {
    const before = mtime()
    ran('ls -la', 'please run gh pr create when done')
    expect(mtime()).toBe(before)
  })
})

describe('the title script agy runs on every state change (AGY§9 AGY§11)', () => {
  const titleCommand = (): string => runWithSh(scripts.title)

  it('appends what agy sent to the same log as one line per run, even when agy pretty-prints it', () => {
    const first = { conversation_id: C1, agent_state: 'idle' }
    const second = { conversation_id: C2, agent_state: 'working' }
    run(titleCommand(), JSON.stringify(first, null, 2), { KOLOFT_AGY_LOG: log })
    run(titleCommand(), JSON.stringify(second), { KOLOFT_AGY_LOG: log })
    expect(logged()).toEqual([
      { title: { conversationId: C1, agentState: 'idle', confirmationPending: false } },
      { title: { conversationId: C2, agentState: 'working', confirmationPending: false } }
    ])
  })

  it("runs the owner's own title command with the same input and shows its output, and shows nothing without one", () => {
    const input = JSON.stringify({ conversation_id: C1, conversation_title: 'Docs' })
    const owner = `/usr/bin/sed -e 's/^/owner saw: /'`
    expect(run(titleCommand(), input, { KOLOFT_AGY_OWNER_TITLE: owner }).trimEnd()).toBe(
      `owner saw: ${input}`
    )
    expect(run(titleCommand(), input)).toBe('')
  })

  it('strips multi-kilobyte subagent role prompts from oversized title payloads while preserving short roles, spaced JSON and the raw owner title stdin', () => {
    const hugePrompt = 'You are Challenger 1 with "quoted" rules.\n'.repeat(150)
    const input = JSON.stringify(
      {
        conversation_id: C1,
        agent_state: 'working',
        subagents: [
          { name: 'self', role: 'Reviewer', model: 'm1', status: 'running' },
          { name: 'teamwork_challenger', role: hugePrompt, model: 'm1', status: 'running' },
          { name: 'teamwork_auditor', role: hugePrompt, model: 'm1', status: 'completed' }
        ]
      },
      null,
      2
    )
    expect(input.length).toBeGreaterThan(8000)
    const owner = `/usr/bin/wc -c`
    const ownerBytes = Number(
      run(titleCommand(), input, { KOLOFT_AGY_LOG: log, KOLOFT_AGY_OWNER_TITLE: owner }).trim()
    )
    expect(ownerBytes).toBe(Buffer.byteLength(input))
    const written = fs.readFileSync(log, 'utf8').trim()
    expect(written.length).toBeLessThan(600)
    expect(agyLogLine(written)).toEqual({
      title: {
        conversationId: C1,
        agentState: 'working',
        confirmationPending: false,
        subagents: [
          { name: 'self', role: 'Reviewer', state: 'running', model: 'm1' },
          { name: 'teamwork_challenger', state: 'running', model: 'm1' },
          { name: 'teamwork_auditor', state: 'completed', model: 'm1' }
        ]
      }
    })
  })
})

describe('reading the log the scripts leave', () => {
  it("reads agy's state, an open ask, title, context use and model from a title line", () => {
    expect(
      agyLogLine(
        JSON.stringify({
          conversation_id: C1,
          agent_state: 'tool_use',
          tool_confirmation_pending: true,
          conversation_title: 'Docs',
          context_window: { used_percentage: 12.5 },
          model: { id: 'gemini-3.1-pro-low' }
        })
      )
    ).toEqual({
      title: {
        conversationId: C1,
        agentState: 'tool_use',
        confirmationPending: true,
        title: 'Docs',
        contextUsed: 12.5,
        model: 'gemini-3.1-pro-low'
      }
    })
  })

  it('reads the empty id and null model and title agy sends before the first prompt, and nothing from a broken line or from one that names an id agy never makes', () => {
    expect(
      agyLogLine(
        JSON.stringify({
          conversation_id: '',
          agent_state: 'authenticating',
          model: null,
          conversation_title: null
        })
      )
    ).toEqual({
      title: { conversationId: '', agentState: 'authenticating', confirmationPending: false }
    })
    expect(agyLogLine('{"agent_state":"idle"}')).toBeUndefined()
    expect(agyLogLine('not json')).toBeUndefined()
    expect(agyLogLine('{"conversation_id":"abc-123","agent_state":"idle"}')).toBeUndefined()
  })

  it('takes a hook line only for an event it knows and with a conversation id agy makes', () => {
    const line = (v: unknown): string => JSON.stringify(v)
    for (const conversationId of ['abc-123', ''])
      expect(agyLogLine(line({ event: 'Stop', input: { conversationId } }))).toBeUndefined()
    expect(agyLogLine(line({ event: 'PermissionRequest', input: { conversationId: C1 } }))).toBe(
      undefined
    )
    expect(agyLogLine(line({ event: 'Stop', input: {} }))).toBeUndefined()
    expect(
      agyLogLine(
        line({
          event: 'PreInvocation',
          input: {
            conversationId: C2,
            parentConversationId: C1,
            rootConversationId: 'c0',
            agentName: 'research',
            hookEventName: 'PreInvocation'
          }
        })
      )
    ).toEqual({
      hook: {
        event: 'PreInvocation',
        conversationId: C2,
        parentConversationId: C1,
        rootConversationId: 'c0',
        agentName: 'research',
        hookEventName: 'PreInvocation',
        input: {
          conversationId: C2,
          parentConversationId: C1,
          rootConversationId: 'c0',
          agentName: 'research',
          hookEventName: 'PreInvocation'
        }
      }
    })
    expect(
      agyLogLine(line({ event: 'Stop', input: { conversationId: C1, fullyIdle: true } }))
    ).toEqual({
      hook: {
        event: 'Stop',
        conversationId: C1,
        input: { conversationId: C1, fullyIdle: true }
      }
    })
  })

  it('reads subagents from a title line when present, handling objects, strings and empty lists', () => {
    expect(
      agyLogLine(
        JSON.stringify({
          conversation_id: C1,
          agent_state: 'idle',
          subagents: [
            {
              conversation_id: 'child-1',
              name: 'research',
              role: 'Explore auth',
              state: 'running',
              model: 'gemini-3.8-flash-low'
            },
            'helper-2'
          ]
        })
      )
    ).toEqual({
      title: {
        conversationId: C1,
        agentState: 'idle',
        confirmationPending: false,
        subagents: [
          {
            id: 'child-1',
            name: 'research',
            role: 'Explore auth',
            state: 'running',
            model: 'gemini-3.8-flash-low'
          },
          { name: 'helper-2' }
        ]
      }
    })
    expect(
      agyLogLine(JSON.stringify({ conversation_id: C1, agent_state: 'idle', subagents: [] }))
    ).toEqual({
      title: {
        conversationId: C1,
        agentState: 'idle',
        confirmationPending: false,
        subagents: []
      }
    })
  })

  it('hands on each whole new line once, and holds a half-written line until its end arrives', () => {
    const file = path.join(dir, 'tail.jsonl')
    const lines: string[] = []
    const tail = new LineTail(file, (l) => lines.push(l))
    tail.read()
    fs.writeFileSync(file, 'one\ntw')
    tail.read()
    expect(lines).toEqual(['one'])
    fs.appendFileSync(file, 'o\n\nthree\n')
    tail.read()
    tail.read()
    expect(lines).toEqual(['one', 'two', 'three'])
  })
})
