import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { EventEmitter, once } from 'events'
import { spawn, spawnSync } from 'child_process'
import { randomUUID } from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { startToolShimAsKoloftDoes as startToolShim } from './helpers/agentShims'
import type { ToolShim, ToolShimAsk, ToolShimFolders } from '../../src/main/agentServices'
import { answered } from '../../src/core/command'
import { AgentRequests, replyJson } from '../../src/main/agentRequests'
import { FOLDER_OF_HALF_WRITTEN_FILES } from '../../src/main/backgroundFile'
import { writeWholeBeforeVisible } from '../../src/main/jsonDrops'
import {
  BEING_REMOVED,
  SHORT_TMP_DIR,
  followTerminalHosts,
  ownedByThisRun
} from '../../src/main/leftovers'
import { CANNOT_WRITE_THE_REQUEST } from './helpers/agentShims'
import {
  everyTraceIn,
  replaceWithALinkTo,
  tempFolderGoneAfterTheTest,
  theSameFolderAs
} from './helpers/tempFolder'
import { testCommands } from './helpers/testCommands'
import { passOf } from '../../src/main/tabPass'
import { rewriteSudoShimsOfOpenToolShims } from '../../src/main/toolShim'
import type { SessionInfo } from '../../src/shared/types'
import { knowPluginStates } from '../../src/core/switches'
import { ASKPASS_NAME, writeAgentToolsSudoShims } from '../../src/plugins/passwords/main/sudoShim'

const SWEEPS_BEFORE_GIVING_UP_MS = 3000
const ANOTHER_SWEEP_HAS_RUN_MS = 1500
const SETUP_UNDER_LOAD_MS = 5000
const FILES_THAT_KEEP_THE_REMOVAL_BUSY_WHILE_NEW_ONES_COME = 1000

let base: string
let started: ToolShim | undefined

const foldersWith = (openShimRoot: string): ToolShimFolders => ({
  openShimRoot,
  playwrightBin: path.join(base, 'playwright'),
  gitBin: undefined,
  ghWrapper: path.join(base, 'gh')
})

const A_CODEX_TAB: ToolShimAsk = {
  backend: 'codex',
  cannotWriteTheRequest: CANNOT_WRITE_THE_REQUEST.codex,
  userZdotdir: undefined,
  open: () => {},
  agent: undefined
}

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-toolshim-')))
})

afterEach(() => {
  started?.release()
  started = undefined
  vi.restoreAllMocks()
  fs.rmSync(base, { recursive: true, force: true })
})

function folderWatchThatReportsOnlyWhatItIsTold(): (name: string) => void {
  let report: ((event: string, name: string) => void) | undefined
  vi.spyOn(fs, 'watch').mockImplementation(((_dir: string, listener: typeof report) => {
    report = listener
    return Object.assign(new EventEmitter(), {
      close(this: EventEmitter) {
        this.emit('close')
      }
    }) as unknown as fs.FSWatcher
  }) as unknown as typeof fs.watch)
  return (name) => report?.('rename', name)
}

describe('startToolShim', () => {
  it.each(['codex', 'agy'] as const)(
    'a %s tab starting removes both tool folders of each tab a Koloft run that has ended left behind, whole or half removed, and keeps a live run’s and a stranger’s',
    (backend) => {
      const openShimRoot = path.join(base, `${backend}-open`)
      const names = {
        ended: `${spawnSync('true').pid}-${randomUUID()}`,
        endedWhileRemoving: `${spawnSync('true').pid}-${randomUUID()}${BEING_REMOVED}`,
        live: ownedByThisRun(randomUUID()),
        someoneElse: 'other-folder'
      }
      for (const name of Object.values(names))
        fs.mkdirSync(path.join(openShimRoot, name), { recursive: true })
      const requestDirOf = (name: string): string =>
        path.join(SHORT_TMP_DIR, `koloft-cx-open-${name}`)
      for (const name of [names.ended, names.endedWhileRemoving, names.live]) {
        fs.mkdirSync(requestDirOf(name))
        onTestFinished(() => fs.rmSync(requestDirOf(name), { recursive: true, force: true }))
      }
      started = startToolShim(foldersWith(openShimRoot), {
        ...A_CODEX_TAB,
        backend,
        cannotWriteTheRequest: CANNOT_WRITE_THE_REQUEST[backend]
      })
      expect(fs.readdirSync(openShimRoot).sort()).toEqual(
        [names.live, names.someoneElse, path.basename(started.shim.shimDir)].sort()
      )
      expect(fs.existsSync(requestDirOf(names.ended))).toBe(false)
      expect(fs.existsSync(requestDirOf(names.endedWhileRemoving))).toBe(false)
      expect(fs.existsSync(requestDirOf(names.live))).toBe(true)
    }
  )

  // PLATFORM§28
  it(
    'a koloft request the folder watch never reports is still answered, and only once though it stays in the folder, so a Codex or Antigravity tab never waits out its time on a lost event',
    async () => {
      folderWatchThatReportsOnlyWhatItIsTold()
      const agent = vi.fn()
      started = startToolShim(foldersWith(path.join(base, 'open')), { ...A_CODEX_TAB, agent })
      const { requestDir } = started.shim
      const request = { argv: ['session', 'send', 'parent', 'all done'], cwd: base }
      fs.writeFileSync(path.join(requestDir, 'req-1.json'), JSON.stringify(request))
      await vi.waitFor(
        () =>
          expect(agent).toHaveBeenCalledWith(theSameFolderAs(requestDir), 'req-1.json', request),
        {
          timeout: SWEEPS_BEFORE_GIVING_UP_MS
        }
      )
      await new Promise((r) => setTimeout(r, ANOTHER_SWEEP_HAS_RUN_MS))
      expect(agent).toHaveBeenCalledTimes(1)
    },
    SWEEPS_BEFORE_GIVING_UP_MS + ANOTHER_SWEEP_HAS_RUN_MS + SETUP_UNDER_LOAD_MS
  )

  // PLATFORM§28
  it.each([
    ['never reports any of them', false],
    ['reports only the last of them', true]
  ])(
    'pages a koloft open asked for are opened each once and in the order they were asked for when the folder watch %s',
    async (_watch, reportsTheLast) => {
      const report = folderWatchThatReportsOnlyWhatItIsTold()
      const open = vi.fn()
      started = startToolShim(foldersWith(path.join(base, 'open')), { ...A_CODEX_TAB, open })
      const { requestDir } = started.shim
      const urls = ['https://one.test/', 'https://two.test/', 'https://three.test/']
      const names = urls.map((_url, n) => `open-${urls.length - 1 - n}.json`)
      urls.forEach((url, n) =>
        writeWholeBeforeVisible(path.join(requestDir, names[n]), JSON.stringify({ url }))
      )
      if (reportsTheLast) report(names[names.length - 1])
      await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(urls.length), {
        timeout: SWEEPS_BEFORE_GIVING_UP_MS
      })
      await new Promise((r) => setTimeout(r, ANOTHER_SWEEP_HAS_RUN_MS))
      expect(open.mock.calls.map(([target]) => target)).toEqual(urls)
    },
    SWEEPS_BEFORE_GIVING_UP_MS + ANOTHER_SWEEP_HAS_RUN_MS + SETUP_UNDER_LOAD_MS
  )
})

describe('closing a tab', () => {
  const expectNothingLeftUnderAnyName = (shimDir: string): void => {
    expect(fs.readdirSync(path.dirname(shimDir))).toEqual([])
    const token = path.basename(shimDir)
    expect(fs.readdirSync(SHORT_TMP_DIR).filter((name) => name.includes(token))).toEqual([])
  }

  it('goes through and leaves nothing of its two folders, under any name, when a program of the tab makes new files in the tool folder without pause until it is gone', async () => {
    started = startToolShim(foldersWith(path.join(base, 'open')), A_CODEX_TAB)
    const { shimDir } = started.shim
    const slowToRemove = path.join(shimDir, 'slow-to-remove')
    fs.mkdirSync(slowToRemove)
    for (let n = 0; n < FILES_THAT_KEEP_THE_REMOVAL_BUSY_WHILE_NEW_ONES_COME; n++)
      fs.writeFileSync(path.join(slowToRemove, `${n}`), '')
    const program = spawn(
      '/bin/sh',
      [
        '-c',
        'n=0; while : > "$1/new-$n"; do [ $n = 0 ] && echo writing; n=$((n+1)); done',
        'sh',
        shimDir
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] }
    )
    const ended = once(program, 'exit')
    try {
      await once(program.stdout, 'data')
      expect(() => started!.release()).not.toThrow()
    } finally {
      program.kill('SIGKILL')
      await ended
    }
    expectNothingLeftUnderAnyName(shimDir)
  })

  it.each([
    ['while the folders themselves are there again', true],
    ['and only what it had moved aside is left', false]
  ])(
    'goes through and leaves nothing of its two folders, under any name, when an earlier removal was cut short %s',
    (_what, thereAgain) => {
      started = startToolShim(foldersWith(path.join(base, 'open')), A_CODEX_TAB)
      const { shimDir, requestDir } = started.shim
      for (const dir of [shimDir, requestDir]) {
        const movedAside = dir + BEING_REMOVED
        onTestFinished(() => fs.rmSync(movedAside, { recursive: true, force: true }))
        fs.writeFileSync(path.join(dir, 'not-removed-yet'), '')
        fs.renameSync(dir, movedAside)
        if (thereAgain) fs.mkdirSync(dir)
      }
      expect(() => started!.release()).not.toThrow()
      expectNothingLeftUnderAnyName(shimDir)
    }
  )
})

describe('Passwords and sign-in flipped while an agent tab is open', () => {
  const sudoFilesIn = (dir: string): string[] =>
    fs
      .readdirSync(dir)
      .filter((n) => n === 'sudo' || n === ASKPASS_NAME)
      .sort()

  afterEach(() => {
    knowPluginStates({})
  })

  it.each(['codex', 'agy'] as const)(
    'an open %s tab’s tool folder loses Koloft’s sudo and its password helper when the switch goes off, and gets them back when it goes on',
    (backend) => {
      started = startToolShim(foldersWith(path.join(base, 'open')), {
        ...A_CODEX_TAB,
        backend,
        cannotWriteTheRequest: CANNOT_WRITE_THE_REQUEST[backend],
        agent: vi.fn()
      })
      const { shimDir } = started.shim
      expect(sudoFilesIn(shimDir)).toEqual([ASKPASS_NAME, 'sudo'].sort())
      knowPluginStates({ passwords: { on: false } })
      rewriteSudoShimsOfOpenToolShims(writeAgentToolsSudoShims)
      expect(sudoFilesIn(shimDir)).toEqual([])
      knowPluginStates({})
      rewriteSudoShimsOfOpenToolShims(writeAgentToolsSudoShims)
      expect(sudoFilesIn(shimDir)).toEqual([ASKPASS_NAME, 'sudo'].sort())
    }
  )

  it('a tab that has ended is no longer touched when the switch flips', () => {
    const ended = startToolShim(foldersWith(path.join(base, 'open')), {
      ...A_CODEX_TAB,
      agent: vi.fn()
    })
    const { shimDir } = ended.shim
    ended.release()
    const writeSudoShims = vi.fn()
    rewriteSudoShimsOfOpenToolShims(writeSudoShims)
    expect(writeSudoShims).not.toHaveBeenCalledWith(shimDir)
  })

  it('a tool folder started with no agent to answer koloft requests never gets sudo when the switch flips', () => {
    started = startToolShim(foldersWith(path.join(base, 'open')), A_CODEX_TAB)
    const { shimDir } = started.shim
    const writeSudoShims = vi.fn()
    rewriteSudoShimsOfOpenToolShims(writeSudoShims)
    expect(writeSudoShims).not.toHaveBeenCalledWith(shimDir)
    expect(sudoFilesIn(shimDir)).toEqual([])
  })
})

describe('the tool folder of a tab that ran on without Koloft', () => {
  const leftByTheKoloftBefore = (): ToolShim['shim'] => {
    const { shim } = startToolShim(foldersWith(path.join(base, 'open')), {
      ...A_CODEX_TAB,
      agent: vi.fn()
    })
    onTestFinished(() => {
      fs.rmSync(shim.shimDir, { recursive: true, force: true })
      fs.rmSync(shim.requestDir, { recursive: true, force: true })
    })
    return shim
  }
  const takenBack = (shim: ToolShim['shim'], agent = vi.fn()): ToolShim =>
    (started = startToolShim(foldersWith(path.join(base, 'open')), {
      ...A_CODEX_TAB,
      agent,
      takesBack: shim
    }))

  it('is the same one when the next Koloft takes the tab back, and a request written there is answered', async () => {
    const shim = leftByTheKoloftBefore()
    const agent = vi.fn()
    expect(takenBack(shim, agent).shim).toEqual(shim)
    const request = { argv: ['session', 'list'], cwd: base }
    writeWholeBeforeVisible(path.join(shim.requestDir, 'req-1.json'), JSON.stringify(request))
    await vi.waitFor(
      () =>
        expect(agent).toHaveBeenCalledWith(theSameFolderAs(shim.requestDir), 'req-1.json', request),
      { timeout: SWEEPS_BEFORE_GIVING_UP_MS }
    )
  })

  // ADR-0052 ADR-0062
  it('has its request folder in /tmp made again, for the owner alone, when it was cleared meanwhile', () => {
    const shim = leftByTheKoloftBefore()
    fs.rmSync(shim.requestDir, { recursive: true })
    takenBack(shim)
    expect(fs.statSync(shim.requestDir).mode & 0o777).toBe(0o700)
  })

  // ADR-0052 ADR-0062
  it.each([
    ['open to others', (dir: string): void => fs.chmodSync(dir, 0o777)],
    [
      'a link to somewhere else',
      (dir: string): void => {
        fs.rmSync(dir, { recursive: true })
        fs.symlinkSync(base, dir)
      }
    ]
  ])('is refused, and nothing in it read, when its request folder is now %s', (_what, change) => {
    const shim = leftByTheKoloftBefore()
    change(shim.requestDir)
    expect(() => takenBack(shim)).toThrow('belongs to someone else')
  })

  it('belongs to the terminal host that keeps the tab, not to the Koloft that made it, so the next Koloft does not clear it as left over', () => {
    const host = process.ppid
    followTerminalHosts({ own: () => host, all: () => [host], holderFile: () => undefined })
    onTestFinished(() =>
      followTerminalHosts({ own: () => undefined, all: () => [], holderFile: () => undefined })
    )
    expect(path.basename(leftByTheKoloftBefore().shimDir)).toMatch(new RegExp(`^${host}-`))
  })

  // PLATFORM§109
  it.each(
    [
      { tab: 'a tab just started', isTakenBack: false },
      { tab: 'a tab the next Koloft took back', isTakenBack: true }
    ].flatMap((kind) => [
      { ...kind, what: 'its request folder', replaced: '' },
      {
        ...kind,
        what: 'the folder of half-written answers in it',
        replaced: FOLDER_OF_HALF_WRITTEN_FILES
      }
    ])
  )(
    'of $tab: once $what is replaced by a link to another folder, nothing asked for there is done and nothing there changes, not by an answer already on its way nor by the tab ending',
    async ({ isTakenBack, replaced }) => {
      const TAB = 'pty-linked-1'
      const ask = (word: string): string =>
        JSON.stringify({ tabId: TAB, pass: passOf(TAB), argv: ['echo', word], cwd: base })
      const elsewhere = tempFolderGoneAfterTheTest('koloft-elsewhere-')
      fs.writeFileSync(path.join(elsewhere, 'req-theirs.json'), ask('theirs'))
      fs.writeFileSync(path.join(elsewhere, 'page.json'), '{"url":"https://theirs.test/"}')
      fs.writeFileSync(path.join(elsewhere, 'res-late.json'), 'mine')
      const before = everyTraceIn(elsewhere)

      const done: string[] = []
      let commandEnds!: () => void
      const untilTheCommandEnds = new Promise<void>((r) => (commandEnds = r))
      const requests = new AgentRequests({
        commands: testCommands({
          echo: async ([word]) => {
            done.push(word)
            if (word === 'late') await untilTheCommandEnds
            return answered(word)
          }
        }),
        tab: () => ({ util: false }),
        session: () => ({ tabId: TAB }) as SessionInfo,
        enabled: () => true,
        alive: () => true
      })
      const open = vi.fn()
      started = startToolShim(foldersWith(path.join(base, 'open')), {
        ...A_CODEX_TAB,
        open,
        agent: (dir, name, raw) => void requests.answerFor(TAB, dir, name, raw),
        ...(isTakenBack && { takesBack: leftByTheKoloftBefore() })
      })
      const { requestDir } = started.shim

      writeWholeBeforeVisible(path.join(requestDir, 'req-first.json'), ask('first'))
      await vi.waitFor(
        () =>
          expect(fs.readFileSync(path.join(requestDir, 'res-first.json'), 'utf8')).toBe(
            replyJson(answered('first'))
          ),
        { timeout: SWEEPS_BEFORE_GIVING_UP_MS }
      )
      writeWholeBeforeVisible(path.join(requestDir, 'req-late.json'), ask('late'))
      await vi.waitFor(() => expect(done).toEqual(['first', 'late']), {
        timeout: SWEEPS_BEFORE_GIVING_UP_MS
      })
      replaceWithALinkTo(elsewhere, path.join(requestDir, replaced))
      commandEnds()
      await new Promise((r) => setTimeout(r, ANOTHER_SWEEP_HAS_RUN_MS))
      expect(done).toEqual(['first', 'late'])
      expect(open).not.toHaveBeenCalled()
      expect(everyTraceIn(elsewhere)).toEqual(before)
      started.release()
      expect(everyTraceIn(elsewhere)).toEqual(before)
    },
    2 * SWEEPS_BEFORE_GIVING_UP_MS + ANOTHER_SWEEP_HAS_RUN_MS + SETUP_UNDER_LOAD_MS
  )
})
