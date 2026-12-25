import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { foldersUpToRoot, jsonServers } from '../../src/main/mcpServers'
import { agentsWithTheirCatalogs } from './helpers/agentCatalogs'
import { claudePlaywrightServers, claudeServers } from '../../src/agents/claude/main/claudeCatalog'
import { codexServers } from '../../src/agents/codex/main/codexCatalog'
import {
  agyPluginServers,
  foldersUpToRepoTop,
  workspacePluginsNotShadowed,
  type AgyPlugin
} from '../../src/agents/agy/main/agyCatalog'

describe('the MCP servers koloft todo lists for the workspaces on this Mac', () => {
  // CC§22 AGY§30 CODEX§15
  it('reads each agent’s own files for each workspace: Claude Code’s ~/.claude.json and every .mcp.json up to /, Codex’s config.toml, Antigravity’s own settings, every .agents/mcp_config.json up to the repository’s top, its own turned-on plugins, linked or not, and the workspace’s own plugins whose folder is inside it, in that order; a folder without plugin.json is no plugin and hides none', async () => {
    const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-mcp-')))
    const json = (file: string, value: unknown): void => {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, JSON.stringify(value))
    }
    const servers = (...names: string[]): unknown => ({
      mcpServers: Object.fromEntries(names.map((n) => [n, { command: n }]))
    })
    const repo = path.join(top, 'mono')
    const inRepo = path.join(repo, 'app')
    const lone = path.join(top, 'lone')
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true })
    fs.mkdirSync(inRepo, { recursive: true })
    fs.mkdirSync(lone, { recursive: true })
    json(path.join(top, 'home', '.claude.json'), {
      mcpServers: { everywhere: {}, off: { disabled: true } },
      projects: {
        [repo]: servers('underTheRepoKey'),
        [inRepo]: servers('underItsOwnPath'),
        [lone]: servers('underLone')
      }
    })
    json(path.join(inRepo, '.mcp.json'), servers('appFile'))
    json(path.join(repo, '.mcp.json'), servers('repoFile'))
    json(path.join(top, '.mcp.json'), servers('aboveFile'))
    fs.writeFileSync(path.join(top, 'config.toml'), '[mcp_servers.cx]\ncommand = "cx"\n')
    json(path.join(top, 'gemini', 'config', 'mcp_config.json'), servers('agyEverywhere'))
    json(path.join(inRepo, '.agents', 'mcp_config.json'), servers('agyApp'))
    json(path.join(repo, '.agents', 'mcp_config.json'), servers('agyRepo'))
    json(path.join(top, '.agents', 'mcp_config.json'), servers('agyAbove'))
    json(path.join(lone, '.agents', 'mcp_config.json'), servers('agyLone'))
    const plugin = (folder: string, ...names: string[]): void => {
      json(path.join(folder, 'plugin.json'), { name: path.basename(folder) })
      json(path.join(folder, 'mcp_config.json'), servers(...names))
    }
    plugin(path.join(top, 'gemini', 'config', 'plugins', 'tracker'), 'srv')
    plugin(path.join(top, 'gemini', 'config', 'plugins', 'old'), 'srv')
    json(path.join(top, 'gemini', 'config', 'config.json'), {
      plugins: { old: { enabled: false } }
    })
    json(path.join(top, 'gemini', 'config', 'plugins', 'bare', 'mcp_config.json'), servers('srv'))
    plugin(path.join(inRepo, '.agent', 'plugins', 'my.tasks'), 'jira')
    plugin(path.join(inRepo, '.agents', 'plugins', 'my.tasks'), 'jira', 'linear')
    plugin(path.join(inRepo, '.agents', 'plugins', 'old'), 'srv')
    plugin(path.join(top, 'elsewhere', 'linked'), 'srv')
    fs.symlinkSync(
      path.join(top, 'elsewhere', 'linked'),
      path.join(inRepo, '.agents', 'plugins', 'linked')
    )
    plugin(path.join(inRepo, 'vendor', 'kept'), 'srv')
    fs.symlinkSync(
      path.join(inRepo, 'vendor', 'kept'),
      path.join(inRepo, '.agents', 'plugins', 'kept')
    )
    plugin(path.join(top, 'elsewhere', 'mine'), 'srv')
    fs.symlinkSync(
      path.join(top, 'elsewhere', 'mine'),
      path.join(top, 'gemini', 'config', 'plugins', 'mine')
    )
    plugin(path.join(repo, '.agents', 'plugins', 'up'), 'srv')
    plugin(path.join(lone, '_agents', 'plugins', 'notes'), 'srv')
    plugin(path.join(lone, '.agents', 'plugins', 'bare'), 'srv')
    const homeBefore = process.env.HOME
    process.env.HOME = path.join(top, 'home')
    try {
      const agents = agentsWithTheirCatalogs({
        codexConfig: path.join(top, 'config.toml'),
        ownersGemini: path.join(top, 'gemini')
      })
      expect(await agents.mcpServersOn([inRepo, lone])).toEqual([
        { name: 'everywhere', backend: 'claude' },
        { name: 'underTheRepoKey', backend: 'claude', onlyIn: inRepo },
        { name: 'underLone', backend: 'claude', onlyIn: lone },
        { name: 'appFile', backend: 'claude', onlyIn: inRepo },
        { name: 'repoFile', backend: 'claude', onlyIn: inRepo },
        { name: 'aboveFile', backend: 'claude', onlyIn: inRepo },
        { name: 'aboveFile', backend: 'claude', onlyIn: lone },
        { name: 'cx', backend: 'codex' },
        { name: 'agyEverywhere', backend: 'agy' },
        { name: 'agyApp', backend: 'agy', onlyIn: inRepo },
        { name: 'agyRepo', backend: 'agy', onlyIn: inRepo },
        { name: 'agyLone', backend: 'agy', onlyIn: lone },
        { name: 'mine_srv', backend: 'agy' },
        { name: 'tracker_srv', backend: 'agy' },
        { name: 'my_tasks_jira', backend: 'agy', onlyIn: inRepo },
        { name: 'kept_srv', backend: 'agy', onlyIn: inRepo },
        { name: 'bare_srv', backend: 'agy', onlyIn: lone },
        { name: 'notes_srv', backend: 'agy', onlyIn: lone }
      ])
    } finally {
      process.env.HOME = homeBefore
      fs.rmSync(top, { recursive: true, force: true })
    }
  })
})

describe('the MCP servers koloft todo reads from each agent’s own config', () => {
  // CC§22
  it('Claude: a server in ~/.claude.json’s own list reaches every folder; one under a project there, or in a project’s .mcp.json, only that project, and only a folder Koloft asks about counts', () => {
    const claudeJson = JSON.stringify({
      mcpServers: { linear: { command: 'linear-mcp' } },
      projects: {
        '/work/shop': { mcpServers: { jira: { type: 'http' } } },
        '/tmp/old-worktree': { mcpServers: { stale: {} } },
        '/work/blog': {}
      }
    })
    expect(
      claudeServers(
        claudeJson,
        [
          { onlyIn: '/work/shop', text: JSON.stringify({ mcpServers: { notion: {} } }) },
          { onlyIn: '/work/blog', text: null }
        ],
        [
          { folder: '/work/shop', projectKey: '/work/shop' },
          { folder: '/work/blog', projectKey: '/work/blog' }
        ]
      )
    ).toEqual([
      { name: 'linear', backend: 'claude' },
      { name: 'jira', backend: 'claude', onlyIn: '/work/shop' },
      { name: 'notion', backend: 'claude', onlyIn: '/work/shop' }
    ])
    expect(claudeServers(null, [], [])).toEqual([])
    expect(claudeServers('not json', [], [])).toEqual([])
  })

  // CC§22
  it('Claude: a folder whose projects key is another folder (inside a repository) gets the servers kept under that key, not those left under its own path, which Claude Code does not load there', () => {
    const claudeJson = JSON.stringify({
      projects: {
        '/work/mono': { mcpServers: { jira: {} } },
        '/work/mono/app': { mcpServers: { notion: {} } }
      }
    })
    expect(
      claudeServers(claudeJson, [], [{ folder: '/work/mono/app', projectKey: '/work/mono' }])
    ).toEqual([{ name: 'jira', backend: 'claude', onlyIn: '/work/mono/app' }])
  })

  // ADR-0048 CC§22 CC§24
  it('Claude: the Playwright MCP servers a folder reaches are those in ~/.claude.json’s own list, under its project key there and in the .mcp.json files given, each once, never one turned off, one that runs something else, or one under another project', () => {
    const playwright = { command: 'npx', args: ['@playwright/mcp@latest'] }
    const claudeJson = JSON.stringify({
      mcpServers: { playwright, linear: { command: 'linear-mcp' } },
      projects: {
        '/work/shop': {
          mcpServers: {
            browser: { command: '/opt/bin/playwright-mcp' },
            off: { ...playwright, disabled: true }
          }
        },
        '/work/blog': { mcpServers: { elsewhere: playwright } }
      }
    })
    expect(
      claudePlaywrightServers(
        claudeJson,
        [JSON.stringify({ mcpServers: { team: playwright, playwright } }), null, 'not json'],
        '/work/shop'
      )
    ).toEqual(['playwright', 'team', 'browser'])
    expect(claudePlaywrightServers(null, [], '/work/shop')).toEqual([])
  })

  // CC§24
  it('Claude: when two places name a server alike, the one Claude Code loads decides — the project entry in ~/.claude.json over a .mcp.json, the nearer .mcp.json over one further up, any .mcp.json over ~/.claude.json’s own list', () => {
    const playwright = { command: 'npx', args: ['@playwright/mcp'] }
    const other = { command: 'deploy-mcp' }
    const mcp = (servers: Record<string, unknown>): string =>
      JSON.stringify({ mcpServers: servers })
    const claudeJson = JSON.stringify({
      mcpServers: { a: playwright, b: other, c: playwright },
      projects: { '/w': { mcpServers: { a: other } } }
    })
    expect(
      claudePlaywrightServers(
        claudeJson,
        [mcp({ b: other, c: other, d: playwright }), mcp({ b: playwright })],
        '/w'
      )
    ).toEqual(['b', 'd'])
  })

  // AGY§30
  it('Antigravity: the mcpServers of its own settings reach every folder, a project file’s only that project, and one turned off is left out', () => {
    expect(
      jsonServers('agy', [
        {
          text: JSON.stringify({
            mcpServers: { linear: { command: 'x', disabled: false }, old: { disabled: true } }
          })
        },
        { onlyIn: '/work/shop', text: JSON.stringify({ mcpServers: { jira: {} } }) },
        { onlyIn: '/work/blog', text: '{' }
      ])
    ).toEqual([
      { name: 'linear', backend: 'agy' },
      { name: 'jira', backend: 'agy', onlyIn: '/work/shop' }
    ])
  })

  // AGY§30
  it('Antigravity: a plugin’s servers are named <plugin folder>_<server> with every character of the folder name other than a letter, digit, - or _ made _, a plugin switched off in its own config.json is left out, and so is a server turned off', () => {
    const mcp = (servers: Record<string, unknown>): string =>
      JSON.stringify({ mcpServers: servers })
    expect(
      agyPluginServers(
        [
          { folder: 'My-Plug.x', mcpConfig: mcp({ srv: {}, 'q-r s': {} }) },
          { folder: 'émoji', mcpConfig: mcp({ srv: {} }) },
          { folder: '\u{1F527}tools', mcpConfig: mcp({ srv: {} }) },
          { folder: 'half', mcpConfig: mcp({ on: {}, off: { disabled: true } }) },
          { folder: 'paused', mcpConfig: mcp({ srv: {} }) },
          { folder: 'broken', mcpConfig: '{' }
        ],
        JSON.stringify({ plugins: { paused: { enabled: false }, half: { enabled: true } } }),
        '/work/shop'
      )
    ).toEqual([
      { name: 'My-Plug_x_srv', backend: 'agy', onlyIn: '/work/shop' },
      { name: 'My-Plug_x_q-r s', backend: 'agy', onlyIn: '/work/shop' },
      { name: '_moji_srv', backend: 'agy', onlyIn: '/work/shop' },
      { name: '_tools_srv', backend: 'agy', onlyIn: '/work/shop' },
      { name: 'half_on', backend: 'agy', onlyIn: '/work/shop' }
    ])
  })

  // AGY§30
  it('Antigravity: a plugin name, as agy makes it from the folder name, loads once — its own plugin of that name, even switched off, wins over a workspace’s, and the first of the workspace’s plugin folders over the later ones', () => {
    const p = (folder: string, mcpConfig: string): AgyPlugin => ({ folder, mcpConfig })
    expect(
      workspacePluginsNotShadowed(
        [p('tasks', 'own'), p('my_list', 'own')],
        [
          p('tasks', 'workspace'),
          p('my.list', 'workspace'),
          p('dup', 'first'),
          p('loose', 'workspace'),
          p('dup', 'second')
        ]
      )
    ).toEqual([p('dup', 'first'), p('loose', 'workspace')])
  })

  // CC§22 AGY§30
  it('a workspace in a sub-folder: Claude reads the project file of every folder up to /, Antigravity only up to the nearest folder holding .git even inside another repository, or only the workspace’s own outside a repository', async () => {
    expect(foldersUpToRoot('/work/mono/app')).toEqual([
      '/work/mono/app',
      '/work/mono',
      '/work',
      '/'
    ])
    const inRepo = async (folder: string): Promise<boolean> =>
      folder === '/work/mono' || folder === '/work'
    expect(await foldersUpToRepoTop('/work/mono/app', inRepo)).toEqual([
      '/work/mono/app',
      '/work/mono'
    ])
    expect(await foldersUpToRepoTop('/work/mono/app', async () => false)).toEqual([
      '/work/mono/app'
    ])
  })

  it('Codex: each [mcp_servers.<name>] table in config.toml, quoted names included, once, and not one turned off with enabled = false', () => {
    const toml = [
      'model = "gpt"',
      '[mcp_servers.linear]',
      'command = "linear-mcp"',
      '[mcp_servers.linear.env]',
      'TOKEN_VAR = "X"',
      '[mcp_servers."my tasks"]',
      'url = "https://example.com"',
      '[mcp_servers.old]',
      'command = "old-mcp"',
      'enabled = false',
      '[projects."/work/shop"]',
      'trust_level = "trusted"'
    ].join('\n')
    expect(codexServers(toml)).toEqual([
      { name: 'linear', backend: 'codex' },
      { name: 'my tasks', backend: 'codex' }
    ])
    expect(codexServers(null)).toEqual([])
  })
})
