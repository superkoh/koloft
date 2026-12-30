export const STILL_IN_BACKGROUND_FN = `still_in_background() {
  [ -e "$1" ] && [ -n "$(find "$1" -mmin -"$2")" ] && kjob="$(cat "$1")" &&
    { [ -z "$kjob" ] || kill -0 "$kjob" 2>/dev/null; }
}`

// CC§16
export const START_IN_BACKGROUND_ONCE_FN = `start_in_background_once() {
  kmark="$1"
  shift
  ( set -C; echo $$ > "$kmark" ) 2>/dev/null || return 0
  set -m 2>/dev/null
  { "$@"; echo done > "$kmark"; } </dev/null >/dev/null 2>&1 &
  echo $! > "$kmark"
  set +m
}`
