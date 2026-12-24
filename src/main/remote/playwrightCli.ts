import { PLAYWRIGHT_CLI_SESSION_PREFIX } from '@shared/browserTabEnv'
import {
  WHAT_PLAYWRIGHT_CLI_IS_ASKED,
  runPlaywrightCliOnThePagesItHad
} from '../playwrightCliReconnect'
import { dependencies } from '../../../package.json'
import {
  KOLOFT_FOLDER_IN_HOME,
  REMOTE_HOME,
  REMOTE_TABS_DIR,
  remoteBrowserAddressFile,
  remoteHeldByFile
} from './paths'

export const PLAYWRIGHT_CLI_VERSION = dependencies['@playwright/cli']

export const PLAYWRIGHT_CLI_UNDER_KOLOFT_HOME = `playwright-cli-${PLAYWRIGHT_CLI_VERSION}`
export const PLAYWRIGHT_CLI_JS_UNDER_ITS_FOLDER =
  'lib/node_modules/@playwright/cli/playwright-cli.js'

const CLI_DIR = `${REMOTE_HOME}/${PLAYWRIGHT_CLI_UNDER_KOLOFT_HOME}`
const CLI_JS = `${CLI_DIR}/${PLAYWRIGHT_CLI_JS_UNDER_ITS_FOLDER}`
export const PLAYWRIGHT_OUTPUT_IN_HOME = `${KOLOFT_FOLDER_IN_HOME}/playwright-output`
const OUTPUT_DIR = `$HOME/${PLAYWRIGHT_OUTPUT_IN_HOME}`
const NPM_GIVES_UP_ON_A_REGISTRY_IT_CANNOT_REACH_MS = 20_000
export const LISTENING = '0A'
export const LOOPBACK_IN_PROC_NET_TCP = '0100007F'

const CLI_DAEMON_CACHE = `"$([ "$(uname)" = Darwin ] && echo "$HOME/Library/Caches" || echo "\${XDG_CACHE_HOME:-$HOME/.cache}")/ms-playwright"`

// PLATFORM§17
export const THIS_TABS_PLAYWRIGHT_OUTPUT = `o="${OUTPUT_DIR}"
(umask 077; mkdir -p "$o") 2>/dev/null
for d in "$o"/*; do
  [ -d "$d" ] && [ ! -f "${REMOTE_TABS_DIR}/\${d##*/}.sh" ] || continue
  find "$d" -type f -mtime +0 -exec rm -f {} + 2>/dev/null
  find "$d" -depth -type d -empty -delete 2>/dev/null
done
PLAYWRIGHT_MCP_OUTPUT_DIR="$o/$KOLOFT_TAB_ID"; export PLAYWRIGHT_MCP_OUTPUT_DIR`

export const WHY_THERE_IS_NO_ADDRESS =
  "browser control is off in Koloft, Koloft is not connected to this machine, or this machine's sshd refuses port forwarding (AllowTcpForwarding)"
export const THE_PORT_IS_NOT_OURS =
  "koloft: the Workbench browser's port on this machine is not held by Koloft's ssh connection right now (it dropped); try again once Koloft is connected"

export const exportTheAddressIn = (
  variable: string
): string => `PLAYWRIGHT_MCP_CDP_ENDPOINT="$${variable}"; PLAYWRIGHT_MCP_ALLOW_UNRESTRICTED_FILE_ACCESS=1
  export PLAYWRIGHT_MCP_CDP_ENDPOINT PLAYWRIGHT_MCP_ALLOW_UNRESTRICTED_FILE_ACCESS`

// PLATFORM§17 PLATFORM§33 CODEX§26
export const MACHINE_PLAYWRIGHT_CLI = `#!/bin/sh
writable() { mkdir -p "$1" 2>/dev/null && touch "$1/.koloft-writable.$$" 2>/dev/null && rm -f "$1/.koloft-writable.$$"; }
refuse_unwritable() {
  echo "koloft: playwright-cli did not run: this command cannot write $1, which it needs to reach a browser. Run this playwright-cli command as a command of its own, with nothing else in the same command." >&2
  exit 1
}
can_start_a_daemon() {
  for d in ${CLI_DAEMON_CACHE} "${REMOTE_HOME}"; do writable "$d" || refuse_unwritable "$d"; done
}
[ -f "${CLI_JS}" ] || writable "${REMOTE_HOME}" || refuse_unwritable "${REMOTE_HOME}"
if [ ! -f "${CLI_JS}" ] && command -v npm >/dev/null 2>&1; then
  printf '[Koloft] %s\\n' "installing playwright-cli ${PLAYWRIGHT_CLI_VERSION}, which drives the Workbench browser (about 20 MB, once)" >&2
  pw_dir="${CLI_DIR}.$$"
  if npm install -g --prefix "$pw_dir" --no-audit --no-fund --update-notifier=false --loglevel=error --fetch-retries=0 --fetch-timeout=${NPM_GIVES_UP_ON_A_REGISTRY_IT_CANNOT_REACH_MS} "@playwright/cli@${PLAYWRIGHT_CLI_VERSION}" </dev/null >&2; then
    ln -s "$pw_dir" "${CLI_DIR}" 2>/dev/null || rm -rf "$pw_dir"
  else
    rm -rf "$pw_dir"
  fi
fi
[ -f "${CLI_JS}" ] || { echo "koloft: playwright-cli could not be installed on this machine (it needs npm and the npm registry)" >&2; exit 1; }
${WHAT_PLAYWRIGHT_CLI_IS_ASKED}
case "$subcommand" in
open|attach) can_start_a_daemon ;;
esac
NO_UPDATE_NOTIFIER=1; export NO_UPDATE_NOTIFIER
${THIS_TABS_PLAYWRIGHT_OUTPUT}
PLAYWRIGHT_CLI_SESSION="${PLAYWRIGHT_CLI_SESSION_PREFIX}$KOLOFT_TAB_ID"; export PLAYWRIGHT_CLI_SESSION
held_by="$(cat "${remoteHeldByFile('$KOLOFT_TAB_ID')}" 2>/dev/null)"
a="$(cat "${remoteBrowserAddressFile('${held_by:-$KOLOFT_TAB_ID}')}" 2>/dev/null)"
tcp="\${KOLOFT_TEST_PROC_NET_TCP:-/proc/net/tcp}"
if [ -n "$a" ] && [ -r "$tcp" ]; then
  p="\${a#ws://127.0.0.1:}"; p="\${p%%/*}"
  awk -v l="${LOOPBACK_IN_PROC_NET_TCP}:$(printf '%04X' "$p")" -v u="$(id -u)" '$2 == l && $4 == "${LISTENING}" && $8 == u { f = 1 } END { exit !f }' "$tcp" || {
    echo "${THE_PORT_IS_NOT_OURS}" >&2
    a=""; told=1
  }
fi
unset PLAYWRIGHT_MCP_CDP_ENDPOINT PLAYWRIGHT_MCP_ALLOW_UNRESTRICTED_FILE_ACCESS
if [ -n "$a" ]; then
  ${exportTheAddressIn('a')}
elif [ -z "$told" ]; then
  echo "koloft: this session has no way to the Workbench browser right now: ${WHY_THERE_IS_NO_ADDRESS}" >&2
fi
cli() { node "${CLI_JS}" "$@"; }
${runPlaywrightCliOnThePagesItHad({
  cliCache: CLI_DAEMON_CACHE,
  beforeConnecting: 'can_start_a_daemon',
  koloftIsAway: '[ -n "$told$PLAYWRIGHT_MCP_CDP_ENDPOINT" ]'
})}
exec node "${CLI_JS}" "$@"
`
