import path from 'path'
import { shq } from '@shared/shellQuote'
import { codexEnvironment } from './codexTransport'
import type { CliSpec } from '../../../main/cliRuntime'
import { OwnCopy } from '@agents/kit/main/ownCopy'
import { agent } from '../agent'
import {
  codexInstallCommand,
  CODEX_NOT_INSTALLED,
  MIN_CODEX_VERSION,
  testedCodexVersion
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

const PATH_WITH_NO_CODEX_OF_THE_PERSONS = '/usr/bin:/bin:/usr/sbin:/sbin'

export const codexOwnCopy = (userData: string): OwnCopy =>
  new OwnCopy({
    spec: CODEX,
    minVersion: MIN_CODEX_VERSION,
    howToUpdate: 'Run "codex update"',
    // CODEX§22
    argsThatOnlyReadTheSettings: ['features', 'list'],
    // CODEX§7
    testedVersion: testedCodexVersion,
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
