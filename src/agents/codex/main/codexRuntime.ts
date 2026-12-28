import path from 'path'
import { codexEnvironment } from './codexTransport'
import { codexConfigFile, withoutTrust } from './codexTrust'
import { endsWell, type CliSpec } from '../../../main/cliRuntime'
import type { ListOfTestedVersions, VersionsNow } from '../../../main/testedVersions'
import { textOrNull } from '../../../main/mcpServers'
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
    canReadTheSettings: (binary, env) => endsWell(binary, ['features', 'list'], env),
    settingsACopyMayStopAt: async (env) =>
      withoutTrust((await textOrNull(codexConfigFile(env))) ?? ''),
    versionsNow: () => codexVersionsNow(list),
    makersTeam: OPENAI_SIGNS_AS_TEAM,
    userData,
    // CODEX§22
    programOnceComplete: (folder) => path.join(folder, 'packages/standalone/current/bin/codex'),
    download: (into, version, loginEnv) => {
      const bin = path.join(into, 'bin')
      return {
        command: codexInstallCommand(version),
        env: {
          ...loginEnv,
          CODEX_HOME: into,
          CODEX_INSTALL_DIR: bin,
          PATH: `${PATH_WITH_NO_CODEX_OF_THE_PERSONS}:${bin}`
        }
      }
    }
  })
