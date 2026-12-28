import type { BackendId } from '@shared/types'
import { NO_USABLE_ACCOUNT, SHIM_FOUND_NO_ACCOUNT_EXIT } from '@shared/accountUsage'
import { KOLOFT_IS_RUNNING, NEWID_FN } from '../../../main/openShimScript'
import { A_BACKGROUND_COPY_RUNS_THIS } from '@core/agent/registry'
import { TAB_PASS_ENV } from '../../../main/tabPass'
import { PICKED_SECRET_FILE_PREFIX } from '../../../main/pickRequests'

export function utilTerminalRefusal(agent: string, nonInteractiveExamples: string): string {
  return `    printf '⛔ Koloft — this is a Koloft terminal, not an agent surface.\\n' >&2
    printf '   %s\\n' "Start interactive ${agent} from the sidebar's ＋ (⌘N)." >&2
    printf '   %s\\n' 'Non-interactive use is fine: ${nonInteractiveExamples} · …' >&2
    exit 1`
}

const HELP_OR_VERSION = '-h|--help|-V|--version'
const PICK_AND_ITS_SECRET_WAIT_AT_LEAST_S = 8

export function utilTerminalRefusesInteractive(
  label: string,
  flagsFollowedByAValue: string,
  subcommandsWithoutATui: string,
  hint: string,
  flagsWithoutATui = HELP_OR_VERSION
): string {
  return `if [ "$KOLOFT_UTIL" = "1" ]; then
  utilok=0
  valflag=0
  sub=""
  for a in "$@"; do
    if [ "$valflag" = "1" ]; then
      valflag=0
      continue
    fi
    case "$a" in
      ${flagsWithoutATui}) utilok=1 ;;
      ${flagsFollowedByAValue}) valflag=1 ;;
      -*) ;;
      *) [ -z "$sub" ] && sub="$a" ;;
    esac
  done
  case "$sub" in
    ${subcommandsWithoutATui}) utilok=1 ;;
  esac
  if [ "$utilok" = "0" ]; then
${utilTerminalRefusal(label, hint)}
  fi
fi`
}

// ADR-0030
export const PICK_ACCOUNT_FNS = `refuse() { echo "koloft: $1" >&2; exit ${SHIM_FOUND_NO_ACCOUNT_EXIT}; }
pick_field() { printf '%s\\n' "$pjson" | sed -n 's/.*"'"$1"'":"\\([^"]*\\)".*/\\1/p'; }
pick_account() {
  if ${A_BACKGROUND_COPY_RUNS_THIS}; then
    refuse "$1 did not start: this session is a copy that runs in the background, and the account would be noted for the tab of another session. Run it in an ordinary session."
  fi
  [ -n "$KOLOFT_PICK_DIR" ] && [ -n "$KOLOFT_TAB_ID" ] && ${KOLOFT_IS_RUNNING} ||
    refuse "$1 runs here only inside a Koloft tab, on an account from Settings ▸ Accounts."
  pickid="$(newid)"
  [ -n "$pickid" ] || pickid="$$-$(date +%s)"
  preq="$KOLOFT_PICK_DIR/req-$pickid.json"
  pres="$KOLOFT_PICK_DIR/res-$pickid.json"
  ptokf="$KOLOFT_PICK_DIR/${PICKED_SECRET_FILE_PREFIX}$pickid"
  pasked="$(date +%s)"
  printf '{"tabId":"%s","pass":"%s","ts":%s,"backend":"%s"}\\n' "$KOLOFT_TAB_ID" "$${TAB_PASS_ENV}" "$pasked" "$1" > "$preq" 2>/dev/null
  plast=$((pasked + ${PICK_AND_ITS_SECRET_WAIT_AT_LEAST_S}))
  while [ ! -f "$pres" ]; do
    pnow="$(date +%s)"
    [ "$pnow" -ge "$pasked" ] && [ "$pnow" -le "$plast" ] || break
    sleep 0.05
  done
  pjson="$(cat "$pres" 2>/dev/null)"
  ptok="$(cat "$ptokf" 2>/dev/null)"
  rm -f "$preq" "$pres" "$ptokf" 2>/dev/null
  pacct="$(pick_field account)"
  if [ -z "$pacct" ]; then
    [ -z "$pjson" ] && refuse "picking an account took too long. Try again."
    prefused="$(pick_field refused)"
    [ -n "$prefused" ] && refuse "$prefused"
    refuse "$2"
  fi
}`

export interface ToolTerminalAccount {
  reachesTheModel: string
  useIt: string
}

export function utilTerminalAccountPick(
  bin: BackendId,
  { reachesTheModel, useIt }: ToolTerminalAccount
): string {
  return `if [ "$KOLOFT_UTIL" = "1" ]; then
  pick=0
  ${reachesTheModel}
  for a in "$@"; do case "$a" in ${HELP_OR_VERSION}) pick=0 ;; esac; done
  if [ "$pick" = "1" ]; then
${NEWID_FN}
${PICK_ACCOUNT_FNS}
    pick_account ${bin} "${NO_USABLE_ACCOUNT[bin]}"
    phome="$(pick_field home)"
    ${useIt}
    pbanner="$(pick_field banner)"
    pwarn="$(pick_field warning)"
    [ -n "$pbanner" ] && printf '%s\\n' "$pbanner" >&2
    [ -n "$pwarn" ] && printf '%s\\n' "$pwarn" >&2
  fi
fi
`
}
