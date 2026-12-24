import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'
import {
  minorLineOf,
  resolveCliRuntime,
  standInOf,
  type CliRuntime,
  type CliSpec
} from '../../../main/cliRuntime'
import { isNewer } from '../../../main/releaseNotes'

export const DOWNLOAD_AGAIN_AFTER_MS = 10 * 60_000
const DOWNLOAD_GIVES_UP_AFTER_MS = 15 * 60_000

export interface AgentCli {
  readonly product: string
  readonly minVersion: string
  readonly howToUpdate: string
  readonly updatingNow: string
  find(): Promise<CliRuntime>
  updateIsDue(): boolean
  update(env: NodeJS.ProcessEnv | undefined, runtime?: CliRuntime): Promise<boolean>
  runsAnotherThanWanted(version: string | undefined): boolean
  isNewerThanTested(version: string): boolean
}

export async function atLeastTheMinimum(
  cli: AgentCli,
  say: (message: string) => void
): Promise<CliRuntime> {
  const { product, minVersion, howToUpdate, updatingNow } = cli
  let runtime = await cli.find()
  if (!isNewer(minVersion, runtime.version)) return runtime
  const updating = cli.updateIsDue()
  if (updating) {
    say(
      `${product} ${runtime.version} is older than ${minVersion}, the oldest this Koloft supports. ${updatingNow}`
    )
    await cli.update(runtime.env, runtime)
    runtime = await cli.find()
    if (!isNewer(minVersion, runtime.version)) return runtime
  }
  const stillOld = `Koloft needs ${product} ${minVersion} or newer, and this Mac has ${runtime.version}. ${howToUpdate}, then try again.`
  if (updating) say(stillOld)
  throw new Error(stillOld)
}

export interface OwnCopyFacts {
  spec: Omit<CliSpec, 'testedLine'>
  minVersion: string
  howToUpdate: string
  testedVersion(): string
  folder: string
  newestIn(folder: string): { binary: string; version: string } | undefined
  download(
    folder: string,
    version: string,
    loginEnv: NodeJS.ProcessEnv | undefined
  ): { command: string; env: NodeJS.ProcessEnv }
}

function lastLineOf(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8').trimEnd().split('\n').at(-1) ?? ''
  } catch {
    return ''
  }
}

function runToItsEnd(command: string, env: NodeJS.ProcessEnv, log: string): Promise<void> {
  const out = fs.openSync(log, 'w', 0o600)
  return new Promise((ended) => {
    const child = spawn('/bin/sh', ['-c', command], {
      env,
      detached: true,
      stdio: ['ignore', out, out]
    })
    fs.closeSync(out)
    const tooLong = setTimeout(() => {
      try {
        process.kill(-child.pid!, 'SIGTERM')
      } catch {}
    }, DOWNLOAD_GIVES_UP_AFTER_MS)
    const over = (): void => {
      clearTimeout(tooLong)
      ended()
    }
    child.once('error', over)
    child.once('exit', over)
    child.unref()
  })
}

// ADR-0064
export class OwnCopy implements AgentCli {
  private downloading?: Promise<boolean>
  private lastTry?: { version: string; at: number }

  constructor(private facts: OwnCopyFacts) {}

  get product(): string {
    return this.facts.spec.cliName
  }

  get minVersion(): string {
    return this.facts.minVersion
  }

  get howToUpdate(): string {
    return this.facts.howToUpdate
  }

  get updatingNow(): string {
    return `Downloading ${this.facts.testedVersion()} for Koloft to use…`
  }

  find(options: { env?: NodeJS.ProcessEnv; shell?: string } = {}): Promise<CliRuntime> {
    const { folder, newestIn, minVersion } = this.facts
    const tested = this.facts.testedVersion()
    const spec = { ...this.facts.spec, testedLine: minorLineOf(tested) }
    const own = newestIn(folder)
    const usable = own && !isNewer(minVersion, own.version)
    return resolveCliRuntime(spec, {
      ...options,
      ...(usable && { ownCopy: { binary: own.binary, unlessTheirsIs: tested } })
    })
  }

  runsAnotherThanWanted(version: string | undefined): boolean {
    return version !== this.facts.testedVersion() && !standInOf(this.facts.spec, process.env)
  }

  isNewerThanTested(version: string): boolean {
    return isNewer(minorLineOf(version), minorLineOf(this.facts.testedVersion()))
  }

  updateIsDue(): boolean {
    if (!this.runsAnotherThanWanted(undefined) || this.downloading) return false
    return (
      this.lastTry?.version !== this.facts.testedVersion() ||
      Date.now() - this.lastTry.at >= DOWNLOAD_AGAIN_AFTER_MS
    )
  }

  update(env: NodeJS.ProcessEnv | undefined): Promise<boolean> {
    const version = this.facts.testedVersion()
    return (this.downloading ??= this.download(version, env).finally(() => {
      this.lastTry = { version, at: Date.now() }
      this.downloading = undefined
    }))
  }

  private async download(
    version: string,
    loginEnv: NodeJS.ProcessEnv | undefined
  ): Promise<boolean> {
    const { folder, newestIn, spec } = this.facts
    const log = path.join(folder, 'download.log')
    try {
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
      const { command, env } = this.facts.download(folder, version, loginEnv)
      await runToItsEnd(command, env, log)
    } catch (error) {
      console.error(`[koloft] could not download ${spec.name} ${version}:`, error)
      return false
    }
    if (newestIn(folder)?.version === version) return true
    console.error(`[koloft] ${spec.name} ${version} did not download: ${lastLineOf(log)} (${log})`)
    return false
  }
}
