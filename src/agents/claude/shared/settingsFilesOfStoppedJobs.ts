const CONFIG_FOLDERS_TABS_USED = '"$HOME/.koloft/claude-config-folders"'
const CANNOT_TELL = 'exit 1'

// CC§5
export const NOTE_THE_CONFIG_FOLDER_THIS_TAB_USES_SH = `config="\${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
  grep -qxF -e "$config" ${CONFIG_FOLDERS_TABS_USED} 2>/dev/null || printf '%s\\n' "$config" >> ${CONFIG_FOLDERS_TABS_USED}`

// CC§5
export const SAY_SETTINGS_FILES_NAMED_BY_JOBS_SH = `[ -s ${CONFIG_FOLDERS_TABS_USED} ] && [ -r ${CONFIG_FOLDERS_TABS_USED} ] || ${CANNOT_TELL}
folders=$({ printf '%s\\n' "$HOME/.claude" "\${CLAUDE_CONFIG_DIR:-$HOME/.claude}"; cat ${CONFIG_FOLDERS_TABS_USED}; } | sort -u) || ${CANNOT_TELL}
printf '%s\\n' "$folders" | while IFS= read -r config; do
  [ "$config" = "$HOME/.claude" ] && [ ! -e "$config" ] && [ ! -L "$config" ] && continue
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
