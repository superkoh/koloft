import { ENV_NAMES_THAT_SWITCH_UPDATES } from '@core/agent/registry'
import { shq } from '@shared/shellQuote'
import type { GitAccount } from '@shared/types'
import VENDOR_RELEASE from '../../../scripts/vendor-release.json'
import { credentialRequest, gcmProviderOf } from '../gitCredentialManager'
import { API_TIMEOUT_MS } from '../githubApi'
import { GH_SIGNED_OUT } from '@core/gh'
import { GH_TOKEN_EXPORTS, MACHINE_TOKEN_FROM_HELPER } from '../gitCredentialScripts'
import { REMOTE_URLS } from '../gitSshRemotes'
import { FETCH_FN, REMOTE_GIT_DIR } from './install'
import type { RunResult } from './ssh'
import {
  COMMIT_EMAILS_LOOKED_AT,
  CREDENTIAL_HELPER_KEYS,
  NO_HELPERS_NO_PROMPTS
} from '../gitAccountSuggest'

const REMOTE_GCM_DIR = '.koloft/gcm'
const GCM_BIN_NAME = 'git-credential-manager'
const GH_MISSING = 127

// PLATFORM§54
export const INCLUDE_IF_FIRST_GIT: readonly [number, number] = [2, 13]

// PLATFORM§55
const GCM_QUIET_ENV = 'DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1'

export const MACHINE_PREFLIGHT = `printf 'home %s\\n' "$HOME"
printf 'git %s\\n' "$(git --version 2>/dev/null)"
printf 'platform %s %s\\n' "$(uname -s)" "$(uname -m)"
ldd --version 2>&1 | grep -qi musl && echo musl
g="$HOME/${REMOTE_GCM_DIR}/${GCM_BIN_NAME}"
[ -x "$g" ] && ${GCM_QUIET_ENV} "$g" --version </dev/null >/dev/null 2>&1 && echo gcm
command -v timeout >/dev/null 2>&1 && echo timeout
{ command -v curl || command -v wget; } >/dev/null 2>&1 && echo fetch
exit 0`

export interface MachineFacts {
  home: string
  git: string | null
  gitTooOld: boolean
  gcmAsset: string | null
  gcm: boolean
  timeout: boolean
  fetch: boolean
}

const GCM_ASSET: Record<string, string> = {
  'Linux x86_64': 'linux-x64',
  'Linux amd64': 'linux-x64',
  'Linux aarch64': 'linux-arm64',
  'Linux arm64': 'linux-arm64',
  'Darwin x86_64': 'osx-x64',
  'Darwin arm64': 'osx-arm64'
}

export function parsePreflight(stdout: string): MachineFacts | null {
  const lines = stdout.split('\n').map((l) => l.replace(/\r$/, ''))
  const field = (key: string): string | undefined =>
    lines.find((l) => l.startsWith(`${key} `))?.slice(key.length + 1)
  const home = field('home')
  if (!home?.startsWith('/')) return null
  const version = /git version (\d+)\.(\d+)(?:\.(\d+))?/.exec(field('git') ?? '')
  const [major, minor] = version ? [Number(version[1]), Number(version[2])] : [0, 0]
  const [needMajor, needMinor] = INCLUDE_IF_FIRST_GIT
  return {
    home,
    git: version ? version[0].slice('git version '.length) : null,
    gitTooOld: !!version && (major < needMajor || (major === needMajor && minor < needMinor)),
    gcmAsset: lines.includes('musl') ? null : (GCM_ASSET[field('platform') ?? ''] ?? null),
    gcm: lines.includes('gcm'),
    timeout: lines.includes('timeout'),
    fetch: lines.includes('fetch')
  }
}

export function gcmDownload(asset: string): { url: string; sha256: string } | null {
  const { version, machineSha256 } = VENDOR_RELEASE.gcm
  const sha256 = (machineSha256 as Record<string, string>)[asset]
  if (!sha256) return null
  return {
    url: `https://github.com/git-ecosystem/git-credential-manager/releases/download/v${version}/gcm-${asset}-${version}.tar.gz`,
    sha256
  }
}

export const INSTALL_GCM = `${FETCH_FN}
d="$HOME/${REMOTE_GCM_DIR}"
t="$HOME/${REMOTE_GCM_DIR}.tmp.$$"
rm -rf "$t" && mkdir -p "$t/x" || exit 1
fetch "$1" "$t/gcm.tar.gz" || { rm -rf "$t"; exit 1; }
s="$( (sha256sum "$t/gcm.tar.gz" 2>/dev/null || shasum -a 256 "$t/gcm.tar.gz") | cut -d' ' -f1)"
[ "$s" = "$2" ] || { rm -rf "$t"; exit 2; }
tar xzf "$t/gcm.tar.gz" -C "$t/x" && rm -rf "$d" && mv "$t/x" "$d"
c=$?
rm -rf "$t"
exit $c`

export function fileLines(files: Map<string, string | Buffer>): string {
  return [...files]
    .map(([name, body]) => `${name} ${Buffer.from(body).toString('base64')}\n`)
    .join('')
}

export const RECEIVE_FILES = `umask 077
D="$HOME/${REMOTE_GIT_DIR}"
mkdir -p "$D/$1" && chmod 700 "$D" "$D/$1" || exit 1
while read -r name b; do
  case "$name" in ''|/*|*..*) exit 1 ;; esac
  mkdir -p "$D/$1/$(dirname "$name")" || exit 1
  printf '%s' "$b" | base64 -d > "$D/$1/$name.part" && mv -f "$D/$1/$name.part" "$D/$1/$name" || exit 1
done
exit 0`

export const SYNC_FILES = `umask 077
D="$HOME/${REMOTE_GIT_DIR}"
N="$D/.incoming.$$"
mkdir -p "$D/accounts" "$D/picks" "$D/gcm-state" && chmod 700 "$D" || exit 1
[ -f "$D/gcm-state/gitconfig" ] || : > "$D/gcm-state/gitconfig"
rm -rf "$N" && mkdir -p "$N/accounts" "$N/picks" || exit 1
: > "$N/.list"
while read -r name b; do
  printf '%s' "$b" | base64 -d > "$N/$name" || exit 1
  printf '%s\\n' "$name" >> "$N/.list"
done
for name in $(cat "$N/.list"); do
  case "$name" in *.sh) chmod 700 "$N/$name" ;; esac
  [ "$name" = config ] || mv -f "$N/$name" "$D/$name" || exit 1
done
mv -f "$N/config" "$D/config" || exit 1
for f in "$D"/accounts/* "$D"/picks/*; do
  [ -e "$f" ] || continue
  grep -qxF "\${f#"$D/"}" "$N/.list" || rm -f "$f"
done
rm -rf "$N"
exit 0`

export const FORGET_SECRETS = `D="$HOME/${REMOTE_GIT_DIR}"
for key in "$@"; do rm -rf "$D/$key"; done
exit 0`

export const MACHINE_SSH_KEY = `umask 077
k="$HOME/${REMOTE_GIT_DIR}/$1"
if [ ! -s "$k" ]; then
  [ -n "$2" ] || exit 0
  mkdir -p "\${k%/*}" && rm -f "$k" "$k.pub" &&
    ssh-keygen -q -t ed25519 -N '' -C "$2" -f "$k" </dev/null >/dev/null || exit 1
fi
[ -s "$k.pub" ] || ssh-keygen -y -f "$k" </dev/null > "$k.pub" || exit 1
cat "$k.pub"`

export const HELPER_ANSWERS = `sh "$HOME/${REMOTE_GIT_DIR}/$1" "$2" get </dev/null 2>/dev/null | grep -q '^password='`

const ANSWER_LINE_TAG = 'answer '
const NO_WAY_TO_ASK = 'no-way-to-ask'

export interface MachineAnswer {
  hadToken: boolean
  reply: { status: number; body: unknown } | null
}

// PLATFORM§103 ADR-0036
export const ASK_PLATFORMS = `umask 077
if command -v curl >/dev/null 2>&1; then by=curl
elif wget --version 2>/dev/null | grep -q '^GNU Wget [0-9]'; then by=wget
else echo ${NO_WAY_TO_ASK}; exit 0; fi
t="$(mktemp -d "$HOME/${REMOTE_GIT_DIR}/ask.XXXXXX")" || exit 1
trap 'rm -rf "$t"' EXIT
trap 'exit 1' HUP INT TERM PIPE
b64() { base64 | tr -d '\\n'; }
headers() { printf "$1" "Authorization: $auth" 'Accept: application/json' 'X-TFS-FedAuthRedirect: Suppress'; }
with_curl() {
  headers 'header = "%s"\\n' | curl -sS --no-fail -K - -A Koloft --max-time ${API_TIMEOUT_MS / 1000} -o "$1" -w '%{http_code}' "$2" 2>/dev/null || echo failed
}
with_wget() {
  headers 'header = %s\\n' > "$1.rc"
  WGETRC="$1.rc" wget -q -S --content-on-error --max-redirect=0 --tries=1 --timeout=${API_TIMEOUT_MS / 1000} -U Koloft -O "$1" "$2" 2>&1 |
    sed -n 's/^ *HTTP\\/[0-9.]* \\([0-9][0-9]*\\).*/\\1/p' | tail -n 1
}
ask() {
  pw="$(sh "$HOME/${REMOTE_GIT_DIR}/$2" "$3" get </dev/null 2>/dev/null | sed -n 's/^password=//p')"
  case "$4" in
    basic) auth="Basic $(printf ':%s' "$pw" | b64)" ;;
    *) auth="Bearer $pw" ;;
  esac
  said="$(with_$by "$t/$1.body" "$5")"
  printf '${ANSWER_LINE_TAG}%s %s %s\\n' "\${pw:+token}" "$said" "$(b64 2>/dev/null < "$t/$1.body")" > "$t/$1"
}
n=0
while [ $# -gt 0 ]; do
  n=$((n + 1))
  ask "$n" "$1" "$2" "$3" "$4" &
  shift 4
done
wait
i=0
while [ $i -lt $n ]; do i=$((i + 1)); cat "$t/$i"; done
exit 0`

function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export function parseAnswers(stdout: string): MachineAnswer[] {
  return stdout
    .split('\n')
    .filter((l) => l.startsWith(ANSWER_LINE_TAG))
    .map((l) => {
      const [token, said, body] = l.slice(ANSWER_LINE_TAG.length).split(' ')
      return {
        hadToken: token !== '',
        reply: /^\d{3}$/.test(said)
          ? { status: Number(said), body: jsonOf(Buffer.from(body, 'base64').toString('utf8')) }
          : null
      }
    })
}

export const REPO_KEYS_LINE_TAG = 'repo-key '

export const REPO_KEYS = `for p in "$@"; do
  printf '\\n%s%s\\n' '${REPO_KEYS_LINE_TAG}' "$(cd "$p" 2>/dev/null && d="$(git rev-parse --git-common-dir 2>/dev/null)" && cd "$d" && pwd -P)"
done
exit 0`

const OWN_SETUP_ONLY = 'unset GIT_CONFIG_PARAMETERS'
const NO_PROMPTS = 'GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=false SSH_ASKPASS=false'
const INTO_REPO_OR_128 = 'cd "$1" 2>/dev/null || exit 128'

export const CLUE_GIT = `${OWN_SETUP_ONLY}
${INTO_REPO_OR_128}
shift
${NO_PROMPTS} git "$@"`

export const REMOTE_URLS_LINE_TAG = 'remotes '

export const REMOTE_URLS_OF_EACH = `${OWN_SETUP_ONLY}
for p in "$@"; do
  printf '${REMOTE_URLS_LINE_TAG}%s\\n' "$(cd "$p" 2>/dev/null && git config --get-regexp ${shq(REMOTE_URLS)} | base64 | tr -d '\\n')"
done
exit 0`

export const CLUE_SSH = `${OWN_SETUP_ONLY}
if [ "$1" = -G ]; then exec ssh "$@"; fi
exec timeout 10 ssh "$@" </dev/null`

export const SSH_GREETING = `${OWN_SETUP_ONLY}
[ -z "$GIT_SSH_COMMAND" ] || { echo 'GIT_SSH_COMMAND is set there, and git uses it instead of the key' >&2; exit 0; }
if command -v timeout >/dev/null 2>&1; then timeout 10 ssh "$@" </dev/null
else ssh "$@" </dev/null; fi
exit 0`

export const CLUE_READ_WITHOUT_TOKENS = 'sed \'/token/d\' "$1" 2>/dev/null'

const CLUE_ENV_PLAIN = [
  'GIT_SSH_COMMAND',
  'GIT_SSH',
  'SSH_AUTH_SOCK',
  'GH_CONFIG_DIR',
  'XDG_CONFIG_HOME'
]
const CLUE_ENV_PRESENT = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN']

const CLUE_ENV_LINES = [
  ...CLUE_ENV_PLAIN.map((k) => `[ -n "$${k}" ] && printf '%s=%s\\n' ${k} "$${k}"`),
  ...CLUE_ENV_PRESENT.map((k) => `[ -n "$${k}" ] && echo ${k}=1`)
].join('\n')

export const CLUE_ENV_STEP = 'clue_env'
export const CLUE_FILE_STEP = 'clue_file'

export const CLUE_ALL = `${OWN_SETUP_ONLY}
t="$(mktemp -d)" || exit 1
trap 'rm -rf "$t"' EXIT
: >"$t/in"
${CLUE_ENV_STEP}() {
${CLUE_ENV_LINES}
return 0
}
${CLUE_FILE_STEP}() { ${CLUE_READ_WITHOUT_TOKENS}; }
b64() { base64 <"$t/$1" | tr -d '\\n'; }
step() {
  "$@" <"$t/in" >"$t/out" 2>"$t/err"
  c=$?
  { printf '%s\\t' "$@"; cat "$t/in"; } >"$t/key"
  printf '%s %s %s %s\\n' "$(b64 key)" "$c" "$(b64 out)" "$(b64 err)"
  : >"$t/in"
  v=""
  [ "$c" = 0 ] && v="$(cat "$t/out")"
}
step ${CLUE_ENV_STEP}
${INTO_REPO_OR_128}
export ${NO_PROMPTS}
step git symbolic-ref --short -q HEAD
b="$v"
f=origin
p=""
if [ -n "$b" ]; then
  step git config --get "branch.$b.remote"
  [ -n "$v" ] && f="$v"
  step git config --get "branch.$b.pushRemote"
  p="$v"
fi
[ -n "$p" ] || { step git config --get remote.pushDefault; p="$v"; }
[ -n "$p" ] || p="$f"
step git remote get-url --push "$p"
u="$v"
case "$u" in
  '') exit 0 ;;
  http://*|https://*)
    step git remote get-url "$f"
    printf 'url=%s\\n\\n' "$(printf '%s' "$u" | sed 's#^\\([a-z]*://\\)[^@/]*@#\\1#')" >"$t/in"
    step git ${NO_HELPERS_NO_PROMPTS.join(' ')} credential fill
    step git config --get-regexp ${shq(CREDENTIAL_HELPER_KEYS)}
    d="\${GH_CONFIG_DIR:-\${XDG_CONFIG_HOME:+$XDG_CONFIG_HOME/gh}}"
    step ${CLUE_FILE_STEP} "\${d:-$HOME/.config/gh}/hosts.yml" ;;
  ssh://*)
    a="\${u#ssh://}"
    a="\${a%%/*}"
    case "$a" in
      *:*) step ssh -G -p "\${a##*:}" "\${a%:*}" ;;
      *) step ssh -G "$a" ;;
    esac
    step git config --get core.sshCommand ;;
  *:/*) ;;
  *:*)
    step ssh -G "\${u%%:*}"
    step git config --get core.sshCommand ;;
esac
step git log -g -n${COMMIT_EMAILS_LOOKED_AT} --format=%gs%x09%ce
step git config --get user.email
exit 0`

export function clueKey(words: string[], input = ''): string {
  return words.map((w) => `${w}\t`).join('') + input
}

export function parseClueAll(stdout: string): Map<string, RunResult> {
  const text = (b64: string): string => Buffer.from(b64, 'base64').toString('utf8')
  const answers = new Map<string, RunResult>()
  for (const line of stdout.split('\n').slice(0, -1)) {
    const [key, code, out, err] = line.replace(/\r$/, '').split(' ')
    if (err !== undefined)
      answers.set(text(key), { code: Number(code), stdout: text(out), stderr: text(err) })
  }
  return answers
}

export function parseClueEnv(stdout: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const line of stdout.split('\n')) {
    const at = line.indexOf('=')
    if (at > 0) env[line.slice(0, at)] = line.slice(at + 1)
  }
  return env
}

const LOGIN_PATH_LINE_TAG = 'login-path '

const SAY_THE_UPDATE_SWITCHES = `for name in ${ENV_NAMES_THAT_SWITCH_UPDATES.join(' ')}; do value=$(printenv "$name") && printf "%s\\n" "$name=$value"; done`

const NAME_THE_UPDATE_SWITCHES_THE_CONNECTION_HAS = ENV_NAMES_THAT_SWITCH_UPDATES.map(
  (name) => `[ -n "\${${name}+set}" ] && echo ${name}=`
).join('\n')

// PLATFORM§33
export const ASK_THE_LOGIN_SHELL = `f="$(mktemp)" || exit 1
cd
${NAME_THE_UPDATE_SWITCHES_THE_CONNECTION_HAS}
KOLOFT_LOGIN_PATH_FILE="$f" KOLOFT_SAY_SWITCHES=${shq(SAY_THE_UPDATE_SWITCHES)} "\${SHELL:-/bin/sh}" -lic 'printf "%s\\n" "$PATH" >> "$KOLOFT_LOGIN_PATH_FILE"; /bin/sh -c "$KOLOFT_SAY_SWITCHES" >> "$KOLOFT_LOGIN_PATH_FILE"' </dev/null >/dev/null 2>&1
printf '\\n${LOGIN_PATH_LINE_TAG}%s\\n' "$(cat "$f")"
rm -f "$f"
exit 0`

// PLATFORM§33
export const LOOK_AT_THE_SHELL_FILES = `cd
z="$ZDOTDIR"
[ -n "$z" ] || case "$SHELL" in
*/zsh) z="$("$SHELL" -c 'printf "\\n%s\\n" "$ZDOTDIR"' </dev/null 2>/dev/null | tail -n 1)" ;;
esac
z="\${z:-$HOME}" c="\${XDG_CONFIG_HOME:-$HOME/.config}"
set --
for f in /etc/environment /etc/profile /etc/profile.d/* /etc/bash.bashrc /etc/bashrc /etc/zshenv /etc/zprofile /etc/zshrc /etc/zlogin /etc/zsh/* /etc/fish/config.fish /etc/fish/conf.d/* .profile .bash_profile .bash_login .bashrc .kshrc .mkshrc .zshenv "$z/.zshenv" "$z/.zprofile" "$z/.zshrc" "$z/.zlogin" "$c/fish/config.fish" "$c"/fish/conf.d/*; do
  [ -f "$f" ] && set -- "$@" "$f"
done
stat -L -c '%n %i %z' "$@" 2>/dev/null || stat -L -f '%N %i %Fc' "$@" 2>/dev/null
exit 0`

export type UpdateSwitches = Record<
  string,
  { value: string } | 'taken-out-by-their-profile' | 'not-set'
>

export interface LoginShellSays {
  path: string
  updateSwitches?: UpdateSwitches
}

export function parseLoginShell(stdout: string): LoginShellSays {
  const lines = stdout.replaceAll('\r\n', '\n').split('\n')
  const at = lines.findIndex((l) => l.startsWith(LOGIN_PATH_LINE_TAG))
  if (at < 0) return { path: '' }
  const path = lines[at]
    .slice(LOGIN_PATH_LINE_TAG.length)
    .split(':')
    .filter((d) => d.startsWith('/'))
    .join(':')
  const endedBeforeItAnswered = !path
  if (endedBeforeItAnswered) return { path }
  const said = parseClueEnv(lines.slice(at + 1).join('\n'))
  const beforeTheirProfile = parseClueEnv(lines.slice(0, at).join('\n'))
  const updateSwitches: UpdateSwitches = {}
  for (const name of ENV_NAMES_THAT_SWITCH_UPDATES) {
    const value = said[name]
    if (value !== undefined) updateSwitches[name] = { value }
    else if (beforeTheirProfile[name] !== undefined)
      updateSwitches[name] = 'taken-out-by-their-profile'
    else updateSwitches[name] = 'not-set'
  }
  return { path, updateSwitches }
}

// PLATFORM§49
export const MACHINE_GH = `cd "$1" 2>/dev/null || { echo "$1 is no longer there: run koloft gh inside the folder the repository is in now, without --repo" >&2; exit 1; }
cwd="$2"
[ -n "$3" ] && PATH="$PATH:$3"
shift 3
acct="$(git config --get koloft.account 2>/dev/null)"
${MACHINE_TOKEN_FROM_HELPER}
[ -n "$tok" ] || exit ${GH_SIGNED_OUT}
command -v gh >/dev/null 2>&1 || exit ${GH_MISSING}
${GH_TOKEN_EXPORTS}
cd "$cwd" 2>/dev/null || { echo "$cwd is no longer there: run koloft gh in a folder that exists" >&2; exit 1; }
exec gh "$@"`

export function machineGhMissing(code: number | null): boolean {
  return code === GH_MISSING
}

export interface MachinePaths {
  dir: string
  secret(a: GitAccount): string
  helper(a: GitAccount): string
  gcmBin: string
}

export function machinePaths(home: string, fileName: (id: string) => string): MachinePaths {
  const dir = `${home}/${REMOTE_GIT_DIR}`
  return {
    dir,
    secret: (a) => `${dir}/secrets/${fileName(a.id)}`,
    helper: (a) => `${dir}/accounts/${fileName(a.id)}.sh`,
    gcmBin: `${home}/${REMOTE_GCM_DIR}/${GCM_BIN_NAME}`
  }
}

// PLATFORM§46 PLATFORM§55 ADR-0036
export function machineHelperScript(a: GitAccount, p: MachinePaths): string {
  const head = '#!/bin/sh\n[ "$2" = get ] || exit 0\n'
  const answer = (user: string): string =>
    `[ -n "$pw" ] || exit 0\nprintf 'username=%s\\npassword=%s\\n' ${user} "$pw"\n`
  if (!a.gcmNamespace)
    return `${head}pw="$(cat ${shq(p.secret(a))} 2>/dev/null)"\n${answer(shq(a.login))}`
  const env = [
    'HOME="$HOME"',
    'PATH="$PATH"',
    'GIT_CONFIG_NOSYSTEM=1',
    `GIT_CONFIG_GLOBAL=${shq(`${p.dir}/gcm-state/gitconfig`)}`,
    `GCM_NAMESPACE=${shq(a.gcmNamespace)}`,
    `GCM_PROVIDER=${gcmProviderOf(a.platform)}`,
    'GCM_CREDENTIAL_STORE=plaintext',
    `GCM_PLAINTEXT_STORE_PATH=${shq(`${p.dir}/gcm-store`)}`,
    'GCM_INTERACTIVE=never',
    'GCM_GUI_PROMPT=0',
    'GIT_TERMINAL_PROMPT=0',
    GCM_QUIET_ENV
  ].join(' ')
  const user =
    a.platform === 'gitea' ? shq(a.login) : `"$(printf '%s\\n' "$out" | sed -n 's/^username=//p')"`
  return (
    head +
    `cd ${shq(`${p.dir}/gcm-state`)} 2>/dev/null || exit 0\n` +
    `out="$(printf '%s' ${shq(credentialRequest(a))} | env -i ${env} ${shq(p.gcmBin)} get 2>/dev/null)" || exit 0\n` +
    `pw="$(printf '%s\\n' "$out" | sed -n 's/^password=//p')"\n` +
    answer(user)
  )
}
