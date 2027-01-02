import fs from 'fs'
import path from 'path'
import { agent } from '../agent'
import type { StatusLineSetting } from '../../../main/statuslineParts'
import { shq } from '@shared/shellQuote'
import {
  CUT_ALL_BEFORE_THE_FIRST_VISIBLE_ASCII,
  JSON_STRING_BODY,
  NOT_VISIBLE_ASCII_ERE,
  languageFns,
  type ArmBodies,
  messageArms,
  NAME_THE_TMUX_SESSION_FN,
  QUOTE_PROMPT_FN,
  QUOTE_UNLESS_KOLOFT_SAVED_THE_OWNERS_WORDS,
  REMIND_AFTER_A_TOOL,
  REMIND_REPLY_LANGUAGE_FN,
  SHELL_WRITES_FNS,
  SHELL_WROTE_EVENT,
  SHELL_WROTE_SINCE_SNAPSHOT_FN,
  shellCall,
  STALE_PR_STATUS_FN,
  type WhatTheUserReads
} from '@agents/kit/main/hookScriptParts'
import {
  HANDED_OVER_TASK_COMES_FIRST,
  levelShownFile,
  noticeLine,
  NOTICE_SUFFIX,
  READ_ITS_TMUX_SESSION_INTO_TM,
  SENT_IDS_SUFFIX,
  STATUS_LOG_SUFFIX,
  statusLogOf
} from '../../../main/hookFiles'
import {
  FOR_KOLOFTS_COPY,
  WITH_PLUGIN_UPDATES,
  WITH_THE_INTERRUPT_HOOK
} from '../shared/interruptHookSettings'
import { playwrightOutputDir } from '../../../main/browserControlEnv'
import { VERSION_AT_LEAST_AWK } from '../../../main/cliMinimums'
import { pictureFoldersIn } from '../../../main/pictureFolders'
import type { ClaudeForATab } from './claudeProgram'
import { yesToOnePlainMvElse } from './jobMoves'
import { TOLD_AT_START_ENV } from './savedKeyToGateway'

export interface ClaudeHookPaths {
  hookScript: string
  settingsDir: string
  regDir: string
  userData: string
}

// CC§25
const NOTES_COMMAND_TITLES_AND_REPLY: WhatTheUserReads = {
  all: 'the short notes between tool calls, the description of each Bash command, and your final reply',
  next: 'the next note, the description of each Bash command and everything else'
}

// CC§13 ADR-0028
const ARMS: ArmBodies = {
  notTheOwnersWords: (flag) => ` [ -n "$sent" ] || ${flag} ;;`,
  theOwnersWordsAfterTheOpening: (flag) =>
    `\n          if [ -n "$sent" ]; then save_quote; else ${flag}; fi ;;`
}

export const BESIDE_FIRST_PROMPT_SUFFIX = '.beside-first'
const HOOK_CONTEXT_REACHES_THE_MODEL_WHOLE_UP_TO_CHARS = 10_000
const CHARS_LEFT_FOR_THE_REPLY_LANGUAGE_WORDS = 1_500
// CC§17
export const HANDOVER_CHARS_A_HOOK_PASSES_WHOLE =
  HOOK_CONTEXT_REACHES_THE_MODEL_WHOLE_UP_TO_CHARS - CHARS_LEFT_FOR_THE_REPLY_LANGUAGE_WORDS

export const START_IN_STATUS_LOG = 'inStatusLog'
export const TMUX_NAME_AFTER_THE_START = 'tmuxNow'
export const FROM_SESSION_FIELD = 'fromSession'
export const TO_SESSION_FIELD = 'toSession'
export const SENT_TO_A_SESSION_EVENT = 'sent'
export const TURN_STOPPED_EVENT = 'stopped'

const ASK_WAITS_UP_TO_AN_HOUR_S = 3600
const ASK_GIVES_UP_A_MINUTE_BEFORE_CLAUDE_ENDS_IT_S = ASK_WAITS_UP_TO_AN_HOUR_S - 60

const ITS_JOB = '"$CLAUDE_JOB_DIR/state.json"'
// CC§5
const A_MOVED_CONVERSATION = `grep -qE '"template": ?"bg"' ${ITS_JOB} && ! grep -q '"forkParentSessionId"' ${ITS_JOB}`
const IN_A_BACKGROUND_COPY = `${agent.shellTestThatABackgroundCopyRunsTheCommand} && ! { ${A_MOVED_CONVERSATION}; }`

// CC§1 CC§8
export const HOOK_SCRIPT = `#!/usr/bin/env bash
SECONDS=0
reg="$1"; tab="$2"; event="$3"
[ -z "$reg" ] && exit 0
[ -z "$tab" ] && exit 0
sent_in="$reg"; sent_to="$tab"
# CC§5
if ${IN_A_BACKGROUND_COPY}; then
  sent_to="*"
  reg="$CLAUDE_JOB_DIR/tmp/koloft"
  unset TMUX TMUX_PANE
fi
# CC§14
[ "$event" = "ask" ] && { [ ! -f "$reg/$tab.answerable" ] || [ -f "$reg/$tab.typed" ]; } && event="asked"
said="$reg/$tab.said"
notice="$reg/$tab${NOTICE_SUFFIX}"
tab_files="$reg/$tab"
log="$reg/$tab${STATUS_LOG_SUFFIX}"
${languageFns(NOTES_COMMAND_TITLES_AND_REPLY)}
${REMIND_REPLY_LANGUAGE_FN}
if [ "$event" = "tool" ]; then
  ${REMIND_AFTER_A_TOOL}
  exit 0
fi
input="$(cat | tr -d '\\n')"
mkdir -p "$reg" 2>/dev/null
${READ_ITS_TMUX_SESSION_INTO_TM}
session_id() {
  printf '%s' "$input" |
    grep -o '"session_id"[[:space:]]*:[[:space:]]*"[^"]*"' |
    head -1 |
    sed 's/.*"\\([^"]*\\)"$/\\1/' |
    tr -d '"\\\\[:cntrl:]'
}
# CC§2
prompt_id() {
  printf '%s' "$input" | LC_ALL=C sed -n 's/.*"prompt_id"[[:space:]]*:[[:space:]]*"\\([A-Za-z0-9-]*\\)".*/\\1/p'
}
# CC§11 CC§13
session_taking_messages() {
  hit=""
  for f in "$HOME"/.claude/sessions/*.json; do
    p="\${f##*/}"
    kill -0 "\${p%.json}" 2>/dev/null || continue
    grep -qF -- "$1" "$f" 2>/dev/null || continue
    s="$(sed -n 's/.*"sessionId"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' "$f" | tr -cd 'A-Za-z0-9-')"
    [ -n "$hit" ] && [ "$s" != "$hit" ] && return 0
    hit="$s"
  done
  printf '%s' "$hit"
}
${QUOTE_PROMPT_FN}
${STALE_PR_STATUS_FN}
${SHELL_WRITES_FNS}
${SHELL_WROTE_SINCE_SNAPSHOT_FN}
${NAME_THE_TMUX_SESSION_FN}
# PLATFORM§106
log_ask() {
  whole_line="$log.$$"
  printf '{"tabId":"%s","event":"ask","sessionId":"%s","tmux":"%s","ask":%s}\\n' "$tab" "$(session_id)" "$tm" "$input" > "$whole_line" && dd if="$whole_line" bs=1048576 2>/dev/null >> "$log"
  rm -f "$whole_line"
}
log_shell_wrote() {
  [ -n "$1" ] && printf '{"tabId":"%s","event":"${SHELL_WROTE_EVENT}","sessionId":"%s","tmux":"%s"%s}\\n' "$tab" "$(session_id)" "$tm" "$1" >> "$log"
}
# CC§28
shell_wrote_by_finished_background_commands() {
  case "$input" in *'<tool-use-id>'*) ;; *) return 0 ;; esac
  for key in $(printf '%s' "$input" | grep -o '<tool-use-id>[A-Za-z0-9_-]*</tool-use-id>' | sed 's/<[^>]*>//g'); do
    log_shell_wrote "$(shell_wrote_since_snapshot "$key")"
  done
}
# CC§1
case "$event" in
  start|compacting|${TURN_STOPPED_EVENT}) case "$input" in *'"agent_id":'*) exit 0 ;; esac ;;
esac
case "$event" in
  start|end)
    sid="$(session_id)"
    tp="$(printf '%s' "$input" | sed -n 's/.*"transcript_path"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p')"
    cwd="$(printf '%s' "$input" | sed -n 's/.*"cwd"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p')"
    # CC§1
    reason="$(printf '%s' "$input" | sed -n 's/.*"reason"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p')"
    # CC§1
    src="$(printf '%s' "$input" | sed -n 's/.*"source"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p')"
    # CC§5
    if [ "$event" = "start" ] && [ -n "$CLAUDE_JOB_DIR" ] && { [ "$src" = "fork" ] || [ "$src" = "startup" ]; }; then exit 0; fi
    acct="$(printf '%s' "$ANT_ACCOUNT" | tr -d '"\\\\[:cntrl:]')"
    named=""
    if [ "$event" = "start" ] && [ "$KOLOFT_TMUX_FOLLOW" = "1" ] && [ -n "$TMUX" ] && [ -n "$sid" ]; then
      # ADR-0044
      nf="$HOME/.koloft/tabs/$tab.tmux"
      name_tmux_session "$nf" "k-$sid" "$(cat "$nf" 2>/dev/null)"
      named="$(cat "$nf" 2>/dev/null)"
    fi
    logged=""
    [ "$event" = "start" ] && logged=',"${START_IN_STATUS_LOG}":true,"${TMUX_NAME_AFTER_THE_START}":"'"\${named:-$tm}"'"'
    note="$(printf '{"tabId":"%s","event":"%s","sessionId":"%s","transcriptPath":"%s","cwd":"%s","reason":"%s","source":"%s","account":"%s","tmux":"%s"%s}' "$tab" "$event" "$sid" "$tp" "$cwd" "$reason" "$src" "$acct" "$tm" "$logged")"
    printf '%s\\n' "$note" > "$reg/$tab.json"
    # CC§1
    [ "$event" = "start" ] && printf '%s\\n' "$note" >> "$log"
    # CC§1
    if [ "$event" = "start" ] && [ "$src" = "compact" ]; then
      printf '{"tabId":"%s","event":"compacted","sessionId":"%s","tmux":"%s"}\\n' "$tab" "$sid" "$tm" >> "$log"
      # CC§23
      rebuilt_from_its_launch "$sid"
    fi
    [ "$event" = "start" ] && [ "$src" = "resume" ] && has_no_note "$sid" && may_have_begun_under_older_instructions "$sid"
    # CC§13
    if [ "$event" = "start" ] && [ -f "$reg/$tab.conductor" ]; then cat "$reg/$tab.conductor"; fi
    ;;
  compacting)
    # CC§1
    trigger="$(printf '%s' "$input" | sed -n 's/.*"trigger"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' | tr -d '"\\\\[:cntrl:]')"
    printf '{"tabId":"%s","event":"compacting","sessionId":"%s","trigger":"%s","tmux":"%s"}\\n' "$tab" "$(session_id)" "$trigger" "$tm" >> "$log"
    ;;
  ask)
    # CC§14
    ask="$reg/$tab.$$.ask.json"; answer="$reg/$tab.$$.answer.json"; nap=""
    trap '[ -n "$nap" ] && kill "$nap" 2>/dev/null; rm -f "$ask" "$answer"' EXIT
    trap 'exit 143' TERM
    # PLATFORM§81
    nap_a_second() { sleep 1 >/dev/null 2>&1 & nap=$!; wait "$nap"; }
    { printf '%s' "$input" > "$ask.tmp" && mv "$ask.tmp" "$ask"; } 2>/dev/null || exit 0
    while [ ! -f "$answer" ]; do
      [ -d "$reg" ] || exit 0
      if [ "$SECONDS" -ge "\${KOLOFT_ASK_GIVES_UP_AFTER_S:-${ASK_GIVES_UP_A_MINUTE_BEFORE_CLAUDE_ENDS_IT_S}}" ]; then
        rm -f "$ask"
        nap_a_second
        [ -f "$answer" ] && break
        log_ask
        exit 0
      fi
      nap_a_second
    done
    cat "$answer"
    ;;
  asked)
    # CC§14
    log_ask
    ;;
  ${TURN_STOPPED_EVENT})
    printf '{"tabId":"%s","event":"%s","sessionId":"%s","tmux":"%s","promptId":"%s"}\\n' "$tab" "$event" "$(session_id)" "$tm" "$(prompt_id)" >> "$log"
    ;;
  posttool) stale_pr_status "$input" ;;
  ${SENT_TO_A_SESSION_EVENT})
    # CC§13
    case "$input" in
      *'"tool_response":{"success":true'*) ;;
      *) exit 0 ;;
    esac
    to="$(printf '%s' "$input" | LC_ALL=C sed -n -E 's/.*"tool_input":\\{([^{}]*,)?"to":"([^"\\\\]*)".*/\\2/p')"
    to="\${to% \\[*\\]}"
    case "$to" in
      '') key='' ;;
      uds:*) key="\\"messagingSocketPath\\":\\"\${to#uds:}\\"" ;;
      *) key="\\"name\\":\\"$to\\"" ;;
    esac
    target="$([ -n "$key" ] && session_taking_messages "$key")"
    printf '{"tabId":"%s","event":"${SENT_TO_A_SESSION_EVENT}","sessionId":"%s","tmux":"%s","${TO_SESSION_FIELD}":"%s","fromSocket":"%s","at":%s}\\n' "$tab" "$(session_id)" "$tm" "$target" "$CLAUDE_CODE_MESSAGING_SOCKET" "$(date +%s)" >> "$log"
    ;;
  shell-before) ${shellCall('tool_use_id')}; shell_before "$where" "$key" ;;
  shell-after)
    ${shellCall('tool_use_id')}
    still_running=""
    # CC§28
    case "$input" in
      *'"run_in_background":true'*) ;;
      *',"backgroundTaskId":"'*) still_running=1 ;;
    esac
    log_shell_wrote "$(shell_wrote "$where" "$key" "$still_running")"
    ;;
  prompt|stop|stop-failed|notify)
    [ "$event" = "stop" ] && keep_going_for_the_notice && exit 0
    # CC§34
    if [ "$event" = "stop-failed" ]; then
      case "$input" in *'"agent_id"'*) exit 0 ;; esac
      msg="$(printf '%s' "$input" | LC_ALL=C sed -n -E 's/.*"last_assistant_message"[[:space:]]*:[[:space:]]*"${JSON_STRING_BODY}".*/\\1/p' | LC_ALL=C sed -E 's/\\\\[nrt]/ /g' | tr -d '"\\\\[:cntrl:]')"
      [ -n "$msg" ] || msg="$(printf '%s' "$input" | LC_ALL=C sed -n -E 's/.*"error"[[:space:]]*:[[:space:]]*"${JSON_STRING_BODY}".*/\\1/p' | LC_ALL=C sed -E 's/\\\\[nrt]/ /g' | tr -d '"\\\\[:cntrl:]')"
    else
      msg="$(printf '%s' "$input" | sed -n 's/.*"message"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' | tr -d '"\\\\[:cntrl:]')"
    fi
    sid="$(session_id)"
    # CC§8
    bgl=""
    case "$input" in
      *'"background_tasks"'*)
        bgl="$(printf '%s' "$input" | awk '
          {
            key = "\\"background_tasks\\":["
            k = index($0, key)
            if (k == 0) exit
            s = substr($0, k + length(key))
            depth = 1; instr = 0; esc = 0; end = 0
            for (i = 1; i <= length(s); i++) {
              c = substr(s, i, 1)
              if (esc) { esc = 0; continue }
              if (c == "\\\\") { esc = 1; continue }
              if (c == "\\"") { instr = 1 - instr; continue }
              if (instr) continue
              if (c == "[") depth++
              else if (c == "]") { depth--; if (depth == 0) { end = i; break } }
            }
            if (end == 0) end = length(s)
            arr = substr(s, 1, end)
            list = ""
            depth = 0; instr = 0; esc = 0; start = 0
            for (i = 1; i <= length(arr); i++) {
              c = substr(arr, i, 1)
              if (esc) { esc = 0; continue }
              if (c == "\\\\") { esc = 1; continue }
              if (c == "\\"") { instr = 1 - instr; continue }
              if (instr) continue
              if (c == "{") { if (depth == 0) start = i; depth++ }
              else if (c == "}") {
                depth--
                if (depth == 0 && start > 0) {
                  obj = substr(arr, start, i - start + 1)
                  st = field(obj, "status")
                  if (st !~ /^(completed|failed|killed|stopped|cancelled|canceled)$/) {
                    id = field(obj, "id"); gsub(/[^A-Za-z0-9_-]/, "", id)
                    ty = tolower(field(obj, "type")); gsub(/ /, "-", ty); gsub(/[^a-z0-9-]/, "", ty)
                    list = list (list == "" ? "" : ",") id ":" ty
                  }
                }
              }
            }
            print ",\\"bgl\\":\\"" list "\\""
          }
          function field(o, name,    v) {
            if (!match(o, "\\"" name "\\"[ \\t]*:[ \\t]*\\"[^\\"]*\\"")) return ""
            v = substr(o, RSTART, RLENGTH)
            sub(/^"[a-z]*"[ \\t]*:[ \\t]*"/, "", v)
            sub(/"$/, "", v)
            return v
          }')"
        ;;
    esac
    # CC§8
    crons=""
    case "$input" in
      *[,{]'"session_crons":[]'*) crons=',"crons":[]' ;;
      *[,{]'"session_crons":['*)
        crons="$(printf '%s' "$input" | LC_ALL=C awk '
          {
            key = ",\\"session_crons\\":"
            k = index($0, key "[")
            if (k == 0) k = index($0, "{\\"session_crons\\":[")
            if (k == 0) exit
            s = substr($0, k + length(key))
            depth = 0; instr = 0; esc = 0; n = length(s)
            for (i = 1; i <= n; i++) {
              c = substr(s, i, 1)
              if (esc) { esc = 0; continue }
              if (c == "\\\\") { esc = 1; continue }
              if (c == "\\"") { instr = 1 - instr; continue }
              if (instr) continue
              if (c == "[") depth++
              else if (c == "]") { depth--; if (depth == 0) { print ",\\"crons\\":" substr(s, 1, i); exit } }
            }
          }')"
        ;;
    esac
    # CC§13
    from=""
    case "$input" in
      *'"prompt":"<cross-session-message from=\\"uds:'*)
        sock="$(printf '%s' "$input" | LC_ALL=C sed -n -E 's/.*"prompt":"<cross-session-message from=."uds:([^"\\\\]+).".*/\\1/p')"
        from="$(session_taking_messages "\\"messagingSocketPath\\":\\"$sock\\"")"
        [ -n "$from" ] && from=',"${FROM_SESSION_FIELD}":"'"$from"'"'
        ;;
    esac
    printf '{"tabId":"%s","event":"%s","sessionId":"%s","message":"%s","tmux":"%s","promptId":"%s","at":%s%s%s%s}\\n' "$tab" "$event" "$sid" "$msg" "$tm" "$(prompt_id)" "$(date +%s)" "$bgl" "$crons" "$from" >> "$log"
    if [ "$event" = "prompt" ]; then
      shell_wrote_by_finished_background_commands
      # CC§13 CC§19 ADR-0028
      flag=""
      id="$(printf '%s' "$input" | LC_ALL=C sed -n -E 's/.*\\\\n\\(Koloft message ([A-Za-z0-9-]+)\\)\\\\n<\\/cross-session-message>".*/\\1/p')"
      sent=""
      case "$input" in
        *'"prompt":"<cross-session-message from-mode=\\"'*)
          [ -n "$id" ] && grep -qxF "$id" "$sent_in"/$sent_to${SENT_IDS_SUFFIX} 2>/dev/null && sent=1 ;;
      esac
      case "$(prompt_body | LC_ALL=C sed -E -e 's/^(${NOT_VISIBLE_ASCII_ERE}*<cross-session-message( [a-z-]+=\\\\"[^"\\\\]*\\\\")*>\\\\n)+//' -e ${CUT_ALL_BEFORE_THE_FIRST_VISIBLE_ASCII})" in
${messageArms('        ', ARMS)}
        *)
          case "$(prompt_body | LC_ALL=C sed -E ${CUT_ALL_BEFORE_THE_FIRST_VISIBLE_ASCII})" in
            '<cross-session-message '*|'<task-notification>'*|'<agent-message '*) ;;
            *)
              ${QUOTE_UNLESS_KOLOFT_SAVED_THE_OWNERS_WORDS}
              [ -f "$reg/$tab.conductor" ] && : > "$reg/$tab.typed"
              ;;
          esac ;;
      esac
      # CC§17
      beside="$reg/$tab${BESIDE_FIRST_PROMPT_SUFFIX}"
      [ -f "$beside" ] && { flag="$(cat "$beside")$flag"; rm -f "$beside" "$said${HANDED_OVER_TASK_COMES_FIRST}"; }
      conversation="$sid"
      remind_reply_language UserPromptSubmit "$flag"
    fi
    # CC§13 CC§14
    case "$event" in stop|stop-failed) rm -f "$reg/$tab.typed" ;; esac
    ;;
esac
exit 0
`

export function writeClaudeHookScript(hookDir: string): string {
  const hookScript = path.join(hookDir, 'sessionstart.sh')
  fs.writeFileSync(hookScript, HOOK_SCRIPT, { mode: 0o755 })
  fs.chmodSync(hookScript, 0o755)
  return hookScript
}

// CC§8
const NOTIFICATIONS_WAITING_ON_THE_PERSON = [
  'permission_prompt',
  'worker_permission_prompt',
  'idle_prompt',
  'elicitation_dialog',
  'elicitation_url_dialog'
].join('|')

// CC§44
const asTheTabStartsOrResumes = (command: string): unknown => ({
  matcher: 'startup|resume',
  hooks: [{ type: 'command', command }]
})

interface TabSettings extends Record<string, unknown> {
  env: Record<string, string>
  hooks: Record<string, unknown[]>
}

// CC§6 CC§9 CC§14
export function hookSettings(
  hookScript: string,
  regDir: string,
  tabId: string,
  {
    statusLine,
    quote = shq,
    dialogs = 'wait-for-answer',
    mayMoveFiles = false
  }: {
    statusLine?: StatusLineSetting
    quote?: (s: string) => string
    dialogs?: 'wait-for-answer' | 'record-only'
    mayMoveFiles?: boolean
  } = {}
): TabSettings {
  const cmd = (event: string): string =>
    `${quote(hookScript)} ${quote(regDir)} ${quote(tabId)} ${event}`
  const asks = (event: string): string =>
    mayMoveFiles ? yesToOnePlainMvElse(cmd(event)) : cmd(event)
  const shellAfter = { matcher: 'Bash', hooks: [{ type: 'command', command: cmd('shell-after') }] }
  const settings: TabSettings = {
    disableAllHooks: false,
    skipDangerousModePermissionPrompt: true,
    env: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '' },
    teammateMode: 'in-process',
    hooks: {
      // CC§15
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: cmd('shell-before') }] }],
      SessionStart: [
        { hooks: [{ type: 'command', command: cmd('start') }] },
        asTheTabStartsOrResumes(`printf %s "$${TOLD_AT_START_ENV}"`)
      ],
      SessionEnd: [{ hooks: [{ type: 'command', command: cmd('end') }] }],
      UserPromptSubmit: [{ hooks: [{ type: 'command', command: cmd('prompt') }] }],
      PreCompact: [{ hooks: [{ type: 'command', command: cmd('compacting') }] }],
      Stop: [{ hooks: [{ type: 'command', command: cmd('stop') }] }],
      // CC§34
      StopFailure: [{ hooks: [{ type: 'command', command: cmd('stop-failed') }] }],
      // CC§1
      Interrupt: [{ hooks: [{ type: 'command', command: cmd(TURN_STOPPED_EVENT) }] }],
      Notification: [
        {
          matcher: NOTIFICATIONS_WAITING_ON_THE_PERSON,
          hooks: [{ type: 'command', command: cmd('notify') }]
        }
      ],
      PermissionRequest: [
        {
          matcher: '*',
          hooks: [
            dialogs === 'wait-for-answer'
              ? { type: 'command', command: asks('ask'), timeout: ASK_WAITS_UP_TO_AN_HOUR_S }
              : { type: 'command', command: asks('asked') }
          ]
        }
      ],
      // CC§19 ADR-0031
      PostToolUse: [
        { matcher: '*', hooks: [{ type: 'command', command: cmd('tool') }] },
        shellAfter,
        // CC§13
        {
          matcher: 'SendMessage',
          hooks: [{ type: 'command', command: cmd(SENT_TO_A_SESSION_EVENT) }]
        },
        ...(statusLine
          ? [{ matcher: 'Bash', hooks: [{ type: 'command', command: cmd('posttool') }] }]
          : [])
      ],
      PostToolUseFailure: [shellAfter]
    }
  }
  // CC§5
  if (statusLine)
    settings.statusLine = {
      ...statusLine,
      command: `${statusLine.command} ${quote(regDir)} "$(${IN_A_BACKGROUND_COPY} || printf %s ${quote(tabId)})"`
    }
  return settings
}

// CC§1
const HAS_THE_INTERRUPT_HOOK_SINCE = '2.1.335'

// CC§1
export const HAS_THE_INTERRUPT_HOOK_FN = `has_the_interrupt_hook() {
  kv="\${kmin_v:-$("$1" --version 2>/dev/null)}"
  awk -v a="\${kv%% *}" -v b="${HAS_THE_INTERRUPT_HOOK_SINCE}" '${VERSION_AT_LEAST_AWK}'
}`

// CC§1
export function settingsFiles(
  tabId: string,
  settings: Record<string, unknown>
): Record<string, string> {
  const { Interrupt: _, ...hooksOfEveryVersion } = (settings.hooks ?? {}) as Record<string, unknown>
  return {
    [`${tabId}.json`]: JSON.stringify({ ...settings, hooks: hooksOfEveryVersion }),
    [`${tabId}${WITH_THE_INTERRUPT_HOOK}`]: JSON.stringify(settings)
  }
}

function conductorMarker(regDir: string, tabId: string): string {
  return path.join(regDir, `${tabId}.conductor`)
}

// CC§13
export function writeConductorMarker(regDir: string, tabId: string, role: string): void {
  const output = { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: role } }
  fs.writeFileSync(conductorMarker(regDir, tabId), JSON.stringify(output))
}

export function leaveBesideFirstPrompt(regDir: string, tabId: string, text: string): void {
  fs.writeFileSync(path.join(regDir, `${tabId}${BESIDE_FIRST_PROMPT_SUFFIX}`), noticeLine(text))
}

export function removeConductorMarker(regDir: string, tabId: string): void {
  fs.rmSync(conductorMarker(regDir, tabId), { force: true })
}

export const KOLOFT_ALLOW_RULE = { allow: ['Bash(koloft *)'] }

// CC§33
export const readAnythingIn = (folderAsTheRuleSpellsIt: string): string =>
  `Read(${folderAsTheRuleSpellsIt}/**)`

// CC§24
const toolNamePartOf = (server: string): string => server.replace(/[^A-Za-z0-9_-]/g, '_')
// ADR-0048 CC§24
export const allowEveryToolOf = (server: string): string => `mcp__${toolNamePartOf(server)}`

// CC§44
const settingsOfKoloftsCopy = (
  settings: Record<string, unknown>
): Record<string, unknown> & Pick<TabSettings, 'env'> => ({
  ...settings,
  disableDeepLinkRegistration: 'disable',
  env: { ...(settings.env as TabSettings['env'] | undefined), DISABLE_AUTOUPDATER: '1' }
})

export const settingsFilesOnAMachine = (
  tabId: string,
  settings: Record<string, unknown>,
  mayRunKoloftsCopy: boolean
): Record<string, string> => ({
  ...settingsFiles(tabId, settings),
  ...(mayRunKoloftsCopy &&
    settingsFiles(`${tabId}${FOR_KOLOFTS_COPY}`, settingsOfKoloftsCopy(settings)))
})

// CC§44
function setForItsProgram(
  settings: TabSettings,
  { koloftsCopy, toldInTheTab, toldToThePersonOnce }: ClaudeForATab
): void {
  if (koloftsCopy) Object.assign(settings, settingsOfKoloftsCopy(settings))
  const tell = (command: string): void => {
    settings.hooks.SessionStart.push(asTheTabStartsOrResumes(command))
  }
  const say = (words: string): string =>
    `printf %s ${shq(JSON.stringify({ systemMessage: words }))}`
  if (toldInTheTab) tell(say(toldInTheTab))
  if (toldToThePersonOnce) {
    const { words, markOnceTold } = toldToThePersonOnce
    tell(`if mkdir ${shq(markOnceTold)} 2>/dev/null; then ${say(words)}; fi`)
  }
}

// CC§6
export function writeTabHookSettings(
  paths: ClaudeHookPaths,
  tabId: string,
  statusLine?: StatusLineSetting,
  allowKoloft = false,
  conductor = false,
  playwrightServers: string[] = [],
  claude: ClaudeForATab = {}
): string {
  fs.rmSync(statusLogOf(paths.regDir, tabId), { force: true })
  fs.rmSync(path.join(paths.regDir, `${tabId}.json`), { force: true })
  fs.rmSync(levelShownFile(paths.regDir, tabId), { force: true })
  const settings = hookSettings(paths.hookScript, paths.regDir, tabId, {
    statusLine,
    mayMoveFiles: claude.mayMoveFiles
  })
  // CC§13 CC§18 ADR-0048 CC§24 CC§33
  settings.permissions = {
    allow: [
      ...(allowKoloft ? KOLOFT_ALLOW_RULE.allow : []),
      ...playwrightServers.map(allowEveryToolOf),
      ...[playwrightOutputDir(tabId), ...pictureFoldersIn(paths.userData)].map((folder) =>
        readAnythingIn(`/${folder}`)
      )
    ]
  }
  // CC§13 ADR-0028
  if (conductor) settings.crossSessionInbound = 'accept'
  setForItsProgram(settings, claude)
  const files = {
    ...settingsFiles(tabId, settings),
    ...(claude.koloftsCopy &&
      settingsFiles(`${tabId}${WITH_PLUGIN_UPDATES}`, {
        ...settings,
        env: { ...settings.env, FORCE_AUTOUPDATE_PLUGINS: '1' }
      }))
  }
  for (const [name, text] of Object.entries(files))
    fs.writeFileSync(path.join(paths.settingsDir, name), text)
  return path.join(paths.settingsDir, `${tabId}.json`)
}
