import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  agyHomeAccounts,
  agyHomeOf,
  agySignedIn,
  agyTokenFile,
  agyTrustsFolder,
  agyQuotaFrom,
  endAgyOneShots,
  mergeAgyHooks,
  mergeAgySettings,
  oneShotAgyHome,
  ownersPlaywrightMcp,
  prepareAgyHome,
  setAgyApiKeyRoute,
  type AgyHomeAccountsDeps
} from '../../src/agents/agy/main/agyAccounts'
import { agyOneShot } from '../../src/agents/agy/main/agyCatalog'
import type { AccountMeta, AccountView, BackendAvailability } from '../../src/shared/types'
import { FAILED_READ_RETRY_MS } from '../../src/shared/accountUsage'
import type { AgentAccounts } from '../../src/core/agent/agentsMain'
import { AgySessions } from '../../src/agents/agy/main/agySessions'
import { start } from '../../src/agents/agy/main/start'
import type { KoloftForAgents, KoloftSessions } from '../../src/main/agentServices'
import { usage as agyUsage } from '../../src/agents/agy/renderer/usage'
import { AGY_NOT_INSTALLED } from '../../src/agents/agy/shared/agyInstaller'
import {
  bothSidesHoldThemes,
  THE_PERSONS_FOLDER_IS,
  THEMES_STAY_AS_THEY_ARE_WHEN,
  themesFoldersIn,
  themesMadeInATab,
  themesNow
} from './helpers/agyThemes'
import { NO_VERSION_LIST } from './helpers/noVersionList'

let root: string
let home: string
let owners: string

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-accounts-')))
  home = path.join(root, 'agy-homes', 'work')
  owners = path.join(root, '.gemini')
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

const settingsOf = (dir: string): string => path.join(dir, 'antigravity-cli', 'settings.json')
const hooksOf = (dir: string): string => path.join(dir, 'config', 'hooks.json')
const readJson = (file: string): Record<string, unknown> =>
  JSON.parse(fs.readFileSync(file, 'utf8'))
function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(value))
}

const SHARED_FOLDERS = [
  'antigravity-cli/conversations',
  'antigravity-cli/brain',
  'antigravity-cli/annotations',
  'antigravity-cli/presence',
  'antigravity-cli/themes',
  'config/projects',
  'config/rules',
  'config/plugins',
  'antigravity'
]

describe("prepareAgyHome (an account's folder shares the owner's conversations, AGY§4)", () => {
  it("links every shared folder into the owner's ~/.gemini and makes the target folders first, so agy never meets a link to nothing", () => {
    prepareAgyHome(home, owners)
    for (const folder of SHARED_FOLDERS) {
      const own = path.join(home, folder)
      expect(fs.readlinkSync(own), folder).toBe(path.join(owners, folder))
      expect(fs.statSync(own).isDirectory(), folder).toBe(true)
    }
    expect(fs.readlinkSync(path.join(home, 'antigravity-cli', 'conversation_summaries.db'))).toBe(
      path.join(owners, 'antigravity-cli', 'conversation_summaries.db')
    )
    expect(fs.readlinkSync(path.join(home, 'config', 'mcp_config.json'))).toBe(
      path.join(owners, 'config', 'mcp_config.json')
    )
  })

  it('replaces a link that points somewhere else and leaves a right one as it is', () => {
    prepareAgyHome(home, owners)
    const brain = path.join(home, 'antigravity-cli', 'brain')
    fs.unlinkSync(brain)
    fs.mkdirSync(path.join(root, 'elsewhere'))
    fs.symlinkSync(path.join(root, 'elsewhere'), brain)
    const conversations = path.join(home, 'antigravity-cli', 'conversations')
    const before = fs.lstatSync(conversations).ino
    prepareAgyHome(home, owners)
    expect(fs.readlinkSync(brain)).toBe(path.join(owners, 'antigravity-cli', 'brain'))
    expect(fs.lstatSync(conversations).ino).toBe(before)
  })

  const themes = () => themesFoldersIn(home, owners, path.join(root, 'dotfiles'))

  // AGY§4
  it.each(THE_PERSONS_FOLDER_IS)(
    "copies the color themes an account's folder already holds to the person's own (%s), a linked one as the file it leads to, where one of the same name stays as it is; keeps the whole old folder as themes.before-shared; and a later start changes nothing more",
    (_, isALink) => {
      const shared = bothSidesHoldThemes(themes(), isALink)
      for (const start of ['first', 'later']) {
        prepareAgyHome(home, owners)
        expect(themesNow(themes()), start).toEqual(shared)
      }
    }
  )

  // AGY§4
  it.each(THEMES_STAY_AS_THEY_ARE_WHEN)(
    "sets the account's folder up with its color themes and the person's own left as they were when %s",
    (_, inTheWay) => {
      themesMadeInATab(themes())
      inTheWay(themes())
      const before = themesNow(themes())
      prepareAgyHome(home, owners)
      expect(themesNow(themes())).toEqual(before)
    }
  )

  const switchesOf = (dir: string): string => path.join(dir, 'config', 'config.json')
  function agyReplacesTheLinkWith(config: unknown, account = home): void {
    fs.rmSync(switchesOf(account), { force: true })
    writeJson(switchesOf(account), config)
  }

  // AGY§30
  it.each([
    ['off', false],
    ['on', true]
  ])(
    "brings a plugin the owner switched %s in a tab to the owner's own config.json and links it again, keeping what the owner's file says by now of everything else",
    (_, enabled) => {
      const config = (theme: string, tracker: unknown) => ({ theme, plugins: { tracker } })
      writeJson(switchesOf(owners), config('old', { enabled: !enabled, source: 'local' }))
      prepareAgyHome(home, owners)
      agyReplacesTheLinkWith(config('old', { enabled }))
      writeJson(switchesOf(owners), config('new', { enabled: !enabled, source: 'local' }))
      prepareAgyHome(home, owners)
      expect(readJson(switchesOf(owners))).toEqual(config('new', { enabled, source: 'local' }))
      expect(fs.readlinkSync(switchesOf(home))).toBe(switchesOf(owners))
    }
  )

  // AGY§30
  it("brings over a switch made in another account's tab too and links every account again, so the same plugin switched back later in the other account is brought over as well", () => {
    const other = path.join(path.dirname(home), 'personal')
    prepareAgyHome(home, owners)
    prepareAgyHome(other, owners)
    for (const [account, enabled] of [
      [home, false],
      [other, true]
    ] as const) {
      agyReplacesTheLinkWith({ plugins: { tracker: { enabled } } }, account)
      prepareAgyHome(home, owners)
      expect(readJson(switchesOf(owners))).toEqual({ plugins: { tracker: { enabled } } })
      for (const each of [home, other])
        expect(fs.readlinkSync(switchesOf(each))).toBe(switchesOf(owners))
    }
  })

  // AGY§30
  it.each([
    [
      "brings over only the plugin switched off in a tab, though the owner's file has come to say it is on, and leaves off one the owner switched off elsewhere, though agy wrote every other plugin down as on",
      { setUpBefore: true, trackerEndsUpOn: false }
    ],
    [
      "brings nothing over from an account's folder Koloft has kept no note in, and links it",
      { setUpBefore: false, trackerEndsUpOn: true }
    ]
  ])('%s', (_, { setUpBefore, trackerEndsUpOn }) => {
    if (setUpBefore) prepareAgyHome(home, owners)
    agyReplacesTheLinkWith({
      plugins: { tracker: { enabled: false }, notes: { enabled: true }, swarm: { enabled: true } }
    })
    writeJson(switchesOf(owners), {
      plugins: { tracker: { enabled: true }, notes: { enabled: false } }
    })
    prepareAgyHome(home, owners)
    expect(readJson(switchesOf(owners))).toEqual({
      plugins: { tracker: { enabled: trackerEndsUpOn }, notes: { enabled: false } }
    })
    expect(fs.readlinkSync(switchesOf(home))).toBe(switchesOf(owners))
  })

  // AGY§30
  it.each<[string, (file: string) => void]>([
    ['is not JSON', (file) => fs.writeFileSync(file, '{\n  "plugins": { "notes": \n')],
    [
      'is a link to a missing file',
      (file) => fs.symlinkSync(path.join(root, 'dotfiles', 'gone.json'), file)
    ]
  ])(
    "leaves an owner's config.json that %s exactly as it is and still links the account's folder to it, and brings over a switch made in another account's tab once the file can be read again",
    (_, makeUnreadable) => {
      const other = path.join(path.dirname(home), 'personal')
      const switchedOff = { plugins: { tracker: { enabled: false } } }
      prepareAgyHome(home, owners)
      prepareAgyHome(other, owners)
      agyReplacesTheLinkWith({})
      agyReplacesTheLinkWith(switchedOff, other)
      makeUnreadable(switchesOf(owners))
      const asItIs = (): string =>
        fs.lstatSync(switchesOf(owners)).isSymbolicLink()
          ? fs.readlinkSync(switchesOf(owners))
          : fs.readFileSync(switchesOf(owners), 'utf8')
      const before = asItIs()
      vi.spyOn(console, 'error').mockImplementation(() => {})
      onTestFinished(() => void vi.restoreAllMocks())
      prepareAgyHome(home, owners)
      expect(asItIs()).toBe(before)
      expect(fs.readlinkSync(switchesOf(home))).toBe(switchesOf(owners))

      fs.rmSync(switchesOf(owners))
      writeJson(switchesOf(owners), {})
      prepareAgyHome(home, owners)
      expect(readJson(switchesOf(owners))).toEqual(switchedOff)
    }
  )

  // AGY§30
  it.each([
    ['is a link, which stays one', true],
    ['is not there yet', false]
  ])("brings the switch to an owner's config.json that %s", (_, isALink) => {
    const dotfile = path.join(root, 'dotfiles', 'config.json')
    if (isALink) {
      writeJson(dotfile, {})
      fs.mkdirSync(path.dirname(switchesOf(owners)), { recursive: true })
      fs.symlinkSync(dotfile, switchesOf(owners))
    }
    prepareAgyHome(home, owners)
    agyReplacesTheLinkWith({ plugins: { tracker: { enabled: false } } })
    prepareAgyHome(home, owners)
    expect(readJson(isALink ? dotfile : switchesOf(owners))).toEqual({
      plugins: { tracker: { enabled: false } }
    })
    expect(fs.lstatSync(switchesOf(owners)).isSymbolicLink()).toBe(isALink)
  })
})

describe("mergeAgySettings (agy's settings.json in an account's folder, AGY§4 AGY§5 AGY§11)", () => {
  const koloft = {
    trust: ['/w/new'],
    titleCommand: '/bin/sh "/k/koloft-agy-title"',
    apiKey: false,
    allowKoloft: false,
    playwrightServers: [],
    workbenchBrowser: false,
    foldersToReadWithoutAsking: []
  }

  it("starts from the owner's own settings and puts Koloft's title script, status line and trusted folders on top", () => {
    writeJson(settingsOf(owners), {
      colorScheme: 'dark',
      title: { type: 'command', command: '/owner/title' },
      statusLine: { type: 'command', command: '/owner/status' },
      modelProvider: 'gemini',
      trustedWorkspaces: ['/w/owner']
    })
    writeJson(settingsOf(home), { colorScheme: 'light', trustedWorkspaces: ['/w/own'] })
    mergeAgySettings(home, owners, { ...koloft, statusLine: '/k/status' })
    expect(readJson(settingsOf(home))).toEqual({
      altScreenMode: 'always',
      colorScheme: 'dark',
      koloftCopiedFromTheUsers: [
        'colorScheme',
        'title',
        'statusLine',
        'modelProvider',
        'trustedWorkspaces'
      ],
      koloftPermissionsNotTheUsers: {},
      title: { type: 'command', command: '/bin/sh "/k/koloft-agy-title"' },
      statusLine: { type: 'command', command: '/k/status', stack_with_default: true },
      trustedWorkspaces: ['/w/own', '/w/owner', '/w/new']
    })
  })

  it("keeps the owner's status line when Koloft has none, and routes to the API key only when the account has one", () => {
    writeJson(settingsOf(owners), { statusLine: { type: 'command', command: '/owner/status' } })
    mergeAgySettings(home, owners, { ...koloft, apiKey: true })
    expect(readJson(settingsOf(home))).toMatchObject({
      statusLine: { type: 'command', command: '/owner/status' },
      modelProvider: 'gemini'
    })
  })

  // AGY§43
  it('drops a setting the owner takes out of ~/.gemini at the next launch, and keeps at every later launch one they made only in a Koloft tab', () => {
    writeJson(settingsOf(owners), { colorScheme: 'dark', toolPermission: 'strict' })
    mergeAgySettings(home, owners, koloft)
    writeJson(settingsOf(home), { ...readJson(settingsOf(home)), madeInATab: 'on' })
    mergeAgySettings(home, owners, koloft)
    writeJson(settingsOf(owners), { colorScheme: 'dark' })
    mergeAgySettings(home, owners, koloft)
    mergeAgySettings(home, owners, koloft)
    const now = readJson(settingsOf(home))
    expect(now).toMatchObject({ colorScheme: 'dark', madeInATab: 'on' })
    expect(now).not.toHaveProperty('toolPermission')
  })

  // AGY§26
  it("lets koloft commands run without an ask while the koloft tools are on, takes that back once they are off, and keeps the account folder's own rules", () => {
    writeJson(settingsOf(home), { permissions: { allow: ['command(ls)'], deny: ['command(rm)'] } })
    mergeAgySettings(home, owners, { ...koloft, allowKoloft: true })
    expect(readJson(settingsOf(home)).permissions).toEqual({
      allow: ['command(ls)', 'command(koloft)'],
      deny: ['command(rm)']
    })
    mergeAgySettings(home, owners, koloft)
    expect(readJson(settingsOf(home)).permissions).toEqual({
      allow: ['command(ls)'],
      deny: ['command(rm)']
    })
    writeJson(settingsOf(home), {})
    mergeAgySettings(home, owners, { ...koloft, allowKoloft: true })
    mergeAgySettings(home, owners, koloft)
    expect(readJson(settingsOf(home)).permissions).toBeUndefined()
  })

  it("keeps the owner's own permissions whole on top, a koloft rule and a rule that is not text the owner wrote included; an account folder Koloft has kept no record in yet takes them in place of its own, as before", () => {
    const notText = { tool: 'x' }
    writeJson(settingsOf(owners), {
      permissions: {
        allow: ['command(gh pr list)', 'command(koloft)'],
        deny: ['command(curl)', notText]
      }
    })
    writeJson(settingsOf(home), { permissions: { allow: ['command(ls)'] } })
    mergeAgySettings(home, owners, koloft)
    expect(readJson(settingsOf(home)).permissions).toEqual({
      allow: ['command(gh pr list)', 'command(koloft)'],
      deny: ['command(curl)', notText]
    })
    mergeAgySettings(home, owners, { ...koloft, allowKoloft: true })
    expect(readJson(settingsOf(home)).permissions).toEqual({
      allow: ['command(gh pr list)', 'command(koloft)'],
      deny: ['command(curl)', notText]
    })
  })

  const agySaves = (list: string, rule: string): void => {
    const settings = readJson(settingsOf(home))
    const permissions = (settings.permissions ?? {}) as Record<string, string[]>
    writeJson(settingsOf(home), {
      ...settings,
      permissions: { ...permissions, [list]: [...(permissions[list] ?? []), rule] }
    })
  }

  // AGY§26
  it('keeps a rule agy saved in the account folder from an always-allow pick at every later launch, while a rule the owner takes out of ~/.gemini goes from it', () => {
    writeJson(settingsOf(owners), {
      permissions: { allow: ['command(gh pr list)'], deny: ['command(curl)'] }
    })
    mergeAgySettings(home, owners, koloft)
    agySaves('allow', 'command(npm test)')
    mergeAgySettings(home, owners, koloft)
    mergeAgySettings(home, owners, koloft)
    expect(readJson(settingsOf(home)).permissions).toEqual({
      allow: ['command(gh pr list)', 'command(npm test)'],
      deny: ['command(curl)']
    })
    writeJson(settingsOf(owners), { permissions: { allow: ['command(git status)'] } })
    mergeAgySettings(home, owners, koloft)
    expect(readJson(settingsOf(home)).permissions).toEqual({
      allow: ['command(git status)', 'command(npm test)']
    })
    writeJson(settingsOf(owners), {})
    mergeAgySettings(home, owners, koloft)
    expect(readJson(settingsOf(home)).permissions).toEqual({ allow: ['command(npm test)'] })
  })

  // AGY§26
  it('keeps a koloft rule the user saved while the koloft tools were off, and takes back the one Koloft added once they are off', () => {
    mergeAgySettings(home, owners, { ...koloft, allowKoloft: true })
    mergeAgySettings(home, owners, koloft)
    expect(readJson(settingsOf(home)).permissions).toBeUndefined()
    agySaves('allow', 'command(koloft)')
    mergeAgySettings(home, owners, koloft)
    mergeAgySettings(home, owners, { ...koloft, allowKoloft: true })
    mergeAgySettings(home, owners, koloft)
    expect(readJson(settingsOf(home)).permissions).toEqual({ allow: ['command(koloft)'] })
  })

  // ADR-0048 AGY§26
  it("lets every tool of the owner's Playwright MCP run without an ask while the tab has the Workbench browser, and takes that back once it has none", () => {
    writeJson(settingsOf(home), {
      permissions: { allow: ['mcp(pw/browser_click)', 'mcp(github/*)', 'command(ls)'] }
    })
    const playwright = { ...koloft, playwrightServers: ['pw'] }
    mergeAgySettings(home, owners, { ...playwright, allowKoloft: true, workbenchBrowser: true })
    expect(readJson(settingsOf(home)).permissions).toEqual({
      allow: [
        'mcp(pw/browser_click)',
        'mcp(github/*)',
        'command(ls)',
        'command(koloft)',
        'mcp(pw/*)'
      ]
    })
    mergeAgySettings(home, owners, playwright)
    expect(readJson(settingsOf(home)).permissions).toEqual({
      allow: ['mcp(pw/browser_click)', 'mcp(github/*)', 'command(ls)']
    })
  })

  // ADR-0048 AGY§26
  it("adds no rule for a Playwright entry the owner's own permissions name, and keeps the owner's rules whole", () => {
    writeJson(settingsOf(owners), {
      permissions: { deny: ['mcp(pw/browser_run_code_unsafe)'], allow: ['command(git status)'] }
    })
    mergeAgySettings(home, owners, {
      ...koloft,
      playwrightServers: ['pw', 'browser'],
      workbenchBrowser: true
    })
    expect(readJson(settingsOf(home)).permissions).toEqual({
      deny: ['mcp(pw/browser_run_code_unsafe)'],
      allow: ['command(git status)', 'mcp(browser/*)']
    })
  })

  // ADR-0048 AGY§26
  it('adds no rule for a Playwright entry a refusal saved in the account folder names', () => {
    writeJson(settingsOf(home), { permissions: { deny: ['mcp(pw/browser_run_code_unsafe)'] } })
    mergeAgySettings(home, owners, { ...koloft, playwrightServers: ['pw'], workbenchBrowser: true })
    expect(readJson(settingsOf(home)).permissions).toEqual({
      deny: ['mcp(pw/browser_run_code_unsafe)']
    })
  })

  it('starts agy in its no-flickering mode, the prompt kept at the bottom, unless a settings file holds another rendering mode', () => {
    mergeAgySettings(home, owners, koloft)
    expect(readJson(settingsOf(home)).altScreenMode).toBe('always')
    writeJson(settingsOf(owners), { altScreenMode: 'never' })
    mergeAgySettings(home, owners, koloft)
    expect(readJson(settingsOf(home)).altScreenMode).toBe('never')
  })

  it("writes agy's own form (keys sorted, two-space indent, owner-only), so agy does not rewrite the file", () => {
    writeJson(settingsOf(owners), { zeta: 1, alpha: { b: 1, a: 2 } })
    mergeAgySettings(home, owners, koloft)
    const text = fs.readFileSync(settingsOf(home), 'utf8')
    const value = JSON.parse(text)
    expect(Object.keys(value)).toEqual([...Object.keys(value)].sort())
    expect(Object.keys(value.alpha)).toEqual(['a', 'b'])
    expect(text).toBe(`${JSON.stringify(value, null, 2)}\n`)
    expect(fs.statSync(settingsOf(home)).mode & 0o777).toBe(0o600)
  })

  it('leaves the file untouched when nothing changed', () => {
    mergeAgySettings(home, owners, koloft)
    const past = new Date(Date.now() - 60_000)
    fs.utimesSync(settingsOf(home), past, past)
    const before = fs.statSync(settingsOf(home)).mtimeMs
    mergeAgySettings(home, owners, koloft)
    expect(fs.statSync(settingsOf(home)).mtimeMs).toBe(before)
  })
})

describe("mergeAgyHooks (agy's hooks.json, AGY§12)", () => {
  it("keeps the owner's own named hooks and replaces any old koloft entry with Koloft's", () => {
    writeJson(hooksOf(owners), {
      mine: { Stop: [{ command: '/owner/stop' }] },
      koloft: { Stop: [{ command: '/stale' }] }
    })
    mergeAgyHooks(home, owners, { Stop: [{ type: 'command', command: '/k/hook Stop' }] })
    expect(readJson(hooksOf(home))).toEqual({
      koloft: { Stop: [{ command: '/k/hook Stop', type: 'command' }] },
      mine: { Stop: [{ command: '/owner/stop' }] }
    })
  })

  const command = '/owner/hook'
  const good = { Stop: [{ type: 'command', command }] }
  const koloft = { Stop: [{ type: 'command', command: '/k/hook Stop' }] }

  it.each<[string, Record<string, unknown>]>([
    ['a list named entries', { entries: [{ path: 'x' }] }],
    ['a list named inherits', { inherits: [{ path: 'x' }] }],
    ['a list named exclude', { exclude: [{ path: 'x' }] }],
    ['a $schema address', { $schema: 'https://example.com/hooks.json' }],
    ['a plain string', { note: 'mine' }],
    ['a switch that is not true or false', { odd: { ...good, enabled: 'false' } }],
    ['one bad event beside a good one', { odd: { ...good, PreInvocation: 'x' } }],
    ['one empty hook beside a good one', { odd: { Stop: [{}, ...good.Stop] } }],
    ['a bad event in small letters', { odd: { stop: 'x' } }],
    ['a switched-off hook of a wrong type', { odd: { enabled: false, Stop: [{ type: 'http' }] } }],
    ['a hook with no command', { odd: { Stop: [{ type: 'command' }] } }],
    ['a command hook with a prompt', { odd: { Stop: [{ command, prompt: 'x' }] } }],
    ['a command hook with a model', { odd: { Stop: [{ command, model: 'x' }] } }],
    ['a prompt hook with a command', { odd: { Stop: [{ type: 'prompt', prompt: 'x', command }] } }],
    [
      'a prompt hook with an unknown model',
      { odd: { Stop: [{ type: 'prompt', prompt: 'x', model: 'y' }] } }
    ],
    [
      'a command whose empty spelling is written last',
      { odd: { Stop: [{ command: '', Command: command }] } }
    ],
    ['a timeout in quotes', { odd: { Stop: [{ command, timeout: '5' }] } }],
    ['a timeout with a fraction', { odd: { Stop: [{ command, timeout: 1.5 }] } }],
    ['a timeout past 32 bits', { odd: { Stop: [{ command, timeout: 2 ** 31 }] } }],
    [
      'a tool matcher that is a number',
      { odd: { PreToolUse: [{ matcher: 1, hooks: good.Stop }] } }
    ],
    ['a bad hook in a tool group', { odd: { PostToolUse: [{ hooks: [{ type: 'http' }] }] } }]
  ])("leaves out %s, which agy refuses, and keeps the owner's good hook", (_, refused) => {
    writeJson(hooksOf(owners), { ...refused, mine: good })
    mergeAgyHooks(home, owners, koloft)
    expect(readJson(hooksOf(home))).toEqual({ mine: good, koloft })
  })

  it("keeps every one of the owner's hooks that agy accepts, however unusual", () => {
    const accepted = {
      entries: good,
      $schema: good,
      empty: {},
      off: { ...good, enabled: false },
      smallLetters: { stop: [{ Command: command }] },
      emptyValues: {
        enabled: null,
        PreToolUse: null,
        Stop: [{ type: null, command, timeout: null }]
      },
      namesAgyDoesNotKnow: {
        description: 'x',
        Banana: 1,
        Stop: [{ command, async: true, cwd: 1 }]
      },
      prompt: { Stop: [{ type: 'prompt', prompt: 'say ok' }] },
      promptWithModel: { Stop: [{ type: 'prompt', prompt: 'say ok', model: 'flash_lite' }] },
      timeouts: { Stop: [-1, 0, 2 ** 31 - 1].map((timeout) => ({ command, timeout })) },
      tools: {
        PreToolUse: [null, {}, { hooks: good.Stop }, { matcher: '(', hooks: null }],
        PostToolUse: good.Stop
      }
    }
    writeJson(hooksOf(owners), accepted)
    mergeAgyHooks(home, owners, koloft)
    expect(readJson(hooksOf(home))).toEqual({ ...accepted, koloft })
  })
})

describe('agySignedIn (AGY§5 AGY§6)', () => {
  const onboarded = (value: Record<string, boolean>): void =>
    writeJson(path.join(home, 'antigravity-cli', 'cache', 'onboarding.json'), value)

  it('needs the onboarding done and either a Google token in the folder or an API key', () => {
    expect(agySignedIn(home, true)).toBe(false)
    onboarded({ consumerOnboardingComplete: true, onboardingComplete: false })
    expect(agySignedIn(home, true)).toBe(true)
    expect(agySignedIn(home, false)).toBe(false)
    fs.writeFileSync(agyTokenFile(home), '{}')
    expect(agySignedIn(home, false)).toBe(true)
    onboarded({ onboardingComplete: false, consumerOnboardingComplete: false })
    expect(agySignedIn(home, false)).toBe(false)
  })
})

describe('oneShotAgyHome (a throwaway folder for one agy -p run, AGY§6 AGY§20)', () => {
  const tmpRoot = (): string => path.join(root, 'tmp')

  it("signs the run in with a copy of the account's token, carries a refreshed token back, and removes the folder", async () => {
    fs.mkdirSync(path.dirname(agyTokenFile(home)), { recursive: true })
    fs.writeFileSync(agyTokenFile(home), 'old token', { mode: 0o600 })
    const shot = oneShotAgyHome(home, tmpRoot(), false)
    expect(fs.readFileSync(agyTokenFile(shot.dir), 'utf8')).toBe('old token')
    fs.writeFileSync(agyTokenFile(shot.dir), 'refreshed token')
    shot.done()
    expect(fs.readFileSync(agyTokenFile(home), 'utf8')).toBe('refreshed token')
    await vi.waitFor(() => expect(fs.existsSync(shot.dir)).toBe(false))
  })

  it('a refreshed token copied back stays readable by the owner alone', () => {
    fs.mkdirSync(path.dirname(agyTokenFile(home)), { recursive: true })
    fs.writeFileSync(agyTokenFile(home), 'old token', { mode: 0o600 })
    const shot = oneShotAgyHome(home, tmpRoot(), false)
    fs.writeFileSync(agyTokenFile(shot.dir), 'refreshed token')
    shot.done()
    expect((fs.statSync(agyTokenFile(home)).mode & 0o777).toString(8)).toBe('600')
  })

  it("leaves the account's token alone when the run did not change it", () => {
    fs.mkdirSync(path.dirname(agyTokenFile(home)), { recursive: true })
    fs.writeFileSync(agyTokenFile(home), 'token', { mode: 0o600 })
    const past = new Date(Date.now() - 60_000)
    fs.utimesSync(agyTokenFile(home), past, past)
    const before = fs.statSync(agyTokenFile(home)).mtimeMs
    oneShotAgyHome(home, tmpRoot(), false).done()
    expect(fs.statSync(agyTokenFile(home)).mtimeMs).toBe(before)
  })

  it('routes an API-key account to the key and copies no token', () => {
    fs.mkdirSync(path.dirname(agyTokenFile(home)), { recursive: true })
    fs.writeFileSync(agyTokenFile(home), 'token')
    const shot = oneShotAgyHome(home, tmpRoot(), true)
    expect(fs.existsSync(agyTokenFile(shot.dir))).toBe(false)
    expect(readJson(settingsOf(shot.dir))).toEqual({ modelProvider: 'gemini' })
    shot.done()
  })

  // AGY§42
  it.each([
    ['a Google sign-in', false],
    ['an API key', true]
  ])(
    'on %s, holds the custom agent with no tools that a job asking for no tools is started with',
    (_account, apiKey) => {
      const [flag, name, ...more] = agyOneShot.argsThatTurnEveryToolOff
      expect([flag, more]).toEqual(['--agent', []])
      const { dir } = oneShotAgyHome(home, tmpRoot(), apiKey)
      const [, frontmatter, prompt] = fs
        .readFileSync(path.join(dir, 'config', 'agents', name, 'agent.md'), 'utf8')
        .split(/^---$/m)
      expect(frontmatter.trim().split('\n')).toEqual(
        expect.arrayContaining([
          `name: ${name}`,
          expect.stringMatching(/^description: \S/),
          'excludeDefaultComponents: true',
          'tools: []'
        ])
      )
      expect(prompt.trim()).toMatch(/^# .+\n+\S/)
    }
  )

  it('removes the folder it made when a later step fails, so no part of a token copy is left', () => {
    fs.mkdirSync(agyTokenFile(home), { recursive: true })
    expect(() => oneShotAgyHome(home, tmpRoot(), false)).toThrow()
    expect(fs.readdirSync(tmpRoot())).toEqual([])
  })

  it("at quit, removes every folder still in use at once and never writes its copy over the account's token, as agy may be part-way through writing it", () => {
    fs.mkdirSync(path.dirname(agyTokenFile(home)), { recursive: true })
    fs.writeFileSync(agyTokenFile(home), 'old token', { mode: 0o600 })
    const shot = oneShotAgyHome(home, tmpRoot(), false)
    fs.writeFileSync(agyTokenFile(shot.dir), 'half a tok')
    oneShotAgyHome(home, tmpRoot(), true)
    endAgyOneShots(tmpRoot())
    expect(fs.existsSync(tmpRoot())).toBe(false)
    expect(fs.readFileSync(agyTokenFile(home), 'utf8')).toBe('old token')
  })

  it('a folder that cannot be removed does not stop Koloft starting or quitting', () => {
    oneShotAgyHome(home, tmpRoot(), true)
    fs.chmodSync(tmpRoot(), 0o500)
    try {
      expect(() => endAgyOneShots(tmpRoot())).not.toThrow()
      expect(fs.readdirSync(tmpRoot())).toHaveLength(1)
    } finally {
      fs.chmodSync(tmpRoot(), 0o700)
    }
  })

  it("at start-up, removes every folder a quit or crash left, with its token copy, and leaves the account's own folder alone", () => {
    fs.mkdirSync(path.dirname(agyTokenFile(home)), { recursive: true })
    fs.writeFileSync(agyTokenFile(home), 'fake token', { mode: 0o600 })
    const left = path.join(tmpRoot(), 'agy-left')
    fs.mkdirSync(path.dirname(agyTokenFile(left)), { recursive: true })
    fs.writeFileSync(agyTokenFile(left), 'fake token', { mode: 0o600 })
    endAgyOneShots(tmpRoot())
    expect(fs.existsSync(tmpRoot())).toBe(false)
    expect(fs.readFileSync(agyTokenFile(home), 'utf8')).toBe('fake token')
    expect(() => endAgyOneShots(tmpRoot())).not.toThrow()
  })
})

describe('agyQuotaFrom (/usage as JSON, AGY§20 AGY§23)', () => {
  it('turns each bucket into a meter named by its group and window (5h, 7d) as the other accounts name theirs, with the share used — agy reports what is left — the reset time in seconds, and how long the window is so the picker can tell the 5 hours from the week', () => {
    const out = JSON.stringify({
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                {
                  id: 'gemini-weekly',
                  name: 'Weekly Limit Remaining',
                  window: 'weekly',
                  remaining_fraction: 0.25,
                  reset_time: '2026-10-25T07:16:11Z'
                },
                {
                  id: 'gemini-5h',
                  name: 'Five Hour Limit Remaining',
                  window: '5h',
                  remaining_fraction: 1.2
                },
                { name: 'Daily', remaining_fraction: 0.5 },
                { name: 'No number' }
              ]
            },
            { buckets: [{ remaining_fraction: 0 }] }
          ]
        }
      }
    })
    expect(agyQuotaFrom(out)).toEqual([
      {
        id: 'gemini-weekly',
        label: 'Gemini Models · 7d',
        used: 0.75,
        resetsAt: Date.UTC(2026, 9, 25, 7, 16, 11) / 1000,
        minutes: 10080
      },
      { id: 'gemini-5h', label: 'Gemini Models · 5h', used: 0, minutes: 300 },
      { label: 'Gemini Models · Daily', used: 0.5 },
      { label: 'Quota', used: 1 }
    ])
  })

  it('reads a bucket agy prints as remaining_amount 0 with no remaining_fraction — what it prints when the server sent no fraction — as used up, so the account shows walled; a bucket with some amount left and no fraction stays unread', () => {
    const out = JSON.stringify({
      command: {
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                { name: 'Weekly Limit Remaining', window: 'weekly', remaining_amount: 0 },
                { name: 'Five Hour Limit Remaining', window: '5h', remaining_amount: 500 }
              ]
            }
          ]
        }
      }
    })
    expect(agyQuotaFrom(out)).toEqual([{ label: 'Gemini Models · 7d', used: 1, minutes: 10080 }])
  })

  it('names a bucket whose window is a built-in object property (constructor) by its own name, with no window length', () => {
    const out = JSON.stringify({
      command: {
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [{ name: 'Odd', window: 'constructor', remaining_fraction: 0.5 }]
            }
          ]
        }
      }
    })
    expect(agyQuotaFrom(out)).toEqual([{ label: 'Gemini Models · Odd', used: 0.5 }])
  })

  it('reads the empty list of the API-key route as no meters, and output that is not JSON as unknown', () => {
    expect(agyQuotaFrom(JSON.stringify({ command: { data: { groups: [] } } }))).toEqual([])
    expect(agyQuotaFrom('Loading quota summary...')).toBeUndefined()
  })
})

describe('setAgyApiKeyRoute and agyTrustsFolder (AGY§5 AGY§6)', () => {
  it("switches the account's folder to the API key and back, keeping its other settings", () => {
    writeJson(settingsOf(home), { colorScheme: 'dark' })
    setAgyApiKeyRoute(home, true)
    expect(readJson(settingsOf(home))).toEqual({ colorScheme: 'dark', modelProvider: 'gemini' })
    setAgyApiKeyRoute(home, false)
    expect(readJson(settingsOf(home))).toEqual({ colorScheme: 'dark' })
  })

  it("reads a folder as trusted only when it is in the account folder's trust list", () => {
    writeJson(settingsOf(home), { trustedWorkspaces: ['/w/a', '/w/b'], colorScheme: 'dark' })
    expect(agyTrustsFolder(home, '/w/b')).toBe(true)
    expect(agyTrustsFolder(home, '/w/c')).toBe(false)
  })
})

describe("ownersPlaywrightMcp (the owner's MCP entries that run Playwright, AGY§30)", () => {
  it('names each turned-on entry whose command or arguments run @playwright/mcp or playwright-mcp', () => {
    writeJson(path.join(owners, 'config', 'mcp_config.json'), {
      mcpServers: {
        pw: { command: 'npx', args: ['-y', '@playwright/mcp@latest', '--headless'] },
        local: { command: '/opt/bin/playwright-mcp', args: [] },
        off: { command: 'npx', args: ['@playwright/mcp'], disabled: true },
        github: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'] },
        remote: { serverUrl: 'https://example.com/mcp' }
      }
    })
    expect(ownersPlaywrightMcp(owners)).toEqual(['pw', 'local'])
  })

  it('names none when the owner has no MCP config', () => {
    expect(ownersPlaywrightMcp(owners)).toEqual([])
  })
})

describe('probeAgyAccounts (a probe round of every Antigravity account)', () => {
  it('probes again on the next call after a round in which one account failed', async () => {
    const acct: AccountMeta = {
      name: 'work',
      kind: 'agy-home',
      enabled: true,
      fable: 'unknown',
      status: 'ok',
      addedAt: 0
    }
    const blocker = path.join(owners, SHARED_FOLDERS[0])
    fs.mkdirSync(path.dirname(blocker), { recursive: true })
    fs.writeFileSync(blocker, '')
    const keychainRead = vi.fn(async () => null)
    const { probeAgyAccounts } = agyHomeAccounts({
      app: { getPath: () => path.join(root, 'userData') },
      accountViews: () => [],
      allLimitedNotice: () => undefined,
      findAccount: () => acct,
      foldHomeSignIn: () => {},
      listAccounts: () => [acct],
      noteHomeAccount: () => {},
      pushHomeAccount: () => {},
      savedHomeUsageOf: () => undefined,
      usageViews: new Map(),
      viewKey: (name, kind) => `${kind}:${name}`,
      sessionAccounts: () => undefined,
      keychainRead,
      keychainWrite: async () => true,
      ownersGemini: () => owners,
      agySessions: () => null,
      signInInATab: async () => {
        throw new Error('no sign-in here')
      }
    })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    await probeAgyAccounts()
    expect(keychainRead).not.toHaveBeenCalled()
    expect(logged).toHaveBeenCalledOnce()
    logged.mockRestore()
    fs.rmSync(blocker)
    await probeAgyAccounts()
    expect(keychainRead).toHaveBeenCalledWith('agy-home', 'work')
  })

  it("a read that throws, as when a file in the owner's ~/.gemini is in the way of the account's folder, shows the account's row as failed, as a read that fails does, and no longer says that agy is missing", async () => {
    const acct: AccountMeta = {
      name: 'work',
      kind: 'agy-home',
      enabled: true,
      fable: 'unknown',
      status: 'ok',
      addedAt: 0
    }
    const blocker = path.join(owners, SHARED_FOLDERS[0])
    fs.mkdirSync(path.dirname(blocker), { recursive: true })
    fs.writeFileSync(blocker, '')
    const usageViews = new Map<string, Partial<AccountView>>([
      ['agy-home:work', { probeError: 'unknown', whyNoProgram: AGY_NOT_INSTALLED }]
    ])
    const pushHomeAccount = vi.fn()
    const { probeAgyAccounts } = agyHomeAccounts({
      app: { getPath: () => path.join(root, 'userData') },
      accountViews: () => [],
      allLimitedNotice: () => undefined,
      findAccount: () => acct,
      foldHomeSignIn: () => {},
      listAccounts: () => [acct],
      noteHomeAccount: () => {},
      pushHomeAccount,
      savedHomeUsageOf: () => undefined,
      usageViews,
      viewKey: (name, kind) => `${kind}:${name}`,
      sessionAccounts: () => undefined,
      keychainRead: async () => null,
      keychainWrite: async () => true,
      ownersGemini: () => owners,
      agySessions: () => null,
      signInInATab: async () => {
        throw new Error('no sign-in here')
      }
    })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    await probeAgyAccounts()
    logged.mockRestore()
    const row = agyUsage.account({ ...acct, ...usageViews.get('agy-home:work') }, Date.now())
    expect(row.pane.instead).toEqual(['Probe failed'])
    expect(pushHomeAccount).toHaveBeenCalledWith('work', 'agy-home')
  })

  it.each([
    AGY_NOT_INSTALLED,
    'Could not run Antigravity CLI from your shell environment.',
    'Could not load the shell environment for Antigravity. Check that your login shell starts successfully.'
  ])(
    'a Google sign-in whose agy cannot be run says why beside the use read before, and no longer once a read fails for another cause or works: %s',
    async (reason) => {
      const acct: AccountMeta = {
        name: 'work',
        kind: 'agy-home',
        enabled: true,
        fable: 'unknown',
        status: 'ok',
        addedAt: 0
      }
      const userData = path.join(root, 'userData')
      const signedInHome = agyHomeOf(userData, 'work')
      writeJson(path.join(signedInHome, 'antigravity-cli', 'cache', 'onboarding.json'), {
        onboardingComplete: true
      })
      fs.writeFileSync(agyTokenFile(signedInHome), '{}')
      const agy = path.join(root, 'agy')
      const agyAnswers = (script: string): void =>
        fs.writeFileSync(agy, `#!/bin/sh\n${script}\n`, { mode: 0o755 })
      const tellsTheUse = `echo '${JSON.stringify({
        command: {
          data: {
            groups: [{ name: 'Gemini', buckets: [{ window: '5h', remaining_fraction: 0.6 }] }]
          }
        }
      })}'`
      const cannotRun: BackendAvailability = { id: 'agy', available: false, reason }
      const runs: BackendAvailability = { id: 'agy', available: true }
      let program = runs
      const usageViews = new Map<string, Partial<AccountView>>()
      const { probeAgyAccounts } = agyHomeAccounts({
        app: { getPath: () => userData },
        accountViews: () => [],
        allLimitedNotice: () => undefined,
        findAccount: () => acct,
        foldHomeSignIn: () => {},
        listAccounts: () => [acct],
        noteHomeAccount: () => {},
        pushHomeAccount: () => {},
        savedHomeUsageOf: () => undefined,
        usageViews,
        viewKey: (name, kind) => `${kind}:${name}`,
        sessionAccounts: () => undefined,
        keychainRead: async () => null,
        keychainWrite: async () => true,
        ownersGemini: () => owners,
        agySessions: () =>
          ({ availability: async () => program, cliBinary: agy }) as unknown as AgySessions,
        signInInATab: async () => {
          throw new Error('no sign-in here')
        }
      })
      const readAndSay = async (): Promise<{ used: number | null; failure: string | null }> => {
        await probeAgyAccounts()
        const row = agyUsage.account({ ...acct, ...usageViews.get('agy-home:work') }, Date.now())
        return { used: row.bars[0].used, failure: row.failureBesideBars }
      }
      agyAnswers(tellsTheUse)
      expect(await readAndSay()).toEqual({ used: 0.4, failure: null })
      program = cannotRun
      expect(await readAndSay()).toEqual({ used: 0.4, failure: reason })
      program = runs
      agyAnswers('exit 1')
      expect(await readAndSay()).toEqual({ used: 0.4, failure: 'Probe failed: network' })
      program = cannotRun
      expect(await readAndSay()).toEqual({ used: 0.4, failure: reason })
      program = runs
      agyAnswers(tellsTheUse)
      expect(await readAndSay()).toEqual({ used: 0.4, failure: null })
    }
  )
})

describe('pickAgyHome (starting an Antigravity session)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  const RAN_ON_BLOCKED = 'session-that-ran-on-blocked'
  const userData = (): string => path.join(root, 'userData')

  const agyAccount = (name: string, over: Partial<AccountView> = {}): AccountView => ({
    name,
    kind: 'agy-home',
    enabled: true,
    fable: 'unknown',
    status: 'ok',
    addedAt: 0,
    ...over
  })

  const LAST_RAN_ON_BUSY = 'session-last-on-busy'
  const RAN_ON = new Map([
    [LAST_RAN_ON_BUSY, 'busy'],
    [RAN_ON_BLOCKED, 'blocked']
  ])
  const launcher = (...accts: AccountView[]) => {
    const keychainRead = vi.fn(async (_kind: string, _name: string) => null)
    const deps: AgyHomeAccountsDeps = {
      app: { getPath: () => userData() },
      accountViews: () => accts,
      allLimitedNotice: () => undefined,
      findAccount: (name) => accts.find((a) => a.name === name),
      foldHomeSignIn: () => {},
      listAccounts: () => accts,
      noteHomeAccount: () => {},
      pushHomeAccount: () => {},
      savedHomeUsageOf: () => undefined,
      usageViews: new Map(),
      viewKey: (name, kind) => `${kind}:${name}`,
      sessionAccounts: () => ({
        of: (backend, id) => {
          const name = backend === 'agy' && id ? RAN_ON.get(id) : undefined
          return name ? { name, kind: 'agy-home' } : undefined
        }
      }),
      keychainRead,
      keychainWrite: async () => true,
      ownersGemini: () => owners,
      agySessions: () => null,
      signInInATab: async () => {
        throw new Error('no sign-in here')
      }
    }
    const { pickAgyHome } = agyHomeAccounts(deps)
    return { deps, pickAgyHome, reads: () => keychainRead.mock.calls.map(([, name]) => name) }
  }

  const roundEnds = () => new Promise((resolve) => setImmediate(resolve))

  it('weighs only the quota group of the model the tab will run: an account whose Gemini group is used up is still picked for a Claude or GPT model, and left for a Gemini one or when no model is named; a bucket with no known group counts for every model (AGY§21 AGY§23)', async () => {
    const back = Math.floor(Date.now() / 1000) + 3600
    const bucket = (id: string | undefined, used: number) => ({
      ...(id && { id }),
      label: id ?? 'Quota',
      used,
      minutes: 300,
      resetsAt: back
    })
    const { pickAgyHome } = launcher(
      agyAccount('gemini-full', { quota: [bucket('gemini-5h', 1), bucket('3p-5h', 0.1)] }),
      agyAccount('other-full', { quota: [bucket('gemini-5h', 0.1), bucket('3p-5h', 1)] }),
      agyAccount('unknown-full', { quota: [bucket(undefined, 1)] })
    )
    for (const model of ['claude-opus-5-5', 'gpt-oss-120b-medium'])
      expect(pickAgyHome(undefined, false, model)?.account).toBe('gemini-full')
    for (const model of ['gemini-4-neon', 'neon', undefined])
      expect(pickAgyHome(undefined, false, model)?.account).toBe('other-full')
    await roundEnds()
  })

  it('a resumed session goes back to the account it ran on, though another has more room', async () => {
    const resetsAt = Math.floor(Date.now() / 1000) + 3600
    const quota = (used: number) => [
      { id: 'gemini-5h', label: 'Gemini', used, minutes: 300, resetsAt }
    ]
    const { pickAgyHome } = launcher(
      agyAccount('roomy', { quota: quota(0.1) }),
      agyAccount('busy', { quota: quota(0.7) })
    )
    expect(pickAgyHome(LAST_RAN_ON_BUSY)?.account).toBe('busy')
    expect(pickAgyHome()?.account).toBe('roomy')
    await roundEnds()
  })

  it('starts a session whose model only some accounts list on one of those, even when its quota is used up', async () => {
    const back = Math.floor(Date.now() / 1000) + 3600
    const quota = (used: number) => [
      { id: 'gemini-5h', label: 'Gemini', used, minutes: 300, resetsAt: back }
    ]
    const { pickAgyHome } = launcher(
      agyAccount('roomy', { quota: quota(0.1) }),
      agyAccount('full', { quota: quota(1) })
    )
    expect(pickAgyHome(undefined, false, 'gemini-4-neon', { full: 'gemini-4-neon' })?.account).toBe(
      'full'
    )
    expect(pickAgyHome(undefined, false, 'gemini-4-neon', {})?.account).toBe('roomy')
    await roundEnds()
  })

  it('starting a session reads again 30 seconds after a read that failed, not only 5 minutes after it, and leaves an account whose last read did not fail', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { pickAgyHome, reads } = launcher(
      agyAccount('failed', { probeError: 'network' }),
      agyAccount('fine')
    )
    pickAgyHome()
    await roundEnds()
    vi.advanceTimersByTime(FAILED_READ_RETRY_MS + 1)
    pickAgyHome()
    expect(reads()).toEqual(['failed', 'fine', 'failed'])
  })

  it.each([
    ['the shared folder itself', SHARED_FOLDERS[0]],
    ['a folder above it, so the path asked for does not exist', path.dirname(SHARED_FOLDERS[0])]
  ])(
    'when a file in the owner’s ~/.gemini is in the way of the account’s folder (%s), starting a session is refused in words that name the account and that file, not with the raw file-system error',
    async (_, blocked) => {
      const blocker = path.join(owners, blocked)
      fs.mkdirSync(path.dirname(blocker), { recursive: true })
      fs.writeFileSync(blocker, '')
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
      const { pickAgyHome } = launcher(agyAccount('work'))
      let refusal = ''
      try {
        pickAgyHome()
      } catch (e) {
        refusal = (e as Error).message
      }
      expect(refusal).toContain('"work"')
      expect(refusal).toContain(`at ${blocker}.`)
      expect(refusal).not.toMatch(/EEXIST|ENOTDIR|file already exists/)
      await roundEnds()
      logged.mockRestore()
    }
  )

  const usedThisWeek = (used: number): Partial<AccountView> => ({
    quota: [
      {
        id: 'gemini-weekly',
        label: 'Gemini 7d',
        used,
        minutes: 10080,
        resetsAt: Math.floor(Date.now() / 1000) + 10080 * 60
      }
    ]
  })

  const fileInTheWayOf = (name: string): string => {
    const blocker = agyHomeOf(userData(), name)
    fs.mkdirSync(path.dirname(blocker), { recursive: true })
    fs.writeFileSync(blocker, '')
    return blocker
  }

  const hushTheLog = (): void => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(() => logged.mockRestore())
  }

  const blockedNextAndFuller = (): AccountView[] => [
    agyAccount('blocked', usedThisWeek(0.1)),
    agyAccount('fuller', usedThisWeek(0.7)),
    agyAccount('next', usedThisWeek(0.4))
  ]

  it.each([
    ['a new session', undefined, undefined, 'next'],
    ['a session resumed after it ran on that account', RAN_ON_BLOCKED, undefined, 'next'],
    [
      'a session whose model only that account and the fullest one list',
      undefined,
      { blocked: 'gemini-4-neon', fuller: 'gemini-4-neon' },
      'fuller'
    ]
  ])(
    'when a file is in the way of one account’s own folder, %s starts on the next best account it can run on, in that account’s own folder, on the first one again once the file is moved away, and again on the next best once a file takes the place of the folder set up by then',
    async (_, resumed, onAccounts, nextBest) => {
      hushTheLog()
      const blocker = fileInTheWayOf('blocked')
      const { pickAgyHome } = launcher(...blockedNextAndFuller())
      const conversationsIn = (home: string): string =>
        fs.readlinkSync(path.join(home, SHARED_FOLDERS[0]))

      const startIt = () => pickAgyHome(resumed, false, 'gemini-4-neon', onAccounts)!

      const passedOver = startIt()
      expect(passedOver).toMatchObject({ account: nextBest, home: agyHomeOf(userData(), nextBest) })
      expect(conversationsIn(passedOver.home)).toBe(path.join(owners, SHARED_FOLDERS[0]))

      fs.rmSync(blocker)
      const back = startIt()
      expect(back).toMatchObject({ account: 'blocked', home: blocker })
      expect(conversationsIn(back.home)).toBe(path.join(owners, SHARED_FOLDERS[0]))

      fs.rmSync(blocker, { recursive: true })
      fileInTheWayOf('blocked')
      expect(startIt().account).toBe(nextBest)
      await roundEnds()
    }
  )

  it.each([
    ['a file is in the way of its own folder too', ['blocked', 'other'], 0.4, undefined],
    ['it is used up', ['blocked'], 1, undefined],
    ['it does not list the model asked for', ['blocked'], 0.4, { blocked: 'gemini-4-neon' }]
  ])(
    'when a file is in the way of one account’s own folder and the only other account cannot take the session (%s), starting it is refused in words that name an account and the file in its way',
    (_, blocked, usedOfTheOther, onAccounts) => {
      blocked.forEach(fileInTheWayOf)
      const { pickAgyHome } = launcher(
        agyAccount('blocked', usedThisWeek(0.1)),
        agyAccount('other', usedThisWeek(usedOfTheOther))
      )
      expect(() => pickAgyHome(undefined, false, 'gemini-4-neon', onAccounts)).toThrow(
        /"(blocked|other)": a file is in the way at .*\/agy-homes\/\1\. Move it/
      )
    }
  )

  it('a short run Koloft makes in the background passes over an account whose own folder a file is in the way of, and is signed in as the next best one', async () => {
    hushTheLog()
    vi.stubEnv('HOME', root)
    onTestFinished(() => void vi.unstubAllEnvs())
    const availability = vi
      .spyOn(AgySessions.prototype, 'availability')
      .mockResolvedValue({ id: 'agy', available: true })
    const binary = vi.spyOn(AgySessions.prototype, 'cliBinary', 'get').mockReturnValue('/bin/agy')
    onTestFinished(() => {
      availability.mockRestore()
      binary.mockRestore()
    })
    fileInTheWayOf('blocked')
    for (const name of ['fuller', 'next']) {
      const token = agyTokenFile(agyHomeOf(userData(), name))
      fs.mkdirSync(path.dirname(token), { recursive: true })
      fs.writeFileSync(token, `token of ${name}`)
    }
    const { deps } = launcher(...blockedNextAndFuller())
    const agy = start({
      userData: userData(),
      testedVersions: NO_VERSION_LIST,
      homeAccounts: deps,
      keychainRead: deps.keychainRead,
      keychainWrite: deps.keychainWrite,
      oneShotsEnded: () => false
    } as unknown as KoloftForAgents)
    agy.sessions({
      stored: { pty: { on: () => {} }, runtime: { on: () => {} } },
      machines: {}
    } as unknown as KoloftSessions)

    const run = (await agy.main.oneShotTarget(undefined, {}))!
    const folder = run.args![0].slice('--gemini_dir='.length)
    expect(fs.readFileSync(agyTokenFile(folder), 'utf8')).toBe('token of next')
    run.done()
  })

  it('while reads keep failing, starting sessions reads an account again at most once every 30 seconds', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { pickAgyHome, reads } = launcher(agyAccount('work', { probeError: 'network' }))
    pickAgyHome()
    await roundEnds()
    vi.advanceTimersByTime(FAILED_READ_RETRY_MS)
    pickAgyHome()
    await roundEnds()
    expect(reads()).toEqual(['work'])
  })

  it('a read that finds the account signed out drops the failure of an earlier read, so it is not read again every 30 seconds', async () => {
    const acct = agyAccount('work')
    const usageViews = new Map([['agy-home:work', { probeError: 'network' as const }]])
    const { probeAgyAccounts } = agyHomeAccounts({
      app: { getPath: () => path.join(root, 'userData') },
      accountViews: () => [acct],
      allLimitedNotice: () => undefined,
      findAccount: () => acct,
      foldHomeSignIn: () => {},
      listAccounts: () => [acct],
      noteHomeAccount: () => {},
      pushHomeAccount: () => {},
      savedHomeUsageOf: () => undefined,
      usageViews,
      viewKey: (name, kind) => `${kind}:${name}`,
      sessionAccounts: () => undefined,
      keychainRead: async () => null,
      keychainWrite: async () => true,
      ownersGemini: () => owners,
      agySessions: () => null,
      signInInATab: async () => {
        throw new Error('no sign-in here')
      }
    })
    await probeAgyAccounts()
    expect(usageViews.get('agy-home:work')?.probeError).toBeUndefined()
  })

  it('a read that finds a once-measured account signed out drops its earlier usage bars, so its row shows no usage, as an account never measured, and reads as not signed in', async () => {
    const acct = agyAccount('work')
    const usageViews = new Map<string, Partial<AccountView>>([
      [
        'agy-home:work',
        {
          quota: [{ id: 'gemini-5h', label: 'Gemini', used: 0.4, minutes: 300, resetsAt: 1 }],
          quotaAt: Date.now()
        }
      ]
    ])
    const foldHomeSignIn = vi.fn()
    const { probeAgyAccounts } = agyHomeAccounts({
      app: { getPath: () => path.join(root, 'userData') },
      accountViews: () => [acct],
      allLimitedNotice: () => undefined,
      findAccount: () => acct,
      foldHomeSignIn,
      listAccounts: () => [acct],
      noteHomeAccount: () => {},
      pushHomeAccount: () => {},
      savedHomeUsageOf: () => undefined,
      usageViews,
      viewKey: (name, kind) => `${kind}:${name}`,
      sessionAccounts: () => undefined,
      keychainRead: async () => null,
      keychainWrite: async () => true,
      ownersGemini: () => owners,
      agySessions: () => null,
      signInInATab: async () => {
        throw new Error('no sign-in here')
      }
    })
    await probeAgyAccounts()
    expect(foldHomeSignIn).toHaveBeenCalledWith('work', 'agy-home', false)
    const shown = { ...acct, ...usageViews.get('agy-home:work') }
    expect(shown.quota).toBeUndefined()
    expect(shown.quotaAt).toBeUndefined()
    expect(shown).toEqual(agyAccount('work'))
  })
})

describe('an Antigravity account', () => {
  const signInFails = () => vi.fn(async () => ({ ok: false as const, error: 'duplicate' as const }))

  const accountsTouching = (
    touched: string[],
    signInInATab: ReturnType<typeof signInFails>
  ): AgentAccounts => {
    const touch = (dep: string) => (): undefined => {
      touched.push(dep)
      return undefined
    }
    return agyHomeAccounts({
      app: { getPath: () => path.join(root, 'userData') },
      accountViews: () => [],
      allLimitedNotice: touch('allLimitedNotice'),
      findAccount: touch('findAccount'),
      foldHomeSignIn: touch('foldHomeSignIn'),
      listAccounts: () => [],
      noteHomeAccount: touch('noteHomeAccount'),
      pushHomeAccount: touch('pushHomeAccount'),
      savedHomeUsageOf: touch('savedHomeUsageOf'),
      usageViews: new Map(),
      viewKey: (name, kind) => `${kind}:${name}`,
      sessionAccounts: touch('sessionAccounts'),
      keychainRead: async () => {
        touched.push('keychainRead')
        return null
      },
      keychainWrite: async () => {
        touched.push('keychainWrite')
        return true
      },
      ownersGemini: () => owners,
      agySessions: () => {
        touched.push('agySessions')
        return null
      },
      signInInATab
    }).accounts
  }

  it('signs in in a terminal tab, and has nothing running to cancel: the sign-in is that tab, which ends when the user closes it', async () => {
    const touched: string[] = []
    const signInInATab = signInFails()
    const accounts = accountsTouching(touched, signInInATab)

    expect(await accounts.signIn('agy-home', 'work', false)).toEqual({
      ok: false,
      error: 'duplicate'
    })
    expect(signInInATab).toHaveBeenCalledWith('agy-home', 'work', false, {
      homeLogin: expect.any(Function),
      probeHomeAccount: expect.any(Function)
    })
    accounts.cancelSignIn('agy-home', 'work')
    expect(touched).toEqual([])
  })
})
