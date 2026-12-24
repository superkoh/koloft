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
import { cmpVersion, isNewer } from '../../../main/releaseNotes'
import type { VersionsNow } from '../../../main/testedVersions'

export const DOWNLOAD_AGAIN_AFTER_MS = 10 * 60_000
const DOWNLOAD_GIVES_UP_AFTER_MS = 60 * 60_000
export const WAITS_FOR_AN_UPDATE_AT_MOST_MS = 5 * 60_000
export const A_COPY_NOBODY_USED_IS_KEPT_FOR_MS = 24 * 60 * 60_000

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
  takenBack(version: string): boolean
  noteUsed(version: string): Promise<void>
  removeCopiesNobodyUses(): Promise<void>
}

export async function fitToRun(
  cli: AgentCli,
  mayUpdate: { whenTooOld: boolean; whenTakenBack: boolean },
  say: (message: string) => void
): Promise<CliRuntime> {
  const { product, minVersion, howToUpdate, updatingNow } = cli
  let runtime = await cli.find()
  const tooOld = isNewer(minVersion, runtime.version)
  if (!tooOld && !cli.takenBack(runtime.version)) return runtime
  const updating = (tooOld ? mayUpdate.whenTooOld : mayUpdate.whenTakenBack) && cli.updateIsDue()
  if (updating) {
    const why = tooOld
      ? `is older than ${minVersion}, the oldest this Koloft supports`
      : 'has a known problem with Koloft'
    say(`${product} ${runtime.version} ${why}. ${updatingNow}`)
    await within(cli.update(runtime), WAITS_FOR_AN_UPDATE_AT_MOST_MS, `${product}’s update`).catch(
      () => undefined
    )
    runtime = await cli.find()
  }
  if (!isNewer(minVersion, runtime.version)) return runtime
  const stillOld = `Koloft needs ${product} ${minVersion} or newer, and this Mac has ${runtime.version}. ${howToUpdate}, then try again.`
  if (updating) say(stillOld)
  throw new Error(stillOld)
}

export interface OwnCopyFacts {
  spec: Omit<CliSpec, 'testedLine'>
  minVersion: string
  howToUpdate: string
  argsThatOnlyReadTheSettings: string[]
  versionsNow(): VersionsNow
  makersTeam(): string | null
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

// PLATFORM§104
const signedBy = (team: string, program: string): Promise<boolean> =>
  new Promise((answer) =>
    execFile(
      '/usr/bin/codesign',
      [
        '--verify',
        '--strict',
        `-R=anchor apple generic and certificate leaf[subject.OU] = "${team}"`,
        program
      ],
      (error) => answer(!error)
    )
  )

const TOO_OLD = 0
const TAKEN_BACK = 1
const GOOD = 2

// ADR-0066 ADR-0067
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
    return `Downloading ${this.wanted} for Koloft to use…`
  }

  private get wanted(): string {
    return this.facts.versionsNow().wanted
  }

  private fitness(version: string): number {
    if (isNewer(this.facts.minVersion, version)) return TOO_OLD
    return this.takenBack(version) ? TAKEN_BACK : GOOD
  }

  async find(options: { env?: NodeJS.ProcessEnv; shell?: string } = {}): Promise<CliRuntime> {
    const { wanted } = this
    const spec = { ...this.facts.spec, testedLine: minorLineOf(wanted) }
    const version = await this.versionToRun(wanted)
    if (!version) return resolveCliRuntime(spec, options)
    void this.noteUsed(version)
    return resolveCliRuntime(spec, {
      ...options,
      ownCopy: {
        binary: this.program(version),
        theirsGoesFirst: (theirs) =>
          theirs === wanted ||
          (this.fitness(version) !== GOOD && this.fitness(theirs) >= this.fitness(version)),
        argsThatOnlyReadTheSettings: this.facts.argsThatOnlyReadTheSettings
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

  private async isReadyToRun(version: string): Promise<boolean> {
    const program = this.program(version)
    if (!executable(program)) return false
    const team = this.facts.makersTeam()
    return !team || signedBy(team, program)
  }

  private async versionToRun(wanted: string): Promise<string | undefined> {
    const bestFirst = this.versionsOnDisk()
      .filter((version) => !isNewer(version, wanted) || this.takenBack(version))
      .sort((a, b) => this.fitness(b) - this.fitness(a) || cmpVersion(b, a))
    for (const version of bestFirst) if (await this.isReadyToRun(version)) return version
    return undefined
  }

  noteUsed(version: string): Promise<void> {
    const now = new Date()
    return new Promise((noted) => fs.utimes(this.folderOf(version), now, now, () => noted()))
  }

  async removeCopiesNobodyUses(): Promise<void> {
    for (const version of this.versionsOnDisk()) {
      const folder = this.folderOf(version)
      const usedAt = fs.statSync(folder, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()
      if (version === this.wanted || Date.now() - usedAt < A_COPY_NOBODY_USED_IS_KEPT_FOR_MS)
        continue
      if (await usedByAProcess(folder)) continue
      await fs.promises.rm(folder, { recursive: true, force: true }).catch(() => {})
    }
  }

  runsAnotherThanWanted(version: string | undefined): boolean {
    return version !== this.wanted && !standInOf(this.facts.spec, process.env)
  }

  isNewerThanTested(version: string): boolean {
    return isNewer(minorLineOf(version), minorLineOf(this.wanted))
  }

  takenBack(version: string): boolean {
    return this.facts.versionsNow().takenBack(version)
  }

  updateIsDue(): boolean {
    if (!this.runsAnotherThanWanted(undefined)) return false
    return (
      !!this.downloading ||
      this.lastTry?.version !== this.wanted ||
      Date.now() - this.lastTry.at >= DOWNLOAD_AGAIN_AFTER_MS
    )
  }

  update({ env }: CliRuntime): Promise<boolean> {
    const version = this.wanted
    return (this.downloading ??= this.download(version, env).finally(() => {
      this.lastTry = { version, at: Date.now() }
      this.downloading = undefined
    }))
  }

  private async download(version: string, loginEnv: NodeJS.ProcessEnv): Promise<boolean> {
    if (await this.isReadyToRun(version)) return true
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
    if (await this.isReadyToRun(version)) {
      void this.removeCopiesNobodyUses()
      return true
    }
    if (executable(this.program(version))) {
      console.error(`[koloft] ${spec.name} ${version} is not signed by its maker, and was deleted`)
      await fs.promises.rm(folder, { recursive: true, force: true }).catch(() => {})
      return false
    }
    console.error(`[koloft] ${spec.name} ${version} did not download: ${lastLineOf(log)} (${log})`)
    return false
  }
}
