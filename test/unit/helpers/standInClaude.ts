export const ONLY_A_NEWER_CLAUDE_KNOWS_IT = 'a-value-only-a-newer-claude-knows'

export const standInClaude = (home: string, version: string, namesModels = ''): string => `#!/bin/sh
version=${version}
home="${home}"
{ echo "$version $1" >> "$home/asked"; } 2>/dev/null
isOn() { case "$1" in 1|true|yes|on) return 0 ;; esac; return 1; }
updatesAreOffInItsEnvironment() {
  isOn "$DISABLE_AUTOUPDATER" || isOn "$DISABLE_UPDATES" || [ -n "$CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC" ]
}
holds() {
  [ -f "$2" ] || return 1
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in *"$1"*) return 0 ;; esac
  done < "$2"
  return 1
}
aSettingsFileHolds() {
  holds "$1" "$HOME/.claude/settings.json" || holds "$1" .claude/settings.json || holds "$1" .claude/settings.local.json
}
case "$1" in
  --version)
    [ ! -f "$home/version-first" ] || . "$home/version-first"
    echo "$version (Claude Code)"; exit 0 ;;
  doctor)
    [ ! -f "$home/doctor-first" ] || . "$home/doctor-first"
    if updatesAreOffInItsEnvironment || aSettingsFileHolds DISABLE_AUTOUPDATER; then
      echo "Auto-updates: disabled (set by env: DISABLE_AUTOUPDATER)"
    elif holds '"autoUpdates": false' "$HOME/.claude.json"; then echo "Auto-updates: disabled (config)"
    else echo "Auto-updates: enabled"; fi
    ! aSettingsFileHolds ${ONLY_A_NEWER_CLAUDE_KNOWS_IT} || printf 'Invalid settings\\n- settings.json › mode: not valid\\n'
    exit 0 ;;
  update)
    [ ! -f "$home/update-brings" ] || cp "$home/update-brings" "$0"
    exit 0 ;;
esac
echo "$0" >> "$home/ran"
env > "$home/env-of-the-last"
printf '%s\\n' "$@" > "$home/args-of-the-last"
[ -z "$KOLOFT_TAB_ID" ] || printf '%s\\n' "$@" > "$home/args-of-$KOLOFT_TAB_ID"
CLAUDECODE=1 claude --version > "$home/claude-typed-inside" 2>&1
exit 0
: ${namesModels}
`
