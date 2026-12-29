export const ONLY_A_NEWER_AGY_KNOWS_IT = 'a-value-only-a-newer-agy-knows'

// AGY§3 AGY§43
export const standInAgy = (home: string, version: string): string => `#!/bin/sh
version=${version}
home="${home}"
{ echo "$version $1" >> "$home/asked"; } 2>/dev/null
case "$1" in
  --version) echo "$version"; exit 0 ;;
  update)
    [ ! -f "$home/update-brings" ] || cp "$home/update-brings" "$0"
    exit 0 ;;
esac
gemini= log= word=
for word in "$@"; do
  case "$word" in
    --gemini_dir=*) gemini="\${word#--gemini_dir=}" ;;
    --log-file=*) log="\${word#--log-file=}" ;;
  esac
done
own="$gemini/antigravity-cli"
if [ "$word" = models ]; then
  echo "$gemini" >> "$home/settings-read-in"
  echo "\${AGY_CLI_DISABLE_AUTO_UPDATE:-may update itself}" >> "$home/updates-while-reading"
  [ ! -f "$home/look-first" ] || . "$home/look-first"
  if /usr/bin/grep -q '"modelProvider": *"gemini"' "$own/settings.json" && [ -z "$GEMINI_API_KEY" ]; then exit 1; fi
  theme=$(/usr/bin/sed -n 's/.*"colorScheme": *"\\([^"]*\\)".*/\\1/p' "$own/settings.json")
  if /usr/bin/grep -q ${ONLY_A_NEWER_AGY_KNOWS_IT} "$own/settings.json" ||
    { [ -n "$theme" ] && [ ! -f "$own/themes/$theme.json" ]; }; then
    echo "failed to load cli settings, using defaults: invalid settings: made up" >> "$log"
  fi
  echo "CLI settings initialized" >> "$log"
  exit 0
fi
echo "$0" >> "$home/ran"
env > "$home/env-of-the-last"
printf '%s\\n' "$@" > "$home/args-of-the-last"
cat "$own/antigravity-oauth-token" > "$home/sign-in-of-the-last" 2>/dev/null
ls "$own/conversations" > "$home/conversations-of-the-last"
agy --version > "$home/agy-typed-inside" 2>&1
exit 0
`
