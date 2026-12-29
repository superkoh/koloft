import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import type { AgentCaller } from '@core/command'
import type { SessionFiles } from '@core/connector'
import { filesOfSession } from '../../src/main/connectors'
import { GithubRepos } from '../../src/main/githubRepos'
import { Hosts } from '../../src/main/host/hosts'
import { localHost } from '../../src/main/host/localHost'
import { formatRemoteKey } from '../../src/shared/remoteKey'
import {
  MACHINE,
  machineIn,
  makeWorld,
  shellOnThisMacAsTheMachine,
  type World
} from './helpers/agentTabs'

const LIMIT_BYTES = 32 * 1024 * 1024
const A_NAME_IS_CLEANED_WELL_WITHIN_MS = 3000
const LONGEST_NAME_A_DISK_TAKES_BYTES = 255

let world: World
let folder: string

beforeEach(() => {
  world = makeWorld()
  folder = path.join(fs.realpathSync(world.home), 'proj')
  fs.mkdirSync(path.join(folder, 'sub'), { recursive: true })
})

afterEach(async () => {
  vi.restoreAllMocks()
  await world.gone()
})

const asIs = (p: string): string => p
const withItsMachine = (p: string): string => formatRemoteKey(MACHINE, p)

describe.each([
  { where: 'this Mac', machine: undefined, remote: undefined, folderAs: asIs, cwdAs: asIs },
  {
    where: 'another machine over SSH',
    machine: MACHINE,
    remote: { host: MACHINE },
    folderAs: asIs,
    cwdAs: asIs
  },
  {
    where: 'another machine that only its folder names',
    machine: MACHINE,
    remote: undefined,
    folderAs: withItsMachine,
    cwdAs: asIs
  },
  {
    where: 'another machine that only its folder names, as does the folder of the command',
    machine: MACHINE,
    remote: undefined,
    folderAs: withItsMachine,
    cwdAs: withItsMachine
  }
])('the files a connector reads and saves for a session on $where', (session) => {
  const { machine, remote, folderAs, cwdAs } = session
  function filesFrom(cwd = folder, sessionFolder = folder): SessionFiles {
    const caller: AgentCaller = {
      tabId: 'tab-1',
      cwd: cwdAs(cwd),
      session: {
        tabId: 'tab-1',
        backendId: 'claude',
        host: machine ? 'ssh' : 'local',
        sessionId: 's1',
        title: 'Session',
        cwd: folderAs(sessionFolder),
        treeRoot: folderAs(sessionFolder),
        alive: true,
        updatedAt: 1,
        ...(remote && { remote })
      }
    }
    const run = shellOnThisMacAsTheMachine(
      () => world.home,
      () => '/bin/sh'
    )
    const here = localHost(new GithubRepos({}), {} as never)
    if (machine)
      for (const does of ['createFile', 'readBytes', 'realPath'] as const)
        here[does] = async () => {
          throw new Error('a session on another machine used the disk of this Mac')
        }
    return filesOfSession(caller, new Hosts(here, (name) => machineIn(world, name, { run })))
  }

  const savedAs = async (name: string, text = 'x'): Promise<string> => {
    const saved = await filesFrom().saveNew(name, Buffer.from(text))
    expect(path.dirname(saved)).toBe(folder)
    expect(fs.readFileSync(saved, 'utf8')).toBe(text)
    return path.basename(saved)
  }

  it('a new file goes into the session’s own folder, also when the command ran in a folder inside it, and the answer is its path there', async () => {
    const bytes = Buffer.from([0, 255, 10, 13, 128])
    const saved = await filesFrom(path.join(folder, 'sub')).saveNew('price list.pdf', bytes)
    expect(saved).toBe(path.join(folder, 'price list.pdf'))
    expect(fs.readFileSync(saved)).toEqual(bytes)
    expect(fs.readdirSync(path.join(folder, 'sub'))).toEqual([])
  })

  it('a name given by a stranger loses its folders, its control and hidden characters and its leading dots, and one with nothing left still gets a name', async () => {
    const around = fs.readdirSync(world.home)
    for (const [given, name] of [
      ['../../.zshrc', 'zshrc'],
      ['/etc/cron.d/job', 'job'],
      ['C:\\Users\\Public\\run.bat', 'run.bat'],
      ['..\\up.txt', 'up.txt'],
      ['...env', 'env'],
      ['. .hidden', 'hidden'],
      ['\u200b.envrc', 'envrc'],
      ['a\nb\u0000c\u001b[2J.txt', 'abc[2J.txt'],
      ['bill\u202efdp.exe', 'billfdp.exe'],
      ['报价单.pdf', '报价单.pdf'],
      ['README.md', 'README.md']
    ])
      expect(await savedAs(given), JSON.stringify(given)).toBe(name)
    for (const nothingLeft of ['', '..', '/', '\u0007', ' . ']) {
      const name = await savedAs(nothingLeft)
      expect(name, JSON.stringify(nothingLeft)).toMatch(/^\w/)
    }
    expect(fs.readdirSync(world.home)).toEqual(around)
  })

  it('a taken name gets a number, and every file that was there keeps its text', async () => {
    fs.writeFileSync(path.join(folder, 'notes.txt'), 'mine')
    fs.mkdirSync(path.join(folder, 'plan'))
    expect(await savedAs('notes.txt', 'first')).toBe('notes 2.txt')
    expect(await savedAs('notes.txt', 'second')).toBe('notes 3.txt')
    expect(await savedAs('plan')).toBe('plan 2')
    expect(fs.readFileSync(path.join(folder, 'notes.txt'), 'utf8')).toBe('mine')
    expect(fs.readFileSync(path.join(folder, 'notes 2.txt'), 'utf8')).toBe('first')
  })

  it.each([
    'CLAUDE.md',
    'CLAUDE.local.md',
    'AGENTS.md',
    'AGENTS.override.md',
    'GEMINI.md',
    'claude.MD',
    '.AGENTS.md',
    'x/AGENTS.md',
    'AGENTS\u200b.md',
    'AGENTS.md. ',
    'AGENT\u017f.md'
  ])('a file named %j is kept under a name no agent reads as its instructions', async (given) => {
    const name = await savedAs(given)
    const READ_BY_AGENTS = [
      'CLAUDE.md',
      'CLAUDE.local.md',
      'AGENTS.md',
      'AGENTS.override.md',
      'GEMINI.md'
    ]
    expect(READ_BY_AGENTS.map((n) => n.toUpperCase())).not.toContain(name.toUpperCase())
    for (const read of READ_BY_AGENTS)
      expect(fs.existsSync(path.join(folder, read)), read).toBe(false)
  })

  it('a name too long for the disk is cut and keeps its ending, also when it is taken', async () => {
    for (let time = 1; time <= 2; time++) {
      const name = await savedAs(`${'报'.repeat(200)}.pdf`)
      expect(name).toMatch(/\.pdf$/)
      expect(Buffer.byteLength(name)).toBeLessThanOrEqual(LONGEST_NAME_A_DISK_TAKES_BYTES)
    }
    expect(fs.readdirSync(folder)).toHaveLength(3)
  })

  it.each(['.', ' '])(
    'a name with a very long run of %j inside does not hold the app up',
    async (filler) => {
      const began = performance.now()
      expect(await savedAs(`a${filler.repeat(300_000)}b`)).toMatch(/^a/)
      expect(performance.now() - began).toBeLessThan(A_NAME_IS_CLEANED_WELL_WITHIN_MS)
    }
  )

  it('a save that cannot be made says that nothing was saved, and where', async () => {
    fs.chmodSync(folder, 0o555)
    try {
      await expect(savedAs('a.txt')).rejects.toThrow(/nothing was saved/)
      await expect(savedAs('a.txt')).rejects.toThrow(folder)
      expect(fs.readdirSync(folder)).toEqual(['sub'])
    } finally {
      fs.chmodSync(folder, 0o755)
    }
    fs.rmSync(folder, { recursive: true })
    await expect(savedAs('a.txt')).rejects.toThrow(/nothing was saved/)
    expect(fs.existsSync(folder)).toBe(false)
  })

  it('a file is read from the folder the command ran in, or by its whole path', async () => {
    const bytes = Buffer.from([0, 255, 10])
    fs.writeFileSync(path.join(folder, 'sub', 'pic.bin'), bytes)
    const files = filesFrom(path.join(folder, 'sub'))
    const read = { whereItReallyIs: 'sub/pic.bin', bytes }
    expect(await files.read('pic.bin')).toEqual(read)
    expect(await files.read(path.join(folder, 'sub', 'pic.bin'))).toEqual(read)
  })

  it('a file that was read is named by where it really is: from the session’s folder when it is in there, else by its full path', async () => {
    const outside = path.join(path.dirname(folder), 'proj-keys')
    fs.mkdirSync(outside)
    fs.mkdirSync(path.join(folder, 'docs'))
    fs.writeFileSync(path.join(outside, 'key.txt'), 'key')
    fs.writeFileSync(path.join(folder, 'sub', 'plan.txt'), 'plan')
    fs.symlinkSync(path.join(outside, 'key.txt'), path.join(folder, 'docs', 'plan.pdf'))
    fs.symlinkSync(outside, path.join(folder, 'more'))
    fs.symlinkSync('../sub/plan.txt', path.join(folder, 'docs', 'inside.txt'))
    fs.symlinkSync(folder, path.join(outside, 'back'))
    const key = { whereItReallyIs: path.join(outside, 'key.txt'), bytes: Buffer.from('key') }
    const plan = { whereItReallyIs: 'sub/plan.txt', bytes: Buffer.from('plan') }
    for (const [typed, expected] of [
      ['docs/plan.pdf', key],
      ['more/key.txt', key],
      ['../proj-keys/key.txt', key],
      ['docs/inside.txt', plan],
      [path.join(outside, 'back', 'sub', 'plan.txt'), plan]
    ] as const)
      expect(await filesFrom().read(typed), typed).toEqual(expected)
    const behindALink = filesFrom(path.join(outside, 'back'), path.join(outside, 'back'))
    expect(await behindALink.read('sub/plan.txt')).toEqual(plan)
  })

  it('what is not a plain file, or is over 32 MB, is refused before it is read; a link to a plain file is read', async () => {
    execFileSync('mkfifo', [path.join(folder, 'pipe')])
    fs.symlinkSync('/dev/zero', path.join(folder, 'endless'))
    fs.writeFileSync(path.join(folder, 'big.bin'), '')
    fs.truncateSync(path.join(folder, 'big.bin'), LIMIT_BYTES + 1)
    const readFile = vi.spyOn(fs.promises, 'readFile')
    const bytesReadOf = async (name: string): Promise<number> =>
      (await filesFrom().read(name)).bytes.length
    for (const name of ['sub', 'pipe', 'endless', '/dev/zero'])
      await expect(bytesReadOf(name), name).rejects.toThrow('KOLOFT_NOT_FILE')
    await expect(bytesReadOf('big.bin')).rejects.toThrow('KOLOFT_TOO_LARGE')
    await expect(bytesReadOf('gone.txt')).rejects.toThrow()
    expect(readFile).not.toHaveBeenCalled()

    fs.writeFileSync(path.join(folder, 'a.txt'), 'hello')
    fs.symlinkSync('a.txt', path.join(folder, 'link.txt'))
    expect((await filesFrom().read('link.txt')).bytes.toString()).toBe('hello')
  })
})
