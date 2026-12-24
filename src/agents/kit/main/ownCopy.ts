import fs from 'fs'
import path from 'path'
import { execFile, spawn } from 'child_process'
import {
  minorLineOf,
  ownCopyFolderName,
  resolveCliRuntime,
  standInOf,
  type CliRuntime,
  type CliSpec
} from '../../../main/cliRuntime'
import { within } from '@core/within'
import { isNewer } from '../../../main/releaseNotes'

export const DOWNLOAD_AGAIN_AFTER_MS = 10 * 60_000
const DOWNLOAD_GIVES_UP_AFTER_MS = 60 * 60_000
export const WAITS_FOR_AN_UPDATE_AT_MOST_MS = 5 * 60_000
export const A_COPY_NOBODY_USED_IS_KEPT_FOR_MS = 7 * 24 * 60 * 60_000

export interface AgentCli {
  readonly product: string
  readonly minVersion: string
  readonly howToUpdate: string
  readonly updatingNow: string
  find(): Promise<CliRuntime>
  updateIsDue(): boolean
  update(runtime: CliRuntime): Promise<boolean>
  runsAnotherThanWanted(version: string | undefined): boolean
  isNewerThanTested(version: string): boolean
}

export async function atLeastTheMinimum(
  cli: AgentCli,
  mayUpdate: boolean,
  say: (message: string) => void
): Promise<CliRuntime> {
  const { product, minVersion, howToUpdate, updatingNow } = cli
  let runtime = await cli.find()
  if (!isNewer(minVersion, runtime.version)) return runtime
  const updating = mayUpdate && cli.updateIsDue()
  if (updating) {
    say(
      `${product} ${runtime.version} is older than ${minVersion}, the oldest this Koloft supports. ${updatingNow}`
    )
    await within(cli.update(runtime), WAITS_FOR_AN_UPDATE_AT_MOST_MS, `${product}’s update`).catch(
      () => undefined
    )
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
  argsThatOnlyReadTheSettings: string[]
  testedVersion(): string
  userData: string
  programOnceComplete(folder: string): string
  download(
    folder: string,
    version: string,
    loginEnv: NodeJS.ProcessEnv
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

const executable = (file: string): boolean => {
  try {
    fs.accessSync(file, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

const LSOF_FOUND_NOTHING = 1

const usedByAProcess = (folder: string): Promise<boolean> =>
  new Promise((answer) =>
    execFile('/usr/sbin/lsof', ['-t', '+D', folder], (error, pids, complaints) =>
      answer(error?.code !== LSOF_FOUND_NOTHING || !!(pids.trim() || complaints.trim()))
    )
  )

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
    const { minVersion } = this.facts
    const tested = this.facts.testedVersion()
    const spec = { ...this.facts.spec, testedLine: minorLineOf(tested) }
    const version = this.versionToRun(tested)
    if (!version) return resolveCliRuntime(spec, options)
    this.noteUsed(version)
    return resolveCliRuntime(spec, {
      ...options,
      ownCopy: {
        binary: this.program(version),
        unlessTheirsIs: tested,
        argsThatOnlyReadTheSettings: this.facts.argsThatOnlyReadTheSettings,
        onlyWithoutTheirs: isNewer(minVersion, version)
      }
    })
  }

  private get folder(): string {
    return path.join(this.facts.userData, ownCopyFolderName(this.facts.spec.command))
  }

  private folderOf(version: string): string {
    return path.join(this.folder, version)
  }

  private program(version: string): string {
    return this.facts.programOnceComplete(this.folderOf(version))
  }

  private versionsOnDisk(): string[] {
    try {
      return fs.readdirSync(this.folder).filter((name) => /^\d+\.\d+\.\d+$/.test(name))
    } catch {
      return []
    }
  }

  private versionToRun(tested: string): string | undefined {
    return this.versionsOnDisk()
      .filter((version) => !isNewer(version, tested) && executable(this.program(version)))
      .reduce<string | undefined>((a, b) => (a && isNewer(a, b) ? a : b), undefined)
  }

  private noteUsed(version: string): void {
    const now = new Date()
    fs.utimes(this.folderOf(version), now, now, () => {})
  }

  private async removeCopiesNobodyUses(except: string): Promise<void> {
    for (const version of this.versionsOnDisk()) {
      const folder = this.folderOf(version)
      const usedAt = fs.statSync(folder, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()
      if (version === except || Date.now() - usedAt < A_COPY_NOBODY_USED_IS_KEPT_FOR_MS) continue
      if (await usedByAProcess(folder)) continue
      await fs.promises.rm(folder, { recursive: true, force: true }).catch(() => {})
    }
  }

  runsAnotherThanWanted(version: string | undefined): boolean {
    return version !== this.facts.testedVersion() && !standInOf(this.facts.spec, process.env)
  }

  isNewerThanTested(version: string): boolean {
    return isNewer(minorLineOf(version), minorLineOf(this.facts.testedVersion()))
  }

  updateIsDue(): boolean {
    if (!this.runsAnotherThanWanted(undefined)) return false
    return (
      !!this.downloading ||
      this.lastTry?.version !== this.facts.testedVersion() ||
      Date.now() - this.lastTry.at >= DOWNLOAD_AGAIN_AFTER_MS
    )
  }

  update({ env }: CliRuntime): Promise<boolean> {
    const version = this.facts.testedVersion()
    return (this.downloading ??= this.download(version, env).finally(() => {
      this.lastTry = { version, at: Date.now() }
      this.downloading = undefined
    }))
  }

  private async download(version: string, loginEnv: NodeJS.ProcessEnv): Promise<boolean> {
    const { spec } = this.facts
    const folder = this.folderOf(version)
    const log = path.join(this.folder, 'download.log')
    try {
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
      const { command, env } = this.facts.download(folder, version, loginEnv)
      await runToItsEnd(command, env, log)
    } catch (error) {
      console.error(`[koloft] could not download ${spec.name} ${version}:`, error)
      return false
    }
    if (executable(this.program(version))) {
      void this.removeCopiesNobodyUses(version)
      return true
    }
    console.error(`[koloft] ${spec.name} ${version} did not download: ${lastLineOf(log)} (${log})`)
    return false
  }
}
