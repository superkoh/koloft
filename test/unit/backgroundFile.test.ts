import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ClaudeAsks } from '../../src/agents/claude/main/claudeAsks'
import { answered } from '../../src/core/command'
import { AgentRequests, replyJson } from '../../src/main/agentRequests'
import {
  BackgroundFile,
  FOLDER_OF_HALF_WRITTEN_FILES,
  landWhatIsOnItsWayNow,
  writeWholeInBackground
} from '../../src/main/backgroundFile'
import { GitAuthRequests } from '../../src/main/gitAuthRequests'
import { localNotice, noticeLine } from '../../src/main/hookFiles'
import { answerPickRequest } from '../../src/main/pickRequests'
import { passOf } from '../../src/main/tabPass'
import type { SessionInfo } from '../../src/shared/types'
import { everyFileIn } from './helpers/tempFolder'
import { testCommands } from './helpers/testCommands'

let dir: string
let file: string

function halfWrittenFilesLeft(): string[] {
  return fs.readdirSync(path.join(dir, FOLDER_OF_HALF_WRITTEN_FILES))
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-bgfile-'))
  file = path.join(dir, 'state.json')
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('BackgroundFile', () => {
  it('lands the newest of several quick writes, and leaves no temp file behind', async () => {
    const out = new BackgroundFile(() => file)
    for (let i = 1; i <= 5; i++) out.write(`v${i}`)
    await vi.waitFor(() => expect(fs.readFileSync(file, 'utf8')).toBe('v5'))
    expect(fs.readdirSync(dir).sort()).toEqual([FOLDER_OF_HALF_WRITTEN_FILES, 'state.json'])
    expect(halfWrittenFilesLeft()).toEqual([])
  })

  it('never creates a file in the folder of the file it saves, so a slow disk holds up no lookup there', async () => {
    const created: string[] = []
    const realWrite = fs.promises.writeFile
    vi.spyOn(fs.promises, 'writeFile').mockImplementation((...args) => {
      created.push(String(args[0]))
      return realWrite(...(args as Parameters<typeof realWrite>))
    })
    const realWriteSync = fs.writeFileSync
    vi.spyOn(fs, 'writeFileSync').mockImplementation((...args) => {
      created.push(String(args[0]))
      return realWriteSync(...(args as Parameters<typeof realWriteSync>))
    })
    const out = new BackgroundFile(() => file)
    out.write('v1')
    await BackgroundFile.whenAllWritten()
    out.write('v2')
    out.flushSync()
    await BackgroundFile.whenAllWritten()
    expect(fs.readFileSync(file, 'utf8')).toBe('v2')
    expect(created.length).toBeGreaterThan(0)
    expect(created.filter((p) => path.dirname(p) === dir)).toEqual([])
  })

  it('whenAllWritten resolves only once every file has its newest text on disk and no temp file is left', async () => {
    const other = path.join(dir, 'other.json')
    const a = new BackgroundFile(() => file)
    const b = new BackgroundFile(() => other)
    a.write('a1')
    b.write('b1')
    a.write('a2')
    await BackgroundFile.whenAllWritten()
    expect(fs.readFileSync(file, 'utf8')).toBe('a2')
    expect(fs.readFileSync(other, 'utf8')).toBe('b1')
    expect(fs.readdirSync(dir).sort()).toEqual([
      FOLDER_OF_HALF_WRITTEN_FILES,
      'other.json',
      'state.json'
    ])
    expect(halfWrittenFilesLeft()).toEqual([])
  })

  it('still saves after its folder of half-written files was deleted from outside', async () => {
    const out = new BackgroundFile(() => file)
    out.write('v1')
    await BackgroundFile.whenAllWritten()
    fs.rmSync(path.join(dir, FOLDER_OF_HALF_WRITTEN_FILES), { recursive: true })
    out.write('v2')
    await BackgroundFile.whenAllWritten()
    expect(fs.readFileSync(file, 'utf8')).toBe('v2')
  })

  it('gives up on a text the disk keeps refusing after one more try, says so, and saves the next text', async () => {
    const refused = vi
      .spyOn(fs.promises, 'writeFile')
      .mockRejectedValue(Object.assign(new Error('disk full'), { code: 'ENOSPC' }))
    let gaveUp = 0
    const out = new BackgroundFile(
      () => file,
      undefined,
      () => gaveUp++
    )
    out.write('v1')
    await BackgroundFile.whenAllWritten()
    expect(refused).toHaveBeenCalledTimes(2)
    expect(fs.existsSync(file)).toBe(false)
    expect(gaveUp).toBe(1)

    refused.mockRestore()
    out.write('v2')
    await BackgroundFile.whenAllWritten()
    expect(fs.readFileSync(file, 'utf8')).toBe('v2')
  })

  it('a flush at quit wins over an earlier save still being moved into place', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    const realRename = fs.promises.rename
    let heldMoveDone: Promise<void> | undefined
    vi.spyOn(fs.promises, 'rename').mockImplementationOnce((...args) => {
      heldMoveDone = held.then(() => realRename(...(args as Parameters<typeof realRename>)))
      return heldMoveDone
    })
    const out = new BackgroundFile(() => file)
    out.write('old')
    await vi.waitFor(() => expect(heldMoveDone).toBeDefined())
    out.write('new')
    out.flushSync()
    expect(fs.readFileSync(file, 'utf8')).toBe('new')
    release()
    await heldMoveDone?.catch(() => {})
    await BackgroundFile.whenAllWritten()
    expect(fs.readFileSync(file, 'utf8')).toBe('new')
    expect(halfWrittenFilesLeft()).toEqual([])
  })

  it('a flush at quit puts the newest text on disk at once, and a slower earlier write never overwrites it', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    const realWrite = fs.promises.writeFile
    let heldWriteDone: Promise<void> | undefined
    vi.spyOn(fs.promises, 'writeFile').mockImplementationOnce((...args) => {
      heldWriteDone = held.then(() => realWrite(...(args as Parameters<typeof realWrite>)))
      return heldWriteDone
    })
    const out = new BackgroundFile(() => file)
    out.write('old')
    out.write('new')
    await vi.waitFor(() => expect(heldWriteDone).toBeDefined())
    out.flushSync()
    expect(fs.readFileSync(file, 'utf8')).toBe('new')
    release()
    await heldWriteDone?.catch(() => {})
    await vi.waitFor(() => expect(halfWrittenFilesLeft()).toEqual([]))
    expect(fs.readFileSync(file, 'utf8')).toBe('new')
  })
})

describe('a small file Koloft leaves for a program that waits for it', () => {
  const TAB = 'pty-waits-1'
  const fromTheTab = { tabId: TAB, pass: passOf(TAB) }

  function diskStuckHalfwayThrough(whole: string): { halfway: () => boolean; goesOn: () => void } {
    let goesOn!: () => void
    const stuck = new Promise<void>((r) => (goesOn = r))
    let halfway = false
    const realWrite = fs.promises.writeFile
    vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (to, text, options) => {
      if (text !== whole) return realWrite(to, text, options)
      const half = Math.ceil(whole.length / 2)
      await realWrite(to, whole.slice(0, half), options)
      halfway = true
      await stuck
      await fs.promises.appendFile(to as string, whole.slice(half))
    })
    return { halfway: () => halfway, goesOn }
  }

  const ITS_ASK = `${TAB}.4242.ask.json`
  let commandStillRuns = true
  const files: { what: string; name: string; whole: string; leave(): void; readerGoes?(): void }[] =
    [
      {
        what: 'the answer to a koloft command',
        name: 'res-a.json',
        whole: replyJson(answered('hi')),
        leave: () =>
          void new AgentRequests({
            commands: testCommands({ echo: () => answered('hi') }),
            tab: () => ({ util: false }),
            session: () => ({ tabId: TAB }) as SessionInfo,
            enabled: () => true,
            alive: () => commandStillRuns
          }).answer(dir, 'req-a.json', { ...fromTheTab, argv: ['echo'], cwd: '/w', pid: 4242 }),
        readerGoes: () => void (commandStillRuns = false)
      },
      {
        what: 'a git sign-in answer',
        name: 'gitres-a.json',
        whole: JSON.stringify({ token: 'gho_bob' }),
        leave: () =>
          void new GitAuthRequests({
            credential: async () => null,
            ghToken: async () => 'gho_bob',
            rejected: () => {}
          }).answer(dir, 'git-a.json', { kind: 'gh-token', account: 'github.com/bob' })
      },
      {
        what: 'the account pick of a starting agent',
        name: 'res-p.json',
        whole: JSON.stringify({ account: 'acct1' }),
        leave: () =>
          void answerPickRequest(dir, 'req-p.json', fromTheTab, {
            resumeSessionIdOf: () => ({}),
            pick: async () => ({ answer: { account: 'acct1' } })
          })
      },
      {
        what: 'the answer a held Claude dialog waits for',
        name: `${TAB}.4242.answer.json`,
        whole: '{}',
        leave: () => {
          const claude = new ClaudeAsks({
            regDir: () => dir,
            permissionClass: () => 'prompting',
            showsDialogsClosing: () => false,
            onThisMac: () => true,
            onScreenNoSoonerThan: () => Date.now(),
            asksInTheBrowser: () => {},
            waitsForApproval: () => {},
            hearsAllAskedSoFar: async () => true,
            screen: async () => [],
            couldNotBringTheDraftBack: () => {}
          })
          const input = { command: 'make' }
          fs.closeSync(fs.openSync(path.join(dir, ITS_ASK), 'w'))
          claude.onAsk(TAB, { tool_name: 'Bash', tool_input: input }, '4242')
          claude.toolRan(TAB, { name: 'Bash', input })
        },
        readerGoes: () => fs.rmSync(path.join(dir, ITS_ASK))
      },
      {
        what: 'a notice for a session',
        name: `${TAB}.notice`,
        whole: noticeLine('main moved'),
        leave: () => void localNotice(path.join(dir, `${TAB}.notice`)).leave('main moved')
      }
    ]
  beforeEach(() => {
    commandStillRuns = true
  })

  it.each(files)(
    '$what never makes the window wait for the disk, and while the disk is stuck halfway its reader sees no file, then the whole one',
    async ({ name, whole, leave }) => {
      const windowWaits = [vi.spyOn(fs, 'writeFileSync'), vi.spyOn(fs, 'renameSync')]
      const disk = diskStuckHalfwayThrough(whole)
      leave()
      await vi.waitFor(() => expect(disk.halfway()).toBe(true))
      expect(fs.readdirSync(dir)).not.toContain(name)
      disk.goesOn()
      await vi.waitFor(() => expect(fs.readFileSync(path.join(dir, name), 'utf8')).toBe(whole))
      for (const wait of windowWaits) expect(wait).not.toHaveBeenCalled()
    }
  )

  it.each(
    files
      .filter((f) => f.readerGoes)
      .flatMap((f) => [
        { ...f, then: 'the disk goes on', koloftQuits: false },
        { ...f, then: 'Koloft quits', koloftQuits: true }
      ])
  )(
    '$what is left nowhere, not even half of it, when its reader goes away while the disk is stuck halfway and then $then',
    async ({ whole, leave, readerGoes, koloftQuits }) => {
      const disk = diskStuckHalfwayThrough(whole)
      leave()
      await vi.waitFor(() => expect(disk.halfway()).toBe(true))
      readerGoes!()
      if (koloftQuits) landWhatIsOnItsWayNow()
      else disk.goesOn()
      await vi.waitFor(() => expect(everyFileIn(dir)).toEqual([]))
    }
  )

  it('a session that reads its unread notice while Koloft still writes that one and a new one as one file is told only the new one next, and Koloft knows it', async () => {
    const notice = localNotice(path.join(dir, `${TAB}.notice`))
    await notice.leave('main moved')
    const disk = diskStuckHalfwayThrough(noticeLine('main moved, then moved again'))
    const left = notice.leave('main moved again', 'main moved, then moved again')
    await vi.waitFor(() => expect(disk.halfway()).toBe(true))
    fs.rmSync(path.join(dir, `${TAB}.notice`))
    disk.goesOn()
    expect(await left).toEqual({ kept: 'fresh', unread: '' })
    expect(fs.readFileSync(path.join(dir, `${TAB}.notice`), 'utf8')).toBe(
      noticeLine('main moved again')
    )
    expect(everyFileIn(dir)).toEqual([`${TAB}.notice`])
  })

  it('two answers to the same request land in the order they were given, though the disk is stuck on the first', async () => {
    const disk = diskStuckHalfwayThrough('first')
    const landed: string[] = []
    const first = writeWholeInBackground(file, 'first').then(() =>
      landed.push(fs.readFileSync(file, 'utf8'))
    )
    const second = writeWholeInBackground(file, 'second').then(() => landed.push('second'))
    await vi.waitFor(() => expect(disk.halfway()).toBe(true))
    await writeWholeInBackground(path.join(dir, 'another.json'), 'another')
    disk.goesOn()
    await Promise.all([first, second])
    expect(landed).toEqual(['first', 'second'])
    expect(fs.readFileSync(file, 'utf8')).toBe('second')
  })

  it('every answer the disk has not taken yet is whole in its place the moment Koloft quits, the newest one of each request; once its reader took it none comes back, and no half of one is left', async () => {
    const disk = diskStuckHalfwayThrough('first')
    const another = path.join(dir, 'another.json')
    const all = [writeWholeInBackground(file, 'first'), writeWholeInBackground(file, 'second')]
    await vi.waitFor(() => expect(disk.halfway()).toBe(true))
    all.push(writeWholeInBackground(another, 'another'))
    landWhatIsOnItsWayNow()
    expect(fs.readFileSync(file, 'utf8')).toBe('second')
    expect(fs.readFileSync(another, 'utf8')).toBe('another')
    for (const taken of [file, another]) fs.rmSync(taken)
    disk.goesOn()
    await Promise.all(all)
    expect(everyFileIn(dir)).toEqual([])
  })

  it('an answer being moved into its place as Koloft quits comes only once: not again if it was there and its reader took it before Koloft heard so, and not late if it was still to be moved', async () => {
    const toBeMoved = path.join(dir, 'to-be-moved.json')
    let goesOn!: () => void
    const stuck = new Promise<void>((r) => (goesOn = r))
    const realRename = fs.promises.rename
    const moves = vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if (to === toBeMoved) await stuck
      await realRename(from, to)
      await stuck
    })
    const all = [writeWholeInBackground(file, 'there'), writeWholeInBackground(toBeMoved, 'late')]
    await vi.waitFor(() => expect(fs.readFileSync(file, 'utf8')).toBe('there'))
    await vi.waitFor(() => expect(moves).toHaveBeenCalledTimes(2))
    fs.rmSync(file)
    landWhatIsOnItsWayNow()
    expect(fs.existsSync(file)).toBe(false)
    expect(fs.readFileSync(toBeMoved, 'utf8')).toBe('late')
    fs.rmSync(toBeMoved)
    goesOn()
    await Promise.all(all)
    expect(everyFileIn(dir)).toEqual([])
  })

  it('an answer the disk fills up on leaves no half of itself behind, and the next one to the same request still lands', async () => {
    const realWrite = fs.promises.writeFile
    vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (to, text, options) => {
      if (text !== 'too long') return realWrite(to, text, options)
      await realWrite(to, 'too', options)
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    })
    const refused = expect(writeWholeInBackground(file, 'too long')).rejects.toThrow('disk full')
    await writeWholeInBackground(file, 'short')
    await refused
    expect(fs.readFileSync(file, 'utf8')).toBe('short')
    expect(everyFileIn(dir)).toEqual(['state.json'])
  })

  it('an answer left as Koloft quits never goes through a link somebody put beside it into a file elsewhere', async () => {
    const elsewhere = path.join(dir, 'elsewhere')
    fs.writeFileSync(elsewhere, 'mine')
    fs.symlinkSync(elsewhere, `${file}.tmp`)
    const landed = writeWholeInBackground(file, 'answer')
    landWhatIsOnItsWayNow()
    expect(fs.readFileSync(elsewhere, 'utf8')).toBe('mine')
    expect(fs.lstatSync(file).isFile()).toBe(true)
    expect(fs.readFileSync(file, 'utf8')).toBe('answer')
    await landed
  })

  it('an answer that cannot be written as Koloft quits, for a full disk or a folder it cannot use, stops neither the quit nor the other answers, and leaves no half of itself', async () => {
    const unusable = path.join(dir, 'unusable')
    fs.mkdirSync(unusable)
    fs.writeFileSync(path.join(unusable, FOLDER_OF_HALF_WRITTEN_FILES), 'not a folder')
    const realWrite = fs.writeFileSync
    vi.spyOn(fs, 'writeFileSync').mockImplementation((to, text, options) => {
      if (text !== 'too long') return realWrite(to, text, options)
      realWrite(to, 'too', options)
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    })
    const all = [
      writeWholeInBackground(path.join(unusable, 'a.json'), 'nowhere to go'),
      writeWholeInBackground(path.join(dir, 'b.json'), 'too long'),
      writeWholeInBackground(file, 'answer')
    ]
    expect(landWhatIsOnItsWayNow).not.toThrow()
    expect(fs.readFileSync(file, 'utf8')).toBe('answer')
    await Promise.all(all)
    expect(everyFileIn(dir).sort()).toEqual([
      'state.json',
      path.join('unusable', FOLDER_OF_HALF_WRITTEN_FILES)
    ])
  })
})
