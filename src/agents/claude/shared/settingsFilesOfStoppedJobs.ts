const CANNOT_TELL = 'exit 1'

// CC§5
export const SAY_SETTINGS_FILES_NAMED_BY_JOBS_SH = `of_tabs=$(value_koloft_tmux_gives_tabs CLAUDE_CONFIG_DIR) || ${CANNOT_TELL}
default="$HOME/.claude"
[ -e "$default" ] || [ -L "$default" ] || default=
for config in "$default" "$CLAUDE_CONFIG_DIR" "$of_tabs"; do
  [ -n "$config" ] || continue
  [ -x "$config" ] || ${CANNOT_TELL}
  jobs="$config/jobs"
  [ -e "$jobs" ] || [ -L "$jobs" ] || continue
  [ -r "$jobs" ] && [ -x "$jobs" ] || ${CANNOT_TELL}
  for job in "$jobs"/*/; do [ ! -d "$job" ] || [ -x "$job" ] || ${CANNOT_TELL}; done
  set -- "$jobs"/*/state.json
  [ -e "$1" ] || [ -L "$1" ] || continue
  LC_ALL=C awk -F '["/]' '
    FNR == 1 { if (files_read && last != "}") cut_off = 1; files_read++; last = "" }
    NF { last = $0 }
    { for (i = 1; i <= NF; i++) if ($i ~ /[.]json$/) print $i }
    END { exit cut_off || last != "}" || files_read != ARGC - 1 }' "$@" 2>/dev/null || ${CANNOT_TELL}
done`
