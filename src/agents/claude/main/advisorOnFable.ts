import {
  MAY_TELL_THE_MODEL,
  OPENS_A_TURN_IN_PERL_AND_AWK,
  SKILL_NAMES_THE_MODEL_IN_PERL_AND_AWK
} from './transcriptModelPatterns'
import { isAUtilTerminalGuard } from '../../../main/utilTerminalGuard'

export const ADVISOR_SWITCH_ENV = 'CLAUDE_CODE_DISABLE_ADVISOR_TOOL'
export const KOLOFT_TURNED_THE_ADVISOR_OFF = 'KOLOFT_ADVISOR_OFF'

// CC§29
const MODEL_TOLD = '"modelId":"[^"]*"'
const MODEL_THAT_REPLIED = '"message":[{]"model":"claude-[^"]*"'

// CC§29 PLATFORM§3
export const ADVISOR_OFF_ON_FABLE_FN = `advisor_off_on_fable() {
  am=""; ar=""; aw=""; resumed=0
  for a in "$@"; do
    case "$aw" in
      m) am="$a"; aw=""; continue ;;
      r) aw=""; case "$a" in -*) ;; *) ar="$a"; continue ;; esac ;;
    esac
    case "$a" in
      --) break ;;
      --mode[l]) aw=m ;;
      --mode[l]=*) am="\${a#*=}" ;;
      -r|--resume) aw=r; resumed=1 ;;
      --resume=*) ar="\${a#--resume=}"; resumed=1 ;;
      -c|--continue) resumed=1 ;;
    esac
  done
  [ -n "$am" ] || am="$ANTHROPIC_MODEL"
  acfg="\${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
  if [ -z "$am" ] && [ -n "$ar" ]; then
    set -- "$acfg"/projects/*/"$ar".jsonl
    am="$(PERL5OPT= PERL5LIB= perl -e 'while (<<>>) { if (${OPENS_A_TURN_IN_PERL_AND_AWK}) { $skill = 0 } if (${SKILL_NAMES_THE_MODEL_IN_PERL_AND_AWK}) { $skill = 1 } next if $skill; while (/(${MODEL_TOLD})/g) { $told = $1 } while (/(${MODEL_THAT_REPLIED})/g) { $replied = $1 } } print defined $told ? $told : $replied' "$@" 2>/dev/null)" ||
      am="$(grep -hE '${MAY_TELL_THE_MODEL}' "$@" 2>/dev/null | LC_ALL=C awk '
${OPENS_A_TURN_IN_PERL_AND_AWK} { skill = 0 }
${SKILL_NAMES_THE_MODEL_IN_PERL_AND_AWK} { skill = 1 }
skill { next }
match($0, /${MODEL_TOLD}/) { told = substr($0, RSTART, RLENGTH) }
match($0, /${MODEL_THAT_REPLIED}/) { replied = substr($0, RSTART, RLENGTH) }
END { print (told != "" ? told : replied) }')"
  elif [ -z "$am" ] && [ "$resumed" = 0 ]; then
    am="$(sed -n 's/.*"model"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' "$acfg/settings.json" 2>/dev/null | head -n 1)"
  fi
  case "$am" in
    *[Ff]able*)
      if [ "$${ADVISOR_SWITCH_ENV}" != 1 ]; then
        ${ADVISOR_SWITCH_ENV}=1; ${KOLOFT_TURNED_THE_ADVISOR_OFF}=1
        export ${ADVISOR_SWITCH_ENV} ${KOLOFT_TURNED_THE_ADVISOR_OFF}
      fi ;;
    *)
      if [ "$${KOLOFT_TURNED_THE_ADVISOR_OFF}" = 1 ]; then
        unset ${ADVISOR_SWITCH_ENV} ${KOLOFT_TURNED_THE_ADVISOR_OFF}
      fi ;;
  esac
}`

export const KOLOFTS_CLAUDE_ENV = 'KOLOFT_CLAUDE_PROGRAM'

const MACHINE_CLAUDE_MARK = 'koloft machine claude'

// CC§29
export const MACHINE_CLAUDE = `#!/bin/sh
: ${MACHINE_CLAUDE_MARK}
${ADVISOR_OFF_ON_FABLE_FN}
advisor_off_on_fable "$@"
copy="$${KOLOFTS_CLAUDE_ENV}"
unset ${KOLOFTS_CLAUDE_ENV}
[ -n "$copy" ] && exec "$copy" "$@"
IFS=:
set -f
past_koloft=0
for d in $PATH; do
  [ -f "$d/claude" ] && [ -x "$d/claude" ] || continue
  if head -n 2 "$d/claude" 2>/dev/null | grep -q "${MACHINE_CLAUDE_MARK}"; then past_koloft=1; continue; fi
  if ${isAUtilTerminalGuard('"$d/claude"')}; then continue; fi
  [ "$past_koloft" = 1 ] && exec "$d/claude" "$@"
done
echo "claude: not found" >&2
exit 127
`
