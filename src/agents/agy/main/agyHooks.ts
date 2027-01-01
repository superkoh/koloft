import fs from 'fs'
import path from 'path'
import { isCronEffort, type CronEffort } from '@shared/efforts'
import { shq } from '@shared/shellQuote'
import { OPENINGS_ONLY_AN_OLDER_TRANSCRIPT_HOLDS } from '@shared/koloftOpenings'
import { isRecord, nonEmptyString, record } from '@core/unknownValue'
import { openingsThatAreNotTheOwnersWords } from '@core/hookMoments'
import {
  CUT_AN_ENGLISH_HANDOVER,
  CUT_AN_OPENING_BEFORE_THE_OWNERS_WORDS,
  HAND_BACK_COMMAND_ERE,
  HAND_BACK_LINE_ERE,
  hookField,
  inASingleQuotedSedProgram,
  JSON_STRING_BODY,
  KEEP_GOING_FOR_THE_NOTICE_FN,
  LANGUAGE_FNS,
  NAME_THE_TMUX_SESSION_FN,
  NOT_VISIBLE_ASCII_ERE,
  QUOTED_NOTE_BYTES,
  QUOTED_PROMPT_BYTES,
  RESULT_GOES_BACK_ERE,
  SHELL_WRITES_FNS,
  STALE_PR_STATUS_FN,
  STANDING_INSTRUCTIONS_FNS,
  TAKE_NOTICE_FN,
  TRANSCRIPT_LINES_SEARCHED_FOR_THE_LAST_NOTE
} from '@agents/kit/main/hookScriptParts'
import { NOTICE_ENV, NOTICE_SUFFIX, NOTICE_THIS_TURN } from '../../../main/hookFiles'
import { UUID } from '@agents/kit/main/sessionStore'
import { OWNER_QUOTE_CLOSES, OWNER_QUOTE_OPENS } from '@core/ownerWords'
import {
  DO_NOT_ACT_ON_THE_OWNERS_WORDS,
  HANDOVER_OPENING,
  THE_OWNER_LAST_WROTE
} from '@core/handOver'

export const AGY_LOG_ENV = 'KOLOFT_AGY_LOG'
export const AGY_START_ENV = 'KOLOFT_AGY_START'
export const AGY_LOG_POINTER_SUFFIX = '.agy-log'
export const AGY_OWNER_TITLE_ENV = 'KOLOFT_AGY_OWNER_TITLE'
export const AGY_COST_ENV = 'KOLOFT_AGY_COST'

// AGY§11 AGY§13
const SHOWN_CONVERSATION_SUFFIX = '.shown'
const LEFT_CONVERSATIONS_SUFFIX = '.left'

// AGY§12
const EVENTS = ['SessionStart', 'PreInvocation', 'PreToolUse', 'PostToolUse', 'Stop'] as const
type AgyHookName = (typeof EVENTS)[number]

// AGY§8 ADR-0028 ADR-0031
const NOT_THE_OWNERS_WORDS = [
  ...openingsThatAreNotTheOwnersWords(),
  ...OPENINGS_ONLY_AN_OLDER_TRANSCRIPT_HOLDS
]
  .map(
    (opening) =>
      `-e '"content":"<USER_REQUEST>\\\\n${NOT_VISIBLE_ASCII_ERE}*${inASingleQuotedSedProgram(opening)}'`
  )
  .join(' ')

// AGY§31
export function aCommandThenItsHandover(task: string, handOver: string): string {
  const twoBlankLinesTellTheTaskFromWhatFollows = '\n\n\n'
  return task + twoBlankLinesTellTheTaskFromWhatFollows + handOver
}

// ADR-0031 AGY§8
const KEEP_THE_OWNERS_WORDS_OF_AN_ENGLISH_HANDOVER = `s/^.*${HANDOVER_OPENING}.*${inASingleQuotedSedProgram(THE_OWNER_LAST_WROTE + OWNER_QUOTE_OPENS)}(.*)${inASingleQuotedSedProgram(`${OWNER_QUOTE_CLOSES}. ${DO_NOT_ACT_ON_THE_OWNERS_WORDS}`)}.*${RESULT_GOES_BACK_ERE}.*/\\1/`
const ITS_WORDS_WERE_SAID_TO_THE_STARTER = `*${shq(HANDOVER_OPENING)}*${shq(THE_OWNER_LAST_WROTE + OWNER_QUOTE_OPENS)}*${shq(`${OWNER_QUOTE_CLOSES}. ${DO_NOT_ACT_ON_THE_OWNERS_WORDS}`)}*`
const END_A_HANDOVER_AFTER_A_COMMAND_AS_ONE_BEFORE_A_TASK_ENDS = `/^\\//s/(${HAND_BACK_COMMAND_ERE})$/\\1\\\\n\\\\n/`
const CUT_AN_ENGLISH_HANDOVER_AFTER_A_COMMAND = `/^\\/.*${HANDOVER_OPENING}.*${RESULT_GOES_BACK_ERE}$/s/\\\\n\\\\n\\\\n.*//`
const CUT_WHAT_STANDS_BEFORE_THE_HANDOVER = [
  `s/${HAND_BACK_LINE_ERE}/\\
&/`,
  's/^.*\\\\n\\\\n(.*\\n)/\\1/',
  's/\\n//'
].join('; ')

const sedLeavingTypedBackslashesAlone = (program: string): string =>
  `s/\\\\\\\\/\\
/g; ${program}; s/\\n/\\\\\\\\/g`

// AGY§8 ADR-0031
const OWNERS_INPUTS_SEARCHED_FOR_A_LANGUAGE = 20
const QUOTE_OF_AN_OWNERS_INPUT = `sed -n 's/.*"content":"<USER_REQUEST>\\\\n//p' | sed -E 's/\\\\n<\\/USER_REQUEST>.*//; ${CUT_AN_OPENING_BEFORE_THE_OWNERS_WORDS}; ${END_A_HANDOVER_AFTER_A_COMMAND_AS_ONE_BEFORE_A_TASK_ENDS}; ${KEEP_THE_OWNERS_WORDS_OF_AN_ENGLISH_HANDOVER}; ${CUT_AN_ENGLISH_HANDOVER_AFTER_A_COMMAND}; ${CUT_WHAT_STANDS_BEFORE_THE_HANDOVER}; ${CUT_AN_ENGLISH_HANDOVER}; ${sedLeavingTypedBackslashesAlone('s/(\\\\t| )+/ /g; s/( ?\\\\[nr] ?)+/\\\\n/g; s/^( |\\\\n)+//')}' | head -c ${QUOTED_PROMPT_BYTES} | ( iconv -c -f UTF-8 -t UTF-8 2>/dev/null || cat ) | sed -E 's/\\\\u[0-9a-fA-F]{0,3}$//; s/\\\\+$//'`

// AGY§12
const LAST_REPLY_FN = `last_reply() {
  tail -n ${TRANSCRIPT_LINES_SEARCHED_FOR_THE_LAST_NOTE} "$tp" 2>/dev/null |
    LC_ALL=C grep -F '"type":"PLANNER_RESPONSE"' |
    LC_ALL=C sed -n -E 's/.*"type":"PLANNER_RESPONSE"[^{]*"content":"${JSON_STRING_BODY}".*/\\1/p' |
    LC_ALL=C grep . | tail -n 1 |
    head -c ${QUOTED_NOTE_BYTES} | whole_chars
}`

const INJECT_STEPS_OPEN = '{"injectSteps":['
const INJECT_STEPS_CLOSE = ']}'
const STEP_THIS_HOOK_INJECTED = 'injected by a PreInvocation hook:'

// AGY§12 AGY§17
const START_STEP_FNS = `a_compaction_dropped_what_this_hook_said() {
  LC_ALL=C grep -F -e '"type":"CHECKPOINT"' -e ${shq(STEP_THIS_HOOK_INJECTED)} "$tp" 2>/dev/null | awk ${shq(`/"type":"SYSTEM_MESSAGE"/ && index($0, "${STEP_THIS_HOOK_INJECTED}") { put = 1 } /"type":"CHECKPOINT"/ { compacted = 1; put = 0 } END { exit !(compacted && !put) }`)}
}
start_step() {
  [ -f "$${AGY_START_ENV}" ] || return 0
  st="$(cat "$${AGY_START_ENV}")"
  st="\${st#${shq(INJECT_STEPS_OPEN)}}"
  printf '%s' "\${st%${shq(INJECT_STEPS_CLOSE)}}"
}`

// AGY§12 AGY§16 ADR-0028 ADR-0031
export const AGY_HOOK_SCRIPT = `#!/bin/sh
: koloft agy hook
[ "$1" != PreInvocation ] || [ -n "$BASH_VERSION" ] || exec bash "$0" "$@"
event="$1"
input="$(cat)"
log="$${AGY_LOG_ENV}"
notice="$${NOTICE_ENV}"
tab_files="\${notice%${NOTICE_SUFFIX}}"
turn=""; [ -n "$notice" ] && turn="$notice${NOTICE_THIS_TURN}"
left="$notice${LEFT_CONVERSATIONS_SUFFIX}"
if [ -n "$notice" ] && [ -s "$left" ]; then
  conv="$(printf '%s' "$input" | tr -d '\\n' | ${hookField('conversationId')})"
  [ -n "$conv" ] && grep -q -x -F "$conv" "$left" && { notice=""; turn=""; }
fi
${TAKE_NOTICE_FN}
${KEEP_GOING_FOR_THE_NOTICE_FN}
${LANGUAGE_FNS}
${LAST_REPLY_FN}
${STALE_PR_STATUS_FN}
${SHELL_WRITES_FNS}
${START_STEP_FNS}
${STANDING_INSTRUCTIONS_FNS}
case "$event:$input" in
  PreToolUse:*'"name":"run_command"'*|PostToolUse:*'"name":"run_command"'*)
    where="$(printf '%s' "$input" | tr -d '\\n' | ${hookField('Cwd')})"
    [ -n "$where" ] || where="$(printf '%s' "$input" | tr -d '\\n' | sed -n 's/.*"workspacePaths"[[:space:]]*:[[:space:]]*\\[[[:space:]]*"\\([^"]*\\)".*/\\1/p')"
    key="$(shell_key "$(printf '%s' "$input" | tr -d '\\n' | ${hookField('conversationId')})-$(printf '%s' "$input" | tr -d '\\n' | sed -n 's/.*"stepIdx"[[:space:]]*:[[:space:]]*\\([0-9]*\\).*/\\1/p')")"
    if [ "$event" = PreToolUse ]; then shell_before "$where" "$key"
    else input="\${input%\\}}$(shell_wrote "$where" "$key")}"; fi ;;
esac
if [ "$event" = "Stop" ]; then
  # AGY§22
  case "$(printf '%s' "$input" | tr -d ' \\n')" in *'"terminationReason":"ERROR"'*) ;; *) keep_going_for_the_notice && exit 0 ;; esac
  [ -n "$turn" ] && rm -f "$turn"
fi
[ -n "$log" ] && printf '{"event":"%s","input":%s}\\n' "$event" "$(printf '%s' "$input" | tr -d '\\n')" >> "$log" 2>/dev/null
case "$event" in
  SessionStart) [ -f "$${AGY_START_ENV}" ] && cat "$${AGY_START_ENV}" ;;
  PreInvocation)
    tp="$(printf '%s' "$input" | tr -d '\\n' | sed -n 's/.*"transcriptPath" *: *"\\([^"]*\\)".*/\\1/p')"
    said="$(grep -F '"type":"USER_INPUT"' "$tp" 2>/dev/null | LC_ALL=C grep -v -E ${NOT_THE_OWNERS_WORDS} | tail -n ${OWNERS_INPUTS_SEARCHED_FOR_A_LANGUAGE} | awk '{ l[NR] = $0 } END { for (i = NR; i > 0; i--) print l[i] }' | {
      oldest=""
      while IFS= read -r line; do
        q="$(printf '%s\\n' "$line" | ${QUOTE_OF_AN_OWNERS_INPUT})"
        [ -n "$q" ] || continue
        case "$line" in (${ITS_WORDS_WERE_SAID_TO_THE_STARTER}) q="1$q" ;; (*) q="0$q" ;; esac
        shows_language "\${q#?}" && { printf '%s' "$q"; exit 0; }
        oldest="$q"
      done
      printf '%s' "$oldest"
    })"
    starter=""; case "$said" in 1*) starter=1 ;; esac
    said="\${said#?}"
    [ -n "$said" ] && said="$(reply_language_words "$said" last_reply "$(printf '%s' "$said" | sed '${sedLeavingTypedBackslashesAlone('s/\\\\n/ /g')}')" "$starter")"
    if [ -n "$turn" ]; then
      case "$(printf '%s' "$input" | tr -d ' \\n')" in *'"invocationNum":0'[,}]*) rm -f "$turn" ;; esac
      [ -f "$notice" ] && take_notice >> "$turn"
    fi
    told="$([ -n "$turn" ] && cat "$turn" 2>/dev/null)$said"
    conversation_in conversationId "$input"
    steps=""
    if a_compaction_dropped_what_this_hook_said; then
      steps="$(start_step)"
      rebuilt_from_its_launch "$conversation"
    elif has_no_note "$conversation" && [ -n "$(last_reply)" ]; then
      # AGY§18
      may_have_begun_under_older_instructions "$conversation"
    fi
    changed="$(changed_standing_instructions "$conversation")"
    # AGY§12
    [ -n "$changed" ] && steps="\${steps:+$steps,}{\\"systemMessage\\":{\\"systemMessage\\":\\"$changed\\"}}"
    [ -n "$told" ] && steps="\${steps:+$steps,}{\\"ephemeralMessage\\":\\"$told\\"}"
    [ -n "$steps" ] && printf '${INJECT_STEPS_OPEN}%s${INJECT_STEPS_CLOSE}' "$steps"
    ;;
  # AGY§12 PLATFORM§36
  PostToolUse) case "$input" in *'gh pr '*) stale_pr_status "$(printf '%s' "$input" | tr -d '\\n' | LC_ALL=C sed -n -E 's/.*"CommandLine" *: *"${JSON_STRING_BODY}".*/\\1/p')" ;; esac ;;
esac
exit 0
`

const TITLE_ROLE_STRIP_ABOVE_CHARS = 4096
const LONG_ROLE_BODY = '(([^"\\\\]|\\\\.){160,})'

// AGY§9 AGY§11
export const AGY_TITLE_SCRIPT = `#!/bin/sh
: koloft agy title
${NAME_THE_TMUX_SESSION_FN}
tmux_name_now() { tmux display-message -p -t "$TMUX_PANE" '#S' 2>/dev/null; }
input="$(cat)"
log="$${AGY_LOG_ENV}"
if [ -n "$log" ]; then
  logged="$(printf '%s' "$input" | tr -d '\\n')"
  [ "\${#logged}" -gt ${TITLE_ROLE_STRIP_ABOVE_CHARS} ] && logged="$(printf '%s' "$logged" | LC_ALL=C sed -E 's/"role" *: *"${LONG_ROLE_BODY}"/"role":""/g')"
  printf '%s\\n' "$logged" >> "$log" 2>/dev/null
fi
id="$(printf '%s' "$input" | tr -d '\\n' | sed -n 's/.*"conversation_id" *: *"\\([0-9a-f-][0-9a-f-]*\\)".*/\\1/p')"
notice="$${NOTICE_ENV}"
shown="$notice${SHOWN_CONVERSATION_SUFFIX}"; left="$notice${LEFT_CONVERSATIONS_SUFFIX}"
was="$([ -n "$notice" ] && cat "$shown" 2>/dev/null)"
if [ -n "$id" ] && [ -n "$notice" ] && [ "$was" != "$id" ]; then
  if [ -n "$was" ]; then
    { grep -v -x -F "$id" "$left" 2>/dev/null; printf '%s\\n' "$was"; } > "$left.$$" && mv -f "$left.$$" "$left"
  fi
  printf '%s' "$id" > "$shown.$$" && mv -f "$shown.$$" "$shown"
fi
if [ "$KOLOFT_TMUX_FOLLOW" = 1 ] && [ -n "$TMUX" ]; then
  # ADR-0044 PLATFORM§35
  [ -n "$id" ] && name_tmux_session "$HOME/.koloft/tabs/$KOLOFT_TAB_ID.tmux" "k-$id" "$(tmux_name_now)"
  tmux_name="$(tmux_name_now)"
  [ -n "$log" ] && [ -n "$tmux_name" ] && printf '{"tmux":"%s"}\\n' "$tmux_name" >> "$log" 2>/dev/null
  [ -n "$log" ] && [ -n "$id" ] && [ "$tmux_name" = "k-$id" ] && printf '%s' "$(basename "$log")" > "$(dirname "$log")/k-$id${AGY_LOG_POINTER_SUFFIX}"
fi
[ -n "$${AGY_OWNER_TITLE_ENV}" ] && printf '%s' "$input" | sh -c "$${AGY_OWNER_TITLE_ENV}"
exit 0
`

export interface AgyScripts {
  hook: string
  title: string
}

export function writeAgyScripts(dir: string): AgyScripts {
  fs.mkdirSync(dir, { recursive: true })
  const hook = path.join(dir, 'koloft-agy-hook')
  const title = path.join(dir, 'koloft-agy-title')
  for (const [file, text] of [
    [hook, AGY_HOOK_SCRIPT],
    [title, AGY_TITLE_SCRIPT]
  ])
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text)
      fs.writeFileSync(file, text, { mode: 0o755 })
  return { hook, title }
}

export function runWithSh(file: string): string {
  return `/bin/sh ${shq(file)}`
}

// AGY§12
export function koloftHookEntry(runScript: string): Record<string, unknown> {
  const command = (event: AgyHookName): string => `${runScript} ${event}`
  const flat = (event: AgyHookName): unknown[] => [{ type: 'command', command: command(event) }]
  const matched = (event: AgyHookName): unknown[] => [{ matcher: '*', hooks: flat(event) }]
  return {
    SessionStart: flat('SessionStart'),
    PreInvocation: flat('PreInvocation'),
    // AGY§12
    PreToolUse: matched('PreToolUse'),
    PostToolUse: matched('PostToolUse'),
    Stop: flat('Stop')
  }
}

type Takes = (value: unknown) => boolean

const isText: Takes = (value) => typeof value === 'string'
const isFlag: Takes = (value) => typeof value === 'boolean'
const isInt32: Takes = (value) => typeof value === 'number' && value === (value | 0)

const listOf =
  (takes: Takes): Takes =>
  (value) =>
    Array.isArray(value) && value.every(takes)

// AGY§12
const objectWith =
  (fields: Record<string, Takes>): Takes =>
  (value) =>
    isRecord(value) &&
    Object.entries(value).every(([key, given]) => {
      const name = key.toLowerCase()
      return given === null || !Object.hasOwn(fields, name) || fields[name](given)
    })

const hasHookFields = objectWith({
  type: isText,
  command: isText,
  prompt: isText,
  model: isText,
  timeout: isInt32
})

// AGY§12
const MODEL_OF_A_PROMPT_HOOK = /^(inherit|flash|pro|flash_lite)?$/i

// AGY§12 AGY§43
const agyTakesTheHook: Takes = (value) => {
  if (!hasHookFields(value)) return false
  const { type, command, prompt, model } = Object.fromEntries(
    Object.entries(record(value)).flatMap(([key, given]) =>
      given === null ? [] : [[key.toLowerCase(), given]]
    )
  )
  if (type === 'prompt')
    return !!prompt && !command && MODEL_OF_A_PROMPT_HOOK.test(String(model ?? ''))
  return (!type || type === 'command') && !!command && !prompt && !model
}

const isToolGroup = objectWith({ matcher: isText, hooks: listOf(agyTakesTheHook) })
const isToolGroupList = listOf((group) => group === null || isToolGroup(group))

// AGY§12 AGY§43
export const agyTakesTheHookEntry = objectWith({
  enabled: isFlag,
  sessionstart: listOf(agyTakesTheHook),
  preinvocation: listOf(agyTakesTheHook),
  postinvocation: listOf(agyTakesTheHook),
  stop: listOf(agyTakesTheHook),
  pretooluse: isToolGroupList,
  posttooluse: isToolGroupList
})

// AGY§12
export function sessionStartOutput(text: string): string {
  return `${INJECT_STEPS_OPEN}${JSON.stringify({ systemMessage: { systemMessage: text } })}${INJECT_STEPS_CLOSE}`
}

export interface AgyHook {
  event: AgyHookName
  conversationId: string
  parentConversationId?: string
  rootConversationId?: string
  agentName?: string
  hookEventName?: string
  input: Record<string, unknown>
}

const str = nonEmptyString

// AGY§9 AGY§12
function agyHook(line: Record<string, unknown>): AgyHook | undefined {
  const input = record(line.input)
  const event = EVENTS.find((e) => e === line.event)
  const conversationId = input.conversationId
  if (!event || typeof conversationId !== 'string' || !UUID.test(conversationId)) return undefined
  const parentConversationId = str(input.parentConversationId)
  const rootConversationId = str(input.rootConversationId)
  const agentName = str(input.agentName)
  const hookEventName = str(input.hookEventName)
  return {
    event,
    conversationId,
    ...(parentConversationId && { parentConversationId }),
    ...(rootConversationId && { rootConversationId }),
    ...(agentName && { agentName }),
    ...(hookEventName && { hookEventName }),
    input
  }
}

export interface AgyTitleSubagent {
  id?: string
  name?: string
  role?: string
  state?: string
  model?: string
}

export interface AgyTitleState {
  conversationId: string
  agentState: string
  confirmationPending: boolean
  title?: string
  contextUsed?: number
  model?: string
  effort?: CronEffort
  taskCount?: number
  subagents?: AgyTitleSubagent[]
}

function titleSubagents(raw: unknown): AgyTitleSubagent[] | undefined {
  if (!Array.isArray(raw)) return undefined
  return raw.flatMap((item): AgyTitleSubagent[] => {
    if (typeof item === 'string' && item) return [{ name: item }]
    const r = record(item)
    const id = str(r.conversation_id) ?? str(r.conversationId) ?? str(r.id)
    const name = str(r.name) ?? str(r.agent_name) ?? str(r.type_name) ?? str(r.typeName)
    const role = str(r.role)
    const state = str(r.state) ?? str(r.status)
    const model = str(r.model)
    if (!id && !name && !role && !state && !model) return []
    return [
      {
        ...(id && { id }),
        ...(name && { name }),
        ...(role && { role }),
        ...(state && { state }),
        ...(model && { model })
      }
    ]
  })
}

export const NO_CONVERSATION_YET = ''

// AGY§9 AGY§11
function titleState(r: Record<string, unknown>): AgyTitleState | undefined {
  if (typeof r.conversation_id !== 'string') return undefined
  if (r.conversation_id !== NO_CONVERSATION_YET && !UUID.test(r.conversation_id)) return undefined
  const context = record(r.context_window)
  const model = record(r.model)
  const subagents = titleSubagents(r.subagents)
  return {
    conversationId: r.conversation_id,
    agentState: typeof r.agent_state === 'string' ? r.agent_state : '',
    confirmationPending: r.tool_confirmation_pending === true,
    title:
      typeof r.conversation_title === 'string' && r.conversation_title
        ? r.conversation_title
        : undefined,
    contextUsed: typeof context.used_percentage === 'number' ? context.used_percentage : undefined,
    model: str(model.display_name) ?? str(model.id),
    effort: isCronEffort(model.effort) ? model.effort : undefined,
    taskCount: typeof r.task_count === 'number' ? r.task_count : undefined,
    ...(subagents !== undefined && { subagents })
  }
}

// ADR-0044
export function tmuxNameTold(line: string): string | undefined {
  return /^\{"tmux":"([^"]+)"\}$/.exec(line)?.[1]
}

export type AgyLogLine = { hook: AgyHook } | { title: AgyTitleState }

// AGY§11 AGY§12
export function agyLogLine(line: string): AgyLogLine | undefined {
  let r: Record<string, unknown>
  try {
    r = record(JSON.parse(line))
  } catch {
    return undefined
  }
  if ('event' in r) {
    const hook = agyHook(r)
    return hook && { hook }
  }
  const title = titleState(r)
  return title && { title }
}
