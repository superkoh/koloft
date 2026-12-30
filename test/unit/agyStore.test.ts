import fs from 'fs'
import os from 'os'
import path from 'path'
import { pathToFileURL } from 'url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  agyTranscript,
  ancestryOfAgyConversation,
  annotationFile,
  diffCounts,
  doneToolCalls,
  lastDiffFor,
  listAgyConversations,
  ownersWords,
  readAgyConversationTitle,
  readAgyTurns,
  readAgyTurnsInOrder,
  saidInTranscript,
  TranscriptFollower
} from '../../src/agents/agy/main/agyStore'
import type { Turn } from '../../src/shared/turns'
import { appendTranscript, ownerTyped, writeSummaries, type StepFixture } from './helpers/agyStore'

let gemini: string
let transcript: string

beforeEach(() => {
  gemini = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-store-')))
  transcript = agyTranscript(gemini, 'c1')
})

afterEach(() => {
  fs.rmSync(gemini, { recursive: true, force: true })
})

const uris = (...dirs: string[]): string => JSON.stringify(dirs.map((d) => pathToFileURL(d).href))

describe('listAgyConversations (the summaries db, AGY§8)', () => {
  it('lists only top-level conversations of the CLI that have at least one step, counting a written transcript as steps while the summaries row still says 0', async () => {
    writeSummaries(gemini, [
      { conversation_id: 'top', workspace_uris: uris('/w/a') },
      { conversation_id: 'child', workspace_uris: uris('/w/a'), parent_conversation_id: 'top' },
      { conversation_id: 'unused-new', workspace_uris: uris('/w/a'), step_count: 0 },
      { conversation_id: 'no-transcript', workspace_uris: uris('/w/a'), step_count: 0 },
      { conversation_id: 'stale-row', workspace_uris: uris('/w/a'), step_count: 0 },
      { conversation_id: 'desktop', workspace_uris: uris('/w/a'), app_data_dir: 'antigravity' },
      { conversation_id: 'cli', workspace_uris: uris('/w/a'), app_data_dir: 'antigravity-cli' },
      { conversation_id: 'nowhere', workspace_uris: '[]' }
    ])
    appendTranscript(agyTranscript(gemini, 'stale-row'), [
      { type: 'USER_INPUT', content: ownerTyped('hi') }
    ])
    appendTranscript(agyTranscript(gemini, 'unused-new'), [])
    const ids = (await listAgyConversations(gemini)).map((e) => e.id).sort()
    expect(ids).toEqual(['cli', 'stale-row', 'top'])
  })

  it('dates a conversation whose summaries row never caught up by its transcript, and names it from its annotations pbtxt', async () => {
    writeSummaries(gemini, [
      { conversation_id: 'stale', workspace_uris: uris('/w'), step_count: 0 }
    ])
    const file = agyTranscript(gemini, 'stale')
    appendTranscript(file, [{ type: 'USER_INPUT', content: ownerTyped('hi') }])
    const usedAt = new Date(Date.UTC(2026, 10, 20, 7, 48, 48))
    fs.utimesSync(file, usedAt, usedAt)
    fs.mkdirSync(path.dirname(annotationFile(gemini, 'stale')), { recursive: true })
    fs.writeFileSync(annotationFile(gemini, 'stale'), 'title:"Fix the login"\n')
    const [entry] = await listAgyConversations(gemini)
    expect(entry).toMatchObject({
      id: 'stale',
      name: 'Fix the login',
      updatedAt: usedAt.getTime() / 1000
    })
  })

  it('names a conversation from its annotations pbtxt whenever the summaries row has no title, whatever its step count', async () => {
    writeSummaries(gemini, [
      { conversation_id: 'counted', workspace_uris: uris('/w'), step_count: 2 },
      { conversation_id: 'titled', workspace_uris: uris('/w'), title: 'From the row' }
    ])
    for (const id of ['counted', 'titled']) {
      fs.mkdirSync(path.dirname(annotationFile(gemini, id)), { recursive: true })
      fs.writeFileSync(annotationFile(gemini, id), 'title:"From the pbtxt"\n')
    }
    const byId = Object.fromEntries((await listAgyConversations(gemini)).map((e) => [e.id, e]))
    expect(byId.counted.name).toBe('From the pbtxt')
    expect(byId.titled.name).toBe('From the row')
  })

  it('leaves out a conversation whose own db was deleted, though agy keeps its row in the summaries db', async () => {
    writeSummaries(gemini, [
      { conversation_id: 'kept', workspace_uris: uris('/w/a') },
      { conversation_id: 'deleted', workspace_uris: uris('/w/a'), dbRemoved: true }
    ])
    expect((await listAgyConversations(gemini)).map((e) => e.id)).toEqual(['kept'])
  })

  it('takes the folder from the first workspace URI, spaces and all, and the title only when agy made one', async () => {
    writeSummaries(gemini, [
      {
        conversation_id: 'a',
        workspace_uris: uris('/w/my proj', '/w/other'),
        title: 'Fix the docs',
        preview: 'fix the docs please'
      },
      { conversation_id: 'b', workspace_uris: uris('/w/b'), preview: 'hello' }
    ])
    const byId = Object.fromEntries((await listAgyConversations(gemini)).map((e) => [e.id, e]))
    expect(byId.a).toMatchObject({ cwd: '/w/my proj', name: 'Fix the docs' })
    expect(byId.b).toMatchObject({ cwd: '/w/b', name: null, preview: 'hello' })
  })

  it('reads the UTC times agy writes with up to 9 decimals, and the year-1 "never" as no time at all', async () => {
    writeSummaries(gemini, [
      {
        conversation_id: 'nine',
        workspace_uris: uris('/w'),
        last_modified_time: '2026-10-16 08:04:16.166182612+00:00'
      },
      {
        conversation_id: 'whole',
        workspace_uris: uris('/w'),
        last_modified_time: '2026-10-16T08:04:16Z'
      },
      {
        conversation_id: 'never',
        workspace_uris: uris('/w'),
        last_modified_time: '0001-01-01 00:00:00+00:00'
      }
    ])
    const byId = Object.fromEntries((await listAgyConversations(gemini)).map((e) => [e.id, e]))
    const at = Date.UTC(2026, 9, 16, 8, 4, 16) / 1000
    expect(byId.nine.updatedAt).toBe(at)
    expect(byId.whole.updatedAt).toBe(at)
    expect(byId.never.updatedAt).toBeUndefined()
  })

  it("dates a conversation's start by when its own db file was made", async () => {
    writeSummaries(gemini, [
      {
        conversation_id: 'a',
        workspace_uris: uris('/w'),
        last_modified_time: '2030-01-01 00:00:00+00:00'
      }
    ])
    const db = path.join(gemini, 'antigravity-cli', 'conversations', 'a.db')
    fs.mkdirSync(path.dirname(db), { recursive: true })
    fs.writeFileSync(db, '')
    const [entry] = await listAgyConversations(gemini)
    const born = fs.statSync(db)
    expect(entry.createdAt).toBe(Math.floor((born.birthtimeMs || born.ctimeMs) / 1000))
    expect(entry.updatedAt).toBe(Date.UTC(2030, 0, 1) / 1000)
  })

  it('lists nothing, and makes no db, in a folder agy never used', async () => {
    expect(await listAgyConversations(gemini)).toEqual([])
    expect(fs.existsSync(path.join(gemini, 'antigravity-cli'))).toBe(false)
  })

  it('reads one conversation title even while step_count is 0, and falls back to its annotations pbtxt (including protobuf text escapes and unreadable db)', async () => {
    writeSummaries(gemini, [
      {
        conversation_id: 'zero-steps',
        workspace_uris: uris('/w/a'),
        title: 'Fresh title',
        step_count: 0
      },
      {
        conversation_id: 'only-ann',
        workspace_uris: uris('/w/a'),
        title: '',
        step_count: 0
      }
    ])
    const ann = annotationFile(gemini, 'only-ann')
    fs.mkdirSync(path.dirname(ann), { recursive: true })
    fs.writeFileSync(ann, 'title:"Fix user\\\'s \\"bug\\" \\344\\270\\255\\346\\226\\207"\n')
    expect(await readAgyConversationTitle(gemini, 'zero-steps')).toBe('Fresh title')
    expect(await readAgyConversationTitle(gemini, 'only-ann')).toBe('Fix user\'s "bug" 中文')
    expect(await readAgyConversationTitle(gemini, 'missing')).toBeUndefined()

    const brokenGemini = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-broken-')))
    try {
      const brokenDb = path.join(brokenGemini, 'antigravity-cli', 'conversation_summaries.db')
      fs.mkdirSync(path.dirname(brokenDb), { recursive: true })
      fs.writeFileSync(brokenDb, 'not a sqlite file')
      const brokenAnn = annotationFile(brokenGemini, 'fallback-id')
      fs.mkdirSync(path.dirname(brokenAnn), { recursive: true })
      fs.writeFileSync(brokenAnn, 'title:"From annotation despite corrupt db"\n')
      expect(await readAgyConversationTitle(brokenGemini, 'fallback-id')).toBe(
        'From annotation despite corrupt db'
      )
    } finally {
      fs.rmSync(brokenGemini, { recursive: true, force: true })
    }
  })
})

describe('the transcript (AGY§8)', () => {
  it("reads the owner's words out of agy's USER_REQUEST wrapper, and takes unwrapped text as it is", () => {
    expect(ownersWords(ownerTyped('先别改代码'))).toBe('先别改代码')
    expect(ownersWords('  /compact \n')).toBe('/compact')
  })

  it("pairs each tool call with agy's result line for it by order, with that line's step and time, past any other line between them; a response short of a result line pairs none of its calls, so no result goes to the wrong call", async () => {
    const write = (p: string) => ({ name: 'write_file', args: { Path: JSON.stringify(p) } })
    appendTranscript(transcript, [
      { step_index: 0, type: 'USER_INPUT', content: ownerTyped('go') },
      { step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [write('/a'), write('/b')] },
      { step_index: 2, type: 'GENERIC', status: 'DONE', created_at: '2026-12-07T13:31:44Z' },
      { step_index: 3, type: 'EPHEMERAL_MESSAGE' },
      { step_index: 4, type: 'GENERIC', status: 'DONE' },
      { step_index: 5, type: 'PLANNER_RESPONSE', tool_calls: [write('/lost'), write('/c')] },
      { step_index: 6, type: 'GENERIC', status: 'DONE' },
      { step_index: 7, type: 'PLANNER_RESPONSE', tool_calls: [write('/d')] },
      { step_index: 8, type: 'GENERIC', status: 'CANCELED' }
    ])
    const done = await doneToolCalls(transcript, new Set(['write_file']))
    expect(done.map((c) => [JSON.parse(String(c.args.Path)), c.step])).toEqual([
      ['/a', 2],
      ['/b', 4]
    ])
    expect(done[0].at).toBe(Date.parse('2026-12-07T13:31:44Z'))
  })

  it('pairs each owner message with the replies after it, skipping tool steps, and keeps the last n turns', async () => {
    appendTranscript(transcript, [
      { type: 'USER_INPUT', content: ownerTyped('first'), created_at: '2026-10-16T08:00:00Z' },
      { type: 'PLANNER_RESPONSE', content: '', created_at: '2026-10-16T08:00:01Z' },
      { type: 'GENERIC', content: 'tool output', created_at: '2026-10-16T08:00:02Z' },
      { type: 'PLANNER_RESPONSE', content: 'one', created_at: '2026-10-16T08:00:03Z' },
      { type: 'USER_INPUT', content: ownerTyped('second'), created_at: '2026-10-16T08:01:00Z' },
      { type: 'PLANNER_RESPONSE', content: 'part a', created_at: '2026-10-16T08:01:01Z' },
      { type: 'PLANNER_RESPONSE', content: 'part b', created_at: '2026-10-16T08:01:05Z' }
    ])
    const all = await readAgyTurns(transcript, 10)
    expect(all.map((t) => [t.said.map((s) => s.text), t.reply])).toEqual([
      [['first'], 'one'],
      [['second'], 'part a\n\npart b']
    ])
    expect(all[1].at).toBe(Date.UTC(2026, 9, 16, 8, 1, 5))
    const last = await readAgyTurns(transcript, 1)
    expect(last.map((t) => t.reply)).toEqual(['part a\n\npart b'])
  })

  it('says of each turn whether agy used a tool in it', async () => {
    const ls = { name: 'run_command', args: { CommandLine: '"ls"' } }
    appendTranscript(transcript, [
      { type: 'USER_INPUT', content: ownerTyped('look around') },
      { type: 'PLANNER_RESPONSE', content: 'I will look around.' },
      { type: 'USER_INPUT', content: ownerTyped('go on') },
      { type: 'PLANNER_RESPONSE', content: 'Looking.', tool_calls: [ls] },
      { type: 'GENERIC', status: 'DONE', content: 'report.md' },
      { type: 'PLANNER_RESPONSE', content: 'Done.' }
    ])
    expect((await readAgyTurns(transcript, 5)).map((t) => !!t.usedATool)).toEqual([false, true])
  })

  it('reads a transcript that starts with a reply and no owner message, as a subagent has', async () => {
    appendTranscript(transcript, [
      { type: 'SYSTEM_MESSAGE', content: 'you are a subagent' },
      { type: 'PLANNER_RESPONSE', content: 'done' }
    ])
    expect((await readAgyTurns(transcript, 5)).map((t) => [t.said, t.reply])).toEqual([
      [[], 'done']
    ])
  })

  // AGY§14
  it('each question agy asked stands between the words before and after it, with its options and what the owner picked or wrote, past another tool called with it; a skipped, cancelled or dropped one has no answer', async () => {
    const fruit = { question: 'Which fruit?', options: ['Apple', 'Banana'], is_multi_select: false }
    const size = { question: 'Which size?', options: ['Small'], is_multi_select: false }
    const ask = (...questions: object[]) => ({
      name: 'ask_question',
      args: { questions: JSON.stringify(questions), toolSummary: '"Asking"' }
    })
    const look = { name: 'run_command', args: { CommandLine: '"ls"' } }
    const stamped = (body: string): string =>
      `Created At: 2026-12-21T10:00:00-08:00\nCompleted At: 2026-12-21T10:00:09-08:00\nDuration: 9s\n${body}`
    const answered = (body: string) => ({ type: 'GENERIC', status: 'DONE', content: stamped(body) })
    appendTranscript(transcript, [
      { type: 'USER_INPUT', content: ownerTyped('buy fruit') },
      { type: 'PLANNER_RESPONSE', content: 'Two things.', tool_calls: [look, ask(fruit, size)] },
      answered('A1: not a question'),
      answered('A1: Banana\nA2: a full crate,\nripe ones only'),
      { type: 'PLANNER_RESPONSE', tool_calls: [ask(size)] },
      answered('A1: User Skipped'),
      { type: 'PLANNER_RESPONSE', content: 'Bought.' },
      { type: 'USER_INPUT', content: ownerTyped('and more') },
      { type: 'PLANNER_RESPONSE', tool_calls: [ask(fruit)] },
      { type: 'GENERIC', status: 'ERROR', content: stamped('user cancelled ask_question') },
      { type: 'PLANNER_RESPONSE', tool_calls: [ask(fruit)] },
      { type: 'GENERIC', status: 'CANCELED', content: stamped('Step was canceled') }
    ])
    const fruitAnswered = (answer?: string) => ['Which fruit?', ['Apple', 'Banana'], answer]
    const sizeAnswered = (answer?: string) => ['Which size?', ['Small'], answer]
    const lines = (await readAgyTurnsInOrder(transcript, 5)).map((t) =>
      t.lines.map((l) =>
        l.who === 'question'
          ? l.questions.map((q) => [q.question, q.options.map((o) => o.label), q.answer])
          : [l.who, l.text]
      )
    )
    const andMore = [['owner', 'and more'], [fruitAnswered()], [fruitAnswered()]]
    expect(lines).toEqual([
      [
        ['owner', 'buy fruit'],
        ['assistant', 'Two things.'],
        [fruitAnswered('Banana'), sizeAnswered('a full crate,\nripe ones only')],
        [sizeAnswered()],
        ['assistant', 'Bought.']
      ],
      andMore
    ])
    expect((await readAgyTurnsInOrder(transcript, 1)).map((t) => t.lines.length)).toEqual([
      andMore.length
    ])
  })

  // AGY§14
  it('a question agy asked is listed once and keeps its answer when agy writes other steps, or the owner’s next message, before its result', async () => {
    const ask = (question: string): StepFixture => ({
      type: 'PLANNER_RESPONSE',
      tool_calls: [
        {
          name: 'ask_question',
          args: { questions: JSON.stringify([{ question, options: ['Yes', 'No'] }]) }
        }
      ]
    })
    appendTranscript(transcript, [
      { type: 'USER_INPUT', content: ownerTyped('ship it') },
      ask('Run the tests?'),
      { type: 'EPHEMERAL_MESSAGE', content: 'a note to the model' },
      { type: 'CHECKPOINT', content: 'a summary' },
      { type: 'SYSTEM_MESSAGE', content: 'a command ended' },
      { type: 'GENERIC', status: 'DONE', content: 'A1: Yes' },
      ask('Tag it?'),
      { type: 'USER_INPUT', content: ownerTyped('and tell the team') },
      { type: 'GENERIC', status: 'DONE', content: 'A1: No' },
      { type: 'PLANNER_RESPONSE', content: 'Shipped.' }
    ])
    const asked = (await readAgyTurnsInOrder(transcript, 5))
      .flatMap((t) => t.lines)
      .map((l) =>
        l.who === 'question' ? l.questions.map((q) => `${q.question} ${q.answer}`)[0] : l.text
      )
    expect(asked).toEqual([
      'ship it',
      'Run the tests? Yes',
      'Tag it? No',
      'and tell the team',
      'Shipped.'
    ])
  })

  it('reads a missing transcript as no turns', async () => {
    expect(await readAgyTurns(transcript, 5)).toEqual([])
  })

  it('offers search only what the owner said and agy replied, and stops when told', async () => {
    appendTranscript(transcript, [
      { type: 'USER_INPUT', content: ownerTyped('find the lantern') },
      { type: 'GENERIC', content: 'zebra output' },
      { type: 'PLANNER_RESPONSE', content: 'The lantern is lit.' },
      { type: 'PLANNER_RESPONSE', content: 'never reached' }
    ])
    const seen: string[] = []
    await saidInTranscript(transcript, (text) => {
      seen.push(text)
      return text.includes('lit')
    })
    expect(seen).toEqual(['find the lantern', 'The lantern is lit.'])
  })

  it("counts the added and removed lines of an edit's diff blocks only, not the hunk header or the lines around it", () => {
    const content = [
      'Edited file:///w/a.md',
      '+ not in a block',
      '[diff_block_start]',
      '@@ -1,4 +1,5 @@',
      ' l0',
      '-l1',
      '+X1',
      '+X2',
      ' l3',
      '[diff_block_end]',
      '[diff_block_start]',
      '@@ -9,2 +10,1 @@',
      '-l9',
      ' l10',
      '[diff_block_end]'
    ].join('\n')
    expect(diffCounts(content)).toEqual({ added: 2, removed: 2 })
    expect(diffCounts('Created file file:///w/b.md with requested content.')).toEqual({
      added: 0,
      removed: 0
    })
  })

  it("finds the latest diff agy printed for one file, not another file's", async () => {
    const diff = (file: string, line: string): string =>
      `Edited file://${file}\n[diff_block_start]\n@@ -1 +1 @@\n${line}\n[diff_block_end]`
    appendTranscript(transcript, [
      { type: 'GENERIC', content: diff('/w/a.md', '+old') },
      { type: 'GENERIC', content: diff('/w/a.md', '+new') },
      { type: 'GENERIC', content: diff('/w/b.md', '+other') }
    ])
    expect(await lastDiffFor(transcript, '/w/a.md')).toBe(diff('/w/a.md', '+new'))
    expect(await lastDiffFor(transcript, '/w/c.md')).toBeUndefined()
  })

  it("adds up the tokens of agy's model replies only", async () => {
    appendTranscript(transcript, [
      { type: 'USER_INPUT', content: 'x', input_tokens: 999 },
      { type: 'PLANNER_RESPONSE', input_tokens: 100, output_tokens: 20, cache_read_tokens: 50 },
      { type: 'PLANNER_RESPONSE', input_tokens: 10, output_tokens: 2, cache_read_tokens: 5 }
    ])
    fs.appendFileSync(transcript, 'not json\n')
    expect((await new TranscriptFollower(transcript).catchUp()).tokens).toEqual({
      input: 110,
      output: 22,
      cacheRead: 55
    })
  })

  it('two turns that both ended before one read come out once each, oldest first, and a read that finds nothing new gives no turn', async () => {
    const follower = new TranscriptFollower(transcript)
    appendTranscript(transcript, [
      { type: 'USER_INPUT', content: ownerTyped('the task') },
      { type: 'PLANNER_RESPONSE', content: 'task done' },
      { type: 'USER_INPUT', content: ownerTyped('a quick question') },
      { type: 'PLANNER_RESPONSE', content: 'quick answer' }
    ])
    const replies = (await follower.catchUp()).turns.map((t) => t.reply)
    expect(replies).toEqual(['task done', 'quick answer'])
    expect((await follower.catchUp()).turns).toEqual([])
  })

  it('a turn whose answer has not landed at one read comes out at the read that finds it', async () => {
    const follower = new TranscriptFollower(transcript)
    appendTranscript(transcript, [
      { type: 'USER_INPUT', content: ownerTyped('first') },
      { type: 'PLANNER_RESPONSE', content: 'one' },
      { type: 'USER_INPUT', content: ownerTyped('second') }
    ])
    expect((await follower.catchUp()).turns.map((t) => t.reply)).toEqual(['one', ''])
    appendTranscript(transcript, [{ type: 'PLANNER_RESPONSE', content: 'two' }])
    expect((await follower.catchUp()).turns.map((t) => t.reply)).toEqual(['two'])
  })

  it('when the next turn begins during a read that does not find its prompt yet, the last turn there is the one that just ended and comes out at that read, also when an earlier turn already told closes in it', async () => {
    const follower = new TranscriptFollower(transcript)
    appendTranscript(transcript, [
      { type: 'USER_INPUT', content: ownerTyped('first') },
      { type: 'PLANNER_RESPONSE', content: 'one' }
    ])
    expect((await follower.catchUp()).turns.map((t) => t.reply)).toEqual(['one'])
    appendTranscript(transcript, [
      { type: 'USER_INPUT', content: ownerTyped('second') },
      { type: 'PLANNER_RESPONSE', content: 'two' }
    ])
    let nextBegan = false
    const read = follower.catchUp(() => nextBegan)
    nextBegan = true
    expect((await read).turns.map((t) => t.reply)).toEqual(['two'])
  })

  it('a resumed conversation whose transcript was not there to read when it was opened gives only its last turn at the first read, not its history', async () => {
    const follower = new TranscriptFollower(transcript, Promise.resolve())
    expect((await follower.catchUp()).turns).toEqual([])
    appendTranscript(transcript, [
      { type: 'USER_INPUT', content: ownerTyped('long ago') },
      { type: 'PLANNER_RESPONSE', content: 'old answer' },
      { type: 'USER_INPUT', content: ownerTyped('just now') },
      { type: 'PLANNER_RESPONSE', content: 'new answer' }
    ])
    expect((await follower.catchUp()).turns.map((t) => t.reply)).toEqual(['new answer'])
  })

  it('a last line whose newline is not written yet comes out once, not again when its newline lands', async () => {
    const follower = new TranscriptFollower(transcript)
    const line = JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'done' })
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.writeFileSync(transcript, line)
    expect((await follower.catchUp()).turns.map((t) => t.reply)).toEqual(['done'])
    fs.appendFileSync(transcript, '\n')
    expect((await follower.catchUp()).turns).toEqual([])
  })

  it('a resumed conversation gives none of the turns it had when it was opened, only the ones after', async () => {
    appendTranscript(transcript, [
      { type: 'USER_INPUT', content: ownerTyped('long ago') },
      { type: 'PLANNER_RESPONSE', content: 'old answer' },
      { type: 'USER_INPUT', content: ownerTyped('just before') },
      { type: 'PLANNER_RESPONSE', content: 'older answer' }
    ])
    const follower = new TranscriptFollower(transcript, Promise.resolve())
    expect((await follower.catchUp()).turns).toEqual([])
    appendTranscript(transcript, [
      { type: 'USER_INPUT', content: ownerTyped('next') },
      { type: 'PLANNER_RESPONSE', content: 'next answer' },
      { type: 'USER_INPUT', content: ownerTyped('and next') },
      { type: 'PLANNER_RESPONSE', content: 'last answer' }
    ])
    const later = (await follower.catchUp()).turns.map((t) => t.reply)
    expect(later).toEqual(['next answer', 'last answer'])
  })

  it('reading only what each turn added, through a tool output longer than one read piece and a last line whose newline is not written yet, ends on the same last turn and tokens as reading the whole transcript once', async () => {
    const longerThanOneReadPiece = 'x'.repeat(300 * 1024)
    const steps = [
      { type: 'USER_INPUT', content: ownerTyped('first') },
      { type: 'PLANNER_RESPONSE', content: 'one', input_tokens: 100, output_tokens: 20 },
      { type: 'USER_INPUT', content: ownerTyped('second') },
      { type: 'GENERIC', content: longerThanOneReadPiece },
      { type: 'PLANNER_RESPONSE', content: 'part a', input_tokens: 10, cache_read_tokens: 5 },
      { type: 'PLANNER_RESPONSE', content: 'part b', input_tokens: 1, output_tokens: 2 }
    ]
    const whole = steps.map((s) => JSON.stringify(s) + '\n').join('')
    const full = path.join(gemini, 'whole.jsonl')
    fs.writeFileSync(full, whole)
    const once = await new TranscriptFollower(full).catchUp()
    expect(once.turns.at(-1)?.reply).toBe('part a\n\npart b')
    expect(once.tokens).toEqual({ input: 111, output: 22, cacheRead: 5 })
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    const follower = new TranscriptFollower(transcript)
    const longLineMiddle = whole.indexOf(longerThanOneReadPiece) + 200 * 1024
    const told: Turn[] = []
    let tokens = once.tokens
    for (const cut of [37, 120, 121, longLineMiddle, whole.length - 1, whole.length]) {
      fs.writeFileSync(transcript, whole.slice(0, cut))
      const read = await follower.catchUp()
      told.push(...read.turns)
      tokens = read.tokens
    }
    expect([told.at(-1), tokens]).toEqual([once.turns.at(-1), once.tokens])
  })

  it('a transcript it cannot read gives no turn and the tokens read before, neither the last turn again nor zero tokens', async () => {
    const follower = new TranscriptFollower(transcript)
    const none = { input: 0, output: 0, cacheRead: 0 }
    expect(await follower.catchUp()).toMatchObject({ turns: [], tokens: none })
    appendTranscript(transcript, [{ type: 'PLANNER_RESPONSE', content: 'kept', input_tokens: 9 }])
    expect((await follower.catchUp()).turns.map((t) => t.reply)).toEqual(['kept'])
    fs.renameSync(transcript, transcript + '.away')
    expect(await follower.catchUp()).toMatchObject({ turns: [], tokens: { ...none, input: 9 } })
    fs.renameSync(transcript + '.away', transcript)
    appendTranscript(transcript, [{ type: 'PLANNER_RESPONSE', content: 'more', input_tokens: 1 }])
    expect((await follower.catchUp()).tokens.input).toBe(10)
  })

  it('reads a transcript again from the start once it got shorter, giving only its last turn', async () => {
    const follower = new TranscriptFollower(transcript)
    appendTranscript(transcript, [
      { type: 'USER_INPUT', content: ownerTyped('long gone') },
      { type: 'PLANNER_RESPONSE', content: 'old reply '.repeat(100), input_tokens: 500 }
    ])
    await follower.catchUp()
    fs.writeFileSync(transcript, '')
    appendTranscript(transcript, [
      { type: 'USER_INPUT', content: ownerTyped('kept from before') },
      { type: 'PLANNER_RESPONSE', content: 'rewritten', input_tokens: 3 },
      { type: 'USER_INPUT', content: ownerTyped('latest') },
      { type: 'PLANNER_RESPONSE', content: 'new', input_tokens: 7 }
    ])
    const read = await follower.catchUp()
    expect([read.turns.map((t) => t.reply), read.tokens.input]).toEqual([['new'], 10])
  })

  it('reads parent_conversation_id and full ancestor chains (including agent_name and killed) for child and grandchild conversations', async () => {
    writeSummaries(gemini, [
      { conversation_id: 'parent-1', workspace_uris: uris('/w/a') },
      {
        conversation_id: 'child-1',
        workspace_uris: uris('/w/a'),
        parent_conversation_id: 'parent-1',
        agent_name: 'teamwork'
      },
      {
        conversation_id: 'grandchild-1',
        workspace_uris: uris('/w/a'),
        parent_conversation_id: 'child-1',
        agent_name: 'teamwork_interviewer',
        killed: 1
      }
    ])
    expect(await ancestryOfAgyConversation(gemini, 'child-1')).toEqual({
      parentId: 'parent-1',
      ancestors: ['parent-1'],
      agentName: 'teamwork'
    })
    expect(await ancestryOfAgyConversation(gemini, 'parent-1')).toEqual({
      parentId: '',
      ancestors: []
    })
    expect(await ancestryOfAgyConversation(gemini, 'missing')).toBeUndefined()
    expect(await ancestryOfAgyConversation(gemini, 'grandchild-1')).toEqual({
      parentId: 'child-1',
      ancestors: ['child-1', 'parent-1'],
      agentName: 'teamwork_interviewer',
      killed: true
    })
  })

  // AGY§22
  describe('a try at an answer that broke off halfway', () => {
    const HALF = 'HALF-ONE HALF-TWO '
    const usedByOneTry = { input_tokens: 100, output_tokens: 10, cache_read_tokens: 1 }
    const owner = (words: string): StepFixture => ({
      type: 'USER_INPUT',
      status: 'DONE',
      content: ownerTyped(words)
    })
    const reply = (content: string, ...tools: string[]): StepFixture => ({
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      content,
      tool_calls: tools.map((name) => ({ name, args: {} })),
      ...usedByOneTry
    })
    const toolResult: StepFixture = { type: 'GENERIC', status: 'DONE', content: 'ok' }
    const half = (error: string): StepFixture => ({
      type: 'PLANNER_RESPONSE',
      status: 'ERROR',
      error,
      error_code: 2,
      content: HALF,
      ...usedByOneTry
    })
    const dropped = half('unexpected EOF')
    const stoppedWithEsc = half('context canceled by user')
    const failure = (error: string): StepFixture => ({
      type: 'ERROR_MESSAGE',
      status: 'DONE',
      error,
      error_code: 2
    })
    const triedAgain = failure('API error (attempt 1): unexpected EOF')
    const saidNothingAtAll = failure('model output error: model output must contain either')

    const wholeReads = async (): Promise<{
      turns: string[]
      inOrder: string[]
      search: string[]
    }> => {
      const search: string[] = []
      await saidInTranscript(transcript, (text) => void search.push(text))
      const inOrder = await readAgyTurnsInOrder(transcript, 5)
      return {
        turns: (await readAgyTurns(transcript, 5)).map((t) => t.reply),
        inOrder: inOrder.flatMap((t) => t.lines).map((l) => (l.who === 'question' ? '' : l.text)),
        search
      }
    }

    async function followedWithEverySetOfReads(
      steps: StepFixture[],
      check: (told: { asked: string; reply: string; lastReply: string }[]) => void
    ): Promise<void> {
      const tries = steps.filter((s) => s.type === 'PLANNER_RESPONSE').length
      for (let readsAfter = 0; readsAfter < 2 ** (steps.length - 1); readsAfter++) {
        fs.rmSync(transcript, { force: true })
        const follower = new TranscriptFollower(transcript)
        const told: Parameters<typeof check>[0] = []
        let tokens
        for (const [i, step] of steps.entries()) {
          appendTranscript(transcript, [step])
          if (i < steps.length - 1 && !(readsAfter & (1 << i))) continue
          const read = await follower.catchUp()
          tokens = read.tokens
          for (const turn of read.turns.filter((t) => t.reply))
            told.push({
              asked: turn.said[0].text,
              reply: turn.reply,
              lastReply: follower.lastReply(turn)
            })
        }
        check(told)
        expect(tokens).toEqual({ input: 100 * tries, output: 10 * tries, cacheRead: tries })
      }
    }

    it.each([
      ['is dropped once', [dropped, triedAgain], [], 'GOOD-REPLY'],
      [
        'is dropped twice, with a try that said nothing between',
        [dropped, triedAgain, reply(''), saidNothingAtAll, dropped, triedAgain],
        [],
        'GOOD-REPLY'
      ],
      [
        'is dropped after a tool, and the next try first uses another tool',
        [reply('Looking.', 'ls'), toolResult, dropped, triedAgain, reply('', 'touch'), toolResult],
        ['Looking.'],
        'GOOD-REPLY'
      ]
    ])(
      'that %s is gone once a later try answers, from the reply, the lines in order, search and what following the file tells last, while its tokens still count',
      async (_how, before, earlier, answer) => {
        const steps = [owner('go'), ...before, reply(answer)]
        appendTranscript(transcript, steps)
        const said = [...earlier, answer]
        expect(await wholeReads()).toEqual({
          turns: [said.join('\n\n')],
          inOrder: ['go', ...said],
          search: ['go', ...said]
        })
        await followedWithEverySetOfReads(steps, (told) => {
          expect(told.at(-1)).toEqual({
            asked: 'go',
            reply: said.join('\n\n'),
            lastReply: answer
          })
          expect(told.filter((t) => t.reply.includes(`${HALF}\n\n${answer}`))).toEqual([])
        })
      }
    )

    it.each([
      ['the owner stopped with Esc', [stoppedWithEsc], [HALF]],
      [
        'the owner stopped with Esc after an earlier try had been dropped and answered with a tool',
        [dropped, triedAgain, reply('Looking.', 'ls'), toolResult, stoppedWithEsc],
        ['Looking.', HALF]
      ],
      ['agy gave up on when the next try failed at once', [dropped, triedAgain], [HALF]],
      [
        'agy gave up on after more halves',
        [dropped, triedAgain, dropped, triedAgain, dropped],
        [HALF, HALF, HALF]
      ],
      [
        'agy gave up on after tries that said nothing',
        [dropped, triedAgain, reply(''), saidNothingAtAll, reply('')],
        [HALF]
      ]
    ])('that %s stays, also once the next message is answered', async (_how, broken, kept) => {
      const first = [owner('go'), ...broken]
      const next = [owner('and now?'), reply('NEXT-REPLY')]
      appendTranscript(transcript, first)
      expect(await wholeReads()).toEqual({
        turns: [kept.join('\n\n')],
        inOrder: ['go', ...kept],
        search: ['go', ...kept]
      })
      await followedWithEverySetOfReads(first, (told) => {
        expect(told.at(-1)?.reply).toBe(kept.join('\n\n'))
        expect(told.at(-1)?.lastReply.endsWith(HALF)).toBe(true)
      })
      await followedWithEverySetOfReads([...first, ...next], (told) => {
        const ofTheFirst = told.filter((t) => t.asked === 'go')
        expect(ofTheFirst.at(-1)?.reply).toBe(kept.join('\n\n'))
        expect(new Set(ofTheFirst.map((t) => t.reply)).size).toBe(ofTheFirst.length)
        expect(told.slice(ofTheFirst.length)).toEqual([
          { asked: 'and now?', reply: 'NEXT-REPLY', lastReply: 'NEXT-REPLY' }
        ])
      })
      expect(await wholeReads()).toEqual({
        turns: [kept.join('\n\n'), 'NEXT-REPLY'],
        inOrder: ['go', ...kept, 'and now?', 'NEXT-REPLY'],
        search: ['go', ...kept, 'and now?', 'NEXT-REPLY']
      })
    })

    it('that agy gave up on stays when agy goes on by itself once a background command ends, and only the words said since the last read are the last reply', async () => {
      const steps: StepFixture[] = [
        owner('go'),
        reply('', 'run_command'),
        { type: 'GENERIC', status: 'RUNNING', content: 'Command is running in the background.' },
        dropped,
        triedAgain,
        { type: 'SYSTEM_MESSAGE', status: 'DONE', content: '[Message] sender=c1/task-2 ended' },
        reply('LATER')
      ]
      appendTranscript(transcript, steps)
      const whole = `${HALF}\n\nLATER`
      expect(await wholeReads()).toEqual({
        turns: [whole],
        inOrder: ['go', HALF, 'LATER'],
        search: ['go', HALF, 'LATER']
      })
      await followedWithEverySetOfReads(steps, (told) => {
        const halfWasTold = told.length > 1
        expect(told).toEqual([
          ...(halfWasTold ? [{ asked: 'go', reply: HALF, lastReply: HALF }] : []),
          { asked: 'go', reply: whole, lastReply: halfWasTold ? 'LATER' : whole }
        ])
      })
    })
  })

  // AGY§14
  it('marks a turn cutShort as interrupted when its ask_question was skipped on every question, with or without a line saying how long it took, or cancelled, and clears it on the next turn', async () => {
    const follower = new TranscriptFollower(transcript)
    const askCall = { name: 'ask_question', args: { questions: '[]' } }
    const stamped = (body: string) =>
      `Created At: 2026-12-11T16:30:55-08:00\nCompleted At: 2026-12-11T16:30:56-08:00\n${body}`

    appendTranscript(transcript, [
      { type: 'USER_INPUT', content: ownerTyped('one question') },
      { type: 'PLANNER_RESPONSE', tool_calls: [askCall] },
      { type: 'GENERIC', status: 'DONE', content: stamped('A1: User Skipped') },
      { type: 'PLANNER_RESPONSE', content: 'Okay, pausing.' }
    ])
    expect((await follower.catchUp()).turns).toMatchObject([
      { reply: 'Okay, pausing.', cutShort: 'interrupted' }
    ])

    appendTranscript(transcript, [
      { type: 'USER_INPUT', content: ownerTyped('two questions') },
      { type: 'PLANNER_RESPONSE', tool_calls: [askCall] },
      {
        type: 'GENERIC',
        status: 'DONE',
        content: stamped('Duration: 11s\nA1: User Skipped\nA2: User Skipped')
      },
      { type: 'PLANNER_RESPONSE', content: 'Both skipped.' }
    ])
    expect((await follower.catchUp()).turns).toMatchObject([
      { reply: 'Both skipped.', cutShort: 'interrupted' }
    ])

    appendTranscript(transcript, [
      { type: 'USER_INPUT', content: ownerTyped('cancelled via api') },
      { type: 'PLANNER_RESPONSE', tool_calls: [askCall] },
      {
        type: 'GENERIC',
        status: 'ERROR',
        error: 'user cancelled ask_question',
        content: stamped('Encountered error in step execution: user cancelled ask_question')
      },
      { type: 'PLANNER_RESPONSE', content: 'Cancelled.' }
    ])
    expect((await follower.catchUp()).turns).toMatchObject([
      { reply: 'Cancelled.', cutShort: 'interrupted' }
    ])

    appendTranscript(transcript, [{ type: 'PLANNER_RESPONSE', content: 'Follow-up without user.' }])
    expect((await follower.catchUp()).turns).toMatchObject([
      { reply: 'Cancelled.\n\nFollow-up without user.', cutShort: 'interrupted' }
    ])

    appendTranscript(transcript, [
      { type: 'USER_INPUT', content: ownerTyped('carry on') },
      { type: 'PLANNER_RESPONSE', content: 'Back to work.' }
    ])
    const [next] = (await follower.catchUp()).turns
    expect(next.reply).toBe('Back to work.')
    expect(next.cutShort).toBeUndefined()
  })

  // AGY§14
  it('does not mark a turn interrupted when any question was answered, when a later ask_question in the same turn was answered, or when another tool printed User Skipped', async () => {
    const follower = new TranscriptFollower(transcript)
    const askCall = { name: 'ask_question', args: { questions: '[]' } }
    const cmdCall = { name: 'run_command', args: { CommandLine: 'echo' } }
    const stamped = (body: string) =>
      `Created At: 2026-12-11T16:30:55-08:00\nCompleted At: 2026-12-11T16:30:56-08:00\n${body}`

    appendTranscript(transcript, [
      { type: 'USER_INPUT', content: ownerTyped('partial skip') },
      { type: 'PLANNER_RESPONSE', tool_calls: [askCall] },
      { type: 'GENERIC', status: 'DONE', content: stamped('A1: Apple\nA2: User Skipped') },
      { type: 'PLANNER_RESPONSE', content: 'Using Apple.' },
      { type: 'USER_INPUT', content: ownerTyped('empty answer') },
      { type: 'PLANNER_RESPONSE', tool_calls: [askCall] },
      { type: 'GENERIC', status: 'DONE', content: stamped('A1: ') },
      { type: 'PLANNER_RESPONSE', content: 'Got empty.' },
      { type: 'USER_INPUT', content: ownerTyped('skipped then answered') },
      { type: 'PLANNER_RESPONSE', tool_calls: [askCall] },
      { type: 'GENERIC', status: 'DONE', content: stamped('A1: User Skipped') },
      { type: 'PLANNER_RESPONSE', tool_calls: [askCall] },
      { type: 'GENERIC', status: 'DONE', content: stamped('A1: Banana') },
      { type: 'PLANNER_RESPONSE', content: 'Using Banana.' },
      { type: 'USER_INPUT', content: ownerTyped('other tool') },
      { type: 'PLANNER_RESPONSE', tool_calls: [cmdCall] },
      { type: 'GENERIC', status: 'DONE', content: stamped('A1: User Skipped') },
      { type: 'PLANNER_RESPONSE', content: 'Command printed that.' }
    ])
    const { turns } = await follower.catchUp()
    expect(turns.map((t) => [t.reply, t.cutShort])).toEqual([
      ['Using Apple.', undefined],
      ['Got empty.', undefined],
      ['Using Banana.', undefined],
      ['Command printed that.', undefined]
    ])
  })

  // AGY§8
  it('tracks lastReply per turn as the text after the last tool call, falling back to the last spoken segment before a trailing tool call', async () => {
    const follower = new TranscriptFollower(transcript)
    const readCall = { name: 'read_file', args: { Path: '/repo/a.ts' } }
    const writeCall = { name: 'write_file', args: { Path: '/repo/b.ts' } }

    appendTranscript(transcript, [
      { type: 'USER_INPUT', content: ownerTyped('multi-step') },
      { type: 'PLANNER_RESPONSE', content: 'Checking a.ts.', tool_calls: [readCall] },
      { type: 'GENERIC', status: 'DONE', content: 'contents' },
      { type: 'PLANNER_RESPONSE', content: 'Done.\n\nSummary here.' },
      { type: 'USER_INPUT', content: ownerTyped('single') },
      { type: 'PLANNER_RESPONSE', content: 'Only one reply.' },
      { type: 'USER_INPUT', content: ownerTyped('ends on tool') },
      { type: 'PLANNER_RESPONSE', content: 'Step 1.', tool_calls: [readCall] },
      { type: 'GENERIC', status: 'DONE', content: 'ok' },
      { type: 'PLANNER_RESPONSE', content: 'Step 2.', tool_calls: [writeCall] },
      { type: 'GENERIC', status: 'DONE', content: 'ok' },
      { type: 'USER_INPUT', content: ownerTyped('tool only') },
      { type: 'PLANNER_RESPONSE', content: '', tool_calls: [writeCall] },
      { type: 'GENERIC', status: 'DONE', content: 'ok' }
    ])

    const { turns } = await follower.catchUp()
    expect(turns.map((t) => [t.reply, follower.lastReply(t)])).toEqual([
      ['Checking a.ts.\n\nDone.\n\nSummary here.', 'Done.\n\nSummary here.'],
      ['Only one reply.', 'Only one reply.'],
      ['Step 1.\n\nStep 2.', 'Step 2.'],
      ['', '']
    ])

    appendTranscript(transcript, [
      { type: 'USER_INPUT', content: ownerTyped('bg task') },
      { type: 'PLANNER_RESPONSE', content: 'Started the tests, I will report.' }
    ])
    const first = (await follower.catchUp()).turns
    expect(first.map((t) => [t.reply, follower.lastReply(t)])).toEqual([
      ['Started the tests, I will report.', 'Started the tests, I will report.']
    ])

    appendTranscript(transcript, [
      { type: 'SYSTEM_MESSAGE', content: 'Background task finished.' },
      { type: 'PLANNER_RESPONSE', content: 'All tests pass.' }
    ])
    const woken = (await follower.catchUp()).turns
    expect(woken.map((t) => [t.reply, follower.lastReply(t)])).toEqual([
      ['Started the tests, I will report.\n\nAll tests pass.', 'All tests pass.']
    ])

    appendTranscript(transcript, [
      { type: 'USER_INPUT', content: ownerTyped('blocked stop') },
      { type: 'PLANNER_RESPONSE', content: 'Full report: A, B, C.' },
      { type: 'SYSTEM_MESSAGE', content: 'Stop hook blocked termination.' },
      { type: 'PLANNER_RESPONSE', content: 'Noted.' }
    ])
    const keptBeforeStop = (await follower.catchUp()).turns
    expect(keptBeforeStop.map((t) => [t.reply, follower.lastReply(t)])).toEqual([
      ['Full report: A, B, C.\n\nNoted.', 'Full report: A, B, C.\n\nNoted.']
    ])
  })
})
