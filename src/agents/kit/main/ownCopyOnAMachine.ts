import { OWN_COPY_SUFFIX, type OwnCopyWanted } from '../../../main/remote/ownCopy'
import { remoteTabPath } from '../../../main/remote/paths'
import type { VersionsNow } from '../../../main/testedVersions'
import { thatTheirsIsNewer } from './ownCopy'

// ADR-0067
export const wantedOnAMachine = ({
  wanted,
  isListed,
  allTakenBack
}: VersionsNow): OwnCopyWanted | undefined =>
  isListed ? { version: wanted, takenBack: allTakenBack } : undefined

export const theirsRunsAsTheCopyCannotReadAllSettings = (
  product: string,
  theirs: string,
  ours: string
): string =>
  `This tab runs your own ${product} ${theirs}. Koloft is tested with ${ours}, but that version cannot read all of your settings.`

const A_LOOK_AT_THE_SETTINGS_TAKES_AT_MOST_S = 8
export const NO_NETWORK = 'http://127.0.0.1:9'

export const COPY = 'koloft_copy'
export const TOLD = 'koloft_told'
const COPY_CHOSEN_VERSION = '$koloft_ours'
const THEIRS = '$koloft_theirs'

export const alsoTell = (words: string): string => `${TOLD}="$${TOLD}\${${TOLD}:+ }"${words}`

export interface ChosenCopy {
  product: string
  tabId: string
  tellThatTheirsIsNewer: boolean
  beforeTheLook: string
  cannotReadTheSettings: string
}

// ADR-0066
export function takeTheChosenCopy(c: ChosenCopy): string {
  const chosen = `"${remoteTabPath(c.tabId)}${OWN_COPY_SUFFIX}"`
  const { words, markOnceTold } = thatTheirsIsNewer(
    c.product,
    COPY_CHOSEN_VERSION,
    THEIRS,
    '$koloft_folder'
  )
  const cannotRead = theirsRunsAsTheCopyCannotReadAllSettings(
    c.product,
    THEIRS,
    COPY_CHOSEN_VERSION
  )
  return `{ read -r ${COPY}; read -r koloft_theirs; read -r ${TOLD}; } < ${chosen}; rm -f ${chosen}
if [ -n "$${COPY}" ]; then
  koloft_folder=\${${COPY}%/*}; koloft_ours=\${koloft_folder##*/}
  koloft_limited() {
    if command -v timeout >/dev/null 2>&1; then timeout -s KILL ${A_LOOK_AT_THE_SETTINGS_TAKES_AT_MOST_S} "$@"
    else perl -e '$s = shift; $p = fork; if (!$p) { exec @ARGV; exit 127 } $SIG{ALRM} = sub { kill "KILL", $p }; alarm $s; waitpid $p, 0; exit($? ? 1 : 0)' ${A_LOOK_AT_THE_SETTINGS_TAKES_AT_MOST_S} "$@"; fi
  }
${c.beforeTheLook}
  if [ -n "$koloft_theirs" ]; then
    if ${c.cannotReadTheSettings}; then
      ${COPY}=
      ${alsoTell(`"${cannotRead}"`)}
${c.tellThatTheirsIsNewer ? `    elif mkdir "${markOnceTold}" 2>/dev/null; then\n      ${alsoTell(`"${words}"`)}\n` : ''}    fi
  fi
fi
`
}
