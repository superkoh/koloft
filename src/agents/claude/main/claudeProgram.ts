import os from 'os'
import { execFile } from 'child_process'
import type { BackendAvailability } from '@shared/types'
import { AgentProgram } from '@agents/kit/main/agentProgram'
import { thatTheirsIsNewer, type OwnCopy, type ToldOnce } from '@agents/kit/main/ownCopy'
import { isNewer } from '../../../main/releaseNotes'
import type { OwnCopyWanted } from '../../../main/remote/ownCopy'
import type { ListOfTestedVersions } from '../../../main/testedVersions'
import { agent } from '../agent'
import { forgetClaudeProbe, probeClaude } from './claudeProbe'
import { CLAUDE_NOT_INSTALLED, claudeOwnCopy, claudeVersionsNow } from './claudeRuntime'

export const theirsRunsAsTheCopyCannotReadAllSettings = (
  product: string,
  theirs: string,
  ours: string
): string =>
  `This tab runs your own ${product} ${theirs}. Koloft is tested with ${ours}, but that version cannot read all of your settings.`

export interface ClaudeForATab {
  mayMoveFiles?: boolean
  koloftsCopy?: { binary: string; updatesPlugins: boolean }
  toldInTheTab?: string
  toldToThePersonOnce?: ToldOnce
}

const THE_PERSONS_OWN: ClaudeForATab = {}

// CC§44
const ONLY_READS_FILES = '(version 1)(allow default)(deny network* process-fork file-write*)'
const PATH_WITH_NO_KEYCHAIN_TOOL = '/bin'
const DOCTOR_ANSWERS_WITHIN_MS = 8000

interface SettingsAsTheCopyReadsThem {
  areAllValid: boolean
  keepUpdatesOn: boolean
}

// CC§44
function readSettingsWith(
  binary: string,
  folder: string,
  env: NodeJS.ProcessEnv | undefined
): Promise<SettingsAsTheCopyReadsThem | undefined> {
  return new Promise((read) => {
    const doctor = execFile(
      '/usr/bin/sandbox-exec',
      ['-p', ONLY_READS_FILES, binary, 'doctor'],
      {
        cwd: folder,
        env: { ...env, PATH: PATH_WITH_NO_KEYCHAIN_TOOL },
        timeout: DOCTOR_ANSWERS_WITHIN_MS,
        encoding: 'utf8'
      },
      (error, said) => {
        const updates = /^Auto-updates: (\w+)/m.exec(said)?.[1]
        if (error || !updates) return read(undefined)
        read({
          areAllValid: !/^Invalid settings$/m.test(said),
          keepUpdatesOn: updates === 'enabled'
        })
      }
    )
    doctor.stdin?.end()
  })
}

interface TheCopyInAFolder {
  binary: string
  version: string
  newerOfTheirs?: string
  givesWayToTheirs: boolean
  updatesPlugins: boolean
}

// ADR-0066
export class ClaudeProgram {
  private cli: OwnCopy
  private program: AgentProgram

  constructor(
    private d: { userData: string; list: ListOfTestedVersions; say(message: string): void }
  ) {
    this.cli = claudeOwnCopy(d.userData, d.list)
    this.program = new AgentProgram({
      id: agent.id,
      cli: this.cli,
      untestedNotice: (version) =>
        `${this.cli.product} ${version} is newer than the version Koloft was tested with. It may misbehave.`,
      envItRunsIn: (env) => env,
      firstLookMayWaitForADownload: false,
      say: d.say
    })
  }

  // ADR-0067
  private get mayRunItsCopy(): boolean {
    return claudeVersionsNow(this.d.list).isListed
  }

  private get couldNotTell(): boolean {
    const { whyNone } = this.program
    return whyNone === 'shell-failed' || whyNone === 'shell-exited' || whyNone === 'version-unread'
  }

  async availability(): Promise<BackendAvailability> {
    if (this.mayRunItsCopy) {
      const reply = await this.program.availability()
      const { whyNone } = this.program
      const isMissing = whyNone === 'not-installed' || whyNone === 'shell-exited'
      return reply.available || isMissing ? reply : { id: agent.id, available: true }
    }
    const { found } = await probeClaude()
    return {
      id: agent.id,
      available: found,
      reason: found ? undefined : CLAUDE_NOT_INSTALLED
    }
  }

  async isInstalled(): Promise<boolean> {
    return (await this.availability()).available
  }

  forgetAvailability(): void {
    this.program.forgetAvailability()
    forgetClaudeProbe()
  }

  private async theCopyIn(folder: string): Promise<TheCopyInAFolder | undefined> {
    const { runs } = this.program
    if (!runs?.isKoloftsCopy) return undefined
    const { binary, version, env, theirs } = runs
    const settings = await readSettingsWith(binary, folder, env)
    const newerOfTheirs = theirs && isNewer(theirs.version, version) ? theirs.version : undefined
    return {
      binary,
      version,
      newerOfTheirs,
      givesWayToTheirs:
        !!newerOfTheirs && !settings?.areAllValid && !this.cli.takenBack(newerOfTheirs),
      updatesPlugins: !!settings?.keepUpdatesOn
    }
  }

  async forATabIn(folder: string): Promise<ClaudeForATab> {
    if (!this.mayRunItsCopy) return THE_PERSONS_OWN
    await this.program.lookAgainIfAFileChanged()
    await this.program.availability()
    if (this.couldNotTell) return THE_PERSONS_OWN
    const { available, reason } = await this.program.availabilityForATab()
    if (this.couldNotTell) return THE_PERSONS_OWN
    if (!available) this.program.forgetAvailability()
    if (!available) throw new Error(reason)
    this.program.startsATab()()
    const copy = await this.theCopyIn(folder)
    if (!copy) return THE_PERSONS_OWN
    const { product } = this.cli
    const { binary, version, newerOfTheirs, givesWayToTheirs, updatesPlugins } = copy
    if (givesWayToTheirs)
      return {
        toldInTheTab: theirsRunsAsTheCopyCannotReadAllSettings(product, newerOfTheirs!, version)
      }
    return {
      koloftsCopy: { binary, updatesPlugins },
      toldToThePersonOnce: newerOfTheirs
        ? thatTheirsIsNewer(product, version, newerOfTheirs, this.cli.folderOf(version))
        : undefined
    }
  }

  // ADR-0067
  wantedOnAMachine(): OwnCopyWanted | undefined {
    const { wanted, isListed, allTakenBack } = claudeVersionsNow(this.d.list)
    return isListed ? { version: wanted, takenBack: allTakenBack } : undefined
  }

  async envForAOneShot(): Promise<Record<string, string>> {
    if (!this.mayRunItsCopy) return {}
    await this.program.lookAgainIfAFileChanged()
    await this.program.availability()
    const copy = await this.theCopyIn(os.tmpdir())
    return copy && !copy.givesWayToTheirs
      ? { KOLOFT_CLAUDE_PROGRAM: copy.binary, DISABLE_AUTOUPDATER: '1' }
      : {}
  }

  // ADR-0067
  async followTheTestedVersions(
    listChanged: boolean,
    claude: { isUsed(): boolean; isEnding(): boolean }
  ): Promise<void> {
    if (this.mayRunItsCopy) return this.program.followTheTestedVersions(listChanged, claude)
    if (listChanged) this.program.forgetAvailability()
    await this.cli.removeCopiesNobodyUses()
  }
}
