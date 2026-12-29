import { describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import {
  COPY_OR_TASK,
  envOfABackgroundJob,
  REFUSED_IN_THE_BACKGROUND
} from './helpers/backgroundJob'
import { tempFolderGoneAfterTheTest } from './helpers/tempFolder'

const thisMac = vi.hoisted(() => ({ userData: '', node: '' }))
vi.mock('electron', () => ({ app: { getPath: () => thisMac.userData, isPackaged: false } }))
vi.mock('../../src/main/shippedFiles', () => ({
  shippedNode: () => thisMac.node,
  unpackedModulePath: () => 'playwright-cli.js'
}))

import { setupPlaywrightCli } from '../../src/main/playwrightCli'
import {
  MACHINE_PLAYWRIGHT_CLI,
  PLAYWRIGHT_CLI_JS_UNDER_ITS_FOLDER,
  PLAYWRIGHT_CLI_UNDER_KOLOFT_HOME
} from '../../src/main/remote/playwrightCli'

const TAB = 'tab1'
const FAKE_CLI = path.join(__dirname, 'helpers', 'fakePlaywrightCli.cjs')
const A = 'https://a.example/'
const B = 'https://b.example/'
const NOTHING_LISTENS = 'connect ECONNREFUSED 127.0.0.1:40001'
const HELD_BY_ANOTHER_TOOL = 'code=1008 reason=this endpoint already has a client'
const EVAL = ['eval', 'document.title']
const NOTHING_WAS_RUN = 'koloft: nothing was run'
const NOT_OPEN = 'is not open, please run open first'
const MANY_PROCESSES_ON_A_BUSY_MACHINE = { timeout: 60_000 }

const KINDS = ['on this Mac', 'on another machine'] as const

interface Browser {
  address: string
  pages: string[]
  refuses?: string
}

function agentsSession(kind: (typeof KINDS)[number]) {
  const here = kind === 'on this Mac'
  const dir = tempFolderGoneAfterTheTest('koloft-playwright-reconnect-')
  const home = path.join(dir, 'home')
  const bin = path.join(dir, 'bin')
  const cache = path.join(home, here ? 'Library/Caches/ms-playwright' : '.cache/ms-playwright')
  const addressFile = here
    ? path.join(dir, 'cdp', TAB)
    : path.join(home, '.koloft', 'tabs', `${TAB}.cdp`)
  const portsHeld = path.join(dir, 'proc-net-tcp')
  const browserFile = path.join(dir, 'browser.json')
  const ranOnFile = path.join(dir, 'ran-on')
  for (const folder of [bin, path.dirname(addressFile)]) fs.mkdirSync(folder, { recursive: true })
  const node = path.join(bin, 'node')
  fs.writeFileSync(node, `#!/bin/sh\nexec '${process.execPath}' '${FAKE_CLI}' "$@"\n`, {
    mode: 0o755
  })

  let command: string
  if (here) {
    thisMac.userData = path.join(dir, 'user-data')
    thisMac.node = node
    command = path.join(setupPlaywrightCli(path.dirname(addressFile)), 'playwright-cli')
  } else {
    command = path.join(bin, 'playwright-cli')
    fs.writeFileSync(command, MACHINE_PLAYWRIGHT_CLI, { mode: 0o755 })
    fs.writeFileSync(path.join(bin, 'uname'), '#!/bin/sh\necho Linux\n', { mode: 0o755 })
    const cliJs = path.join(
      home,
      '.koloft',
      PLAYWRIGHT_CLI_UNDER_KOLOFT_HOME,
      PLAYWRIGHT_CLI_JS_UNDER_ITS_FOLDER
    )
    fs.mkdirSync(path.dirname(cliJs), { recursive: true })
    fs.writeFileSync(cliJs, '')
  }

  fs.writeFileSync(browserFile, JSON.stringify({ address: '', pages: [] }))
  const browser = (): Browser => JSON.parse(fs.readFileSync(browserFile, 'utf8')) as Browser
  const set = (now: Partial<Browser>): void =>
    fs.writeFileSync(browserFile, JSON.stringify({ ...browser(), ...now }))
  const isAt = (port: number): void => {
    const address = `ws://127.0.0.1:${port}/cdp/${'a'.repeat(32)}`
    const hex = port.toString(16).toUpperCase().padStart(4, '0')
    fs.writeFileSync(
      portsHeld,
      ` 0: 0100007F:${hex} 00000000:0000 0A 0:0 0:0 0 ${process.getuid!()} 0 1 1\n`
    )
    set({ address })
    fs.writeFileSync(addressFile, address)
  }
  isAt(40001)

  const env = {
    HOME: home,
    PATH: `${bin}:/usr/bin:/bin`,
    KOLOFT_TAB_ID: TAB,
    FAKE_CLI_CACHE: cache,
    FAKE_BROWSER: browserFile,
    FAKE_CLI_RAN_ON: ranOnFile,
    KOLOFT_TEST_PROC_NET_TCP: portsHeld,
    ...(here && {
      PLAYWRIGHT_CLI_SESSION: `koloft-${TAB}`,
      PLAYWRIGHT_MCP_CDP_ENDPOINT: browser().address,
      PLAYWRIGHT_MCP_OUTPUT_DIR: path.join(dir, 'output', TAB)
    })
  }
  const linkCloses = (): void =>
    fs.rmSync(path.join(cache, 'daemon', 'a-workspace', `koloft-${TAB}.session`), { force: true })
  const runIn = (
    jobEnv: Record<string, string>,
    ...args: string[]
  ): { code: number | null; said: string } => {
    const r = spawnSync(command, args, { env: { ...env, ...jobEnv }, encoding: 'utf8' })
    return { code: r.status, said: r.stdout + r.stderr }
  }
  return {
    runIn,
    run: (...args: string[]) => runIn({}, ...args),
    goesAway: (refuses: string): void => {
      linkCloses()
      if (refuses === NOTHING_LISTENS) fs.writeFileSync(portsHeld, '')
      set({ refuses })
    },
    isBackAt: (port: number, pages = browser().pages): void => {
      linkCloses()
      isAt(port)
      set({ refuses: undefined, pages })
    },
    browserControlIsSwitchedOff: (): void => {
      linkCloses()
      fs.rmSync(addressFile)
    },
    ranOn: (): string[] =>
      fs.existsSync(ranOnFile) ? fs.readFileSync(ranOnFile, 'utf8').trim().split('\n') : []
  }
}

// CC§5 ADR-0052
describe.each(KINDS)('playwright-cli run %s by a session in the background', (kind) => {
  it('starts nothing in a copy made with /fork or a task typed in the list ← opens, which has the tab id of another session, and says so', () => {
    const s = agentsSession(kind)
    for (const { who, itsEnv } of COPY_OR_TASK)
      expect(s.runIn(itsEnv(), 'open', A), who).toEqual({
        code: 1,
        said: expect.stringMatching(REFUSED_IN_THE_BACKGROUND)
      })
    expect(s.run(...EVAL).said).toContain(NOT_OPEN)
  })

  it('runs as ever in one that is neither', () => {
    const s = agentsSession(kind)
    const { code, said } = s.runIn(envOfABackgroundJob({ state: 'running' }), 'open', A)
    expect({ code, said }).toEqual({ code: 0, said: expect.stringContaining(A) })
  })
})

describe.each(KINDS)(
  'an agent’s playwright-cli %s, once Koloft was restarted or its link dropped and came back',
  MANY_PROCESSES_ON_A_BUSY_MACHINE,
  (kind) => {
    it('goes on at once on the agent’s one page, at the address the browser has now, and says once that the link had closed and is open again, naming the page', () => {
      const s = agentsSession(kind)
      s.run('open', A)
      s.isBackAt(40002)
      const first = s.run(...EVAL)
      expect(first.code, first.said).toBe(0)
      expect(first.said).toMatch(
        new RegExp(`^koloft: .* had closed .* is open again\\..*\\n- Page URL: ${A}$`, 'm')
      )
      expect(s.run(...EVAL).said).not.toContain('koloft:')
      expect(s.ranOn()).toEqual([A, A])
    })

    it.each([
      {
        left: 'several pages are',
        did: [['open', A]],
        pages: [A, B],
        picks: ['tab-select', '1']
      },
      { left: 'no page is', did: [['open', A]], pages: [], picks: ['tab-new', B] },
      {
        left: 'only one of the pages it had opened is',
        did: [
          ['open', A],
          ['tab-new', B]
        ],
        pages: [A],
        picks: ['tab-new', B]
      },
      {
        left: 'only one of them is, after it closed the browser and opened it again,',
        did: [['open', A], ['tab-new', B], ['close'], ['open', A]],
        pages: [A],
        picks: ['tab-new', B]
      }
    ])(
      'when $left left, runs nothing, lists what is there and asks to pick or open a page, at every command until the agent does so',
      ({ did, pages, picks }) => {
        const s = agentsSession(kind)
        for (const command of did) s.run(...command)
        s.isBackAt(40001, pages)
        for (const command of [EVAL, ['tab-close']]) {
          const refused = s.run(...command)
          expect(refused.code).not.toBe(0)
          expect(refused.said).toContain(NOTHING_WAS_RUN)
          expect(refused.said).toContain('playwright-cli tab-select <number>')
          expect(refused.said).toContain('playwright-cli tab-new <address>')
          for (const url of pages.length ? pages : ['about:blank'])
            expect(refused.said).toContain(`](${url})`)
        }
        expect(s.ranOn()).toEqual([])
        expect(s.run(...picks).code).toBe(0)
        expect(s.run(...EVAL).code).toBe(0)
        expect(s.ranOn()).toEqual([B])
      }
    )

    it('does not run a command that names an element ref from before, in the page or in a frame, and asks for a new snapshot, whose refs it takes', () => {
      const s = agentsSession(kind)
      s.run('open', A)
      s.isBackAt(40001)
      for (const command of [
        ['click', 'e5'],
        ['fill', 'f1e2', 'hello']
      ]) {
        const refused = s.run(...command)
        expect(refused.code).not.toBe(0)
        expect(refused.said).toContain(NOTHING_WAS_RUN)
        expect(refused.said).toContain('Take a new playwright-cli snapshot')
      }
      expect(s.ranOn()).toEqual([])
      s.run('snapshot')
      expect(s.run('click', 'e5').code).toBe(0)
      expect(s.ranOn()).toEqual([A, A])
    })

    it('says a browser the agent closed itself, or never opened, is not open', () => {
      const closed = agentsSession(kind)
      closed.run('open', A)
      closed.run('close')
      closed.isBackAt(40001)
      for (const s of [closed, agentsSession(kind)])
        for (const command of [EVAL, ['tab-new', B]]) {
          const refused = s.run(...command)
          expect(refused.code).not.toBe(0)
          expect(refused.said).toContain(NOT_OPEN)
          expect(refused.said).not.toContain(NOTHING_WAS_RUN)
        }
    })

    it.each([
      {
        why: 'Koloft is away',
        refuses: NOTHING_LISTENS,
        error: { 'on this Mac': NOTHING_LISTENS, 'on another machine': 'port on this machine' }
      },
      {
        why: 'another tool of the session holds the browser',
        refuses: HELD_BY_ANOTHER_TOOL,
        error: { 'on this Mac': HELD_BY_ANOTHER_TOOL, 'on another machine': HELD_BY_ANOTHER_TOOL }
      }
    ])(
      'while $why, runs nothing, says the browser could not be reached and gives the error; the same command works once it can be',
      ({ refuses, error }) => {
        const s = agentsSession(kind)
        s.run('open', A)
        s.goesAway(refuses)
        const refused = s.run(...EVAL)
        expect(refused.code).not.toBe(0)
        expect(refused.said).toContain(NOTHING_WAS_RUN)
        expect(refused.said).toContain('the Workbench browser could not be reached')
        expect(refused.said).toContain(error[kind])
        s.isBackAt(40001)
        expect(s.run(...EVAL).code).toBe(0)
        expect(s.ranOn()).toEqual([A])
      }
    )

    it('with browser control switched off, answers as playwright-cli itself does', () => {
      const s = agentsSession(kind)
      s.run('open', A)
      s.browserControlIsSwitchedOff()
      for (const command of [EVAL, ['click', 'e5']]) {
        const refused = s.run(...command)
        expect(refused.code).not.toBe(0)
        expect(refused.said).toContain(NOT_OPEN)
        expect(refused.said).not.toContain(NOTHING_WAS_RUN)
      }
    })
  }
)
