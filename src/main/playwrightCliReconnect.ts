import { ENDPOINT_ALREADY_HAS_A_CLIENT } from '@shared/browserTabEnv'
import { shq } from '@shared/shellQuote'

const CONNECTING_TAKES_AT_MOST_S = 35

const LIST_OF_OPEN_TABS = '^- [0-9]+: '

const INDEX_OF_THE_PAGE_USED_LAST_WHEN_ALL_OTHERS_ARE_WHERE_THEY_WERE = `
function address(line) { sub(/^.*\\]\\(/, "", line); return line }
/${LIST_OF_OPEN_TABS}/ {
  if (before) { if (!($2 + 0 in was)) wasOpen++; was[$2 + 0] = address($0); if ($3 == "(current)") used = $2 + 0 }
  else { if (!($2 + 0 in is)) isOpen++; is[$2 + 0] = address($0) }
}
/^- Page URL: about:blank/ { if (!before) isBlank = 1 }
END {
  if ((wasOpen ? wasOpen : 1) != (isOpen ? isOpen : 1)) exit 1
  if (!isOpen && isBlank) exit 1
  for (i in was) if (i in is && i != used && was[i] != is[i]) exit 1
  print used + 0
}`

const LINK_HAD_CLOSED =
  "this session's link to the Workbench browser had closed (Koloft was restarted, or its connection dropped)"

const THE_LINK_IS_BACK = `koloft: ${LINK_HAD_CLOSED} and is open again. Its pages may have loaded again since your last command, so element refs from an earlier snapshot are no longer good.`

const OLD_REFS_ARE_NO_LONGER_GOOD = `${LINK_HAD_CLOSED}, so element refs from an earlier snapshot are no longer good. Take a new playwright-cli snapshot and use its refs.`

const KOLOFT_IS_AWAY =
  'the Workbench browser does not answer, as Koloft is closed or still starting. Your pages come back with it: run this command again then, and do not run playwright-cli open, which would take you off your page.'

const ANOTHER_TOOL_HAS_THE_BROWSER =
  'another tool of this session drives the Workbench browser now, such as Playwright MCP. Use one of the two.'

const WHICH_PAGE_IS_NOT_CERTAIN =
  'your pages are not as you left them, so which one you used last is not certain. Pick it with playwright-cli tab-select <number>, or open it again with playwright-cli tab-new <address>, then run this command again:'

const THE_PAGE_IN_USE_COULD_NOT_BE_NOTED =
  'koloft: this command could not write down which page you are on now, so after a Koloft restart you may be taken to another one. Run playwright-cli tab-select as a command of its own, with nothing else in the same command.'

export const WHAT_PLAYWRIGHT_CLI_IS_ASKED = `subcommand=""; value_next=""; session=""; own_options=""; names_a_ref=""
for arg in "$@"; do
  if [ -n "$value_next" ]; then value_next=""; session="$arg"; continue; fi
  case "$arg" in
  -h|--help|-v|--version) subcommand=""; break ;;
  -s|--session) value_next=1 ;;
  -s=*|--session=*) session="\${arg#*=}" ;;
  --json|--raw) ;;
  -*) own_options=1 ;;
  e[0-9]*|f[0-9]*e[0-9]*) names_a_ref=1 ;;
  *) [ -n "$subcommand" ] || subcommand="$arg" ;;
  esac
done`

// PLATFORM§17
export const runPlaywrightCliOnThePagesItHad = (d: {
  cli: string
  cliCache: string
  beforeConnecting: string
  browserControlIsOn: string
}): string => `daemons=${d.cliCache}/daemon
pages_in_use="$PLAYWRIGHT_MCP_OUTPUT_DIR/.pages-in-use"
connecting="$pages_in_use.connecting"
connects=""
cli() { ${d.cli} "$@"; }
is_open() {
  for f in "$daemons"/*/"$PLAYWRIGHT_CLI_SESSION.session"; do [ -f "$f" ] && return 0; done
  return 1
}
keep_pages_in_use() {
  tabs="$(printf '%s\\n' "$1" | grep -E ${shq(LIST_OF_OPEN_TABS)})" || [ "$subcommand" = open ] || tabs="$(cli tab-list)"
  { printf '%s\\n' "$tabs" > "$pages_in_use"; } 2>/dev/null
  [ -w "$pages_in_use" ] || echo ${shq(THE_PAGE_IN_USE_COULD_NOT_BE_NOTED)} >&2
}
done_connecting() { [ -z "$connects" ] || rmdir "$connecting" 2>/dev/null; }
nothing_was_run() { echo "koloft: nothing was run: $1" >&2; done_connecting; exit 1; }
detach_if_open() { if is_open; then cli detach >/dev/null 2>&1; fi; }
one_command_connects_at_a_time() {
  waited=0
  until is_open && [ ! -d "$connecting" ]; do
    mkdir "$connecting" 2>/dev/null && { connects=1; return; }
    [ -d "$connecting" ] || is_open || [ -w "$PLAYWRIGHT_MCP_OUTPUT_DIR" ] || return
    if [ "$waited" -ge ${CONNECTING_TAKES_AT_MOST_S * 5} ]; then
      detach_if_open
      rmdir "$connecting" 2>/dev/null
      return
    fi
    waited=$((waited + 1)); sleep 0.2
  done
}
connect_again() {
  pages="$(cli attach --cdp="$PLAYWRIGHT_MCP_CDP_ENDPOINT" 2>&1)" || {
    detach_if_open
    case "$pages" in
    *${shq(ENDPOINT_ALREADY_HAS_A_CLIENT)}*) nothing_was_run ${shq(ANOTHER_TOOL_HAS_THE_BROWSER)} ;;
    *ECONNRE*|*"socket hang up"*|*code=1008*) return 1 ;;
    *) nothing_was_run "the Workbench browser could not be reached: $pages" ;;
    esac
  }
  echo ${shq(THE_LINK_IS_BACK)} >&2
  used="$(printf '%s\\n' "$pages" | awk ${shq(INDEX_OF_THE_PAGE_USED_LAST_WHEN_ALL_OTHERS_ARE_WHERE_THEY_WERE)} before=1 "$pages_in_use" before= -)" &&
    { [ "$used" = 0 ] || cli tab-select "$used" >/dev/null; } && return
  case "$subcommand" in tab-new|tab-select) return 0 ;; esac
  pages="$(cli tab-list)"
  detach_if_open
  nothing_was_run ${shq(WHICH_PAGE_IS_NOT_CERTAIN)}"
$pages"
}
keeps=""; forgets=""
if [ -n "$subcommand" ] && [ -n "$PLAYWRIGHT_MCP_OUTPUT_DIR" ] && [ "\${session:-$PLAYWRIGHT_CLI_SESSION}" = "$PLAYWRIGHT_CLI_SESSION" ]; then
  case "$subcommand" in
  open) if [ -n "$own_options" ] || [ -z "$PLAYWRIGHT_MCP_CDP_ENDPOINT" ]; then forgets=1; else keeps=1; fi ;;
  attach|close|close-all|delete-data|detach|kill-all) forgets=1 ;;
  install|install-browser|list|show) ;;
  *)
    if [ -f "$pages_in_use" ]; then
      if ! is_open || [ -d "$connecting" ]; then
        ${d.beforeConnecting}
        if [ -n "$names_a_ref" ] && ${d.browserControlIsOn}; then nothing_was_run ${shq(OLD_REFS_ARE_NO_LONGER_GOOD)}; fi
        one_command_connects_at_a_time
        if ! is_open && { [ -z "$PLAYWRIGHT_MCP_CDP_ENDPOINT" ] || ! connect_again; } && ${d.browserControlIsOn}; then
          nothing_was_run ${shq(KOLOFT_IS_AWAY)}
        fi
        done_connecting
      fi
      case "$subcommand" in tab-new|tab-select|tab-close) keeps=1 ;; esac
    fi ;;
  esac
fi
if [ -n "$forgets" ]; then
  cli "$@"; code=$?
  [ "$code" != 0 ] && is_open || rm -f "$pages_in_use" 2>/dev/null
  exit "$code"
fi
if [ -n "$keeps" ]; then
  said="$(cli "$@")"; code=$?
  [ -z "$said" ] || printf '%s\\n' "$said"
  if is_open; then keep_pages_in_use "$said"; fi
  exit "$code"
fi
exec ${d.cli} "$@"`
