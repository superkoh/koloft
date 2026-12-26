import crypto from 'crypto'
import fs from 'fs'
import type { BackendId } from '@shared/types'
import { ofEachAgent } from '@core/agent/registry'
import { writePrivateAtomically } from '@core/privateFile'
import { isRecord } from '@core/unknownValue'
import { cmpVersion, isNewer, isPlainVersion } from './releaseNotes'

const ADDRESS =
  'https://raw.githubusercontent.com/superkoh/koloft/agent-versions/agent-versions.txt'
const PUBLIC_KEY = 'MCowBQYDK2VwAyEAIpij70sctGzbFc5BpmFbOrtRk4lVz4UuK6Qsj3ULEfE='
export const LIST_IS_READ_EVERY_MS = 60 * 60_000
export const A_CLOCK_MAY_BE_SLOW_BY_MS = 10 * 60_000
const ANSWERS_WITHIN_MS = 30_000
const UTC_WHOLE_SECONDS = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/

interface ListedVersion {
  version: string
  koloft: string
}

interface VersionsOfAnAgent {
  listed: ListedVersion[]
  takenBack: string[]
}

interface VersionList {
  text: string
  made: number
  agents: Record<BackendId, VersionsOfAnAgent>
}

export interface VersionsBuiltIn {
  tested: string
  minimum: string
}

export interface VersionsNow {
  wanted: string
  isListed: boolean
  allTakenBack: readonly string[]
  takenBack(version: string): boolean
}

const isVersion = (value: unknown): value is string =>
  typeof value === 'string' && isPlainVersion(value)

function listOf<T>(value: unknown, isOne: (one: unknown) => one is T): T[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || !value.every(isOne)) throw new Error('it is not in the agreed form')
  return value
}

const isListedVersion = (value: unknown): value is ListedVersion =>
  isRecord(value) && isVersion(value.version) && isVersion(value.koloft)

function signedList(text: string, publicKey: string): VersionList {
  const endOfSignature = text.indexOf('\n')
  const body = text.slice(endOfSignature + 1)
  const signature = Buffer.from(text.slice(0, endOfSignature), 'base64')
  const key = { key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' } as const
  if (!crypto.verify(null, Buffer.from(body), key, signature))
    throw new Error('its signature does not match')
  const said: unknown = JSON.parse(body)
  if (!isRecord(said)) throw new Error('it is not in the agreed form')
  const { bad = {} } = said
  if (!isRecord(bad)) throw new Error('it is not in the agreed form')
  const made =
    typeof said.made === 'string' && UTC_WHOLE_SECONDS.test(said.made) ? Date.parse(said.made) : NaN
  if (Number.isNaN(made)) throw new Error('it does not say when it was made')
  const agents = ofEachAgent((id) => ({
    listed: listOf(said[id], isListedVersion),
    takenBack: listOf(bad[id], isVersion)
  }))
  return { text, made, agents }
}

export interface TestedVersionsFrom {
  address: string | null
  publicKey: string
  savedIn: string
  koloftVersion: string
}

export type ListOfTestedVersions = Pick<TestedVersions, 'of'>

// ADR-0067
export function whereTheListIs(
  isPackaged: boolean
): Pick<TestedVersionsFrom, 'address' | 'publicKey'> {
  const env = isPackaged ? {} : process.env
  const inATest = process.env.KOLOFT_TEST_BACKGROUND === '1'
  return {
    address: env.KOLOFT_AGENT_VERSIONS_URL || (inATest ? null : ADDRESS),
    publicKey: env.KOLOFT_AGENT_VERSIONS_KEY || PUBLIC_KEY
  }
}

// ADR-0067
export class TestedVersions {
  private list?: VersionList
  private afterEachReadDo: ((listChanged: boolean) => void)[] = []

  constructor(private from: TestedVersionsFrom) {
    this.list = this.saved()
  }

  of(agent: BackendId, builtIn: VersionsBuiltIn): VersionsNow {
    const { listed = [], takenBack = [] } = this.list?.agents[agent] ?? {}
    const goodHere = listed
      .filter((entry) => !isNewer(entry.koloft, this.from.koloftVersion))
      .map((entry) => entry.version)
      .filter((version) => !isNewer(builtIn.minimum, version) && !takenBack.includes(version))
    const wanted =
      [builtIn.tested, ...goodHere]
        .filter((version) => !takenBack.includes(version))
        .sort(cmpVersion)
        .at(-1) ?? builtIn.tested
    return {
      wanted,
      isListed: goodHere.length > 0,
      allTakenBack: takenBack,
      takenBack: (version) => takenBack.includes(version)
    }
  }

  afterEachRead(listener: (listChanged: boolean) => void): void {
    this.afterEachReadDo.push(listener)
  }

  async read(): Promise<void> {
    const before = this.list
    this.takeIfNewer(this.saved())
    if (this.takeIfNewer(await this.online())) this.save()
    const listChanged = this.list !== before
    for (const listener of this.afterEachReadDo) listener(listChanged)
  }

  private takeIfNewer(list: VersionList | undefined): boolean {
    if (!list || (this.list && list.made <= this.list.made)) return false
    this.list = list
    return true
  }

  private saved(): VersionList | undefined {
    try {
      return signedList(fs.readFileSync(this.from.savedIn, 'utf8'), this.from.publicKey)
    } catch {
      return undefined
    }
  }

  private save(): void {
    try {
      writePrivateAtomically(this.from.savedIn, this.list!.text)
    } catch (error) {
      console.error('[koloft] could not save the list of tested agent versions:', error)
    }
  }

  private async online(): Promise<VersionList | undefined> {
    if (!this.from.address) return undefined
    try {
      const answer = await fetch(this.from.address, {
        signal: AbortSignal.timeout(ANSWERS_WITHIN_MS)
      })
      if (!answer.ok) throw new Error(`HTTP ${answer.status}`)
      const list = signedList(await answer.text(), this.from.publicKey)
      if (list.made > Date.now() + A_CLOCK_MAY_BE_SLOW_BY_MS)
        throw new Error('it says it was made in the future')
      return list
    } catch (error) {
      console.error('[koloft] the list of tested agent versions was not taken:', error)
      return undefined
    }
  }
}
