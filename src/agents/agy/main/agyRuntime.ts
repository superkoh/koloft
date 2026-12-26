import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'
import { shq } from '@shared/shellQuote'
import { minorLineOf, resolveCliRuntime, type CliSpec } from '../../../main/cliRuntime'
import type { ListOfTestedVersions, VersionsNow } from '../../../main/testedVersions'
import { OwnCopy, type AgentCli } from '@agents/kit/main/ownCopy'
import { agent } from '../agent'
import { AGY_NOT_INSTALLED } from '../shared/agyInstaller'
import {
  AGY_FILE_CREDENTIALS,
  agySettingsFile,
  settingsTabsRunOn,
  withoutAnotherAccountsSignIn
} from './agyAccounts'
import { AGY_UPDATE_TIMEOUT_MS, MIN_AGY_VERSION, TESTED_AGY_VERSION } from './agyMinimum'
import { AGY_APP_DIR, ownersGeminiDir } from './agyStore'

// AGY§1 AGY§3
const AGY: Omit<CliSpec, 'testedLine'> = {
  command: 'agy',
  testCommandEnv: 'KOLOFT_AGY_CMD',
  name: 'Antigravity',
  cliName: 'Antigravity CLI',
  notInstalled: AGY_NOT_INSTALLED,
  environment: withoutAnotherAccountsSignIn,
  version: /^(\d+)\.(\d+)\.(\d+)/m,
  installedOffPath: (env) => path.join(env.HOME || '', '.local', 'bin', 'agy')
}

// AGY§43
const GOOGLE_SIGNS_AS_TEAM = 'EQHXZ8M8AV'
const RELEASES = 'https://github.com/google-antigravity/antigravity-cli/releases/download'

// AGY§3 AGY§43
export const NEVER_UPDATES_ITSELF = { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }

// AGY§43
const downloadCommand = (version: string): string => `set -e
unpacking="$KOLOFT_COPY_FOLDER/unpacking"
rm -rf "$unpacking"
mkdir "$unpacking"
curl -fsSL -o "$unpacking/agy.tar.gz" ${shq(`${RELEASES}/${version}/agy_cli_mac_${process.arch}.tar.gz`)}
/usr/bin/tar -xzf "$unpacking/agy.tar.gz" -C "$unpacking"
mv -f "$unpacking/antigravity" "$KOLOFT_COPY_FOLDER/agy"
rm -rf "$unpacking"`

// AGY§43
const WITH_NOTHING_SENT_OUT = '(version 1)(allow default)(deny network-outbound (remote ip "*:*"))'
const SETTINGS_ARE_READ_WITHIN_MS = 8000

// AGY§43
async function canReadSettings(
  binary: string,
  env: NodeJS.ProcessEnv,
  settings: string
): Promise<boolean> {
  const gemini = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'koloft-agy-settings-'))
  const log = path.join(gemini, 'agy.log')
  try {
    fs.mkdirSync(path.join(gemini, AGY_APP_DIR))
    fs.writeFileSync(agySettingsFile(gemini), settings, { mode: 0o600 })
    await new Promise<void>((ended) => {
      execFile(
        '/usr/bin/sandbox-exec',
        [
          '-p',
          WITH_NOTHING_SENT_OUT,
          binary,
          `--gemini_dir=${gemini}`,
          `--log-file=${log}`,
          'models'
        ],
        {
          env: { ...env, ...AGY_FILE_CREDENTIALS, ...NEVER_UPDATES_ITSELF },
          timeout: SETTINGS_ARE_READ_WITHIN_MS
        },
        () => ended()
      ).stdin?.end()
    })
    const said = fs.readFileSync(log, 'utf8')
    return (
      said.includes('CLI settings initialized') && !said.includes('failed to load cli settings')
    )
  } catch {
    return false
  } finally {
    await fs.promises.rm(gemini, { recursive: true, force: true }).catch(() => {})
  }
}

async function canReadTheSettingsTabsRunOn(
  userData: string,
  binary: string,
  env: NodeJS.ProcessEnv
): Promise<boolean> {
  const everyTabs = settingsTabsRunOn(userData, ownersGeminiDir(env))
  const read = await Promise.all(everyTabs.map((s) => canReadSettings(binary, env, s)))
  return read.every(Boolean)
}

export const agyVersionsNow = (list: ListOfTestedVersions): VersionsNow =>
  list.of(agent.id, { tested: TESTED_AGY_VERSION, minimum: MIN_AGY_VERSION })

const agyOwnCopy = (userData: string, list: ListOfTestedVersions): OwnCopy =>
  new OwnCopy({
    spec: AGY,
    minVersion: MIN_AGY_VERSION,
    howToUpdate: 'Run "agy update"',
    canReadTheSettings: (binary, env) => canReadTheSettingsTabsRunOn(userData, binary, env),
    settingsFileToWatch: (env) => agySettingsFile(ownersGeminiDir(env)),
    versionsNow: () => agyVersionsNow(list),
    makersTeam: GOOGLE_SIGNS_AS_TEAM,
    userData,
    programOnceComplete: (folder) => path.join(folder, 'agy'),
    download: (into, version, loginEnv) => ({
      command: downloadCommand(version),
      env: { ...loginEnv, KOLOFT_COPY_FOLDER: into }
    })
  })

// AGY§3
function thePersonsOwnAgy(copy: OwnCopy): AgentCli {
  const testedLine = minorLineOf(TESTED_AGY_VERSION)
  let updateTried = false
  return {
    product: copy.product,
    minVersion: copy.minVersion,
    howToUpdate: copy.howToUpdate,
    updatingNow: 'Updating it now…',
    find: () => resolveCliRuntime({ ...AGY, testedLine }),
    updateIsDue: () => !updateTried,
    runsAnotherThanWanted: () => false,
    isNewerThanTested: (version) => copy.isNewerThanTested(version),
    takenBack: () => false,
    noteUsed: async () => {},
    removeCopiesNobodyUses: () => copy.removeCopiesNobodyUses(),
    update: ({ binary, env }) => {
      updateTried = true
      return new Promise((tried) =>
        execFile(binary, ['update'], { env, timeout: AGY_UPDATE_TIMEOUT_MS }, () => tried(true))
      )
    }
  }
}

// ADR-0066 ADR-0067
export function agyCli(userData: string, list: ListOfTestedVersions): () => AgentCli {
  const copy = agyOwnCopy(userData, list)
  const theirs = thePersonsOwnAgy(copy)
  return () => (agyVersionsNow(list).isListed ? copy : theirs)
}
