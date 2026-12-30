import { ownCopyFolderName } from '../cliRuntime'
import { SAYS_ITS_VERSION_SED, VERSION_AT_LEAST_AWK } from '../cliMinimums'
import { START_IN_BACKGROUND_ONCE_FN, STILL_IN_BACKGROUND_FN } from '../backgroundJobSh'
import { REMOTE_HOME } from './paths'

export interface OwnCopyWanted {
  version: string
  takenBack: readonly string[]
}

export interface OwnCopyOnAMachine {
  command: string
  product: string
  minVersion: string
  downloadIs: string
  fetchIntoFolder: string
  whenNoCopyRuns: string
}

export const OWN_COPY_SUFFIX = '.own-copy'

const A_START_WAITS_FOR_A_DOWNLOAD_AT_MOST_S = 15
const A_START_WAITS_WHEN_ONLY_A_BAD_VERSION_IS_THERE_S = 5 * 60
export const DOWNLOAD_GIVES_UP_AFTER_MIN = 60
const DOWNLOAD_AGAIN_AFTER_MIN = 10
const A_HOPELESS_DOWNLOAD_AGAIN_AFTER_MIN = 24 * 60
const A_COPY_NOBODY_USED_IS_KEPT_FOR_MIN = 24 * 60
const FREE_DISK_A_DOWNLOAD_NEEDS_KB = 1024 * 1024

export const newestOwnCopyFirstOnPath = (command: string): string =>
  `copies="${REMOTE_HOME}/${ownCopyFolderName(command)}"; for copy in $(ls "$copies" 2>/dev/null | sort -t . -k 1,1n -k 2,2n -k 3,3n); do PATH="$copies/$copy:$PATH"; done`

// ADR-0066 ADR-0067
export const OWN_COPY_FNS = `${STILL_IN_BACKGROUND_FN}
${START_IN_BACKGROUND_ONCE_FN}
version_it_says() { "$1" --version 2>/dev/null | sed -n '${SAYS_ITS_VERSION_SED}'; }
is_at_least() { awk -v a="$1" -v b="$2" '${VERSION_AT_LEAST_AWK}'; }
none=0 too_old=1 known_bad=2 untested=3 good=4
fitness_of() {
  [ -n "$1" ] || { echo $none; return; }
  is_at_least "$1" "$least" || { echo $too_old; return; }
  case " $taken_back " in *" $1 "*) echo $known_bad; return ;; esac
  if is_at_least "$want" "$1"; then echo $good; else echo $untested; fi
}
find_the_best_copy() {
  copy= copy_fits=$none
  for folder in "$copies"/[0-9]*; do
    found=\${folder##*/}
    [ "$(version_it_says "$folder/$command")" = "$found" ] || continue
    fits=$(fitness_of "$found")
    if [ "$fits" -gt "$copy_fits" ] || { [ "$fits" = "$copy_fits" ] && is_at_least "$found" "$copy"; }; then
      copy=$found copy_fits=$fits
    fi
  done
}
why_not() { printf '%s' "$1" > "$copies/.$want.why"; return 1; }
another_try_ends_the_same() { : > "$copies/.$want.hopeless"; why_not "$1"; }
kind_of_computer() {
  system= processor= musl=
  case "$(uname -s)" in Linux) system=linux ;; Darwin) system=darwin ;; esac
  case "$(uname -m)" in x86_64|amd64) processor=x64 ;; aarch64|arm64) processor=arm64 ;; esac
  if [ "$system" = linux ] && { [ -f /lib/libc.musl-x86_64.so.1 ] || [ -f /lib/libc.musl-aarch64.so.1 ] || ldd /bin/ls 2>&1 | grep -q musl; }; then musl=musl; fi
  [ -n "$system" ] && [ -n "$processor" ]
}
none_is_made_for_it_by() { why_not "$1 makes none for its kind of computer ($(uname -s) $(uname -m)\${musl:+ with musl})"; }
has_the_checksum() {
  printf '%s  %s\\n' "$3" "$2" > "$1/sum.txt"
  { [ -n "$3" ] && matches_its_sum "$1"; } || { why_not "the download does not match the checksum $4 gives for it"; return 1; }
  rm -f "$1/sum.txt"
}
is_signed_by() {
  [ "$system" != darwin ] || /usr/bin/codesign --verify --strict "$2" "$3" 2>/dev/null ||
    { another_try_ends_the_same "the download is not signed by $1"; return 1; }
}
download_the_copy() {
  new="$copies/.$want.new.$$"
  free=$(df -Pk "$copies" 2>/dev/null | awk 'NR == 2 { print $4 }')
  rm -f "$copies/.$want.why"
  if [ "\${free:-${FREE_DISK_A_DOWNLOAD_NEEDS_KB}}" -lt ${FREE_DISK_A_DOWNLOAD_NEEDS_KB} ]; then
    why_not "it has less than 1 GB of free disk space"
  elif ! have curl && ! have wget; then
    why_not "it has neither curl nor wget"
  else
    mkdir "$new" && "fetch_\${command}_into" "$new" "$want" &&
      { [ "$(version_it_says "$new/$command")" = "$want" ] || another_try_ends_the_same "the program does not start here"; } &&
      rm -rf "$copies/$want" && mv "$new" "$copies/$want"
  fi
  rm -rf "$new"
}
get_the_wanted_copy() {
  download="$copies/.$want.download"
  if ! still_in_background "$download" ${DOWNLOAD_GIVES_UP_AFTER_MIN}; then
    [ -n "$(find "$copies/.$want.hopeless" -mmin -${A_HOPELESS_DOWNLOAD_AGAIN_AFTER_MIN} 2>/dev/null)" ] ||
      find "$download" -mmin +${DOWNLOAD_AGAIN_AFTER_MIN} -exec rm -f {} + 2>/dev/null
    start_in_background_once "$download" download_the_copy
  fi
  still_in_background "$download" ${DOWNLOAD_GIVES_UP_AFTER_MIN} || return 0
  say "downloading $product $want for Koloft to use on this machine ($download_is, once per version)"
  best=$copy_fits
  [ "$theirs_fits" -le "$best" ] || best=$theirs_fits
  case $best in
    $good|$untested) at_most=${A_START_WAITS_FOR_A_DOWNLOAD_AT_MOST_S} ;;
    $known_bad) at_most=${A_START_WAITS_WHEN_ONLY_A_BAD_VERSION_IS_THERE_S} ;;
    *) at_most=${DOWNLOAD_GIVES_UP_AFTER_MIN * 60} ;;
  esac
  waited=0
  while [ "$waited" -lt "$at_most" ] && still_in_background "$download" ${DOWNLOAD_GIVES_UP_AFTER_MIN}; do
    sleep 1
    waited=$((waited + 1))
  done
}
a_process_runs() {
  real=$(cd "$1" 2>/dev/null && pwd -P) || return 1
  if [ -d /proc/self ]; then ls -l /proc/[0-9]*/exe 2>/dev/null | grep -qF -- "-> $real/"
  else [ -n "$(/usr/sbin/lsof -t "$real/$command" 2>/dev/null)" ]; fi
}
remove_copies_nobody_uses() {
  for folder in "$copies"/[0-9]* "$copies"/.[0-9]*; do
    [ -e "$folder" ] && [ "\${folder##*/}" != "$want" ] || continue
    [ -n "$(find "$folder" -prune -mmin +${A_COPY_NOBODY_USED_IS_KEPT_FOR_MIN})" ] || continue
    a_process_runs "$folder" || rm -rf "$folder"
  done
}
where_the_login_shell_looks() { ( PATH="$PATH\${login_path:+:$login_path}"; "$@" ); }
run_koloft_copy_of() {
  command=$1 product=$2 least=$3 download_is=$4 copies="${REMOTE_HOME}/${ownCopyFolderName('$1')}" runs= runs_koloft_copy= runs_theirs=
  if [ -n "$want" ]; then
    mkdir -p "$copies"
    theirs=$(where_the_login_shell_looks version_it_says "$command")
    theirs_fits=$(fitness_of "$theirs")
    if [ -z "$theirs" ] && where_the_login_shell_looks have "$command"; then theirs_fits=$untested; fi
    find_the_best_copy
    if [ "$theirs" != "$want" ] && [ "$copy" != "$want" ]; then
      get_the_wanted_copy
      find_the_best_copy
    fi
    newer= told=
    [ "$theirs_fits" -le $too_old ] || runs=$theirs runs_theirs=1
    if [ "$copy_fits" -gt "$theirs_fits" ] || { [ "$copy_fits" = $good ] && [ "$theirs" != "$want" ]; }; then
      if [ "$copy_fits" -gt $too_old ]; then
        runs=$copy runs_koloft_copy="$copies/$copy/$command" runs_theirs=
        touch "$copies/$copy"
        [ "$theirs_fits" -le $known_bad ] || is_at_least "$copy" "$theirs" || newer=$theirs
      fi
    fi
    if [ "$runs" != "$want" ]; then
      if [ -n "$runs" ]; then told="$product $runs"
      elif [ -n "$runs_theirs" ]; then told="the $product that is already on this machine"
      else told="the newest $product"; fi
      told="This session runs $told. Koloft is tested with $want, which"
      if still_in_background "$copies/.$want.download" ${DOWNLOAD_GIVES_UP_AFTER_MIN}; then
        told="$told this machine is still downloading."
      else
        why=$(cat "$copies/.$want.why" 2>/dev/null)
        told="$told could not be put on this machine: \${why:-the download broke off}."
      fi
      [ "$(fitness_of "$runs")" != $known_bad ] || told="$told $runs has a known problem with Koloft and may misbehave."
      say "$told"
    fi
    printf '%s\\n' "$runs_koloft_copy" "$newer" "$told" > "$tab_files${OWN_COPY_SUFFIX}"
  fi
  remove_copies_nobody_uses
}`

export const ensureOwnCopyOnAMachine = (
  agent: OwnCopyOnAMachine
): { functions: string; install: string } => ({
  functions: `fetch_${agent.command}_into() {
${agent.fetchIntoFolder}
}`,
  install: `  run_koloft_copy_of ${agent.command} '${agent.product}' ${agent.minVersion} '${agent.downloadIs}'
  if [ -z "$runs_koloft_copy$runs_theirs" ]; then
${agent.whenNoCopyRuns}
  fi`
})
