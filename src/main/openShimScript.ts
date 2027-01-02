import fs from 'fs'
import os from 'os'
import path from 'path'
import { VIEWABLE_EXTENSIONS } from '@shared/preview'
import { shq } from '@shared/shellQuote'
import { A_BACKGROUND_COPY_RUNS_THIS } from '@core/agent/registry'
import { BEING_REMOVED, SHORT_TMP_DIR, OPEN_SHIM_FOLDER } from './leftovers'

const EXT_GLOBS = VIEWABLE_EXTENSIONS.map((e) => `*${e}`).join('|')

export const NEWID_FN = `newid() {
  u="$(uuidgen 2>/dev/null | tr 'A-Z' 'a-z')"
  if [ -z "$u" ] && [ -r /proc/sys/kernel/random/uuid ]; then u="$(cat /proc/sys/kernel/random/uuid)"; fi
  echo "$u"
}`

// ADR-0062
export const KOLOFT_PID_FILE_ENV = 'KOLOFT_PID_FILE'
// PLATFORM§91
const pidIn = (file: string): string =>
  `case "$(LC_ALL=C kill -0 "$(cat ${file} 2>/dev/null)" 2>&1 && echo alive)" in alive|*"not permitted"*) ;; *) false ;; esac`
export const KOLOFT_IS_RUNNING = pidIn(`"$${KOLOFT_PID_FILE_ENV}"`)
export const koloftIsRunning = (pidFile: string | undefined): string =>
  pidFile ? pidIn(shq(pidFile)) : 'true'

const WHY_NOT_FOR_A_BACKGROUND_COPY =
  'koloft: this session runs in the background, and what it asks Koloft would reach the tab of another session. Nothing was done. Tell the owner what you wanted Koloft for.'

// CC§5 ADR-0052
export const REFUSE_A_BACKGROUND_COPY = `if ${A_BACKGROUND_COPY_RUNS_THIS}; then
  echo ${shq(WHY_NOT_FOR_A_BACKGROUND_COPY)} >&2
  exit 1
fi`

const OPEN_SHIM_MARK = ': koloft open shim'

export const OPEN_SHIM_HEAD = `#!/usr/bin/env bash
${OPEN_SHIM_MARK}
self_dir="$(cd "$(dirname "$0")" >/dev/null 2>&1 && pwd)"

passthrough() {
  real=""
  old_ifs="$IFS"; IFS=":"
  set -f
  for d in $PATH; do
    [ "$d" = "$self_dir" ] && continue
    [ -f "$d/open" ] && [ -x "$d/open" ] || continue
    if head -n 2 "$d/open" 2>/dev/null | grep -q "koloft open shim"; then continue; fi
    real="$d/open"; break
  done
  set +f
  IFS="$old_ifs"
  [ -z "$real" ] && real="/usr/bin/open"
  exec "$real" "$@"
}
`

export const OPEN_SHIM_TARGET = `[ "$#" -eq 1 ] || passthrough "$@"
case "$1" in -*) passthrough "$@" ;; esac

f="$1"
url=""
abs=""
case "$f" in
  http://*|https://*) url="$f" ;;
  file://localhost/*) f="\${f#file://localhost}"; f="$(printf '%b' "\${f//%/\\\\x}")" ;;
  file:///*) f="\${f#file://}"; f="$(printf '%b' "\${f//%/\\\\x}")" ;;
  *://*) passthrough "$@" ;;
esac
if [ -z "$url" ]; then
  low="$(printf '%s' "$f" | tr '[:upper:]' '[:lower:]')"
  case "$low" in
    ${EXT_GLOBS}) ;;
    *) passthrough "$@" ;;
  esac
  [ -f "$f" ] || passthrough "$@"
  case "$f" in /*) abs="$f" ;; *) abs="$PWD/$f" ;; esac
fi
if [ "$(printf '%s' "$abs$url$PWD" | LC_ALL=C tr -d '[:cntrl:]')" != "$abs$url$PWD" ]; then passthrough "$@"; fi

${NEWID_FN}

esc() { printf '%s' "$1" | sed -e 's/\\\\/\\\\\\\\/g' -e 's/"/\\\\"/g'; }

write_drop() {
  oid="$(newid)"
  [ -n "$oid" ] || oid="$$-$(date +%s)"
  part="$1/$oid.part"
  printf '{"tabId":"%s","openId":"%s","path":"%s","url":"%s","cwd":"%s","ts":%s}\\n' \\
    "$(esc "$2")" "$oid" "$(esc "$abs")" "$(esc "$url")" "$(esc "$PWD")" "$(date +%s)" > "$part" 2>/dev/null \\
    && mv "$part" "$1/$oid.json" 2>/dev/null && return 0
  rm -f "$part" 2>/dev/null
  return 1
}
`

export const TAB_OPEN_SHIM_SENT = 'koloft-open:sent'

// CODEX§12
function tabOpenShimScript(requestDir: string, koloftPidFile: string | undefined): string {
  const dir = shq(requestDir)
  return `${OPEN_SHIM_HEAD}
[ -d ${dir} ] && ${koloftIsRunning(koloftPidFile)} || passthrough "$@"
${OPEN_SHIM_TARGET}
if write_drop ${dir} ""; then echo ${TAB_OPEN_SHIM_SENT}; else echo koloft-open:blocked; fi
exit 0
`
}

export const NO_REPLY_ENV = 'KOLOFT_NO_REPLY'

export const REMOTE_OPEN_SHIM = `${OPEN_SHIM_HEAD}
[ -n "$KOLOFT_TAB_ID" ] || passthrough "$@"
${OPEN_SHIM_TARGET}
${NO_REPLY_ENV}=1 "$self_dir/koloft" open "$abs$url" >/dev/null 2>&1 || passthrough "$@"
exit 0
`

const ZSH_DOTFILES = ['.zshenv', '.zprofile', '.zshrc', '.zlogin', '.zlogout']
const ZSH_FILES_AFTER_PATH_HELPER = ['.zprofile', '.zshrc', '.zlogin']
const USER_ZDOTDIR_VAR = 'koloft_user_zdotdir'
const FOUND_ZDOTDIR_VAR = 'koloft_found_zdotdir'
const USER_BASH_ENV_VAR = 'koloft_user_bash_env'

const SHELL_FILE_VARS = ['ZDOTDIR', 'BASH_ENV'] as const

function usersValueBehind(name: string, found: string): string | undefined {
  const [file, variable] =
    name === 'ZDOTDIR'
      ? [path.join(found, '.zshenv'), USER_ZDOTDIR_VAR]
      : [found, USER_BASH_ENV_VAR]
  const itsLine = new RegExp(`^${variable}='((?:[^']|'\\\\'')*)'$`, 'm')
  try {
    const line = fs.readFileSync(file, 'utf8').match(itsLine)
    return line?.[1].replace(/'\\''/g, "'") || undefined
  } catch {
    return undefined
  }
}

const isAKoloftRunsShim = (dir: string): boolean => OPEN_SHIM_FOLDER.test(path.basename(dir))
const inAKoloftRunsShim = (file: string): boolean => isAKoloftRunsShim(path.dirname(file))

function holdsAKoloftsOpenShim(dir: string): boolean {
  try {
    return fs.readFileSync(path.join(dir, 'open'), 'utf8').includes(OPEN_SHIM_MARK)
  } catch {
    return false
  }
}

export function forgetAnOuterKoloftsShell(env: NodeJS.ProcessEnv): void {
  for (const name of SHELL_FILE_VARS) {
    const file = env[name]
    if (!file || !inAKoloftRunsShim(file)) continue
    const users = usersValueBehind(name, file)
    if (users && !inAKoloftRunsShim(users)) env[name] = users
    else delete env[name]
  }
  if (env.PATH)
    env.PATH = env.PATH.split(':')
      .filter((dir) => !isAKoloftRunsShim(dir) && !holdsAKoloftsOpenShim(dir))
      .join(':')
}

// PLATFORM§2 CODEX§12
function zdotFile(
  name: string,
  userZdotdir: string | undefined,
  zdotDir: string,
  shimDir: string
): string {
  const own = `"\${ZDOTDIR:-$HOME}/${name}"`
  return [
    `${FOUND_ZDOTDIR_VAR}="\${ZDOTDIR-}"`,
    ...(name === '.zshenv' ? [`${USER_ZDOTDIR_VAR}=${userZdotdir ? shq(userZdotdir) : "''"}`] : []),
    `if [ -n "$${USER_ZDOTDIR_VAR}" ]; then ZDOTDIR="$${USER_ZDOTDIR_VAR}"; else unset ZDOTDIR; fi`,
    `[ -f ${own} ] && . ${own}`,
    `${USER_ZDOTDIR_VAR}="\${ZDOTDIR-}"`,
    `export ZDOTDIR="$${FOUND_ZDOTDIR_VAR}"`,
    ...(ZSH_FILES_AFTER_PATH_HELPER.includes(name)
      ? [
          `if [ "$ZDOTDIR" = ${shq(zdotDir)} ]; then path=(${shq(shimDir)} \${path:#${shq(shimDir)}}); fi`
        ]
      : []),
    ''
  ].join('\n')
}

// CODEX§12
export function loginShellIsBash(): boolean {
  return path.basename(os.userInfo().shell ?? '') === 'bash'
}

export function bashEnvFileIn(shimDir: string): string {
  return path.join(shimDir, 'bash_env')
}

function wordBashExpandsAsItDoesBashEnv(value: string): string {
  const tilde = /^~[\w.+-]*\//.exec(value)?.[0] ?? ''
  const loneQuotesEscaped = value
    .slice(tilde.length)
    .replace(/\\.|["\\]/gs, (found) => (found.length === 2 ? found : `\\${found}`))
  return `${tilde}"${loneQuotesEscaped}"`
}

// CODEX§12
function bashEnvScript(shimDir: string, userBashEnv: string | undefined): string {
  const shimFirst = `export PATH=${shq(shimDir)}:"$PATH"\n`
  if (!userBashEnv)
    return `if shopt -q login_shell && [ -r "$HOME/.bashrc" ]; then . "$HOME/.bashrc"; fi\n${shimFirst}`
  const own = wordBashExpandsAsItDoesBashEnv(userBashEnv)
  return `${USER_BASH_ENV_VAR}=${shq(userBashEnv)}\nif [ -r ${own} ]; then . ${own}; fi\n${shimFirst}`
}

export interface OpenShim {
  shimDir: string
  zdotDir: string
  bashEnv: string
  requestDir: string
}

export function writeOpenShim(
  root: string,
  token: string,
  userZdotdir: string | undefined,
  userBashEnv?: string,
  koloftPidFile?: string
): OpenShim {
  const shimDir = path.join(root, token)
  const zdotDir = path.join(shimDir, 'zdot')
  const shim = {
    shimDir,
    zdotDir,
    bashEnv: bashEnvFileIn(shimDir),
    requestDir: path.join(SHORT_TMP_DIR, `koloft-cx-open-${token}`)
  }
  try {
    fs.mkdirSync(zdotDir, { recursive: true })
    fs.writeFileSync(
      path.join(shimDir, 'open'),
      tabOpenShimScript(shim.requestDir, koloftPidFile),
      {
        mode: 0o755
      }
    )
    for (const name of ZSH_DOTFILES)
      fs.writeFileSync(path.join(zdotDir, name), zdotFile(name, userZdotdir, zdotDir, shimDir))
    fs.writeFileSync(shim.bashEnv, bashEnvScript(shimDir, userBashEnv))
    fs.mkdirSync(shim.requestDir, { mode: 0o700 })
  } catch (error) {
    removeOpenShim(shim)
    throw error
  }
  return shim
}

// ADR-0052 ADR-0062
export function onlyOursAfterKoloftWasGone(requestDir: string): void {
  fs.mkdirSync(requestDir, { recursive: true, mode: 0o700 })
  const { uid, mode } = fs.lstatSync(requestDir)
  if (uid !== process.getuid!() || mode & 0o077)
    throw new Error(`${requestDir} belongs to someone else now`)
}

function removeOutOfItsWritersReach(dir: string): void {
  const movedAside = dir + BEING_REMOVED
  const removeWhatWasMovedAside = (): void =>
    fs.rmSync(movedAside, { recursive: true, force: true })
  removeWhatWasMovedAside()
  if (!fs.existsSync(dir)) return
  fs.renameSync(dir, movedAside)
  removeWhatWasMovedAside()
}

export function removeOpenShim(shim: OpenShim): void {
  removeOutOfItsWritersReach(shim.shimDir)
  removeOutOfItsWritersReach(shim.requestDir)
}
