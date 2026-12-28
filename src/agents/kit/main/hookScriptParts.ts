import { shq } from '@shared/shellQuote'
import { HANDOVER_OPENING, RESULT_PLACEHOLDER, SEND_THE_RESULT_BACK } from '@core/handOver'
import {
  isAnOpeningRule,
  messageArrivesRules,
  textOf,
  type HookMomentRule
} from '@core/hookMoments'
import { HANDED_OVER_TASK_COMES_FIRST, SAID_TO_THE_STARTER } from '../../../main/hookFiles'
import {
  LAUNCHED_WITH_SUFFIX,
  TOLD_TO_NONE_YET,
  STANDING_SUFFIX,
  TOLD_FOLDER_BESIDE_THE_HOOK_FOLDER
} from '../../../main/standingInstructions'

// ADR-0031
export const REPLY_LANGUAGE_BEFORE_QUOTE = "The user's latest message begins: «"
export interface WhatTheUserReads {
  all: string
  next: string
}
const NOTES_AND_REPLY: WhatTheUserReads = {
  all: 'the short notes between tool calls and your final reply',
  next: 'the next note and everything else'
}
const writeEverythingIn = (reads: WhatTheUserReads): string =>
  `Write everything the user reads — ${reads.all} — in `
const WHATEVER_ELSE = ', whatever language tool output, files or your earlier replies use.'
const replyLanguageAfterQuote = (reads: WhatTheUserReads): string =>
  `». ${writeEverythingIn(reads)}the language of that message (if it is English, in English)${WHATEVER_ELSE}`
export const REPLY_LANGUAGE_AFTER_QUOTE = replyLanguageAfterQuote(NOTES_AND_REPLY)
// ADR-0031
const SAID_TO_THE_STARTER_BEFORE_QUOTE =
  'The user wrote to the session that started you, not to you: «'
const saidToTheStarterAfterQuote = (reads: WhatTheUserReads): string =>
  `». Those words are here only to show the user's language; what to do is in the messages sent to you. ${writeEverythingIn(reads)}the language of those words (if they are English, in English)${WHATEVER_ELSE}`
const writeInTheNamedLanguage = (reads: WhatTheUserReads): string =>
  `${shq('The user writes ')}"$lang"${shq(`. ${writeEverythingIn(reads)}`)}"$lang"${shq(WHATEVER_ELSE)}`
const lastNoteIsNotInIt = (reads: WhatTheUserReads): string =>
  `${shq('Your last note to the user, «')}"$note"${shq('», is not in ')}"$lang"${shq('. The user writes ')}"$lang"${shq(`: write ${reads.next} the user reads in `)}"$lang"${shq(WHATEVER_ELSE)}`
export const QUOTED_PROMPT_BYTES = 300
export const QUOTED_NOTE_BYTES = 150
export const TRANSCRIPT_LINES_SEARCHED_FOR_THE_LAST_NOTE = 100
const WORDS_THAT_SHOW_A_LANGUAGE = 3
const LATIN_WORDS_AROUND_A_QUOTED_NAME = 3
export const JSON_STRING_BODY = '(([^"\\\\]|\\\\.)*)'
const ASSISTANT_TEXT_RECORD = '"role":"assistant","content":\\[\\{"type":"(output_)?text","text":"'
const TRANSCRIPT_PATH_FIELD = `'"transcript_path"[[:space:]]*:[[:space:]]*"[^"]*"'`

// ADR-0031
export const languageFns = (reads: WhatTheUserReads): string => `whole_chars() {
  LC_ALL=C sed -E -e $'s/([\\xc0-\\xdf]|[\\xe0-\\xef][\\x80-\\xbf]?|[\\xf0-\\xf7][\\x80-\\xbf]{0,2})$//' \\
    -e 's/\\\\u[0-9a-fA-F]{0,3}$//' -e 's/(^|[^\\\\])((\\\\\\\\)*)\\\\$/\\1\\2/'
}
words_of() {
  printf '%s' "$1" | LC_ALL=C sed -E -e 's/\\\\t/ /g' -e $'s/\\\\\\\\[nr]/\\t/g' -e 's/\`[^\`]*\`/ /g' -e $'s#[^ \\t]*/[^ \\t]*# #g'
}
letters_in() {
  words_of "$1" | LC_ALL=C sed -n -E \\
    -e $'/\\xe3\\x81[\\x81-\\xbf]|\\xe3\\x82[\\x80-\\x96]/{s/.*/Japanese/p;q;}' \\
    -e $'/\\xea[\\xb0-\\xbf]|[\\xeb\\xec]|\\xed[\\x80-\\x9e]/{s/.*/Korean/p;q;}' \\
    -e $'/[\\xe5-\\xe9]|\\xe4[\\xb8-\\xbf]/{s/.*/Chinese/p;q;}'
}
only_quotes_a_name() {
  words_of "$1" | LC_ALL=C sed -E -e 's/[!#-&(-~]*[0-9][!#-&(-~]*/ /g' \\
    -e $'s/\\xe3\\x80[\\x81\\x82]|\\xef\\xbc[\\x81\\x8c\\x9a\\x9b\\x9f]/,/g' -e $'s/\\xe3[\\x81-\\xbf][\\x80-\\xbf]|[\\xe4-\\xed][\\x80-\\xbf]{2}/0/g' |
    LC_ALL=C awk 'BEGIN { RS = "\\t" } { bare = /^[ ,.:;!?()*#>-]*0/ || /0[ ,.:;!?()*#>-]*$/; names = gsub(/0+( +0+)*/, " "); words = gsub(/[A-Za-z][A-Za-z]+/, ""); if (bare || words < names * ${LATIN_WORDS_AROUND_A_QUOTED_NAME}) written = 1 } END { exit written }'
}
language_in() {
  only_quotes_a_name "$1" || letters_in "$1"
}
has_words() {
  [ "$(words_of "$1" | LC_ALL=C tr -cs 'A-Za-z\\200-\\377' '\\n' | LC_ALL=C awk 'length($0) >= 2 { n++ } END { print n + 0 }')" -ge ${WORDS_THAT_SHOW_A_LANGUAGE} ]
}
shows_language() {
  [ -n "$(language_in "$1")" ] || has_words "$1"
}
reply_language_words() {
  lang="$(language_in "$1")"
  if [ -z "$lang" ] && [ -n "$4" ]; then
    printf '%s' ${shq(SAID_TO_THE_STARTER_BEFORE_QUOTE)}"$3"${shq(saidToTheStarterAfterQuote(reads))}
    return 0
  fi
  if [ -z "$lang" ]; then
    printf '%s' ${shq(REPLY_LANGUAGE_BEFORE_QUOTE)}"\${3-$1}"${shq(replyLanguageAfterQuote(reads))}
    return 0
  fi
  note="$($2)"
  if [ -z "$(letters_in "$note")" ] && has_words "$note"; then
    printf '%s' ${lastNoteIsNotInIt(reads)}
  else
    printf '%s' ${writeInTheNamedLanguage(reads)}
  fi
}`
export const LANGUAGE_FNS = languageFns(NOTES_AND_REPLY)

export const TAKE_NOTICE_FN = `take_notice() {
  [ -f "$notice" ] && mv -f "$notice" "$notice.$$" 2>/dev/null || return 0
  cat "$notice.$$"
  rm -f "$notice.$$"
}`

export const hookField = (name: string): string =>
  `sed -n 's/.*"${name}"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p'`

const NOT_OPENED_FOR_90_DAYS = '-mtime +90'
const LEFT_BY_A_HOOK_THAT_WAS_KILLED = '-mmin +1'

// ADR-0063
export const STANDING_INSTRUCTIONS_FNS = `conversation_in() {
  conversation=""
  case "$2" in *"\\"$1\\""*) conversation="\${2#*\\"$1\\"*\\"}"; conversation="\${conversation%%\\"*}" ;; esac
  case "$conversation" in *[!A-Za-z0-9-]*) conversation="" ;; esac
}
told_note_of() {
  told_note="\${tab_files%/*/*}/${TOLD_FOLDER_BESIDE_THE_HOOK_FOLDER}/$1"
  [ -n "$1" ] && [ -n "$tab_files" ] && [ -f "$tab_files${LAUNCHED_WITH_SUFFIX}" ]
}
has_no_note() (
  told_note_of "$1" && [ ! -f "$told_note" ]
)
note_told() {
  if [ ! -d "\${told_note%/*}" ]; then
    mkdir -p "\${told_note%/*}" 2>/dev/null
  elif [ ! -f "$told_note" ]; then
    find "\${told_note%/*}" -type f ${NOT_OPENED_FOR_90_DAYS} -exec rm -f {} + 2>/dev/null
  fi
  printf '%s\\n' "$1" > "$told_note.$$" && mv -f "$told_note.$$" "$told_note"
}
rebuilt_from_its_launch() (
  told_note_of "$1" || exit 0
  IFS= read -r launched < "$tab_files${LAUNCHED_WITH_SUFFIX}"
  note_told "$launched"
)
may_have_begun_under_older_instructions() (
  told_note_of "$1" && note_told ""
)
changed_standing_instructions() {
  told_note_of "$1" && [ -f "$tab_files${STANDING_SUFFIX}" ] || return 0
  if [ -f "$told_note" ]; then
    IFS= read -r was < "$told_note"
  else
    { IFS= read -r was; IFS= read -r resumed; } < "$tab_files${LAUNCHED_WITH_SUFFIX}"
    [ "$resumed" = "$1" ] || [ "$resumed" = "${TOLD_TO_NONE_YET}" ] && was=""
  fi
  {
    IFS= read -r version
    if [ "$was" = "$version" ]; then
      if [ -f "$told_note" ]; then printf '%s\\n' "$version" 1<> "$told_note"; else note_told "$version"; fi
      return 0
    fi
    IFS= read -r changed
  } < "$tab_files${STANDING_SUFFIX}"
  mkdir -p "\${told_note%/*}" 2>/dev/null
  find "$told_note.telling" -prune ${LEFT_BY_A_HOOK_THAT_WAS_KILLED} -exec rmdir {} + 2>/dev/null
  mkdir "$told_note.telling" 2>/dev/null || return 0
  was=""
  [ -f "$told_note" ] && IFS= read -r was < "$told_note"
  [ "$was" = "$version" ] || { note_told "$version"; printf '%s' "$changed"; }
  rmdir "$told_note.telling"
}`

// CC§21 CODEX§27 AGY§12
export const KEEP_GOING_FOR_THE_NOTICE_FN = `keep_going_for_the_notice() {
  case "$input" in *'"stop_hook_active":true'*|*'"stop_hook_active": true'*) return 1 ;; esac
  told="$(take_notice)"
  [ -n "$told" ] || return 1
  printf '{"decision":"block","reason":"%s"}\\n' "$told"
}`

// CC§17 CC§19 CODEX§27
export const REMIND_REPLY_LANGUAGE_FN = `${TAKE_NOTICE_FN}
${STANDING_INSTRUCTIONS_FNS}
${KEEP_GOING_FOR_THE_NOTICE_FN}
transcript_of_this_hook() {
  printf '%s' "$input" | grep -o ${TRANSCRIPT_PATH_FIELD} | head -n 1 | sed 's/.*"\\([^"]*\\)"$/\\1/'
}
last_note() {
  tp="$(transcript_of_this_hook)"
  [ -f "$tp" ] || return 0
  tail -n ${TRANSCRIPT_LINES_SEARCHED_FOR_THE_LAST_NOTE} "$tp" |
    LC_ALL=C grep -E '${ASSISTANT_TEXT_RECORD}' |
    tail -n 1 |
    LC_ALL=C sed -n -E 's/.*${ASSISTANT_TEXT_RECORD}${JSON_STRING_BODY}".*/\\2/p' |
    head -c ${QUOTED_NOTE_BYTES} | whole_chars
}
tell_the_model() {
  [ -n "$2" ] || return 0
  printf '{"hookSpecificOutput":{"hookEventName":"%s","additionalContext":"%s"}}\\n' "$1" "$2"
}
remind_reply_language() {
  quote="$(cat "$said" 2>/dev/null)"
  context="$(take_notice)$2"
  starter=""; [ -f "$said${SAID_TO_THE_STARTER}" ] && starter=1
  [ -n "$quote" ] && context="$context$(reply_language_words "$quote" last_note "$quote" "$starter")"
  # CC§17
  changed="$(changed_standing_instructions "$conversation")"
  [ -n "$changed" ] && context="\${context:+$context\\\\n\\\\n}$changed"
  tell_the_model "$1" "$context"
}`

// PLATFORM§36
export const STALE_PR_STATUS_FN = `stale_pr_status() {
  printf '%s' "$1" | grep -qE 'gh pr (create|merge|close|reopen|ready|edit)' &&
    touch -c -t 200001010000 "$HOME/.cache/ccstatusline/git-review/"*.json 2>/dev/null
}`

// ADR-0044 PLATFORM§35
export const NAME_THE_TMUX_SESSION_FN = `name_tmux_session() {
  printf '%s' "$2" > "$1"
  tmux rename-session -t "$TMUX_PANE" "$2" 2>/dev/null && return 0
  if [ -n "$3" ]; then printf '%s' "$3" > "$1"; else rm -f "$1"; fi
}`

// CC§15 CODEX§27
export const REMIND_AFTER_A_TOOL = `fields="$(grep -o -E '"(transcript_path|session_id|agent_id)"[[:space:]]*:[[:space:]]*"[^"]*"')"
  input="$(printf '%s\\n' "$fields" | grep -F '"transcript_path"' | head -n 1)"
  conversation_in session_id "$fields"
  case "$fields" in *'"agent_id"'*) notice=""; tab_files="" ;; esac
  remind_reply_language PostToolUse`

export const insideAJsonString = (text: string): string => JSON.stringify(text).slice(1, -1)

export const inASingleQuotedSedProgram = (text: string): string =>
  insideAJsonString(text)
    .replace(/[.[\]()*+?^$|{}\\/]/g, '\\$&')
    .replaceAll("'", "'\\''")

export const HAND_BACK_COMMAND_ERE = `koloft session send [^ ]+ ${inASingleQuotedSedProgram(RESULT_PLACEHOLDER)}`
export const HAND_BACK_LINE_ERE = `${HAND_BACK_COMMAND_ERE}\\\\n\\\\n`
export const RESULT_GOES_BACK_ERE = `${inASingleQuotedSedProgram(SEND_THE_RESULT_BACK)} ${HAND_BACK_LINE_ERE}`
export const CUT_AN_ENGLISH_HANDOVER = `s/^${HANDOVER_OPENING}.*${RESULT_GOES_BACK_ERE}//`

const openingsCutFromTheOwnersWords = (): string[] =>
  messageArrivesRules()
    .filter((r) => r.countsAs === 'the-owners-words-after-the-opening')
    .map(textOf)

const KOLOFTS_MESSAGE_WRAPPER = '<cross-session-message from-mode=\\\\"[a-z]+\\\\">\\\\n'

const cutTheOpening = (opening: string): string[] => [
  `-e 's/^${KOLOFTS_MESSAGE_WRAPPER}${inASingleQuotedSedProgram(opening)}//'`,
  `-e 's/^${inASingleQuotedSedProgram(opening)}//'`,
  `-e 's/^(${KOLOFTS_MESSAGE_WRAPPER})?${inASingleQuotedSedProgram(opening.trimEnd())}$//'`
]

export const CUT_AN_OPENING_BEFORE_THE_OWNERS_WORDS = openingsCutFromTheOwnersWords()
  .flatMap((opening) => [
    `s/^${inASingleQuotedSedProgram(opening)}//`,
    `s/^${inASingleQuotedSedProgram(opening.trimEnd())}$//`
  ])
  .join('; ')

const QUOTE_PROMPT_SED = [
  `-e '${CUT_AN_ENGLISH_HANDOVER}'`,
  `-e 's/\\\\n\\(Koloft message [A-Za-z0-9-]+\\)\\\\n<\\/cross-session-message>$//'`,
  ...openingsCutFromTheOwnersWords().flatMap(cutTheOpening)
].join(' \\\n      ')

export interface ArmBodies {
  notTheOwnersWords(flag: string): string
  theOwnersWordsAfterTheOpening(flag: string): string
}

function armBody(rule: HookMomentRule, bodies: ArmBodies): string {
  if (!isAnOpeningRule(rule)) return ' ;;'
  const flag = `flag=${shq(insideAJsonString(rule.ifNotSentByKoloft))}`
  return rule.countsAs === 'not-the-owners-words'
    ? bodies.notTheOwnersWords(flag)
    : bodies.theOwnersWordsAfterTheOpening(flag)
}

const inACasePattern = (text: string): string => shq(insideAJsonString(text))

const anOpeningAloneOrOnItsOwnLine = (opening: string): string[] => {
  const alone = opening.trimEnd()
  return alone === opening ? [] : [inACasePattern(alone), `${inACasePattern(`${alone}\n`)}*`]
}

export function messageArms(indent: string, bodies: ArmBodies): string {
  const arms: { patterns: string[]; body: string }[] = []
  for (const rule of messageArrivesRules()) {
    const text = inACasePattern(textOf(rule))
    const patterns = isAnOpeningRule(rule)
      ? [`${text}*`, ...anOpeningAloneOrOnItsOwnLine(textOf(rule))]
      : [text]
    const said = armBody(rule, bodies)
    const last = arms.at(-1)
    if (last?.body === said) last.patterns.push(...patterns)
    else arms.push({ patterns, body: said })
  }
  return arms.map((arm) => `${indent}${arm.patterns.join('|')})${arm.body}`).join('\n')
}

export const NOT_VISIBLE_ASCII_ERE = '([^!-~]|\\\\[nrtfb]|\\\\u[0-9a-fA-F]{4})'
export const CUT_ALL_BEFORE_THE_FIRST_VISIBLE_ASCII = `'s/^${NOT_VISIBLE_ASCII_ERE}+//'`

// CC§19
export const QUOTE_PROMPT_FN = `prompt_body() {
  printf '%s' "$input" |
    LC_ALL=C sed -n -E 's/.*"prompt"[[:space:]]*:[[:space:]]*"${JSON_STRING_BODY}".*/\\1/p'
}
quote_prompt() {
  prompt_body |
    LC_ALL=C sed -E ${QUOTE_PROMPT_SED} |
    head -c ${QUOTED_PROMPT_BYTES} | whole_chars
}
save_quote() {
  q="$(quote_prompt)"
  [ -n "$q" ] || return 0
  if [ ! -s "$said" ] || shows_language "$q"; then printf '%s\\n' "$q" > "$said"; rm -f "$said${SAID_TO_THE_STARTER}"; fi
}`

export const shellCall = (keyField: string): string =>
  `where="$(printf '%s' "$input" | ${hookField('cwd')})"; key="$(shell_key "$(printf '%s' "$input" | ${hookField(keyField)})")"`

export const SHELL_WROTE_FIELD = 'wrote'
export const SHELL_WROTE_EVENT = 'shell-wrote'

const OLDER_THAN_A_DAY = '-mtime +0'

// CC§15 CODEX§27 AGY§12
export const SHELL_WRITES_FNS = `files_now() {
  top="$(cd "$1" 2>/dev/null && inside="$(git rev-parse --show-prefix 2>/dev/null)" && here="$PWD/" && printf '%s' "\${here%"$inside"}")"
  top="\${top%/}"
  [ -n "$top" ] || return 0
  printf '%s\\n' "$top"
  ( cd "$top" && git ls-files -z -m -o --exclude-standard 2>/dev/null |
    if stat -c %s . >/dev/null 2>&1; then xargs -0 stat -c '%.9Y %s %n'; else xargs -0 stat -f '%Fm %z %N'; fi 2>/dev/null )
}
shell_key() {
  printf '%s' "$1" | tr -cd 'A-Za-z0-9_-'
}
shell_before() {
  [ -n "$2" ] || return 0
  find "\${TMPDIR:-/tmp}/" -maxdepth 1 -name 'koloft-shell-*' -type f ${OLDER_THAN_A_DAY} -exec rm -f {} + 2>/dev/null
  files_now "$1" | LC_ALL=C sort > "\${TMPDIR:-/tmp}/koloft-shell-$2" 2>/dev/null
}
shell_wrote() {
  was="\${TMPDIR:-/tmp}/koloft-shell-$2"
  [ -n "$2" ] && [ -f "$was" ] || return 0
  files_now "$1" | LC_ALL=C sort > "$was.now" 2>/dev/null
  top="$(head -n 1 "$was.now")"
  if [ -n "$top" ] && [ "$top" = "$(head -n 1 "$was")" ]; then
    wrote="$(LC_ALL=C comm -13 "$was" "$was.now" | sed 's/^[^ ]* [^ ]* //' |
      awk -v top="$top" '{ print top "/" $0 }' | LC_ALL=C grep -v '["\\\\[:cntrl:]]' | sed 's/.*/"&"/' | paste -s -d , -)"
    [ -n "$wrote" ] && printf ',"${SHELL_WROTE_FIELD}":[%s]' "$wrote"
  fi
  if [ -n "$3" ]; then mv -f "$was.now" "$was"; else rm -f "$was" "$was.now"; fi
}`

export const SHELL_WROTE_SINCE_SNAPSHOT_FN = `shell_wrote_since_snapshot() {
  snapshot="\${TMPDIR:-/tmp}/koloft-shell-$1"
  [ -f "$snapshot" ] || return 0
  IFS= read -r snapshot_top < "$snapshot"
  shell_wrote "$snapshot_top" "$1"
}`

// ADR-0031
export const QUOTE_UNLESS_KOLOFT_SAVED_THE_OWNERS_WORDS = `if [ -f "$said${HANDED_OVER_TASK_COMES_FIRST}" ]; then
       rm -f "$said${HANDED_OVER_TASK_COMES_FIRST}"
     else
       save_quote
     fi`
