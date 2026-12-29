import path from 'path'
import { shq } from '@shared/shellQuote'
import type { CliSpec } from '../../../main/cliRuntime'
import type { ListOfTestedVersions, VersionsNow } from '../../../main/testedVersions'
import { shippedNode } from '../../../main/shippedFiles'
import { OwnCopy } from '@agents/kit/main/ownCopy'
import { agent } from '../agent'
import { MIN_CLAUDE_VERSION, TESTED_CLAUDE_VERSION } from './claudeMinimum'

export const CLAUDE_NOT_INSTALLED = 'Not installed'

const CLAUDE: Omit<CliSpec, 'testedLine'> = {
  command: 'claude',
  testCommandEnv: 'KOLOFT_CLAUDE_CMD',
  name: 'Claude Code',
  cliName: 'Claude Code',
  notInstalled: CLAUDE_NOT_INSTALLED,
  environment: (env) => env,
  version: /(\d+)\.(\d+)\.(\d+)/
}

// CC§44
export const ANTHROPIC_SIGNS_AS_TEAM = 'Q6L2SF6YDW'
export const CLAUDE_RELEASES = 'https://downloads.claude.ai/claude-code-releases'

// CC§16
export const claudeVersionsNow = (list: ListOfTestedVersions): VersionsNow =>
  list.of(agent.id, { tested: TESTED_CLAUDE_VERSION, minimum: MIN_CLAUDE_VERSION })

const UNPACK_ZSTD_JS = `require('stream').pipeline(process.stdin, require('zlib').createZstdDecompress(), process.stdout, (e) => { if (e) throw e })`

// CC§44
const downloadCommand = (version: string): string => `set -e
unpacking="$KOLOFT_COPY_FOLDER/unpacking"
rm -rf "$unpacking"
mkdir "$unpacking"
curl -fsSL -o "$unpacking/app.tar.zst" ${shq(`${CLAUDE_RELEASES}/${version}/darwin-${process.arch}/claude.app.tar.zst`)}
NODE_OPTIONS= ${shq(shippedNode())} -e ${shq(UNPACK_ZSTD_JS)} < "$unpacking/app.tar.zst" | /usr/bin/tar -xf - -C "$unpacking"
rm -rf "$KOLOFT_COPY_FOLDER/claude.app"
mv "$unpacking/claude.app" "$KOLOFT_COPY_FOLDER/claude.app"
rm -rf "$unpacking"`

export const claudeOwnCopy = (userData: string, list: ListOfTestedVersions): OwnCopy =>
  new OwnCopy({
    spec: CLAUDE,
    minVersion: MIN_CLAUDE_VERSION,
    howToUpdate: 'Run "claude update"',
    canReadTheSettings: async () => true,
    settingsACopyMayStopAt: async () => null,
    versionsNow: () => claudeVersionsNow(list),
    makersTeam: ANTHROPIC_SIGNS_AS_TEAM,
    userData,
    programOnceComplete: (folder) => path.join(folder, 'claude.app/Contents/MacOS/claude'),
    download: (into, version, loginEnv) => ({
      command: `exec /bin/bash -o pipefail -c ${shq(downloadCommand(version))}`,
      env: { ...loginEnv, KOLOFT_COPY_FOLDER: into }
    })
  })
