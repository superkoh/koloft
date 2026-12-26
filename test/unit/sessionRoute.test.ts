import { afterEach, describe, expect, it } from 'vitest'
import { knowPluginStates, pluginStates } from '../../src/core/switches'
import type { SavedSettings } from '../../src/core/settings'
import { PLUGINS } from '../../src/plugins/list'
import { DEFAULT_SETTINGS } from '../../src/shared/settingsOps'
import {
  distinctName,
  parseRoute,
  routeJob,
  type RouteWorkspace
} from '../../src/shared/sessionRoute'

const LIST: RouteWorkspace[] = [
  {
    path: '/Users/me/code/app',
    machine: 'local',
    name: 'app',
    git: true,
    worktrees: ['fix-login', 'redis-cache'],
    sessions: [{ id: 'sess-safari', title: 'Login fails on Safari' }]
  },
  {
    path: 'devbox:/srv/api',
    machine: 'devbox',
    name: 'api',
    git: true,
    worktrees: [],
    sessions: []
  },
  {
    path: '/Users/me/notes',
    machine: 'local',
    name: 'notes',
    git: false,
    worktrees: [],
    sessions: [
      { id: 'sess-report', title: 'Weekly report' },
      { id: 'sess-plan', title: 'Plan the quarter' }
    ]
  }
]

const reply = (o: object): string => `Sure:\n${JSON.stringify(o)}\n`

describe('routeJob: what Koloft Assist is told', () => {
  it('the full text Assist is given, pinned so that moving a part of it changes no character', async () => {
    const { system, prompt } = routeJob(LIST, 'fix the login bug')
    await expect(`${system}\n---\n${prompt}\n`).toMatchFileSnapshot('./sessionRoute-text/route.txt')
  })

  it('names each workspace by its folder alone, never its full path, and names the machines', () => {
    const { prompt } = routeJob(LIST, 'fix the login bug')
    expect(prompt).not.toContain('/Users/me')
    expect(prompt).not.toContain('/srv/api')
    expect(prompt).toContain('1 | local | app | git | [1.1] Login fails on Safari')
    expect(prompt).toContain(
      '3 | local | notes | not git | [3.1] Weekly report; [3.2] Plan the quarter'
    )
    expect(prompt).toContain('existing worktrees: fix-login, redis-cache')
    expect(prompt).toContain('"local", "devbox"')
    expect(prompt).toContain('fix the login bug')
  })

  it('lists the Koloft features it may pick by key with the words people use for each, leaving out those that act on whichever session or workspace is current', () => {
    const { prompt } = routeJob(LIST, 'open settings')
    expect(prompt).toContain('open-settings | Settings… | 设置, 偏好, preferences')
    expect(prompt).toContain('settings-accounts | Settings ▸ Accounts | 账号, 账户, token')
    expect(prompt).not.toContain('restart-session')
    expect(prompt).not.toContain('scheduled-jobs')
  })

  it('lists every routable feature in one fixed order, each settings page in the order of the Settings window', () => {
    const lines = routeJob(LIST, 'x')
      .prompt.split('\n')
      .filter((l) => /^[a-z-]+ \| /.test(l))
    expect(lines).toMatchInlineSnapshot(`
      [
        "new-session | New session… | 新会话, 新建会话",
        "new-worktree-session | New worktree session… | 新 worktree",
        "add-workspace | Add workspace… | 添加工作区, 加工作区, 打开文件夹, open folder",
        "add-remote | Add remote workspace… | 远程工作区, ssh",
        "toggle-workbench | Toggle Workbench | 工作台, 右侧面板",
        "toggle-sidebar | Toggle sidebar | 侧栏, 侧边栏",
        "open-settings | Settings… | 设置, 偏好, preferences",
        "check-update | Check for updates… | 检查更新, 更新, 升级, 新版本, upgrade",
        "settings-welcome | Settings ▸ Welcome | 欢迎, 入门, getting started",
        "settings-sessions | Settings ▸ Sessions | 会话设置",
        "settings-accounts | Settings ▸ Accounts | 账号, 账户, token",
        "settings-connectors | Settings ▸ Connectors | 连接器, connector, git, github, gmail, slack",
        "settings-inbox | Settings ▸ Inbox | 收件箱, priority, what matters",
        "settings-usage | Settings ▸ Usage | 用量, 花费, 费用, cost, spend",
        "settings-appearance | Settings ▸ Appearance | 外观, 字号, 字体, 主题, 深色, font",
        "settings-shortcuts | Settings ▸ Shortcuts | 快捷键, keyboard, hotkey",
        "settings-assist | Settings ▸ Assist | 助手",
        "settings-plugins | Settings ▸ Plugins | 插件, plugin, 功能开关",
        "settings-browser-control | Settings ▸ Plugins ▸ Browser control | 网页控制, 浏览器控制",
        "settings-butler | Settings ▸ Plugins ▸ Butler | 管家",
        "settings-discord | Settings ▸ Plugins ▸ Discord | 机器人",
        "settings-notifications | Settings ▸ Notifications | 通知, 提醒",
        "settings-extensions | Settings ▸ Extensions | 扩展",
        "settings-about | Settings ▸ About | 关于, 版本号, version",
      ]
    `)
  })
})

describe('parseRoute: an answer is checked before anything uses it', () => {
  it('reads a workspace by its number, with its title and no reason even when one is sent', () => {
    expect(
      parseRoute(
        reply({
          workspace: 1,
          worktree: { new: 'safari-login' },
          title: 'Safari 登录',
          why: 'The login bug lives in app.'
        }),
        LIST
      )
    ).toEqual({
      kind: 'workspace',
      path: '/Users/me/code/app',
      worktree: { kind: 'new', name: 'safari-login' },
      title: 'Safari 登录'
    })
  })

  it('reads a feature only by a key it was offered, also when the answer leaves out its hand, and a session only by a ref it was shown', () => {
    expect(parseRoute(reply({ hand: 'feature', feature: 'check-update' }), LIST)).toEqual({
      kind: 'feature',
      key: 'check-update',
      title: ''
    })
    expect(parseRoute(reply({ feature: 'check-update' }), LIST)).toMatchObject({
      kind: 'feature',
      key: 'check-update'
    })
    expect(parseRoute(reply({ hand: 'feature', feature: 'restart-session' }), LIST)).toBeNull()
    expect(parseRoute(reply({ hand: 'feature', feature: 'nope' }), LIST)).toBeNull()
    expect(parseRoute(reply({ hand: 'session', session: '3.2' }), LIST)).toMatchObject({
      kind: 'session',
      path: '/Users/me/notes',
      id: 'sess-plan'
    })
    expect(parseRoute(reply({ hand: 'session', session: 1.1 }), LIST)).toMatchObject({
      id: 'sess-safari'
    })
    expect(parseRoute(reply({ hand: 'session', session: '2.1' }), LIST)).toBeNull()
  })

  it('gives a new worktree that clashes with a listed one the next free -N, and drops a bad or reserved name and the main checkout of a git folder', () => {
    const tree = (worktree: unknown): unknown => {
      const r = parseRoute(reply({ workspace: 1, worktree }), LIST)
      return r?.kind === 'workspace' ? r.worktree : undefined
    }
    expect(tree({ new: 'Fix-Login' })).toEqual({ kind: 'new', name: 'fix-login-2' })
    expect(tree({ new: 'Fix_The_Very_Long_Sidebar_Title_Bug_Now' })).toEqual({
      kind: 'new',
      name: 'fix-the-very-long-sidebar-titl'
    })
    expect(tree({ new: '_scratch-notes' })).toEqual({ kind: 'new', name: 'scratch-notes' })
    expect(tree({ new: 'bump-electron-to-version-35.0.1-now' })).toEqual({
      kind: 'new',
      name: 'bump-electron-to-version-35.0'
    })
    expect(tree({ new: '../x' })).toBeNull()
    expect(tree({ new: 'main' })).toBeNull()
    expect(tree({ existing: 'redis-cache' })).toBeNull()
    expect(tree({ issue: 433 })).toEqual({ kind: 'issue', number: 433 })
    expect(tree({ issue: -1 })).toBeNull()
    expect(tree('main')).toBeNull()
  })

  it('always starts a folder that is not git in the folder itself', () => {
    const r = parseRoute(reply({ workspace: 3, worktree: { new: 'report' } }), LIST)
    expect(r).toMatchObject({ kind: 'workspace', worktree: { kind: 'main' } })
  })

  it('reads a brand-new project as a machine Koloft knows and a folder name, never a path, with the reason the New Project dialog shows', () => {
    expect(
      parseRoute(
        reply({
          workspace: null,
          machine: 'devbox',
          newFolder: 'price-crawler',
          why: 'No workspace is a crawler.'
        }),
        LIST
      )
    ).toMatchObject({
      kind: 'project',
      machine: 'devbox',
      folder: 'price-crawler',
      why: 'No workspace is a crawler.'
    })
    expect(
      parseRoute(reply({ workspace: null, machine: 'elsewhere', newFolder: '/tmp/x' }), LIST)
    ).toMatchObject({ kind: 'project', machine: 'local', folder: null })
  })

  it('hands a message about Koloft itself to the global Assist, and "ask <workspace> …" to that workspace’s Assist; an unknown hand is ordinary work', () => {
    expect(
      parseRoute(reply({ hand: 'koloft', title: 'Dark mode', why: 'A setting.' }), LIST)
    ).toEqual({ kind: 'koloft', title: 'Dark mode' })
    expect(parseRoute(reply({ hand: 'discord', title: 'Discord' }), LIST)).toEqual({
      kind: 'discord',
      title: 'Discord'
    })
    expect(parseRoute(reply({ hand: 'assist', workspace: 2, title: 'Ask api' }), LIST)).toEqual({
      kind: 'assist',
      path: 'devbox:/srv/api',
      title: 'Ask api'
    })
    expect(parseRoute(reply({ hand: 'assist', workspace: 9 }), LIST)).toBeNull()
    expect(
      parseRoute(reply({ hand: 'other', workspace: 1, worktree: 'main' }), LIST)
    ).toMatchObject({ kind: 'workspace', path: '/Users/me/code/app' })
  })

  it('a reply that names rule 1, the check-in rule, goes to the butler for that workspace even when written in the new-session shape', () => {
    expect(
      parseRoute(reply({ rule: 1, workspace: 1, worktree: 'main', title: 'Progress' }), LIST)
    ).toEqual({ kind: 'assist', path: '/Users/me/code/app', title: 'Progress' })
    expect(parseRoute(reply({ rule: 6, workspace: 1, worktree: 'main' }), LIST)).toMatchObject({
      kind: 'workspace',
      path: '/Users/me/code/app'
    })
  })

  it('reads a reply that corrects itself by its last whole object, past a stray brace, and never falls back to an answer it took back', () => {
    const answer = reply({ hand: 'koloft', title: 'Resume', rule: 5 })
    expect(parseRoute(`${answer}(not rule 6})`, LIST)).toEqual({ kind: 'koloft', title: 'Resume' })
    expect(
      parseRoute(`${answer}Actually: ${reply({ hand: 'session', session: '9.9', rule: 4 })}`, LIST)
    ).toBeNull()
    expect(
      parseRoute(
        '{"hand": "koloft", "title": "恢复修复登录的会话", "rule": 5}\n\nWait, the title should be in the language of the message (English):\n\n{"hand": "koloft", "title": "Resume login fix session", "rule": 5}\n',
        LIST
      )
    ).toEqual({ kind: 'koloft', title: 'Resume login fix session' })
    expect(
      parseRoute(
        `${reply({ workspace: 1, worktree: { new: 'deng-lu' }, title: '修登录' })}Actually:\n${reply({ workspace: 1, worktree: { new: 'safari-login' }, title: 'Fix login' })}`,
        LIST
      )
    ).toEqual({
      kind: 'workspace',
      path: '/Users/me/code/app',
      title: 'Fix login',
      worktree: { kind: 'new', name: 'safari-login' }
    })
  })

  it('takes the last object that names its rule as the answer, passing over an example object written after it; a reply that names no rule anywhere is read by its last object', () => {
    const answer = '{"hand": "koloft", "title": "Resume", "rule": 5}'
    expect(
      parseRoute(`${answer}\n\nFor a new session it would have been {"workspace": 1}.`, LIST)
    ).toEqual({ kind: 'koloft', title: 'Resume' })
    expect(parseRoute('{"workspace": 3} or {"hand": "koloft", "title": "Resume"}', LIST)).toEqual({
      kind: 'koloft',
      title: 'Resume'
    })
  })

  it('gives up on no answer, no JSON, or a workspace number that is not listed', () => {
    expect(parseRoute(null, LIST)).toBeNull()
    expect(parseRoute('I think app.', LIST)).toBeNull()
    expect(parseRoute(reply({ workspace: 9 }), LIST)).toBeNull()
    expect(parseRoute(reply({ workspace: '1' }), LIST)).toBeNull()
  })
})

describe('with GitHub turned off', () => {
  afterEach(() => knowPluginStates({}))

  const githubOff = (): void =>
    knowPluginStates(
      pluginStates(
        PLUGINS,
        { ...DEFAULT_SETTINGS, pluginsOn: { github: false } } as unknown as SavedSettings,
        DEFAULT_SETTINGS as unknown as SavedSettings
      )
    )

  it('Assist is not offered an issue to start from, pinned', async () => {
    githubOff()
    const { system, prompt } = routeJob(LIST, 'fix the login bug')
    expect(prompt).not.toContain('"issue"')
    await expect(`${system}\n---\n${prompt}\n`).toMatchFileSnapshot(
      './prompt-text/github-off/route.txt'
    )
  })

  it('an issue answered anyway starts no issue worktree, and a new name given beside it still counts', () => {
    githubOff()
    const tree = (worktree: unknown): unknown => {
      const r = parseRoute(reply({ workspace: 1, worktree }), LIST)
      return r?.kind === 'workspace' ? r.worktree : undefined
    }
    expect(tree({ issue: 433 })).toBeNull()
    expect(tree({ issue: 433, new: 'fix-login-again' })).toEqual({
      kind: 'new',
      name: 'fix-login-again'
    })
  })
})

describe('distinctName', () => {
  it('keeps a free name and counts up past taken ones, ignoring letter case', () => {
    expect(distinctName('a', [])).toBe('a')
    expect(distinctName('a', ['A', 'a-2'])).toBe('a-3')
  })
})
