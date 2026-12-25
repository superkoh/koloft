import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LIST_PUBLIC_KEY,
  listMade,
  madeAt,
  signed,
  startListServer,
  type ListSays,
  type ListServer
} from '../e2e/helpers/agentVersionList'
import { TestedVersions, whereTheListIs } from '../../src/main/testedVersions'
import { tempFolderGoneAfterTheTest } from './helpers/tempFolder'

const MINUTE_MS = 60_000
const BUILT_IN = { tested: '0.180.0', minimum: '0.161.0' }
const NOW = Date.now()
const EARLIER = NOW - 3 * MINUTE_MS
const BETWEEN = NOW - 2 * MINUTE_MS
const LATER = NOW - MINUTE_MS

let folder: string
let server: ListServer

const savedIn = (): string => path.join(folder, 'agent-versions.txt')

const koloft = (koloftVersion = '0.92.0', address: string | null = server.url): TestedVersions =>
  new TestedVersions({
    address,
    publicKey: LIST_PUBLIC_KEY,
    savedIn: savedIn(),
    koloftVersion
  })

const codexOf = (versions: TestedVersions): string => versions.of('codex', BUILT_IN).wanted

const naming = (...versions: string[]): ListSays => ({
  codex: versions.map((version) => ({ version, koloft: '0.90.0' }))
})

beforeEach(async () => {
  folder = tempFolderGoneAfterTheTest('koloft-tested-versions-')
  server = await startListServer()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(async () => {
  await server.stop()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

// ADR-0067
describe('the version Koloft runs, from the list and the one built in', () => {
  it.each<{ when: string; says: ListSays; runs: string }>([
    {
      when: 'the newest listed one, wherever it stands in the list and compared as numbers',
      says: naming('0.999.0', '0.1000.0', '0.190.0'),
      runs: '0.1000.0'
    },
    {
      when: 'the built-in one when every listed one is older',
      says: naming('0.179.0'),
      runs: '0.180.0'
    },
    {
      when: 'not one that is good only from a newer Koloft on; one good from this very Koloft counts',
      says: {
        codex: [
          { version: '0.195.0', koloft: '0.92.1' },
          { version: '0.193.0', koloft: '0.92.0' },
          { version: '0.191.0', koloft: '0.90.0' }
        ]
      },
      runs: '0.193.0'
    },
    {
      when: 'the one before when the newest is taken back',
      says: { ...naming('0.193.0', '0.191.0'), bad: { codex: ['0.193.0'] } },
      runs: '0.191.0'
    },
    {
      when: 'an older listed one when the built-in one is taken back',
      says: { ...naming('0.175.0', '0.170.0'), bad: { codex: ['0.180.0'] } },
      runs: '0.175.0'
    },
    {
      when: 'never one below the minimum, though it is the only one not taken back',
      says: { ...naming('0.160.9'), bad: { codex: ['0.180.0'] } },
      runs: '0.180.0'
    }
  ])('$when', async ({ says, runs }) => {
    server.serves(listMade(NOW, says))
    const versions = koloft()
    await versions.read()
    expect(versions.of('agy', BUILT_IN).wanted).toBe(BUILT_IN.tested)
    expect(codexOf(versions)).toBe(runs)
  })

  it('a version under "bad" is taken back for the agent it is under, and for no other', async () => {
    server.serves(listMade(NOW, { ...naming('0.193.0'), bad: { codex: ['0.192.0'] } }))
    const versions = koloft()
    await versions.read()
    expect(versions.of('codex', BUILT_IN).takenBack('0.192.0')).toBe(true)
    expect(versions.of('codex', BUILT_IN).takenBack('0.193.0')).toBe(false)
    expect(versions.of('agy', BUILT_IN).takenBack('0.192.0')).toBe(false)
  })
})

// ADR-0067
describe('which list Koloft takes', () => {
  async function aKoloftThatRuns(version: string): Promise<TestedVersions> {
    server.serves(listMade(EARLIER, naming(version)))
    const versions = koloft()
    await versions.read()
    expect(codexOf(versions)).toBe(version)
    return versions
  }

  it('a list with keys Koloft does not know is read as if they were not there', async () => {
    const versions = await aKoloftThatRuns('0.190.0')
    const entry = { version: '0.193.0', koloft: '0.90.0', files: { mac: 'https://elsewhere.test' } }
    server.serves(listMade(LATER, { codex: [entry], gemini: 'soon', bad: { gemini: 7 } }))
    await versions.read()
    expect(codexOf(versions)).toBe('0.193.0')
  })

  it('a list with no line for an agent, and no "bad", names nothing for it: the built-in version runs again', async () => {
    const versions = await aKoloftThatRuns('0.190.0')
    server.serves(listMade(LATER, {}))
    await versions.read()
    expect(codexOf(versions)).toBe(BUILT_IN.tested)
  })

  const GOOD = { made: madeAt(BETWEEN), ...naming('0.195.0') }
  const but = (changed: object): string => signed(JSON.stringify({ ...GOOD, ...changed }))
  const oneEntry = (entry: unknown): string => but({ codex: [entry] })
  const A_KEY_OF_SOMEBODY_ELSE = crypto.generateKeyPairSync('ed25519').privateKey

  it.each<{ fault: string; text: string; status?: number }>([
    {
      fault: 'signed with another key',
      text: signed(JSON.stringify(GOOD), A_KEY_OF_SOMEBODY_ELSE)
    },
    {
      fault: 'with one digit changed after it was signed',
      text: signed(JSON.stringify(GOOD)).replace('0.195.0', '0.196.0')
    },
    { fault: 'with no signature', text: JSON.stringify(GOOD) },
    { fault: 'with an empty signature line', text: `\n${JSON.stringify(GOOD)}` },
    { fault: 'that is not JSON', text: signed(`${JSON.stringify(GOOD)},`) },
    { fault: 'that is an array', text: signed(JSON.stringify([GOOD])) },
    { fault: 'with no "made"', text: but({ made: undefined }) },
    { fault: 'with "made" as a number', text: but({ made: BETWEEN }) },
    {
      fault: 'with "made" in another time zone',
      text: but({ made: madeAt(BETWEEN).replace('Z', '+00:00') })
    },
    { fault: 'with "made" as no real time', text: but({ made: '2026-13-01T00:00:00Z' }) },
    { fault: 'with an agent that has no array', text: but({ codex: { version: '0.195.0' } }) },
    { fault: 'with null for an agent', text: but({ codex: null }) },
    { fault: 'with a mistake under another agent', text: but({ claude: ['2.1.390'] }) },
    { fault: 'with an entry that has no "koloft"', text: oneEntry({ version: '0.195.0' }) },
    { fault: 'with an entry that has no "version"', text: oneEntry({ koloft: '0.90.0' }) },
    {
      fault: 'with a version of two numbers',
      text: oneEntry({ version: '0.195', koloft: '0.90.0' })
    },
    {
      fault: 'with a command behind the version',
      text: oneEntry({ version: '0.195.0; touch x', koloft: '0.90.0' })
    },
    { fault: 'with "bad" as an array', text: but({ bad: ['0.195.0'] }) },
    { fault: 'with null for "bad"', text: but({ bad: null }) },
    {
      fault: 'with one version not in an array under "bad"',
      text: but({ bad: { codex: '0.1.0' } })
    },
    { fault: 'with entries under "bad"', text: but({ bad: { codex: [{ version: '0.1.0' }] } }) },
    { fault: 'sent with an error', text: signed(JSON.stringify(GOOD)), status: 500 }
  ])(
    'a list $fault is refused whole: the one before stays, also after a restart, and the next good one is taken',
    async ({ text, status }) => {
      const versions = await aKoloftThatRuns('0.190.0')
      server.serves(text, status)
      await versions.read()
      expect(codexOf(versions)).toBe('0.190.0')
      expect(codexOf(koloft())).toBe('0.190.0')
      server.serves(but({ made: madeAt(LATER) }))
      await versions.read()
      expect(codexOf(versions)).toBe('0.195.0')
    }
  )

  it('a list made before the one Koloft has is not taken, nor after a restart, nor when another Koloft on the same data saved the newer one', async () => {
    const running = koloft()
    const other = koloft()
    server.serves(listMade(LATER, naming('0.193.0')))
    await other.read()

    server.serves(listMade(BETWEEN, naming('0.199.0')))
    for (const versions of [other, koloft(), running]) {
      await versions.read()
      expect(codexOf(versions)).toBe('0.193.0')
    }
    expect(codexOf(koloft())).toBe('0.193.0')
  })

  it('a list made up to ten minutes from now is taken, as on a Mac whose clock is slow', async () => {
    server.serves(listMade(Date.now() + 9.5 * MINUTE_MS, naming('0.193.0')))
    const versions = koloft()
    await versions.read()
    expect(codexOf(versions)).toBe('0.193.0')
  })

  it('a list made further in the future is not taken, and so locks out none that comes after it', async () => {
    const versions = koloft()
    server.serves(listMade(Date.now() + 10.5 * MINUTE_MS, naming('0.199.0')))
    await versions.read()
    expect(codexOf(versions)).toBe(BUILT_IN.tested)
    server.serves(listMade(NOW, naming('0.193.0')))
    await versions.read()
    expect(codexOf(versions)).toBe('0.193.0')
  })
})

// ADR-0067
describe('with no network', () => {
  it('Koloft goes on with the list it saved, and with the built-in version when it saved none', async () => {
    const offline = koloft()
    server.serves(listMade(EARLIER, naming('0.193.0')))
    const online = koloft()
    await online.read()
    const saved = fs.readFileSync(savedIn())
    await server.stop()

    const restarted = koloft()
    await restarted.read()
    expect(codexOf(restarted)).toBe('0.193.0')

    fs.rmSync(savedIn())
    await offline.read()
    expect(codexOf(offline)).toBe(BUILT_IN.tested)

    fs.writeFileSync(savedIn(), saved.toString().replace('0.193.0', '0.194.0'))
    expect(codexOf(koloft()), 'a saved list somebody changed').toBe(BUILT_IN.tested)
  })

  it('every read is told, with whether the list changed, also one that brought nothing', async () => {
    const told: boolean[] = []
    const versions = koloft()
    versions.afterEachRead((listChanged) => told.push(listChanged))
    server.serves(listMade(EARLIER, naming('0.193.0')))
    await versions.read()
    await versions.read()
    server.serves(listMade(LATER, naming('0.194.0')))
    await versions.read()
    await server.stop()
    await versions.read()
    expect(told).toEqual([true, false, true, false])
  })
})

// ADR-0067
describe('where the list comes from', () => {
  it('only a build that is not packaged takes another address and key, and a test that names none reads none', () => {
    vi.stubEnv('KOLOFT_TEST_BACKGROUND', undefined)
    vi.stubEnv('KOLOFT_AGENT_VERSIONS_URL', undefined)
    vi.stubEnv('KOLOFT_AGENT_VERSIONS_KEY', undefined)
    const koloftsOwn = whereTheListIs(true)
    expect(whereTheListIs(false)).toEqual(koloftsOwn)

    vi.stubEnv('KOLOFT_TEST_BACKGROUND', '1')
    expect(whereTheListIs(false).address).toBeNull()

    vi.stubEnv('KOLOFT_AGENT_VERSIONS_URL', server.url)
    vi.stubEnv('KOLOFT_AGENT_VERSIONS_KEY', LIST_PUBLIC_KEY)
    expect(whereTheListIs(false)).toEqual({ address: server.url, publicKey: LIST_PUBLIC_KEY })
    vi.stubEnv('KOLOFT_TEST_BACKGROUND', undefined)
    expect(whereTheListIs(true)).toEqual(koloftsOwn)
  })
})
