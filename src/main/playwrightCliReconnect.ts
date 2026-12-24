import { shq } from '@shared/shellQuote'

const CONNECTING_TAKES_AT_MOST_S = 60

const LIST_OF_OPEN_TABS = '^- [0-9]+: '

const INDEX_OF_THE_PAGE_USED_LAST_WHEN_ALL_OTHERS_ARE_WHERE_THEY_WERE = `
function address(line) { sub(/^.*\\]\\(/, "", line); return line }
/${LIST_OF_OPEN_TABS}/ {
  if (before) { was[$2 + 0] = address($0); wasOpen++; if ($3 == "(current)") used = $2 + 0 }
  else { is[$2 + 0] = address($0); isOpen++ }
}
END {
  if ((wasOpen ? wasOpen : 1) != (isOpen ? isOpen : 1)) exit 1
  for (i in was) if (i != used && was[i] != is[i]) exit 1
  print used + 0
}`

const THE_LINK_IS_BACK =
  "koloft: this session's link to the Workbench browser had closed (Koloft was restarted, or its connection dropped) and is open again. Its pages may have loaded again since your last command, so element refs from an earlier snapshot are no longer good."

export const NOTHING_WAS_RUN_KOLOFT_IS_AWAY =
  'koloft: nothing was run: the Workbench browser does not answer, as Koloft is closed or still starting. Your pages come back with it: run this command again then, and do not run playwright-cli open, which would take you off your page.'

export const WHAT_PLAYWRIGHT_CLI_IS_ASKED = `subcommand=""; value_next=""; session=""; own_options=""; names_a_ref=""
for arg in "$@"; do
  if [ -n "$value_next" ]; then value_next=""; session="$arg"; continue; fi
  case "$arg" in
  -h|--help|-v|--version) subcommand=""; break ;;
  -s|--session) value_next=1 ;;
  -s=*|--session=*) session="\${arg#*=}" ;;
  --json|--raw) ;;
  -*) own_options=1 ;;
  *)
    if [ -z "$subcommand" ]; then subcommand="$arg"
    else case "$arg" in e[0-9]*|f[0-9]*e[0-9]*) names_a_ref=1 ;; esac; fi ;;
  esac
done`

// PLATFORM§17
export const runPlaywrightCliOnThePagesItHad = (d: {
  cliCache: string
  beforeConnecting: string
  koloftIsAway: string
}): string => `pages_in_use="$PLAYWRIGHT_MCP_OUTPUT_DIR/.pages-in-use"
is_open() {
  for f in ${d.cliCache}/daemon/*/"$PLAYWRIGHT_CLI_SESSION.session"; do [ -f "$f" ] && return 0; done
  return 1
}
keep_pages_in_use() { { printf '%s\\n' "$1" | grep -E ${shq(LIST_OF_OPEN_TABS)} > "$pages_in_use"; } 2>/dev/null; }
forget_pages_in_use() { rm -f "$pages_in_use" 2>/dev/null; }
connecting="$pages_in_use.connecting"
wait_for_another_command_to_connect() {
  waited=0
  while [ -d "$connecting" ] || { ! is_open && ! mkdir "$connecting" 2>/dev/null; }; do
    [ "$waited" -lt ${CONNECTING_TAKES_AT_MOST_S * 5} ] || { rmdir "$connecting" 2>/dev/null; break; }
    waited=$((waited + 1)); sleep 0.2
  done
}
connect_again() {
  pages="$(cli attach --cdp="$PLAYWRIGHT_MCP_CDP_ENDPOINT" 2>&1)" || {
    case "$pages" in *"already has a client"*) ;; *) return 1 ;; esac
    echo "koloft: nothing was run: another tool of this session drives the Workbench browser now, such as Playwright MCP. Use one of the two." >&2
    exit 1
  }
  used="$(printf '%s\\n' "$pages" | awk ${shq(INDEX_OF_THE_PAGE_USED_LAST_WHEN_ALL_OTHERS_ARE_WHERE_THEY_WERE)} before=1 "$pages_in_use" before= -)" &&
    { [ "$used" = 0 ] || cli tab-select "$used" >/dev/null; } || used=""
  echo ${shq(THE_LINK_IS_BACK)} >&2
  if [ -z "$used" ]; then
    keep_pages_in_use "$pages"
    echo "koloft: nothing was run: which of your pages you used last is not certain. Pick it with playwright-cli tab-select <number>, then run this command again:" >&2
    cli tab-list >&2
    exit 1
  fi
  [ -z "$names_a_ref" ] || { echo "koloft: nothing was run: take a new playwright-cli snapshot and use its refs." >&2; exit 1; }
}
keeps=""
if [ -n "$subcommand" ] && [ -n "$PLAYWRIGHT_MCP_OUTPUT_DIR" ] && [ "\${session:-$PLAYWRIGHT_CLI_SESSION}" = "$PLAYWRIGHT_CLI_SESSION" ]; then
  case "$subcommand" in
  open) if [ -n "$own_options" ] || [ -z "$PLAYWRIGHT_MCP_CDP_ENDPOINT" ]; then forget_pages_in_use; else keeps=1; fi ;;
  attach|close|close-all|delete-data|detach|kill-all) forget_pages_in_use ;;
  install|install-browser|list|show) ;;
  *)
    if [ -f "$pages_in_use" ]; then
      if ! is_open; then
        ${d.beforeConnecting}
        trap 'rmdir "$connecting" 2>/dev/null' EXIT; trap 'exit 1' HUP INT TERM
      fi
      wait_for_another_command_to_connect
      if ! is_open && { [ -z "$PLAYWRIGHT_MCP_CDP_ENDPOINT" ] || ! connect_again; } && ${d.koloftIsAway}; then
        echo ${shq(NOTHING_WAS_RUN_KOLOFT_IS_AWAY)} >&2
        exit 1
      fi
      rmdir "$connecting" 2>/dev/null
      case "$subcommand" in tab-new|tab-select|tab-close) keeps=1 ;; esac
    fi ;;
  esac
fi
if [ -n "$keeps" ]; then
  said="$(cli "$@")"; code=$?
  [ -z "$said" ] || printf '%s\\n' "$said"
  if is_open; then keep_pages_in_use "$said"; fi
  exit "$code"
fi`
