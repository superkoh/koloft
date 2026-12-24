import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  Butler,
  type AssistBackendChoice,
  type ButlerDeps
} from '../../../../src/plugins/butler/main/butler'
import {
  conductorFolder,
  GUIDE_MOVED_NEWS,
  HOW_TO_ASK_NEWS,
  pluginsChangedNews
} from '../../../../src/plugins/butler/api'
import {
  butlerLinesGained,
  butlerRole,
  linesCameNews,
  linesGoneNews
} from '../../../../src/plugins/butler/prompts/role'
import type { BackendId, ButlerSession } from '@shared/types'
import type { InstructionsVersion } from '../../../../src/core/ownerInstructions'
import { DISCORD_BOUND } from '../../../../src/plugins/discord/api'
import { realpathSafe } from '../../../../src/main/projectInfo'
import { TODO_NEWS } from '../../../../src/plugins/todo/api'
import { FROM_KOLOFT } from '../../../../src/plugins/sessions/shared/messageOpenings'
import { PLUGINS } from '../../../../src/plugins/list'
import { knowPluginStates, pluginStates, whereItWasSwitched } from '../../../../src/core/switches'
import type { SavedSettings } from '../../../../src/core/settings'
import { DEFAULT_SETTINGS } from '../../../../src/shared/settingsOps'

const DEADLINE_MS = 1000
const HOW_TO_ASK_TOLD_TO_EACH_AGENT = [
  ['codex', 'codex:local:old-thread', [`${FROM_KOLOFT}${HOW_TO_ASK_NEWS.text('codex')}`]],
  ['claude', 'old-claude', []],
  ['agy', 'agy:local:old-conv', []]
] as const
const CLAUDE_KEY = 's1'
const CODEX_KEY = 'codex:local:019a-thread'
const NEXT_CODEX_KEY = 'codex:local:019b-thread'
const REMOVED_AGENTS_KEY = 'muse:local:00000000-0000-4000-8000-000000000001'

let userData: string
let name: string
let formerNames: string[]
let instructions: InstructionsVersion[] | undefined
let facts: string[]
let session: ButlerSession
let rescans: number
let started: {
  cwd: string
  role: string
  ownerText?: string
  title: string
  backend: BackendId
  firstPrompt?: string
}[]
let resumed: string[]
let killed: string[]
let toasts: string[]
let notices: string[]
let noticeArrives: boolean
let transcripts: Set<string>
let choice: AssistBackendChoice
let release: () => void
let promptShown: Set<string>
let elsewhere: boolean
let stillRunning: string | undefined
let resumeGives: string | null | undefined
let testRun = 0
let todoOn: boolean
let passwordsOn: boolean
let noticeLands: Promise<void>
let news: ButlerDeps['news']
let discordOn: boolean | undefined
let skipsPrompts: boolean
const switchTurned = (id: string, on: boolean): { name: string; on: boolean; where: string } => {
  const plugin = PLUGINS.find((p) => p.id === id)!
  return { name: plugin.name, on, where: whereItWasSwitched(plugin) }
}

const saved = (s: unknown): SavedSettings => s as SavedSettings

const knowSwitches = (pluginsOn: Record<string, boolean>): void =>
  knowPluginStates(
    pluginStates(PLUGINS, saved({ ...DEFAULT_SETTINGS, pluginsOn }), saved(DEFAULT_SETTINGS))
  )

function make(): Butler {
  const run = testRun
  const onlyWhileItsTestRuns =
    <A extends unknown[]>(record: (...args: A) => void) =>
    (...args: A): void => {
      if (run === testRun) record(...args)
    }
  const deps: ButlerDeps = {
    userData,
    realpath: realpathSafe,
    butler: () => ({ name, formerNames, instructions }),
    roleFacts: () => facts,
    loadSession: () => session,
    saveSession: (s) => void (session = s),
    backend: async () => choice,
    skipsPermissionPrompts: () => skipsPrompts,
    tabAlive: (tabId) => !killed.includes(tabId),
    liveTabFor: () => stillRunning,
    runningElsewhere: async () => elsewhere,
    transcriptExists: async (_backend, key) => transcripts.has(key),
    start: async (l) => {
      started.push({
        cwd: l.cwd,
        role: l.role,
        ownerText: l.ownerText,
        title: l.title,
        backend: l.backend,
        firstPrompt: l.firstPrompt
      })
      await new Promise<void>((r) => (release = r))
      return `tab-${started.length}`
    },
    resume: async (l) => {
      resumed.push(l.key)
      return resumeGives === undefined ? `tab-resumed-${l.key}` : resumeGives
    },
    kill: onlyWhileItsTestRuns((tabId: string) => void killed.push(tabId)),
    rowsChanged: () => void rescans++,
    toast: onlyWhileItsTestRuns((t: string) => void toasts.push(t)),
    notice: async (t) => {
      if (run === testRun) notices.push(t)
      return noticeArrives
    },
    noticeWhileOpen: async (t) => {
      if (!butler.liveTab()) return false
      if (run === testRun) notices.push(t)
      await noticeLands
      return noticeArrives && !!butler.liveTab()
    },
    news,
    pluginsOn: () => ({
      todo: todoOn,
      passwords: passwordsOn,
      ...(discordOn !== undefined && { discord: discordOn })
    }),
    pluginsNews: (changed, lines) =>
      pluginsChangedNews(
        Object.entries(changed).map(([id, on]) => switchTurned(id, on)),
        lines
      ),
    showsPromptBeforeBind: (tabId) => promptShown.has(tabId),
    bindDeadlineMs: DEADLINE_MS
  }
  const butler = new Butler(deps)
  return butler
}

const discordLines = (): string[] =>
  butlerLinesGained(name, 'claude', { on: {}, facts: [] }, { on: {}, facts: [DISCORD_BOUND] })

const saysTheSettingWasTurned = (turned: 'on' | 'off'): unknown =>
  expect.stringMatching(
    new RegExp(`^Skip permission prompts was turned ${turned}\\b.*new conversation\\.$`)
  )

const everyNoticeSettled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

async function leftAConversation(key: string): Promise<void> {
  const c = make()
  const tab = await opened(c)
  c.onBound(tab, key)
  c.onPtyExit(tab)
  transcripts.add(key)
}

async function resumedTab(c: Butler): Promise<string> {
  const r = await c.open()
  if (!r.ok) throw new Error(r.error)
  return r.tabId
}

async function cameBackTo(key: string): Promise<void> {
  const c = make()
  const tab = await resumedTab(c)
  c.onBound(tab, key)
  c.onPtyExit(tab)
}

async function opened(c: Butler): Promise<string> {
  const before = started.length
  const opening = c.open()
  await vi.waitFor(() => expect(started).toHaveLength(before + 1))
  release()
  const r = await opening
  if (!r.ok) throw new Error(r.error)
  return r.tabId
}

beforeEach(() => {
  testRun++
  todoOn = true
  passwordsOn = true
  discordOn = undefined
  skipsPrompts = true
  noticeLands = Promise.resolve()
  news = [{ ...TODO_NEWS, on: () => todoOn }]
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-conductors-'))
  name = 'Alfred'
  formerNames = []
  instructions = undefined
  facts = []
  session = { sessionIds: [] }
  rescans = 0
  started = []
  resumed = []
  killed = []
  toasts = []
  notices = []
  noticeArrives = true
  transcripts = new Set()
  choice = { backend: 'claude' }
  release = () => {}
  promptShown = new Set()
  elsewhere = false
  stillRunning = undefined
  resumeGives = undefined
})

afterEach(() => {
  knowPluginStates({})
  vi.useRealTimers()
  fs.rmSync(userData, { recursive: true, force: true })
})

describe('the butler', () => {
  it('a second open while the first is still starting waits for it and starts nothing new', async () => {
    const c = make()
    const first = c.open()
    const second = c.open()
    await vi.waitFor(() => expect(started).toHaveLength(1))
    release()
    expect(await first).toEqual({ ok: true, tabId: 'tab-1' })
    expect(await second).toEqual({ ok: true, tabId: 'tab-1' })
    expect(await c.open()).toEqual({ ok: true, tabId: 'tab-1' })
    expect(started).toHaveLength(1)
  })

  it('is found by its name, by the names the global Assist had, and by any session it bound', () => {
    session = { sessionIds: ['s7'] }
    name = 'Jeeves'
    const c = make()
    for (const ref of ['Jeeves', 'Global-Assist', 'Global-conductor', 's7'])
      expect(c.isButler(ref)).toBe(true)
    expect(c.isButler('Alfred')).toBe(false)
    expect(c.isButler('Global')).toBe(false)
  })

  it('renamed, it still answers to every name it had before, which its sessions were told', () => {
    name = 'Jeeves'
    formerNames = ['Alfred', 'Bunter Two']
    const c = make()
    for (const ref of ['Jeeves', 'Alfred', 'Bunter-Two']) expect(c.isButler(ref)).toBe(true)
    expect(c.isButler('Wooster')).toBe(false)
  })

  it('starts in the global Assist’s folder under userData, named and told its role by its current name; on Discord the role says how the owner’s Discord messages reach it', async () => {
    name = 'Jeeves'
    const c = make()
    await opened(c)
    expect(started[0].cwd).toBe(path.join(userData, 'conductors', 'global'))
    expect(fs.statSync(started[0].cwd).isDirectory()).toBe(true)
    expect(started[0].title).toBe('Jeeves')
    expect(started[0].role).toMatch(/^Who you are\nYou are Jeeves, the owner's butler in Koloft/)
    expect(started[0].role).not.toContain('[Discord]')
    c.onBound('tab-1', 's1')
    facts = [DISCORD_BOUND]
    expect(c.identityOfLaunch(conductorFolder(userData), 's1')?.role).toContain(
      'start with [Discord]'
    )
  })

  it('the owner’s instructions go beside its role, both when it starts and when Codex or Antigravity resume it with the role written for that agent; with none written, nothing is added', async () => {
    instructions = [
      { text: 'Old words.', at: 1, by: 'owner' },
      { text: 'Answer in Chinese.', at: 2, by: 'owner' }
    ]
    const others = [
      ['codex', 'codex:local:t1'],
      ['agy', 'agy:local:t3']
    ] as const
    session = { sessionIds: others.map(([, key]) => key) }
    const c = make()
    await opened(c)
    expect(started[0].role).toMatch(/^Who you are/)
    expect(started[0].role).not.toContain('Answer in Chinese.')
    expect(started[0].ownerText).toBe('Written by the owner\nAnswer in Chinese.')
    for (const [agent, key] of others)
      expect(c.identityOfLaunch(conductorFolder(userData), key)).toEqual({
        role: butlerRole(name, agent),
        ownerText: 'Written by the owner\nAnswer in Chinese.'
      })
    instructions = [...instructions, { text: '', at: 3, by: 'owner' }]
    expect(c.identityOfLaunch(conductorFolder(userData), 'codex:local:t1')).toEqual({
      role: butlerRole(name, 'codex')
    })
  })

  // ADR-0029
  it('its folder is recognised whether the launch names it through a symlink or by its real path', () => {
    session = { sessionIds: ['s1'] }
    const real = fs.realpathSync(userData)
    const linked = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-link-')), 'userData')
    fs.symlinkSync(real, linked)
    userData = linked
    const c = make()
    fs.mkdirSync(conductorFolder(linked), { recursive: true })
    expect(c.identityOfLaunch(conductorFolder(real), 's1')).toBeDefined()
    expect(c.identityOfLaunch(conductorFolder(linked), 's1')).toBeDefined()
    userData = real
  })

  // ADR-0029
  it('a resume of a recorded butler session in its folder is the butler, so it gets its role back; a fresh launch or another session there is a helper it started, and a workspace Assist’s old folder is no butler at all', () => {
    session = { sessionIds: ['s1', 'codex:local:t1'] }
    const c = make()
    fs.mkdirSync(conductorFolder(userData), { recursive: true })
    expect(c.identityOfLaunch(conductorFolder(userData) + '/', 's1')?.role).toMatch(/^Who you are/)
    expect(c.identityOfLaunch(conductorFolder(userData), 't1')?.role).toMatch(/^Who you are/)
    expect(c.identityOfLaunch(conductorFolder(userData))).toBeUndefined()
    expect(c.identityOfLaunch(conductorFolder(userData), 'helper-1')).toBeUndefined()
    expect(c.identityOfLaunch('/ws/a', 's1')).toBeUndefined()
    const oldWorkspaceAssist = path.join(userData, 'conductors', '0123456789abcdef')
    fs.mkdirSync(oldWorkspaceAssist, { recursive: true })
    expect(c.identityOfLaunch(oldWorkspaceAssist, 's1')).toBeUndefined()
  })

  it('every session it binds stays hidden and the newest is the one to resume', async () => {
    const c = make()
    const tab = await opened(c)
    c.onBound(tab, 's1')
    c.onBound(tab, 's2')
    c.onBound(tab, 's2')
    expect(session).toEqual({
      sessionIds: ['s1', 's2'],
      lastSessionKey: 's2',
      pluginsSeen: { key: 's2', on: { todo: true, passwords: true }, facts: [] },
      knowsTodo: ['s1', 's2'],
      skipsPermissionPrompts: true
    })
    expect([c.isButlerSession('s1'), c.isButlerSession('s2'), c.isButlerSession(tab)]).toEqual([
      true,
      true,
      true
    ])
    expect(c.isButlerSession('someone-else')).toBe(false)

    c.onPtyExit(tab)
    transcripts.add('s2')
    expect(await c.open()).toEqual({ ok: true, tabId: 'tab-resumed-s2' })
    expect(resumed).toEqual(['s2'])
  })

  // CC§23 CODEX§17 AGY§8
  it('a conversation from before koloft todo, which keeps the role it started with, is told of it when resumed until the notice gets through, then never again, on Claude too; one started since is told nothing', async () => {
    const OLD_CODEX = 'codex:local:old-thread'
    const NEW_CODEX = 'codex:local:new-thread'
    const tab = `tab-resumed-${OLD_CODEX}`
    session = { sessionIds: [OLD_CODEX], lastSessionKey: OLD_CODEX }
    transcripts.add(OLD_CODEX)
    choice = { backend: 'codex' }
    noticeArrives = false
    const c = make()
    expect(await c.open()).toEqual({ ok: true, tabId: tab })
    expect(notices).toEqual([
      '(From Koloft:) Koloft got a new command after this conversation began: koloft todo. When the owner asks you to sort out the to-dos, or what waits on them, run koloft todo and do what it prints. There is nothing to answer now.'
    ])
    c.onPtyExit(tab)
    noticeArrives = true
    await c.open()
    expect(notices).toHaveLength(2)
    await vi.waitFor(() => expect(session.knowsTodo).toEqual([OLD_CODEX]))
    c.onBound(tab, OLD_CODEX)
    c.onPtyExit(tab)
    await c.open()
    expect(notices).toHaveLength(2)

    session = { sessionIds: [CLAUDE_KEY], lastSessionKey: CLAUDE_KEY }
    transcripts.add(CLAUDE_KEY)
    choice = { backend: 'claude' }
    await make().open()
    expect(notices).toHaveLength(3)
    await vi.waitFor(() => expect(session.knowsTodo).toContain(CLAUDE_KEY))

    session = { sessionIds: [] }
    choice = { backend: 'codex' }
    const fresh = make()
    const freshTab = await opened(fresh)
    fresh.onBound(freshTab, NEW_CODEX)
    fresh.onPtyExit(freshTab)
    transcripts.add(NEW_CODEX)
    await fresh.open()
    expect(notices).toHaveLength(3)
  })

  // CC§23 CODEX§17 AGY§8
  it.each([
    ['claude', 'old-claude'],
    ['codex', 'codex:local:old-thread'],
    ['agy', 'agy:local:old-conv']
  ] as const)(
    'a %s conversation from before koloft help stopped carrying the lines only for the butler, which keeps the role it started with, is told them once when resumed, beside no other news it already had; one told only the sessions lines, before the Todo and Discord ones joined them, is told the whole set again; one started since is told nothing',
    async (backend, oldKey) => {
      news = [{ ...TODO_NEWS, on: () => todoOn }, GUIDE_MOVED_NEWS]
      session = {
        sessionIds: [oldKey],
        lastSessionKey: oldKey,
        knowsTodo: [oldKey],
        knowsItsOwnLines: [oldKey]
      }
      transcripts.add(oldKey)
      choice = { backend }
      const c = make()
      const back = await c.open()
      if (!back.ok) throw new Error(back.error)
      expect(notices).toEqual([`${FROM_KOLOFT}${GUIDE_MOVED_NEWS.text()}`])
      await vi.waitFor(() => expect(session.knowsAllItsOwnLines).toEqual([oldKey]))
      c.onBound(back.tabId, oldKey)
      c.onPtyExit(back.tabId)
      await c.open()
      expect(notices).toHaveLength(1)

      session = { sessionIds: [] }
      const fresh = make()
      const freshTab = await opened(fresh)
      fresh.onBound(freshTab, `${oldKey}-new`)
      expect(session.knowsAllItsOwnLines).toEqual([`${oldKey}-new`])
      fresh.onPtyExit(freshTab)
      transcripts.add(`${oldKey}-new`)
      await fresh.open()
      expect(notices).toHaveLength(1)
    }
  )

  // CODEX§17 CODEX§20
  it.each(HOW_TO_ASK_TOLD_TO_EACH_AGENT)(
    'a %s conversation from before the butler was told how to ask the owner is told it when resumed only on Codex, and once; one started since is told nothing',
    async (backend, oldKey, told) => {
      news = [HOW_TO_ASK_NEWS]
      session = { sessionIds: [oldKey], lastSessionKey: oldKey }
      transcripts.add(oldKey)
      choice = { backend }
      const c = make()
      const back = await c.open()
      if (!back.ok) throw new Error(back.error)
      c.onBound(back.tabId, oldKey)
      await everyNoticeSettled()
      expect(notices).toEqual(told)
      c.onPtyExit(back.tabId)
      await c.open()
      await everyNoticeSettled()
      expect(resumed).toEqual([oldKey, oldKey])
      expect(notices).toEqual(told)

      const newKey = `${oldKey}-new`
      session = { sessionIds: [] }
      const fresh = make()
      const freshTab = await opened(fresh)
      fresh.onBound(freshTab, newKey)
      fresh.onPtyExit(freshTab)
      transcripts.add(newKey)
      await fresh.open()
      await everyNoticeSettled()
      expect(resumed).toEqual([oldKey, oldKey, newKey])
      expect(notices).toEqual(told)
    }
  )

  // CODEX§17 CODEX§20
  it.each(HOW_TO_ASK_TOLD_TO_EACH_AGENT)(
    'a %s conversation the owner begins with /new or /clear in a process that outlived an update of Koloft, and so holds the old instructions, is told how to ask the owner only on Codex, and once, beside no news the conversation before it already had; one begun so in a process this Koloft started is told nothing',
    async (backend, oldKey, told) => {
      news = [TODO_NEWS, GUIDE_MOVED_NEWS, HOW_TO_ASK_NEWS]
      session = {
        sessionIds: [oldKey],
        lastSessionKey: oldKey,
        knowsTodo: [oldKey],
        knowsAllItsOwnLines: [oldKey]
      }
      choice = { backend }
      stillRunning = 'tab-from-before-the-update'
      const c = make()
      expect(await c.open()).toEqual({ ok: true, tabId: stillRunning })
      c.onBound(stillRunning, oldKey)
      await everyNoticeSettled()
      expect(notices).toEqual(told)

      const begunInTheOldProcess = `${oldKey}-2`
      c.onBound(stillRunning, begunInTheOldProcess)
      await everyNoticeSettled()
      expect(notices).toEqual([...told, ...told])
      c.onBound(stillRunning, begunInTheOldProcess)
      await everyNoticeSettled()
      expect(notices).toEqual([...told, ...told])

      c.onPtyExit(stillRunning)
      stillRunning = undefined
      transcripts.add(begunInTheOldProcess)
      const back = await c.open()
      if (!back.ok) throw new Error(back.error)
      expect(resumed).toEqual([begunInTheOldProcess])
      c.onBound(back.tabId, begunInTheOldProcess)
      c.onBound(back.tabId, `${oldKey}-3`)
      await everyNoticeSettled()
      expect(session.lastSessionKey).toBe(`${oldKey}-3`)
      expect(notices).toEqual([...told, ...told])
    }
  )

  // CC§23 CODEX§17 AGY§8
  it.each(HOW_TO_ASK_TOLD_TO_EACH_AGENT)(
    'a %s conversation the owner begins with /new or /clear in a process that outlived a plain restart of Koloft is told no news, as the process began with instructions that hold it all',
    async (backend, key) => {
      news = [TODO_NEWS, GUIDE_MOVED_NEWS, HOW_TO_ASK_NEWS]
      choice = { backend }
      const beforeTheRestart = make()
      const tab = await opened(beforeTheRestart)
      beforeTheRestart.onBound(tab, key)

      const c = make()
      c.onBound(tab, key)
      expect(c.liveTab()).toBe(tab)
      c.onBound(tab, `${key}-2`)
      await everyNoticeSettled()
      expect(session.lastSessionKey).toBe(`${key}-2`)
      expect(notices).toEqual([])
    }
  )

  it('while Todo is off, a resumed conversation is told nothing of koloft todo and one started then is not counted as knowing it, so it is told once Todo is on again', async () => {
    const OLD_CODEX = 'codex:local:old-thread'
    const NEW_CODEX = 'codex:local:new-thread'
    todoOn = false
    session = { sessionIds: [OLD_CODEX], lastSessionKey: OLD_CODEX }
    transcripts.add(OLD_CODEX)
    choice = { backend: 'codex' }
    const c = make()
    const tab = `tab-resumed-${OLD_CODEX}`
    expect(await c.open()).toEqual({ ok: true, tabId: tab })
    expect(notices).toEqual([])
    expect(session.knowsTodo).toBeUndefined()
    c.onPtyExit(tab)

    session = { sessionIds: [] }
    const fresh = make()
    const freshTab = await opened(fresh)
    fresh.onBound(freshTab, NEW_CODEX)
    expect(session.knowsTodo).toBeUndefined()
    fresh.onPtyExit(freshTab)

    todoOn = true
    transcripts.add(NEW_CODEX)
    await fresh.open()
    expect(notices).toHaveLength(1)
    expect(notices[0].startsWith(`${FROM_KOLOFT}${TODO_NEWS.text()} `)).toBe(true)
    expect(notices[0]).toContain(': Todo is now on in Settings ▸ Plugins. ')
    expect(notices[0]).toContain('koloft todo file <workspace> <file>')
    expect(notices[0].split('run koloft todo and do what it prints')).toHaveLength(2)
  })

  it('an old conversation told the lines that left koloft help is not told them again when a plugin it saw off is now on', async () => {
    news = [{ ...TODO_NEWS, on: () => todoOn }, GUIDE_MOVED_NEWS]
    todoOn = false
    discordOn = false
    const c = make()
    const tab = await opened(c)
    c.onBound(tab, CLAUDE_KEY)
    c.onPtyExit(tab)
    session = { ...session, knowsAllItsOwnLines: [] }
    todoOn = true
    discordOn = true
    transcripts.add(CLAUDE_KEY)
    const back = await make().open()
    if (!back.ok) throw new Error(back.error)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toContain(GUIDE_MOVED_NEWS.text())
    for (const command of ['koloft todo file <workspace> <file>', 'koloft discord send <file>'])
      expect(notices[0].split(command)).toHaveLength(2)
  })

  it('a conversation started while Todo or Discord was off is told, once the plugin is on, the commands only the butler’s side uses, which koloft help no longer lists', async () => {
    news = []
    todoOn = false
    discordOn = false
    const c = make()
    const tab = await opened(c)
    c.onBound(tab, CLAUDE_KEY)
    todoOn = true
    discordOn = true
    c.whatItKnowsMayHaveChanged()
    await vi.waitFor(() => expect(notices).toHaveLength(1))
    for (const command of [
      'koloft todo note <workspace>',
      'koloft todo file <workspace> <file>',
      'koloft discord send <file>',
      'koloft discord shot <file or web address>',
      'koloft discord thread open <session>',
      'koloft session command me posts'
    ])
      expect(notices[0]).toContain(command)
  })

  it('what it is told when the owner changed plugins since its conversation began, pinned', () =>
    expect(
      pluginsChangedNews([switchTurned('todo', false), switchTurned('passwords', true)])
    ).toMatchFileSnapshot('../../prompt-text/butler/plugins-changed.txt'))

  it('when the owner turns GitHub off in Settings ▸ Connectors, it is told Todo went off because GitHub is off there, not sent to Todo’s own switch, which is still on', () => {
    knowSwitches({ github: false, todo: true })
    expect(
      pluginsChangedNews([switchTurned('github', false), switchTurned('todo', false)])
    ).toContain(
      ': GitHub is now off in Settings ▸ Connectors, Todo is now off because GitHub is off in Settings ▸ Connectors. '
    )
  })

  // CC§23 CODEX§17 AGY§8
  it('running, it is told at once in one message every plugin a switch change turned on or off, and nothing when its conversation already knows; not running, it is not started for it, and is told when its conversation is resumed', async () => {
    const c = make()
    const tab = await opened(c)
    c.onBound(tab, CLAUDE_KEY)
    c.whatItKnowsMayHaveChanged()
    todoOn = false
    passwordsOn = false
    c.whatItKnowsMayHaveChanged()
    await vi.waitFor(() =>
      expect(session.pluginsSeen).toEqual({
        key: CLAUDE_KEY,
        on: { todo: false, passwords: false },
        facts: []
      })
    )
    expect(notices).toEqual([
      `${FROM_KOLOFT}The owner changed a switch in Settings after this conversation began: Todo is now off in Settings ▸ Plugins, Passwords and sign-in is now off in Settings ▸ Plugins. A plugin that is off takes away its commands and what your instructions say about it; run koloft help to see what you can use now. There is nothing to answer now.`
    ])
    c.whatItKnowsMayHaveChanged()
    expect(notices).toHaveLength(1)

    c.onPtyExit(tab)
    todoOn = true
    c.whatItKnowsMayHaveChanged()
    expect(notices).toHaveLength(1)
    expect(started).toHaveLength(1)
    transcripts.add(CLAUDE_KEY)
    expect(await c.open()).toEqual({ ok: true, tabId: `tab-resumed-${CLAUDE_KEY}` })
    expect(notices).toHaveLength(2)
    expect(notices[1]).toContain(
      'after this conversation began: Todo is now on in Settings ▸ Plugins. '
    )
  })

  it('a switch flipped while a new conversation is still starting is told once it binds, measured against what it was started with', async () => {
    const c = make()
    const opening = c.open()
    await vi.waitFor(() => expect(started).toHaveLength(1))
    todoOn = false
    c.whatItKnowsMayHaveChanged()
    release()
    const opened = await opening
    if (!opened.ok) throw new Error(opened.error)
    c.whatItKnowsMayHaveChanged()
    expect(notices).toEqual([])
    c.onBound(opened.tabId, CLAUDE_KEY)
    await vi.waitFor(() => expect(notices).toHaveLength(1))
    expect(notices[0]).toContain(': Todo is now off in Settings ▸ Plugins. ')
  })

  it('a message that does not get through, because the butler closed or the hand-over failed, is told again at its next resume', async () => {
    const c = make()
    const tab = await opened(c)
    c.onBound(tab, CLAUDE_KEY)
    let land = (): void => {}
    noticeLands = new Promise((resolve) => (land = resolve))
    noticeArrives = false
    todoOn = false
    c.whatItKnowsMayHaveChanged()
    expect(notices).toHaveLength(1)
    land()
    await vi.waitFor(() =>
      expect(session.pluginsSeen).toEqual({
        key: CLAUDE_KEY,
        on: { todo: true, passwords: true },
        facts: []
      })
    )

    c.onPtyExit(tab)
    noticeLands = Promise.resolve()
    noticeArrives = true
    transcripts.add(CLAUDE_KEY)
    await c.open()
    expect(notices).toHaveLength(2)
    expect(notices[1]).toContain(': Todo is now off in Settings ▸ Plugins. ')
  })

  it('a change made while a message is on its way waits for it; when that message fails, both changes are told together in the next message, and when that fails too, at the next resume', async () => {
    const c = make()
    const tab = await opened(c)
    c.onBound(tab, CLAUDE_KEY)
    let landFirst = (): void => {}
    noticeLands = new Promise((resolve) => (landFirst = resolve))
    noticeArrives = false
    todoOn = false
    c.whatItKnowsMayHaveChanged()
    passwordsOn = false
    c.whatItKnowsMayHaveChanged()
    expect(notices).toHaveLength(1)
    expect(notices[0]).not.toContain('Passwords and sign-in is now')

    let landSecond = (): void => {}
    noticeLands = new Promise((resolve) => (landSecond = resolve))
    landFirst()
    await vi.waitFor(() => expect(notices).toHaveLength(2))
    expect(notices[1]).toContain(
      ': Todo is now off in Settings ▸ Plugins, Passwords and sign-in is now off in Settings ▸ Plugins. '
    )
    landSecond()
    await vi.waitFor(() =>
      expect(session.pluginsSeen).toEqual({
        key: CLAUDE_KEY,
        on: { todo: true, passwords: true },
        facts: []
      })
    )

    c.onPtyExit(tab)
    noticeLands = Promise.resolve()
    noticeArrives = true
    transcripts.add(CLAUDE_KEY)
    await c.open()
    expect(notices.at(-1)).toContain(
      ': Todo is now off in Settings ▸ Plugins, Passwords and sign-in is now off in Settings ▸ Plugins. '
    )
  })

  it('only one message is on its way to the butler at a time: a change made meanwhile is sent once that message is in, telling only what the butler has not heard yet', async () => {
    const c = make()
    const tab = await opened(c)
    c.onBound(tab, CLAUDE_KEY)
    let land = (): void => {}
    noticeLands = new Promise((resolve) => (land = resolve))
    todoOn = false
    c.whatItKnowsMayHaveChanged()
    expect(notices).toHaveLength(1)
    passwordsOn = false
    c.whatItKnowsMayHaveChanged()
    expect(notices).toHaveLength(1)

    land()
    await vi.waitFor(() => expect(notices).toHaveLength(2))
    expect(notices[1]).toContain(': Passwords and sign-in is now off in Settings ▸ Plugins. ')
    expect(notices[1]).not.toContain('Todo is now')
    await vi.waitFor(() =>
      expect(session.pluginsSeen).toEqual({
        key: CLAUDE_KEY,
        on: { todo: false, passwords: false },
        facts: []
      })
    )
  })

  it('a Discord bind and unbind whose messages both fail, because the butler closed, leave its record knowing no Discord sentences, so a bind later is told them at its next resume', async () => {
    const c = make()
    const tab = await opened(c)
    c.onBound(tab, CLAUDE_KEY)
    let land = (): void => {}
    noticeLands = new Promise((resolve) => (land = resolve))
    facts = [DISCORD_BOUND]
    c.whatItKnowsMayHaveChanged()
    facts = []
    c.whatItKnowsMayHaveChanged()
    c.onPtyExit(tab)
    land()
    await everyNoticeSettled()
    expect(session.pluginsSeen).toEqual({
      key: CLAUDE_KEY,
      on: { todo: true, passwords: true },
      facts: []
    })

    facts = [DISCORD_BOUND]
    transcripts.add(CLAUDE_KEY)
    const toldBefore = notices.length
    const back = await c.open()
    if (!back.ok) throw new Error(back.error)
    expect(notices.slice(toldBefore)).toEqual([`${FROM_KOLOFT}${linesCameNews(discordLines())}`])
  })

  it('a switch turned off and back on whose messages both fail, because the butler closed, leaves its record as the butler last heard it, so turning it off later is told at its next resume', async () => {
    const c = make()
    const tab = await opened(c)
    c.onBound(tab, CLAUDE_KEY)
    let land = (): void => {}
    noticeLands = new Promise((resolve) => (land = resolve))
    todoOn = false
    c.whatItKnowsMayHaveChanged()
    todoOn = true
    c.whatItKnowsMayHaveChanged()
    c.onPtyExit(tab)
    land()
    await everyNoticeSettled()
    expect(session.pluginsSeen).toEqual({
      key: CLAUDE_KEY,
      on: { todo: true, passwords: true },
      facts: []
    })

    todoOn = false
    transcripts.add(CLAUDE_KEY)
    const toldBefore = notices.length
    const back = await c.open()
    if (!back.ok) throw new Error(back.error)
    expect(notices.slice(toldBefore)).toHaveLength(1)
    expect(notices.at(-1)).toContain(': Todo is now off in Settings ▸ Plugins. ')
  })

  it('a conversation from before Koloft kept what it knows of the plugins is told nothing of a switch at its first resume, only of later ones', async () => {
    session = { sessionIds: [CLAUDE_KEY], lastSessionKey: CLAUDE_KEY, knowsTodo: [CLAUDE_KEY] }
    transcripts.add(CLAUDE_KEY)
    passwordsOn = false
    const c = make()
    const tab = `tab-resumed-${CLAUDE_KEY}`
    expect(await c.open()).toEqual({ ok: true, tabId: tab })
    expect(notices).toEqual([])
    c.onBound(tab, CLAUDE_KEY)
    passwordsOn = true
    c.whatItKnowsMayHaveChanged()
    await vi.waitFor(() => expect(notices).toHaveLength(1))
    expect(notices[0]).toContain(': Passwords and sign-in is now on in Settings ▸ Plugins. ')
  })

  it('what it is told when a switch turned on adds sentences to its prompt, and when sentences came or went with no switch turned, pinned', async () => {
    const off = { on: { github: false }, facts: [] }
    const on = { on: { github: true }, facts: [] }
    await expect(
      pluginsChangedNews([switchTurned('github', true)], butlerLinesGained(name, 'claude', off, on))
    ).toMatchFileSnapshot('../../prompt-text/butler/plugins-changed-with-lines.txt')
    await expect(linesCameNews(discordLines())).toMatchFileSnapshot(
      '../../prompt-text/butler/lines-came.txt'
    )
    await expect(linesGoneNews(discordLines())).toMatchFileSnapshot(
      '../../prompt-text/butler/lines-gone.txt'
    )
  })

  it('the sentences told for a plugin come from every slot plugins fill in the butler’s role: those only for the butler, those for its folder, and those about the koloft command, in the role’s order', () =>
    expect(
      butlerLinesGained(
        name,
        'claude',
        { on: { sessions: false }, facts: [] },
        { on: {}, facts: [] }
      )
    ).toEqual([
      expect.stringContaining('koloft session list, with no options, gives you every session'),
      expect.stringContaining("What you send a project's session"),
      expect.stringContaining('Start a session without --model and --effort')
    ]))

  it('a conversation started while a plugin was off is told, with the switch, the sentences that plugin adds to its prompt; one that never had them off is told none', async () => {
    news = []
    todoOn = false
    const c = make()
    const tab = await opened(c)
    c.onBound(tab, CLAUDE_KEY)
    todoOn = true
    c.whatItKnowsMayHaveChanged()
    await vi.waitFor(() => expect(notices).toHaveLength(1))
    expect(notices[0]).toBe(
      `${FROM_KOLOFT}${pluginsChangedNews(
        [switchTurned('todo', true)],
        butlerLinesGained(
          name,
          'claude',
          { on: { todo: false }, facts: [] },
          { on: { todo: true }, facts: [] }
        )
      )}`
    )

    await everyNoticeSettled()
    passwordsOn = false
    c.whatItKnowsMayHaveChanged()
    await everyNoticeSettled()
    passwordsOn = true
    c.whatItKnowsMayHaveChanged()
    await vi.waitFor(() => expect(notices).toHaveLength(3))
    expect(notices[2]).not.toContain('Your instructions now also say')
  })

  it.each([
    ['claude', CLAUDE_KEY, true],
    ['codex', CODEX_KEY, false],
    ['agy', 'agy:local:t3', false]
  ] as const)(
    'a %s butler is told the owner’s Discord messages come as another session’s only when its agent shows a passed-on message so, in its role at resume and when Discord is bound while it runs, and is told they no longer hold once it is unbound',
    async (backend, key, asAnotherSession) => {
      const fromAnotherSession = 'reach you as a message from another session'
      choice = { backend }
      const c = make()
      const tab = await opened(c)
      c.onBound(tab, key)
      facts = [DISCORD_BOUND]
      c.whatItKnowsMayHaveChanged()
      expect(notices[0]).toContain('start with [Discord]')
      expect(notices[0].includes(fromAnotherSession)).toBe(asAnotherSession)
      const role = c.identityOfLaunch(conductorFolder(userData), key)?.role ?? ''
      expect(role).toContain('start with [Discord]')
      expect(role.includes(fromAnotherSession)).toBe(asAnotherSession)
      facts = []
      c.whatItKnowsMayHaveChanged()
      await vi.waitFor(() => expect(notices).toHaveLength(2))
      expect(notices[1]).toContain('took out of your instructions')
      expect(notices[1]).toContain('start with [Discord]')
    }
  )

  it('once Discord has a bound channel, a running conversation is told Discord’s sentences once; one that missed them hears them at its next resume; unbound, it is told once they no longer hold, and bound again, told them again', async () => {
    const relay = "The owner's Discord messages reach you"
    const c = make()
    const tab = await opened(c)
    c.onBound(tab, CLAUDE_KEY)
    let land = (): void => {}
    noticeLands = new Promise((resolve) => (land = resolve))
    noticeArrives = false
    facts = [DISCORD_BOUND]
    c.whatItKnowsMayHaveChanged()
    expect(notices).toHaveLength(1)
    expect(notices[0]).toContain(relay)
    land()
    await vi.waitFor(() => expect(session.pluginsSeen?.facts).toEqual([]))

    c.onPtyExit(tab)
    noticeLands = Promise.resolve()
    noticeArrives = true
    transcripts.add(CLAUDE_KEY)
    const back = await c.open()
    if (!back.ok) throw new Error(back.error)
    expect(notices).toHaveLength(2)
    expect(notices[1]).toBe(`${FROM_KOLOFT}${linesCameNews(discordLines())}`)

    c.onBound(back.tabId, CLAUDE_KEY)
    facts = []
    c.whatItKnowsMayHaveChanged()
    c.whatItKnowsMayHaveChanged()
    await vi.waitFor(() => expect(notices).toHaveLength(3))
    expect(notices[2]).toBe(`${FROM_KOLOFT}${linesGoneNews(discordLines())}`)
    facts = [DISCORD_BOUND]
    c.whatItKnowsMayHaveChanged()
    await vi.waitFor(() => expect(notices).toHaveLength(4))
    expect(notices[3]).toBe(`${FROM_KOLOFT}${linesCameNews(discordLines())}`)
  })

  it('when Discord is switched off, which also unbinds it for the butler, a running conversation is told only that Discord is off', async () => {
    discordOn = true
    facts = [DISCORD_BOUND]
    const c = make()
    const tab = await opened(c)
    c.onBound(tab, CLAUDE_KEY)
    discordOn = false
    facts = []
    c.whatItKnowsMayHaveChanged()
    await vi.waitFor(() => expect(notices).toHaveLength(1))
    expect(notices[0]).toBe(`${FROM_KOLOFT}${pluginsChangedNews([switchTurned('discord', false)])}`)
  })

  it('a conversation whose channel was unbound is not told Discord’s sentences when Discord is switched off and on again, only once a channel is bound again', async () => {
    const relay = "The owner's Discord messages reach you"
    discordOn = true
    facts = [DISCORD_BOUND]
    const c = make()
    const tab = await opened(c)
    c.onBound(tab, CLAUDE_KEY)
    facts = []
    c.whatItKnowsMayHaveChanged()
    await everyNoticeSettled()
    discordOn = false
    c.whatItKnowsMayHaveChanged()
    await everyNoticeSettled()
    discordOn = true
    c.whatItKnowsMayHaveChanged()
    await vi.waitFor(() => expect(notices).toHaveLength(3))
    expect(notices.slice(1).join('')).not.toContain(relay)
    facts = [DISCORD_BOUND]
    c.whatItKnowsMayHaveChanged()
    await vi.waitFor(() => expect(notices).toHaveLength(4))
    expect(notices[3]).toContain(relay)
  })

  it('a conversation whose record is from before Koloft kept what it knows of Discord is told Discord’s sentences once a channel is bound', async () => {
    session = {
      sessionIds: [CLAUDE_KEY],
      lastSessionKey: CLAUDE_KEY,
      knowsTodo: [CLAUDE_KEY],
      knowsAllItsOwnLines: [CLAUDE_KEY],
      pluginsSeen: { key: CLAUDE_KEY, on: { todo: true, passwords: true } }
    }
    transcripts.add(CLAUDE_KEY)
    const c = make()
    const tab = `tab-resumed-${CLAUDE_KEY}`
    expect(await c.open()).toEqual({ ok: true, tabId: tab })
    c.onBound(tab, CLAUDE_KEY)
    expect(notices).toEqual([])
    facts = [DISCORD_BOUND]
    c.whatItKnowsMayHaveChanged()
    await vi.waitFor(() => expect(notices).toHaveLength(1))
    expect(notices[0]).toContain("The owner's Discord messages reach you")
  })

  // AGY§8
  it('opened with a first prompt, starts a new conversation on it; resumed or already open, it is started on nothing', async () => {
    const c = make()
    const opening = c.open('A helper has it.')
    await vi.waitFor(() => expect(started).toHaveLength(1))
    release()
    expect(await opening).toEqual({ ok: true, tabId: 'tab-1' })
    expect(started[0]).toMatchObject({ firstPrompt: 'A helper has it.' })
    expect(await c.open('again')).toEqual({ ok: true, tabId: 'tab-1' })

    c.onBound('tab-1', 's1')
    c.onPtyExit('tab-1')
    transcripts.add('s1')
    expect(await c.open('again')).toEqual({ ok: true, tabId: 'tab-resumed-s1' })
  })

  it('asked twice while it starts starts once, on the first asker’s prompt', async () => {
    const c = make()
    const a = c.open('first')
    const b = c.open('second')
    await vi.waitFor(() => expect(started).toHaveLength(1))
    release()
    expect(await a).toEqual(await b)
    expect(started).toEqual([expect.objectContaining({ firstPrompt: 'first' })])
  })

  it('a tab resumed some other way and bound to the last session is taken as the butler again', () => {
    session = { sessionIds: ['s1'], lastSessionKey: 's1' }
    const c = make()
    c.onBound('tab-from-the-sidebar', 's1')
    expect(c.isButlerTab('tab-from-the-sidebar')).toBe(true)
    expect(c.liveTab()).toBe('tab-from-the-sidebar')
  })

  it('a fresh conversation forgets which session to resume but still hides the old ones', async () => {
    session = { sessionIds: ['s1'], lastSessionKey: 's1' }
    transcripts.add('s1')
    const c = make()
    const opening = c.startFresh()
    await vi.waitFor(() => expect(started).toHaveLength(1))
    release()
    await opening
    expect(resumed).toEqual([])
    expect(session).toEqual({ sessionIds: ['s1'] })
    expect(c.isButlerSession('s1')).toBe(true)
  })

  it('when its backend changes, the next open starts a new conversation on it and says so once', async () => {
    session = { sessionIds: [CLAUDE_KEY], lastSessionKey: CLAUDE_KEY }
    transcripts.add(CLAUDE_KEY)
    choice = { backend: 'codex' }
    const c = make()
    await opened(c)
    expect(started[0].backend).toBe('codex')
    expect(resumed).toEqual([])
    expect(toasts).toEqual(['Alfred now runs on Codex, so it starts a new conversation.'])
    c.onBound('tab-1', CODEX_KEY)
    expect(session.lastSessionKey).toBe(CODEX_KEY)
  })

  it.each([REMOVED_AGENTS_KEY, 'muse:019a-thread', 'codex:019a-thread', `${CODEX_KEY}:more`])(
    'a last conversation whose key is nobody’s session (%s: an agent this Koloft no longer has, or an agent on the list without three parts) is never resumed as another agent’s: the next open starts a new conversation and says so',
    async (key) => {
      session = { sessionIds: [key], lastSessionKey: key }
      transcripts.add(key)
      const c = make()
      await opened(c)
      expect(started[0].backend).toBe('claude')
      expect(resumed).toEqual([])
      expect(toasts).toEqual(['Alfred now runs on Claude, so it starts a new conversation.'])
      expect(c.isButlerSession(key)).toBe(true)
    }
  )

  // CC§3 CODEX§11
  it('given a model and thinking, it resumes its conversation with them and remembers them; set back to the tool’s own, it starts a new conversation and says so, since the old one would keep what it was given, and when that new one never came up, the next open does not go back to the old one', async () => {
    session = { sessionIds: [CLAUDE_KEY], lastSessionKey: CLAUDE_KEY }
    transcripts.add(CLAUDE_KEY)
    choice = { backend: 'claude', model: 'opus', effort: 'high' }
    await cameBackTo(CLAUDE_KEY)
    expect(resumed).toEqual([CLAUDE_KEY])
    expect(session.carried).toEqual({ model: 'opus', effort: 'high' })
    expect(toasts).toEqual([])

    choice = { backend: 'claude', model: 'opus' }
    const c = make()
    const neverCameUp = await opened(c)
    expect(resumed).toEqual([CLAUDE_KEY])
    expect(toasts).toEqual([
      'Alfred goes back to Claude’s own model or thinking, so it starts a new conversation.'
    ])
    c.onPtyExit(neverCameUp)
    const cameUp = await opened(c)
    expect(resumed).toEqual([CLAUDE_KEY])
    c.onBound(cameUp, 's2')
    expect(session.carried).toEqual({ model: 'opus' })
  })

  // CODEX§11
  it.each([
    ['on', true],
    ['off', false]
  ] as const)(
    'on Codex, once Skip permission prompts was turned %s since its conversation was last launched, the next open starts a new conversation and says why; with the setting left alone, the one after resumes that new conversation, also after Koloft restarted, and says nothing',
    async (turned, on) => {
      choice = { backend: 'codex' }
      skipsPrompts = !on
      await leftAConversation(CODEX_KEY)
      skipsPrompts = on
      await leftAConversation(NEXT_CODEX_KEY)
      expect(started).toHaveLength(2)
      expect(resumed).toEqual([])
      expect(toasts).toEqual([saysTheSettingWasTurned(turned)])

      await cameBackTo(NEXT_CODEX_KEY)
      expect(started).toHaveLength(2)
      expect(resumed).toEqual([NEXT_CODEX_KEY])
      expect(toasts).toHaveLength(1)
    }
  )

  // CC§3 AGY§26
  it.each([
    ['claude', CLAUDE_KEY],
    ['agy', 'agy:local:conv-1']
  ] as const)(
    'on %s, it resumes its conversation and says nothing, whichever way Skip permission prompts was turned since',
    async (backend, key) => {
      choice = { backend }
      await leftAConversation(key)
      for (const on of [false, true]) {
        skipsPrompts = on
        await cameBackTo(key)
      }
      expect(started).toHaveLength(1)
      expect(resumed).toEqual([key, key])
      expect(toasts).toEqual([])
    }
  )

  // CODEX§11
  it.each([
    ['opened again', resumedTab],
    ['still running through the update', async (): Promise<string> => 'tab-that-ran-on']
  ])(
    'a Codex conversation an older Koloft left with no word of Skip permission prompts is kept the first time after the upgrade (%s); once the setting is turned after that, the next open starts a new one and says why',
    async (_how, firstTab) => {
      session = { sessionIds: [CODEX_KEY], lastSessionKey: CODEX_KEY }
      transcripts.add(CODEX_KEY)
      choice = { backend: 'codex' }
      const c = make()
      const tab = await firstTab(c)
      c.onBound(tab, CODEX_KEY)
      expect(started).toEqual([])
      expect(toasts).toEqual([])
      c.onPtyExit(tab)

      skipsPrompts = false
      await opened(c)
      expect(toasts).toEqual([saysTheSettingWasTurned('off')])
    }
  )

  // CODEX§11
  it('on Codex, when the new conversation begun because Skip permission prompts was turned never came up, the next open does not go back to the old one', async () => {
    choice = { backend: 'codex' }
    await leftAConversation(CODEX_KEY)
    skipsPrompts = false
    const c = make()
    c.onPtyExit(await opened(c))
    await opened(c)
    expect(resumed).toEqual([])
  })

  // CODEX§11
  it('on Codex, a turn of Skip permission prompts still counts after Koloft forgot an older conversation whose transcript is gone', async () => {
    choice = { backend: 'codex' }
    session = { sessionIds: ['codex:local:gone'] }
    await leftAConversation(CODEX_KEY)
    make().forgetGone((key) => key === CODEX_KEY)
    skipsPrompts = false
    await opened(make())
    expect(resumed).toEqual([])
    expect(toasts).toEqual([saysTheSettingWasTurned('off')])
  })

  it('when the chosen backend cannot run, it starts on the other one and says why; with neither, nothing starts', async () => {
    choice = { backend: 'codex', because: 'Alfred runs on Codex this time: why.' }
    const c = make()
    await opened(c)
    expect(toasts).toEqual(['Alfred runs on Codex this time: why.'])
    c.onPtyExit('tab-1')
    choice = { error: 'Alfred cannot start: no.' }
    expect(await c.open()).toEqual({ ok: false, error: 'Alfred cannot start: no.' })
  })

  it('when it cannot run, it does not resume its last conversation either, and adds no toast of its own to the reason it gives back', async () => {
    session = { sessionIds: [CODEX_KEY], lastSessionKey: CODEX_KEY }
    transcripts.add(CODEX_KEY)
    choice = { error: 'No Codex account has Sol (set in: Alfred)' }
    expect(await make().open('[Discord] hi')).toEqual({
      ok: false,
      error: 'No Codex account has Sol (set in: Alfred)'
    })
    expect(started).toEqual([])
    expect(resumed).toEqual([])
    expect(toasts).toEqual([])
  })

  it('refuses to open while its conversation runs in another process, and says so when its tab never comes', async () => {
    session = { sessionIds: [CLAUDE_KEY], lastSessionKey: CLAUDE_KEY }
    elsewhere = true
    expect(await make().open()).toEqual({
      ok: false,
      error: 'Alfred is already running in another claude process.'
    })
    elsewhere = false
    transcripts.add(CLAUDE_KEY)
    resumeGives = null
    expect(await make().open()).toEqual({ ok: false, error: 'Alfred could not start.' })
  })

  it('one that never binds before the deadline is closed and reported, and its tab counts as the butler’s until it is gone', async () => {
    vi.useFakeTimers()
    const c = make()
    const opening = c.open()
    await vi.waitFor(() => expect(started).toHaveLength(1))
    release()
    await opening
    vi.advanceTimersByTime(DEADLINE_MS)
    expect(killed).toEqual(['tab-1'])
    expect(toasts).toEqual(['Alfred did not start.'])
    expect(c.isButlerSession('tab-1')).toBe(true)
    c.onPtyExit('tab-1')
    expect(c.isButlerSession('tab-1')).toBe(false)
  })

  // AGY§8
  it('on Antigravity, which makes its conversation only at the first prompt, one started with nothing to say that sits at its prompt at the deadline is kept, and held to the deadline again once words are on their way', async () => {
    vi.useFakeTimers()
    choice = { backend: 'agy' }
    const c = make()
    const tab = await opened(c)
    promptShown.add(tab)
    vi.advanceTimersByTime(DEADLINE_MS)
    expect(killed).toEqual([])
    expect(toasts).toEqual([])
    expect(c.firstWordsComing(tab)).toBe(true)
    expect(c.firstWordsComing(tab)).toBe(false)
    promptShown.delete(tab)
    vi.advanceTimersByTime(DEADLINE_MS)
    expect(killed).toEqual([tab])
    expect(toasts).toEqual(['Alfred did not start.'])
  })

  it.each(['claude', 'codex'] as const)(
    'on %s, which has its conversation before any prompt, one started with nothing to say waits for no first words',
    async (backend) => {
      choice = { backend }
      const c = make()
      expect(c.firstWordsComing(await opened(c))).toBe(false)
    }
  )

  // AGY§5 AGY§8
  it('on Antigravity, one stuck on a setup screen at launch is closed at the deadline as not started, with no words sent', async () => {
    vi.useFakeTimers()
    choice = { backend: 'agy' }
    const c = make()
    const tab = await opened(c)
    vi.advanceTimersByTime(DEADLINE_MS)
    expect(killed).toEqual([tab])
    expect(toasts).toEqual(['Alfred did not start.'])
  })

  // AGY§8
  it('on Antigravity, words asked to open an already open quiet butler are handed to it once as a notice, however many ask; one started on words or resumed waits for none', async () => {
    choice = { backend: 'agy' }
    const c = make()
    const quiet = await opened(c)
    await Promise.all([c.open('a helper has it'), c.open('a helper has it')])
    expect(notices).toEqual(['a helper has it'])
    c.onPtyExit(quiet)

    const told = c.open('set up Discord')
    await vi.waitFor(() => expect(started).toHaveLength(2))
    release()
    const toldTab = await told
    if (!toldTab.ok) throw new Error(toldTab.error)
    expect(started[1].firstPrompt).toBe('set up Discord')
    expect(c.firstWordsComing(toldTab.tabId)).toBe(false)
    c.onPtyExit(toldTab.tabId)

    const agyKey = 'agy:local:conv-1'
    session = { sessionIds: [agyKey], lastSessionKey: agyKey, knowsTodo: [agyKey] }
    transcripts.add(agyKey)
    const again = make()
    const resumedTab = await again.open('a helper has it')
    if (!resumedTab.ok) throw new Error(resumedTab.error)
    expect(again.firstWordsComing(resumedTab.tabId)).toBe(false)
    expect(notices).toHaveLength(1)
  })

  it('a quiet Antigravity butler that bound already waits for no first words', async () => {
    vi.useFakeTimers()
    choice = { backend: 'agy' }
    const c = make()
    const tab = await opened(c)
    c.onBound(tab, 'agy:local:conv-1')
    expect(c.firstWordsComing(tab)).toBe(false)
    vi.advanceTimersByTime(DEADLINE_MS)
    expect(killed).toEqual([])
  })

  it('forgets the session ids whose transcript is gone and keeps the rest', () => {
    session = { sessionIds: ['gone-1', 'kept-1'], lastSessionKey: 'gone-1' }
    const c = make()
    const onDisk = new Set(['kept-1'])
    c.forgetGone((key) => onDisk.has(key))
    expect(session).toEqual({ sessionIds: ['kept-1'] })
    expect(c.isButlerSession('gone-1')).toBe(false)
    expect(c.isButlerSession('kept-1')).toBe(true)
    rescans = 0
    c.forgetGone((key) => onDisk.has(key))
    expect(rescans).toBe(0)
  })

  it('while it starts, a session that has no id yet is not taken for the butler’s', async () => {
    const c = make()
    const opening = c.open()
    await vi.waitFor(() => expect(started).toHaveLength(1))
    expect(c.isButlerSession('')).toBe(false)
    release()
    await opening
  })
})
