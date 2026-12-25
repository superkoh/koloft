import { describe, expect, it } from 'vitest'
import {
  AGENT_PROGRAM,
  parseTaggedTable,
  toolsOf,
  treesByTab,
  withDescendants
} from '../../src/main/machineTrees'

const AT = 'Thu Nov 12 00:51:03 2026    '
const KOLOFT = 100
const TERMINAL_HOST = 110
const PS = [
  `  100     1  200000 ${AT} /Applications/Koloft.app/Contents/MacOS/Koloft`,
  `  110   100   60000 ${AT} /Applications/Koloft.app/Contents/Resources/node /Applications/Koloft.app/Contents/Resources/terminal-host/terminalHost.js`,
  `  200   110  300000 ${AT} /Users/me/.local/bin/claude --settings x KOLOFT_TAB_ID=pty-1 HOME=/Users/me`,
  `  201   200   50000 ${AT} node vitest KOLOFT_TAB_ID=pty-1 PATH=/bin`,
  `  202   201  900000 ${AT} /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless`,
  `  203   200  100000 ${AT} /Users/me/.local/bin/claude -p KOLOFT_TAB_ID=pty-1`,
  `  300   110  250000 ${AT} /Users/me/.local/bin/codex --remote ws://x KOLOFT_TAB_ID=pty-2`,
  `  400     1   40000 Mon Nov  9 04:15:47 2026     node daemon.js KOLOFT_TAB_ID=pty-1`,
  `  600   201   10000 ${AT} node child KOLOFT_TAB_ID=pty-9`,
  `  700     1  200000 ${AT} /opt/homebrew/bin/node /opt/homebrew/bin/claude --settings y KOLOFT_TAB_ID=pty-3`,
  `  800   100  150000 ${AT} /Users/me/.local/bin/codex app-server --stdio KOLOFT_TAB_ID=pty-4`,
  `  801   800   90000 ${AT} /bin/zsh -lc npm test`,
  `  900   110  120000 ${AT} /Users/me/.local/share/agy/agy-bin-1.4.0 KOLOFT_TAB_ID=pty-5`,
  `  901   900   30000 ${AT} node srv.mjs`,
  `  950   110   20000 ${AT} /bin/zsh -l KOLOFT_TAB_ID=pty-6`,
  `  951   950   20000 ${AT} /bin/sh /Users/me/rc-helper`
].join('\n')

describe('which processes belong to which session tab', () => {
  const rows = parseTaggedTable(PS)
  const trees = treesByTab(rows)
  const pids = (tab: string): number[] =>
    (trees.get(tab) ?? []).map((p) => p.pid).sort((a, b) => a - b)

  it('a tab owns the processes carrying its tab id and everything under them, its browser too', () => {
    expect(pids('pty-1')).toEqual([200, 201, 202, 203, 400])
    expect(pids('pty-2')).toEqual([300])
  })

  it('a process tagged for another tab belongs to that tab even when it runs under this one', () => {
    expect(pids('pty-9')).toEqual([600])
  })

  it('a Codex tab owns what its app-server runs, though the app-server is not under its terminal', () => {
    expect(pids('pty-4')).toEqual([800, 801])
  })

  it('reads memory in bytes, and when each process started with single spaces', () => {
    const chrome = rows.find((r) => r.pid === 202)!
    expect(chrome.rssBytes).toBe(900000 * 1024)
    expect(chrome.started).toBe('Thu Nov 12 00:51:03 2026')
    expect(rows.find((r) => r.pid === 400)!.started).toBe('Mon Nov 9 04:15:47 2026')
  })
})

describe('what a slowed process started since', () => {
  it('is everything under it at any depth, and nothing beside it', () => {
    const under = withDescendants(parseTaggedTable(PS), new Set([201])).sort((a, b) => a - b)
    expect(under).toEqual([201, 202, 600])
  })
})

describe('which of a tab’s processes are tools that may give way', () => {
  const trees = treesByTab(parseTaggedTable(PS))
  const tools = (tab: string): number[] =>
    toolsOf(trees.get(tab) ?? [], [KOLOFT, TERMINAL_HOST])
      .map((p) => p.pid)
      .sort((a, b) => a - b)

  it('everything under the agent, and never the agent or a claude -p it started', () => {
    expect(tools('pty-1')).toEqual([201, 202, 400])
  })

  it('never the Codex app-server Koloft started, only what it runs', () => {
    expect(tools('pty-4')).toEqual([801])
  })

  it('never the process the terminal host started for the tab, whatever its command line says', () => {
    expect(tools('pty-5')).toEqual([901])
    expect(tools('pty-6')).toEqual([951])
  })
})

describe('which command lines are an agent’s own program', () => {
  const KOLOFTS_CODEX =
    '/Users/me/Library/Application Support/Koloft/codex-cli/9.5.3/packages/standalone/current/bin/codex'

  it.each([
    'claude',
    '/Users/me/.local/bin/claude --settings x',
    '/opt/homebrew/bin/node /opt/homebrew/bin/claude --settings y',
    'node /usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js -p',
    'node /usr/local/lib/node_modules/@openai/codex/bin/codex.js app-server',
    '/Users/me/.local/bin/codex app-server --stdio',
    'agy --gemini_dir=/x',
    KOLOFTS_CODEX,
    `${KOLOFTS_CODEX} app-server --listen unix:///tmp/x.sock KOLOFT_TAB_ID=pty-1`,
    `${KOLOFTS_CODEX} --remote unix:///tmp/x.sock -C /Users/me/my project`
  ])('%s is', (command) => {
    expect(AGENT_PROGRAM.test(command)).toBe(true)
  })

  it.each([
    'node vitest KOLOFT_TAB_ID=pty-1',
    '/usr/bin/tail -f /Users/me/.local/bin/codex',
    '/Users/me/.local/share/agy/agy-bin-1.4.0',
    `/bin/zsh -lc ${KOLOFTS_CODEX} exec hello`,
    `/bin/zsh ${KOLOFTS_CODEX}`,
    `/opt/homebrew/bin/node server.mjs ${KOLOFTS_CODEX} app-server`,
    `/opt/homebrew/bin/node server.mjs CODEX=${KOLOFTS_CODEX} HOME=/Users/me`,
    `node server.mjs PATH=/usr/bin:${KOLOFTS_CODEX} HOME=/Users/me`,
    '/Users/me/Library/Application Support/Koloft/codex-cli/9.5.3/packages/standalone/current/bin/rg codex',
    '/Users/me/Library/Application Support/Koloft/codex-cli/9.5.3/packages/standalone/current/bin/codex-helper'
  ])('%s is not', (command) => {
    expect(AGENT_PROGRAM.test(command)).toBe(false)
  })
})
