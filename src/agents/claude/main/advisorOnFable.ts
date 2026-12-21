import { isAUtilTerminalGuard } from '../../../main/utilTerminalGuard'

export const ADVISOR_SWITCH_ENV = 'CLAUDE_CODE_DISABLE_ADVISOR_TOOL'
export const KOLOFT_TURNED_THE_ADVISOR_OFF = 'KOLOFT_ADVISOR_OFF'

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
  if [ -z "$am" ] && [ -n "$ar" ] && command -v perl >/dev/null 2>&1; then
    am="$(perl -ne 'while (/("modelId":"[^"]*")/g) { $named = $1 } while (/("message":[{]"model":"claude-[^"]*")/g) { $replied = $1 } END { print defined $named ? $named : $replied }' "$acfg"/projects/*/"$ar".jsonl 2>/dev/null)"
  elif [ -z "$am" ] && [ -n "$ar" ]; then
    am="$(grep -h -o '"modelId":"[^"]*"' "$acfg"/projects/*/"$ar".jsonl 2>/dev/null | tail -n 1)"
    [ -n "$am" ] || am="$(grep -h -o '"message":{"model":"claude-[^"]*"' "$acfg"/projects/*/"$ar".jsonl 2>/dev/null | tail -n 1)"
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

const MACHINE_CLAUDE_MARK = 'koloft machine claude'

// CC§29
export const MACHINE_CLAUDE = `#!/bin/sh
: ${MACHINE_CLAUDE_MARK}
${ADVISOR_OFF_ON_FABLE_FN}
advisor_off_on_fable "$@"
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
