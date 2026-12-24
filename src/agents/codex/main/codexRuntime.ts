import fs from 'fs'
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

// CODEX§22
function newestIn(folder: string): { binary: string; version: string } | undefined {
  try {
    const release = fs.realpathSync(path.join(folder, 'packages', 'standalone', 'current'))
    return {
      binary: path.join(release, 'bin', 'codex'),
      version: path.basename(release).split('-')[0]
    }
  } catch {
    return undefined
  }
}

const PATH_WITH_NO_CODEX_OF_THE_PERSONS = '/usr/bin:/bin:/usr/sbin:/sbin'

export const codexOwnCopy = (folder: string): OwnCopy =>
  new OwnCopy({
    spec: CODEX,
    minVersion: MIN_CODEX_VERSION,
    howToUpdate: 'Run "codex update"',
    // CODEX§7
    testedVersion: testedCodexVersion,
    folder,
    newestIn,
    // CODEX§22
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
