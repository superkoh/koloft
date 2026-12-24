import { shq } from '@shared/shellQuote'

const LINK_HAD_CLOSED =
  "this session's link to the Workbench browser had closed (Koloft was restarted, or its connection dropped)"

const THE_LINK_IS_BACK = `koloft: ${LINK_HAD_CLOSED} and is open again. Your page may have loaded again, and element refs from an earlier snapshot are no longer good. The page you are on:`

const OLD_REFS_ARE_NO_LONGER_GOOD = `${LINK_HAD_CLOSED}, so element refs from an earlier snapshot are no longer good. Take a new playwright-cli snapshot and use its refs.`

const PICK_A_PAGE = `${LINK_HAD_CLOSED}. Pick your page with playwright-cli tab-select <number>, or open it again with playwright-cli tab-new <address> if it is not listed, then run this command again.`

const COULD_NOT_REACH_THE_BROWSER =
  'the Workbench browser could not be reached. If Koloft is closed or still starting, run this command again once it is back; do not run playwright-cli open, which would take you off your page. playwright-cli said:'

export const WHAT_PLAYWRIGHT_CLI_IS_ASKED = `subcommand=""; value_next=""; other_session=""; names_a_ref=""
for arg in "$@"; do
  if [ -n "$value_next" ]; then value_next=""; continue; fi
  case "$arg" in
  -h|--help|-v|--version) subcommand=""; break ;;
  -s|--session) value_next=1; other_session=1 ;;
  -s=*|--session=*) other_session=1 ;;
  -*) ;;
  e[0-9]*|f[0-9]*e[0-9]*) names_a_ref=1 ;;
  *) [ -n "$subcommand" ] || subcommand="$arg" ;;
  esac
done`

// PLATFORM§17
export const runPlaywrightCliOnThePageItHad = (d: {
  cli: string
  cliCache: string
  browserControlIsOn: string
}): string => `had_opened="$PLAYWRIGHT_MCP_OUTPUT_DIR/.had-opened"
had_several="$PLAYWRIGHT_MCP_OUTPUT_DIR/.had-several-pages"
cli() { ${d.cli} "$@"; }
is_open() { ls ${d.cliCache}/daemon/*/"$PLAYWRIGHT_CLI_SESSION.session" >/dev/null 2>&1; }
nothing_was_run() { printf 'koloft: nothing was run: %s\\n' "$1" >&2; exit 1; }
connect_again() {
  [ -z "$names_a_ref" ] || nothing_was_run ${shq(OLD_REFS_ARE_NO_LONGER_GOOD)}
  said=""
  { [ -n "$PLAYWRIGHT_MCP_CDP_ENDPOINT" ] && said="$(cli attach --cdp="$PLAYWRIGHT_MCP_CDP_ENDPOINT" 2>&1)"; } ||
    nothing_was_run ${shq(COULD_NOT_REACH_THE_BROWSER)}" $said"
  several=""; [ ! -f "$had_several" ] || several="had several"
  case "$subcommand $several $said" in
  tab-select*|tab-new*) ;;
  "$subcommand had several "*|*"
- 1: "*|*"- Page URL: about:blank"*)
    pages="$(cli tab-list)"
    cli detach >/dev/null
    nothing_was_run ${shq(PICK_A_PAGE)}"
$pages" ;;
  esac
  { echo ${shq(THE_LINK_IS_BACK)}; printf '%s\\n' "$said" | grep '^- Page URL: '; } >&2
}
if [ -z "$other_session" ] && [ -n "$PLAYWRIGHT_MCP_OUTPUT_DIR" ]; then
  case "$subcommand" in
  ''|install|install-browser|list|show) ;;
  open|attach)
    cli "$@"; code=$?
    if [ -n "$PLAYWRIGHT_MCP_CDP_ENDPOINT" ] && is_open; then touch "$had_opened" 2>/dev/null; fi
    exit "$code" ;;
  close|close-all|delete-data|detach|kill-all)
    cli "$@"; code=$?
    is_open || rm -f "$had_opened"
    exit "$code" ;;
  *)
    if [ -f "$had_opened" ] && ${d.browserControlIsOn} && ! is_open; then connect_again; fi
    if [ "$subcommand" = tab-new ] && is_open; then touch "$had_several" 2>/dev/null; fi ;;
  esac
fi
exec ${d.cli} "$@"`
