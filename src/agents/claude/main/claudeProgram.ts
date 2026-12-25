import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'
import type { BackendAvailability } from '@shared/types'
import { AgentProgram } from '@agents/kit/main/agentProgram'
import type { OwnCopy } from '@agents/kit/main/ownCopy'
import { LoginShellError } from '../../../main/loginShell'
import { agent } from '../agent'
import { forgetClaudeProbe, probeClaude } from './claudeProbe'
import {
  CLAUDE_NOT_INSTALLED,
  claudeOwnCopy,
  claudeVersionsNow,
  type ListOfTestedVersions
} from './claudeRuntime'

export interface ClaudeForATab {
  koloftsCopy?: { binary: string; updatesPlugins: boolean }
  toldInTheTab?: string
}

const PRODUCT = 'Claude Code'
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
        `${PRODUCT} ${version} is newer than the version Koloft was tested with. It may misbehave.`,
      envItRunsIn: (env) => env,
      say: d.say
    })
  }

  // ADR-0067
  private get mayRunItsCopy(): boolean {
    return claudeVersionsNow(this.d.list).isListed
  }

  private get shellFailure(): LoginShellError | undefined {
    const { whyUnavailable } = this.program
    const cause = whyUnavailable instanceof Error ? whyUnavailable.cause : undefined
    return cause instanceof LoginShellError ? cause : undefined
  }

  async availability(): Promise<BackendAvailability> {
    if (this.mayRunItsCopy) {
      const reply = await this.program.availability()
      const { shellFailure } = this
      const mayBeInstalled = shellFailure && shellFailure.reason !== 'exited'
      return mayBeInstalled ? { id: agent.id, available: true } : reply
    }
    const { found } = await probeClaude()
    return {
      id: agent.id,
      available: found,
      reason: found ? undefined : CLAUDE_NOT_INSTALLED
    }
  }

  async isInstalled(): Promise<boolean> {
    const { available, reason } = await this.availability()
    return available || reason !== CLAUDE_NOT_INSTALLED
  }

  forgetAvailability(): void {
    this.program.forgetAvailability()
    forgetClaudeProbe()
  }

  async forATabIn(folder: string): Promise<ClaudeForATab> {
    if (!this.mayRunItsCopy) return THE_PERSONS_OWN
    const { available, reason } = await this.program.availabilityForATab()
    if (!available) {
      if (this.shellFailure) return THE_PERSONS_OWN
      throw new Error(reason)
    }
    const { binary, version, env, isKoloftsCopy, newerOfTheirs } = this.program
    this.program.startsATab()()
    if (!isKoloftsCopy || !binary || !version) return THE_PERSONS_OWN
    const settings = await readSettingsWith(binary, folder, env)
    if (newerOfTheirs && !settings?.areAllValid)
      return {
        toldInTheTab: `This tab runs your own ${PRODUCT} ${newerOfTheirs}. Koloft is tested with ${version}, but that version cannot read all of your settings.`
      }
    return {
      koloftsCopy: { binary, updatesPlugins: !!settings?.keepUpdatesOn },
      toldInTheTab:
        newerOfTheirs && this.isFirstTold(version)
          ? `Koloft runs ${PRODUCT} ${version}, the version it is tested with. Your own is ${newerOfTheirs}, so models and features that are new in it may be missing here.`
          : undefined
    }
  }

  private isFirstTold(version: string): boolean {
    const mark = path.join(this.cli.folderOf(version), 'told-theirs-is-newer')
    try {
      fs.writeFileSync(mark, '', { flag: 'wx' })
      return true
    } catch {
      return false
    }
  }

  async envForAOneShot(): Promise<Record<string, string>> {
    if (!this.mayRunItsCopy) return {}
    await this.program.availability()
    const { binary, env, isKoloftsCopy, newerOfTheirs } = this.program
    if (!binary || !isKoloftsCopy) return {}
    if (newerOfTheirs && !(await readSettingsWith(binary, os.tmpdir(), env))?.areAllValid) return {}
    return { KOLOFT_CLAUDE_PROGRAM: binary, DISABLE_AUTOUPDATER: '1' }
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
