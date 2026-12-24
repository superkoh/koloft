import path from 'path'
import { shq } from '@shared/shellQuote'
import { codexEnvironment } from './codexTransport'
import type { CliSpec } from '../../../main/cliRuntime'
import type { TestedVersions, VersionsNow } from '../../../main/testedVersions'
import { OwnCopy } from '@agents/kit/main/ownCopy'
import { agent } from '../agent'
import {
  codexInstallCommand,
  CODEX_NOT_INSTALLED,
  MIN_CODEX_VERSION,
  TESTED_CODEX_VERSION
} from '../shared/codexMinimum'

const CODEX: Omit<CliSpec, 'testedLine'> = {
  command: 'codex',
  testCommandEnv: 'KOLOFT_CODEX_CMD',
  name: 'Codex',
  cliName: 'Codex CLI',
  notInstalled: CODEX_NOT_INSTALLED,
  environment: (env) => codexEnvironment(env),
  version: /codex-cli (\d+)\.(\d+)\.(\d+)/
}

// CODEX§22
const OPENAI_SIGNS_AS_TEAM = '2DC432GLL2'

export type ListOfTestedVersions = Pick<TestedVersions, 'of'>

// CODEX§7
export const codexVersionsNow = (list: ListOfTestedVersions): VersionsNow =>
  list.of(agent.id, { tested: TESTED_CODEX_VERSION, minimum: MIN_CODEX_VERSION })

const PATH_WITH_NO_CODEX_OF_THE_PERSONS = '/usr/bin:/bin:/usr/sbin:/sbin'

export const codexOwnCopy = (userData: string, list: ListOfTestedVersions): OwnCopy =>
  new OwnCopy({
    spec: CODEX,
    minVersion: MIN_CODEX_VERSION,
    howToUpdate: 'Run "codex update"',
    // CODEX§22
    argsThatOnlyReadTheSettings: ['features', 'list'],
    versionsNow: () => codexVersionsNow(list),
    makersTeam: () => (process.env.KOLOFT_TEST_TOOL_INSTALLER ? null : OPENAI_SIGNS_AS_TEAM),
    userData,
    // CODEX§22
    programOnceComplete: (folder) => path.join(folder, 'packages/standalone/current/bin/codex'),
    download: (into, version, loginEnv) => {
      const bin = path.join(into, 'bin')
      const testInstaller = process.env.KOLOFT_TEST_TOOL_INSTALLER
      return {
        command: testInstaller
          ? `${shq(testInstaller)} ${agent.command}`
          : codexInstallCommand(version),
        env: {
          ...loginEnv,
          CODEX_HOME: into,
          CODEX_INSTALL_DIR: bin,
          PATH: `${PATH_WITH_NO_CODEX_OF_THE_PERSONS}:${bin}`
        }
      }
    }
  })
