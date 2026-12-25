import fs from 'fs'
import type { BackendAvailability, BackendId } from '@shared/types'
import { BACKEND_LABEL } from '@shared/sessionBackend'
import type { CliRuntime } from '../../../main/cliRuntime'
import { forgetAgentsInLoginShell } from '../../../main/loginShell'
import { isNewer } from '../../../main/releaseNotes'
import { runtimeToStartOn, type AgentCli } from './ownCopy'

const AVAILABILITY_FAILURE_MS = 60_000

const programGone = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'

async function programFileAt(binary: string): Promise<string | undefined> {
  try {
    const file = await fs.promises.realpath(binary)
    const { ino, mtimeMs } = await fs.promises.stat(file)
    return `${file} ${ino} ${mtimeMs}`
  } catch {
    return undefined
  }
}

export interface AgentProgramFacts {
  id: BackendId
  cli: AgentCli
  untestedNotice(version: string): string
  envItRunsIn(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv
  say(message: string): void
}

export class AgentProgram {
  binary?: string
  version?: string
  env?: NodeJS.ProcessEnv
  isKoloftsCopy = false
  newerOfTheirs?: string
  whyUnavailable?: unknown
  private probed?: { at: number; reply: BackendAvailability }
  private probing?: Promise<BackendAvailability>
  private probingForATab = false
  private probedBefore = false
  private fileProbed?: Promise<string | undefined>
  private lastNotice?: string

  constructor(private facts: AgentProgramFacts) {}

  private get cli(): AgentCli {
    return this.facts.cli
  }

  private runFromNowOn({
    binary,
    env,
    version,
    verified,
    isKoloftsCopy,
    newerOfTheirs
  }: CliRuntime): BackendAvailability {
    this.binary = binary
    this.fileProbed = programFileAt(binary)
    this.version = version
    this.env = this.facts.envItRunsIn(env)
    this.isKoloftsCopy = isKoloftsCopy
    this.newerOfTheirs = newerOfTheirs
    this.whyUnavailable = undefined
    return { id: this.facts.id, available: true, version, verified, isKoloftsCopy }
  }

  private runNothingFromNowOn(error: unknown): BackendAvailability {
    this.runNothing()
    this.whyUnavailable = error
    const { id } = this.facts
    return {
      id,
      available: false,
      reason: error instanceof Error ? error.message : `${BACKEND_LABEL[id]} CLI is unavailable.`
    }
  }

  private runNothing(): void {
    this.binary = undefined
    this.version = undefined
    this.env = undefined
    this.isKoloftsCopy = false
    this.newerOfTheirs = undefined
  }

  private probe(forATab: boolean): Promise<() => BackendAvailability> {
    const whenTooOld = forATab || !this.probedBefore
    this.probedBefore = true
    return runtimeToStartOn(this.cli, { whenTooOld, whenTakenBack: forATab }, this.facts.say).then(
      (runtime) => () => this.runFromNowOn(runtime),
      (error) => () => this.runNothingFromNowOn(error)
    )
  }

  // ADR-0066
  async availabilityForATab(): Promise<BackendAvailability> {
    const { binary, probed } = this
    const programChanged = !!binary && (await programFileAt(binary)) !== (await this.fileProbed)
    if (programChanged) this.forgetAvailability()
    const joinsALookThatWasNotForATab = !!this.probing && !this.probingForATab
    const isFine = ({ available, version }: BackendAvailability): boolean =>
      available && !(version && this.cli.takenBack(version))
    const force = !!probed && !isFine(probed.reply)
    const reply = await this.availability({ force, forATab: true })
    return isFine(reply) || !joinsALookThatWasNotForATab
      ? reply
      : this.availability({ force: true, forATab: true })
  }

  async availability(
    opts: { force?: boolean; forATab?: boolean } = {}
  ): Promise<BackendAvailability> {
    const probed = this.probed
    if (
      !opts.force &&
      probed &&
      (probed.reply.available || Date.now() - probed.at < AVAILABILITY_FAILURE_MS)
    )
      return probed.reply
    if (this.probing) return this.probing
    const look = this.probe(!!opts.forATab).then((takeUp) => {
      const wasForgottenMeanwhile = this.probing !== look
      if (wasForgottenMeanwhile) return this.availability(opts)
      this.probing = undefined
      const reply = takeUp()
      this.probed = { at: Date.now(), reply }
      return reply
    })
    this.probing = look
    this.probingForATab = !!opts.forATab
    return look
  }

  // ADR-0066
  private async updateBehind(forATab: boolean): Promise<void> {
    const due = (): boolean =>
      this.cli.runsAnotherThanWanted(this.version) && this.cli.updateIsDue(forATab)
    if (!due()) return
    const look = (): Promise<CliRuntime | undefined> => this.cli.find().catch(() => undefined)
    let there = await look()
    if (!there || !due()) return
    if (this.cli.runsAnotherThanWanted(there.version)) {
      if (!(await this.cli.update(there))) return
      there = await look()
    }
    await this.probing
    if (there && !isNewer(this.cli.minVersion, there.version))
      this.probed = { at: Date.now(), reply: this.runFromNowOn(there) }
  }

  startsATab(): () => void {
    const { version } = this
    const notice = this.noticeAbout(version)
    if (version) void this.cli.noteUsed(version)
    void this.updateBehind(true)
    return () => this.warnOnce(notice)
  }

  // ADR-0067
  async followTheTestedVersions(
    listChanged: boolean,
    agent: { isUsed(): boolean; isEnding(): boolean }
  ): Promise<void> {
    if (listChanged) this.forgetAvailability()
    const { version } = await this.availability()
    if (agent.isEnding()) return
    if (version) await this.cli.noteUsed(version)
    if (agent.isUsed()) await this.updateBehind(false)
    if (version) await this.cli.removeCopiesNobodyUses()
  }

  forgetAvailability(): void {
    if (this.probing) this.probedBefore = false
    this.probed = undefined
    this.probing = undefined
    forgetAgentsInLoginShell()
  }

  forget(): void {
    this.forgetAvailability()
    this.runNothing()
  }

  noteGone(error: unknown): void {
    if (programGone(error)) this.forget()
  }

  private noticeAbout(version: string | undefined): string | undefined {
    if (!version) return undefined
    if (this.cli.takenBack(version))
      return `${this.cli.product} ${version} has a known problem with Koloft, and a good version could not be downloaded yet. It may misbehave.`
    return this.cli.isNewerThanTested(version) ? this.facts.untestedNotice(version) : undefined
  }

  private warnOnce(notice: string | undefined): void {
    if (!notice || this.lastNotice === notice) return
    this.lastNotice = notice
    this.facts.say(notice)
  }
}
