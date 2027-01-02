import type { ChildProcess } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { MachineOutOfReach, noAnswerFrom } from '../resumePlan'
import {
  HIDDEN_BY_DEFAULT_NAMES,
  type BackendId,
  type BaseChoice,
  type DirChangeListener,
  type DirEntry,
  type EditCreateResult,
  type EditFingerprint,
  type EditWriteResult,
  type GitChanges,
  type GitHead,
  type SkillSuggestion
} from '@shared/types'
import { formatRemoteKey, parseRemoteKey } from '@shared/remoteKey'
import { shq } from '@shared/shellQuote'
import { EDIT_OPEN_MAX_BYTES, EDIT_WRITE_MAX_BYTES } from '@shared/editLimits'
import { contentHitsOf, gitGrepArgs, rankFiles, rgArgs, visibleEntries } from '../fileTree'
import {
  MAX_READ_BYTES,
  bytesToWrite,
  checkNewFileName,
  editOpenResult,
  isFingerprint,
  looksBinary
} from '../fileEdit'
import { coalesce } from '@core/coalesce'
import { GIT_TIMEOUT_MS, gitOps, numstatFrom, statusFrom, type GitOps } from '../gitStatus'
import { GithubRepos, type GithubReposOptions } from '../githubRepos'
import { GIT_STEP_TIMEOUT_MS, type GitRunResult } from '../gitSteps'
import { parseLeftRight, type FreshnessRunner, type GitSnapshot } from '../gitFreshness'
import { FINGERPRINT, remoteAnswerCommand } from '../remote/install'
import {
  killSessionCmd,
  LEFT_TO_ANOTHER_TAB,
  renameSessionCmd,
  sessionStartedUnderCmd,
  resizeStandInCmd,
  launchLine,
  MACHINE_PICTURES_DIR,
  POSIX_SHELL_FOR_REMOTE_LAUNCH_LINE,
  sessionIdOfTmux,
  A_CLIENT_IS_ATTACHED,
  tabItRanUnderCmd,
  tabItRunsUnderCmd,
  tabPushed,
  tmuxSessionName,
  writeTabPackage,
  type MachinePackage
} from '../remote/launch'
import { letTheTabItRanUnderSpeakFor, markStartedBeforeTabPasses, TAB_ID_ENV } from '../tabPass'
import { markAttached } from '../tabIds'
import { LOOK_AT_THE_SHELL_FILES } from '../remote/gitAccounts'
import { REMOTE_HOOK_DIR, tabPackageDir } from '../remote/paths'
import { launchMode } from '../remote/sync'
import {
  backgroundOptions,
  ensureControlDir,
  gaveNoAnswer,
  machineOutOfReach,
  needsSignIn,
  noteMasterRoomWhenItEnds,
  problemOf,
  sshLinkBroke,
  sshOptions,
  WantsSignIn,
  type BytesResult
} from '../remote/ssh'
import {
  NOTICE_THIS_TURN,
  noticeLine,
  remoteNoticeFile,
  textOfNoticeLines,
  remoteSentIdsFile,
  remoteSentWordsFile,
  sentWordsLine,
  SENT_NOTES_KEPT_PER_TAB,
  SENT_NOTES_TRIMMED_ONCE_PAST,
  type NoticeFile
} from '../hookFiles'
import type { SentNote } from '@core/agent/sessionBackends'
import { agentManifest, type AgentId } from '@core/agent/registry'
import { whoseTabCanAskForASignIn } from '@shared/sessionBackend'
import { listSkills, skillFolders, type SkillFs, type SkillPlaces } from '../skillList'
import type { GitOut } from '@core/worktree'
import type { Host, ShellLaunch } from './host'
import type {
  Machine,
  OpenedTmux,
  RequestCallerState,
  RunOnMachineOptions,
  TmuxSessionNamedFor
} from './machine'

export interface TabsOnMachineDeps {
  userData: string
  controlDir: string
  machinePackage(): MachinePackage
  alive(): ReadonlySet<string>
  firstHeartbeatDone(): Promise<void>
  loginPath(): Promise<string>
  updateSwitches(shellFiles: string | undefined): () => Promise<Record<string, string>>
  wasATabHere(tabId: string): boolean
}

export interface SshHostDeps {
  run(cmd: string, opts?: { timeoutMs?: number; input?: Buffer }): Promise<BytesResult>
  sshEnvReady?(): Promise<void>
  shell(dir: string): Omit<ShellLaunch, 'cwd'>
  watch(
    path: string,
    onChange: (stamp: string) => void,
    reportsWhatChangedWhileUnwatched?: boolean
  ): void
  unwatch(path: string): void
  github: GithubReposOptions
  tabs: TabsOnMachineDeps
  moreSkillFoldersInTheHome(backend: BackendId): readonly string[]
}

const NETWORK_GIT_TIMEOUT_MS = 20_000

export function signInThroughATabThatCanAskFirst(refused: AgentId): string {
  const name = agentManifest(refused).shortProductName
  return `This machine wants a password or a new host key first, and ${/^[AEIOU]/.test(name) ? 'an' : 'a'} ${name} tab cannot ask for it yet: sign in through a ${whoseTabCanAskForASignIn()} session there first`
}
const WHOLE_FILE_MAX_BYTES = 32 * 1024 * 1024
const WHOLE_FILE_MS = 120_000
const WHOLE_FILE_READS_AT_ONCE_UNDER_DEFAULT_SSHD_MAX_SESSIONS = 4

const GONE_FROM_DISK = { mtimeMs: 0, size: 0 }

const EXIT_GONE = 44
const EXIT_NOT_FILE = 45
const EXIT_TOO_LARGE = 46
const EXIT_DIR_GONE = 47
const EXIT_EXISTS = 48
const EXIT_WRITE_FAILED = 49
const EXIT_NO_PERM = 50
const EXIT_NO_RG = 127

const ERROR_OF_EXIT: Record<number, string> = {
  [EXIT_GONE]: 'KOLOFT_GONE',
  [EXIT_NOT_FILE]: 'KOLOFT_NOT_FILE',
  [EXIT_TOO_LARGE]: 'KOLOFT_TOO_LARGE',
  [EXIT_DIR_GONE]: 'KOLOFT_DIR_GONE',
  [EXIT_EXISTS]: 'KOLOFT_EXISTS',
  [EXIT_NO_PERM]: 'KOLOFT_NO_PERM'
}

function failure(r: BytesResult, fallback: string): Error {
  return new Error((r.code !== null && ERROR_OF_EXIT[r.code]) || fallback)
}

export function parseFingerprint(line: string): EditFingerprint | null {
  const [mtime, size] = line.trim().split(/\s+/)
  const mtimeMs = parseFloat(mtime) * 1000
  const bytes = parseInt(size, 10)
  return Number.isFinite(mtimeMs) && Number.isFinite(bytes) ? { mtimeMs, size: bytes } : null
}

function lineAt(buf: Buffer, at: number): [string, number] {
  const nl = buf.indexOf(0x0a, at)
  return nl < 0 ? [buf.toString('utf8', at), buf.length] : [buf.toString('utf8', at, nl), nl + 1]
}

function headerAndBody(buf: Buffer): { header: string; body: Buffer } {
  const [header, body] = lineAt(buf, 0)
  return { header, body: buf.subarray(body) }
}

const REAL_FILES = `while IFS= read -r f; do
  case $f in '~/'*) p=$HOME/\${f#\\~/} ;; *) p=$f ;; esac
  [ -f "$p" ] || continue
  r=$(realpath "$p" 2>/dev/null || readlink -f "$p" 2>/dev/null) || r=
  printf '%s\\0%s\\0' "$f" "\${r:-$p}"
done`

const REAL_PATH = `realpath -- "$1" 2>/dev/null || readlink -f -- "$1" 2>/dev/null || exit ${EXIT_GONE}`

const LIST_DIR = `cd "$1" 2>/dev/null || exit 0
for f in .* *; do
  case $f in .|..) continue ;; esac
  [ -e "$f" ] || continue
  if [ -d "$f" ]; then printf 'd%s\\0' "$f"; else printf 'f%s\\0' "$f"; fi
done
printf '%s\\0' -
for f in .* *; do
  case $f in .|..) continue ;; esac
  [ -e "$f" ] && printf '%s\\0' "$f"
done | git check-ignore -z --stdin 2>/dev/null
exit 0`

export function parseListDir(
  stdout: string,
  dir: string
): { entries: DirEntry[]; ignored: Set<string> } {
  const entries: DirEntry[] = []
  const ignored = new Set<string>()
  let pastEntries = false
  for (const tok of stdout.split('\0')) {
    if (!tok) continue
    if (!pastEntries && tok === '-') {
      pastEntries = true
      continue
    }
    if (pastEntries) ignored.add(tok)
    else
      entries.push({
        name: tok.slice(1),
        path: path.join(dir, tok.slice(1)),
        isDir: tok[0] === 'd'
      })
  }
  return { entries, ignored }
}

const TRACKED_MARK = '/T'
const IGNORED_MARK = '/I'
const WALKED_MARK = '/W'

const heavyPrune = [...HIDDEN_BY_DEFAULT_NAMES].map((n) => `-name ${shq(n)}`).join(' -o ')

const SEARCH_FILES = `cd "$1" 2>/dev/null || exit 0
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  printf '%s\\0' ${TRACKED_MARK}
  git ls-files -z
  git ls-files --others --exclude-standard -z
  if [ "$2" = 1 ]; then
    printf '%s\\0' ${IGNORED_MARK}
    git ls-files --others --ignored --exclude-standard -z
  fi
else
  printf '%s\\0' ${WALKED_MARK}
  if [ "$2" = 1 ]; then find . -type f -print0 2>/dev/null
  else find . \\( ${heavyPrune} \\) -prune -o -type f -print0 2>/dev/null; fi
fi
exit 0`

export function parseSearchFiles(stdout: string): { rel: string; ignored: boolean }[] {
  const out: { rel: string; ignored: boolean }[] = []
  let ignored = false
  for (const tok of stdout.split('\0')) {
    if (!tok || tok === TRACKED_MARK || tok === WALKED_MARK) continue
    if (tok === IGNORED_MARK) {
      ignored = true
      continue
    }
    if (tok.endsWith('/')) continue
    out.push({ rel: tok.replace(/^\.\//, ''), ignored })
  }
  return out
}

const RG_OR_MISSING = `cd "$1" 2>/dev/null || exit 0
shift
command -v rg >/dev/null 2>&1 || exit ${EXIT_NO_RG}
rg "$@" </dev/null
exit 0`

const GIT_GREP = `cd "$1" 2>/dev/null || exit 0
shift
git "$@"
exit 0`

const READ_TEXT = `[ -e "$1" ] || exit ${EXIT_GONE}
[ -f "$1" ] || exit ${EXIT_NOT_FILE}
${FINGERPRINT}
f=$(fp "$1") || exit ${EXIT_GONE}
[ "\${f#* }" -gt "$2" ] && exit ${EXIT_TOO_LARGE}
w=-; [ -w "$1" ] && w=w
d=-; [ -w "$(dirname "$1")" ] && d=w
printf '%s %s %s\\n' "$f" "$w" "$d"
cat "$1"`

const ANY_FINGERPRINT = '-'
const NO_FINGERPRINT = 'none'

// PLATFORM§37
const WRITE_IF_UNCHANGED = `p=$(readlink -f "$1" 2>/dev/null || printf '%s' "$1")
[ -e "$p" ] || { [ -d "$(dirname "$p")" ] && exit ${EXIT_GONE}; exit ${EXIT_DIR_GONE}; }
[ -f "$p" ] || exit ${EXIT_NOT_FILE}
${FINGERPRINT}
t="$(dirname "$p")/.$(basename "$p").koloft-tmp-$$"
cp -p "$p" "$t" 2>/dev/null || exit ${EXIT_NO_PERM}
cat > "$t" || { rm -f "$t"; exit ${EXIT_WRITE_FAILED}; }
if [ "$2" != ${ANY_FINGERPRINT} ] && ! fp "$p" | awk -v ms="$2" -v sz="$3" '{ same = $1 * 1000 == ms && $2 == sz } END { exit !same }'
then rm -f "$t"; printf 'stale '; fp "$p"; exit 0; fi
mv -f "$t" "$p" || { rm -f "$t"; exit ${EXIT_WRITE_FAILED}; }
printf 'ok '; fp "$p"`

const CREATE_FILE = `d=$(readlink -f "$1" 2>/dev/null || printf '%s' "$1")
[ -d "$d" ] || exit ${EXIT_DIR_GONE}
t="$d/$2"
[ -e "$t" ] && exit ${EXIT_EXISTS}
( set -C; : > "$t" ) 2>/dev/null || { [ -e "$t" ] && exit ${EXIT_EXISTS}; exit ${EXIT_NO_PERM}; }
if [ "$3" -gt 0 ]; then
  cat >> "$t" 2>/dev/null
  [ "$(wc -c < "$t")" -eq "$3" ] || { rm -f "$t"; exit ${EXIT_WRITE_FAILED}; }
fi
${FINGERPRINT}
printf '%s\\n' "$t"
fp "$t"`

const GIT = `GIT_OPTIONAL_LOCKS=0 git "$@"`

const GIT_IN_REPO = `g() { GIT_OPTIONAL_LOCKS=0 git -C "$r" "$@" 2>/dev/null; }`

const DEFAULT_REF = `dr() {
  ref=$(g symbolic-ref --quiet refs/remotes/origin/HEAD) && ref=\${ref#refs/remotes/} &&
    g rev-parse --verify --quiet "$ref" >/dev/null && { printf '%s' "$ref"; return 0; }
  for c in "$@"; do
    g rev-parse --verify --quiet "$c" >/dev/null && { printf '%s' "$c"; return 0; }
  done
  return 1
}`

const MERGE_BASE = `${DEFAULT_REF}
db() {
  def=$(dr origin/main origin/master main master)
  if [ -n "$def" ]; then
    mb=$(g merge-base HEAD "$def") && [ -n "$mb" ] && { printf '%s' "$mb"; return 0; }
  fi
  g rev-parse --verify --quiet HEAD >/dev/null && printf HEAD
  return 0
}`

const DIFF_BASE = `r=$1
${GIT_IN_REPO}
${MERGE_BASE}
db
exit 0`

const CHANGES_GONE = 'gone'
const CHANGES_NOT_A_REPO = 'norepo'
const CHANGES_REPO = 'repo'
const HEAD_ON_BRANCH = 'branch '
const HEAD_DETACHED = 'detached'
const HEAD_UNREAD = 'unread'

// PLATFORM§37
const CHANGES = `r=$1
${GIT_IN_REPO}
${MERGE_BASE}
[ -d "$r" ] || { echo ${CHANGES_GONE}; exit 0; }
top=$(g rev-parse --show-toplevel) || { echo ${CHANGES_NOT_A_REPO}; exit 0; }
if [ "$2" = head ]; then b=HEAD; else b=$(db); fi
o=$(mktemp) || exit 1
trap 'rm -f "$o"' EXIT
part() { n=$1; shift; "$@" >"$o"; c=$?; printf '%s %s %s\\n' "$n" "$c" "$(wc -c <"$o")"; cat "$o"; }
printf '${CHANGES_REPO}\\n%s\\n%s\\n' "$b" "$top"
h=$(g symbolic-ref --quiet --short HEAD); hc=$?
if [ "$hc" = 0 ]; then printf '${HEAD_ON_BRANCH}%s\\n' "$h"; elif [ "$hc" = 1 ]; then echo ${HEAD_DETACHED}; else echo ${HEAD_UNREAD}; fi
ns=1 nb=1
if [ -n "$b" ]; then
  part nameStatus g diff --name-status -z "$b" --; ns=$c
  part vsBase g diff "$b" --numstat -z --; nb=$c
fi
part others g -C "$top" ls-files --others --exclude-standard -z --full-name
part unmerged g -C "$top" ls-files -u -z --full-name
[ "$ns" = 0 ] || part porcelain g status --porcelain=v1 -z
[ "$nb" = 0 ] || { part cached g diff --cached --numstat -z --; part unstaged g diff --numstat -z --; }
exit 0`

const CHANGES_GIT_QUERIES_IN_A_ROW = 10

function parseChanges(stdout: Buffer): GitChanges | null {
  const [state, afterState] = lineAt(stdout, 0)
  if (state === CHANGES_GONE || state === CHANGES_NOT_A_REPO)
    return { base: null, head: null, status: {}, numstat: {}, missing: state === CHANGES_GONE }
  if (state !== CHANGES_REPO) return null
  const [base, afterBase] = lineAt(stdout, afterState)
  const [toplevel, afterTop] = lineAt(stdout, afterBase)
  const [headLine, afterHead] = lineAt(stdout, afterTop)
  const head: GitHead | null = headLine.startsWith(HEAD_ON_BRANCH)
    ? { branch: headLine.slice(HEAD_ON_BRANCH.length) }
    : headLine === HEAD_DETACHED
      ? { detached: true }
      : null
  const parts = new Map<string, string | null>()
  for (let at = afterHead; at < stdout.length;) {
    const [header, body] = lineAt(stdout, at)
    const [name, code, bytes] = header.split(/\s+/)
    const end = body + Number(bytes)
    if (!Number.isInteger(end) || end > stdout.length) return null
    parts.set(name, code === '0' ? stdout.toString('utf8', body, end) : null)
    at = end
  }
  const out = (name: string): string | null => parts.get(name) ?? null
  return {
    base: base || null,
    head,
    status: statusFrom(toplevel, {
      nameStatus: out('nameStatus'),
      others: out('others'),
      porcelain: out('porcelain'),
      unmerged: out('unmerged')
    }),
    numstat: numstatFrom(toplevel, {
      vsBase: out('vsBase'),
      cached: out('cached'),
      unstaged: out('unstaged')
    }),
    missing: false
  }
}

function skillFilesScript(backend: BackendId, places: SkillPlaces): string {
  const folders = Object.values(skillFolders(backend, places))
  const skills = folders.flatMap((f) => f.skills)
  const commands = folders.flatMap((f) => f.commands ?? [])
  return [
    `printf '%s\\0' "$HOME"`,
    ...skills.map(
      (d) =>
        `for f in "${d}"/*/SKILL.md; do [ -f "$f" ] && { printf '%s\\0' "$f"; cat "$f"; printf '\\0'; }; done`
    ),
    ...commands.map((d) => `for f in "${d}"/*.md; do [ -f "$f" ] && printf '%s\\0\\0' "$f"; done`),
    'exit 0'
  ].join('\n')
}

function skillFsOf(files: Map<string, string>): SkillFs {
  const children = (dir: string): string[] => {
    const names = new Set<string>()
    for (const f of files.keys())
      if (f.startsWith(dir + '/')) names.add(f.slice(dir.length + 1).split('/')[0])
    return [...names]
  }
  return {
    readdir: children,
    readFile: (p) => {
      const text = files.get(p)
      if (text === undefined) throw new Error('KOLOFT_READ_FAILED')
      return text
    },
    isDir: (p) => children(p).length > 0,
    isFile: (p) => files.has(p)
  }
}

const networkEnv = (
  dir: string
): string => `GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=false SSH_ASKPASS=false \
SSH_ASKPASS_REQUIRE=never GIT_SSH_COMMAND="\${GIT_SSH_COMMAND:-$(git -C "${dir}" config core.sshCommand || echo ssh)} -o BatchMode=yes"`

const NETWORK_GIT = `${networkEnv('$2')} git "$@"`

// PLATFORM§30
const FRESHNESS = `r=$1
${GIT_IN_REPO}
${DEFAULT_REF}
${FINGERPRINT}
br=$(g rev-parse --abbrev-ref HEAD) && head=$(g rev-parse HEAD) || exit 1
def=$(dr origin/main origin/master)
l=0; [ -f "$r/.git" ] && l=1
s=0; [ -e "$r/.gitmodules" ] && s=1
fh=$(fp "$r/.git/FETCH_HEAD" 2>/dev/null) || fh=-
printf '%s\\n%s\\n%s\\n%s %s\\n%s\\n' "$br" "$head" "$def" "$l" "$s" "$fh"
[ "$br" != HEAD ] && [ -n "$def" ] || exit 0
f=-
if [ "$2" = 1 ]; then
  e=$(mktemp) || e=
  if ${networkEnv('$r')} git -C "$r" fetch --quiet --no-auto-maintenance origin "\${def#origin/}" >/dev/null 2>"\${e:-/dev/null}"
  then f=1; else f=0; cat "\${e:-/dev/null}" >&2; fi
  [ -z "$e" ] || rm -f "$e"
fi
c=$(g rev-list --left-right --count "HEAD...$def") && d=$(g status --porcelain -uno --ignore-submodules=all) && t=$(g rev-parse "$def") || exit 1
printf '%s\\n%s\\n%s\\n%s\\n' "$f" "$c" "\${d:+dirty}" "$t"`

const PULLED = 'KOLOFT_PULLED'

const FAST_FORWARD = `r=$1 from=$3
${networkEnv('$r')} git -C "$r" -c advice.diverging=false pull --ff-only --no-recurse-submodules origin "$2"
ok=$?
n=$(git -C "$r" rev-list --count "$from..HEAD" 2>/dev/null) || n=0
printf '\\n${PULLED} %s\\n' "$n"
( set -- "$r" 0
${FRESHNESS}
)
exit $ok`

export function parseFreshness(stdout: string): GitSnapshot | null {
  const [branch, head, defRef, flags, fetchHead, fetched, counts, dirty, defHead] =
    stdout.split('\n')
  if (!branch || !head || fetchHead === undefined) return null
  const [linked, subs] = flags.split(' ')
  const snapshot: GitSnapshot = {
    branch,
    head,
    defRef,
    linked: linked === '1',
    hasSubmodules: subs === '1',
    tracking: null
  }
  if (fetched === undefined || fetched === '') return snapshot
  const lr = parseLeftRight(counts ?? '')
  if (!lr) return null
  return {
    ...snapshot,
    tracking: {
      fetched: fetched === '-' ? null : fetched === '1',
      fetchHeadAt: parseFingerprint(fetchHead)?.mtimeMs ?? null,
      ...lr,
      dirty: dirty === 'dirty',
      defHead: defHead ?? ''
    }
  }
}

const PULLED_TAIL = new RegExp(`\\n${PULLED} (\\d+)\\n([\\s\\S]*)$`)

const ANSWER_AGENT_REQUEST = `d="${REMOTE_HOOK_DIR}"
[ -f "$d/req-$1.json" ] || exit 0
t="$d/res-$1.json.tmp"
cat > "$t"
[ -f "$d/req-$1.json" ] && [ "$(tail -c 2 "$t")" = '"}' ] || { rm -f "$t"; exit 0; }
mv -f "$t" "$d/res-$1.json" && rm -f "$d/req-$1.json"`
// PLATFORM§33
const AN_ANSWER_ARRIVES_WITHIN_MS = 60_000
const TAKE_AWAY_AGENT_REQUEST = `rm -f "${REMOTE_HOOK_DIR}/req-$1.json"`
const NOTE_LOCK_GIVEN_UP_AFTER_TENTHS_OF_A_SECOND = 30
const appendToTheFileOfEveryTab = (fileOf: (tabId: string) => string): string =>
  `IFS= read -r l; mkdir -p "${REMOTE_HOOK_DIR}" || exit 1; r=0
for t in "$@"; do
  f="${fileOf('$t')}"; w=0
  until ln -s "$$" "$f.lock" 2>/dev/null; do
    w=$((w+1)); [ $w -gt ${NOTE_LOCK_GIVEN_UP_AFTER_TENTHS_OF_A_SECOND} ] && { r=1; continue 2; }
    p=$(readlink "$f.lock" 2>/dev/null) && { kill -0 "$p" 2>/dev/null || rm -f "$f.lock"; }
    sleep 0.1 2>/dev/null || sleep 1
  done
  printf '%s\\n' "$l" >> "$f" || r=1
  [ $(wc -l < "$f") -gt ${SENT_NOTES_TRIMMED_ONCE_PAST} ] && tail -n ${SENT_NOTES_KEPT_PER_TAB} "$f" > "$f.new" && mv "$f.new" "$f"
  rm -f "$f.lock"
done
exit $r`
const NOTE_SENT_ID = appendToTheFileOfEveryTab(remoteSentIdsFile)
const NOTE_SENT_WORDS = appendToTheFileOfEveryTab(remoteSentWordsFile)
const LEAVE_NOTICE_UNDER_EVERY_TAB_ID = `mkdir -p "${REMOTE_HOOK_DIR}" || exit 1
IFS= read -r fresh; IFS= read -r merged
u="$1"; shift
t="$merged"; k=merged; own=""
[ -n "$merged" ] || k=fresh
for id in "$@"; do
  [ -f "${remoteNoticeFile('$id')}" ] || k=fresh
  [ "$id" = "$u" ] && own=1
done
[ "$k" = fresh ] && t="$fresh"
before=""; g=""
if [ -n "$u" ] && { [ -z "$own" ] || [ "$k" = fresh ]; }; then
  g="${remoteNoticeFile('$u')}"
  mv -f "$g" "$g.$$" 2>/dev/null && before=$(cat "$g.$$")
fi
t="$before$t"
for id in "$@"; do
  f="${remoteNoticeFile('$id')}"
  printf '%s' "$t" > "$f.part" && mv -f "$f.part" "$f" || {
    [ -f "$g.$$" ] && mv -f "$g.$$" "$g"
    exit 1
  }
done
if [ -n "$g" ]; then
  rm -f "$g.$$"
  [ -n "$own" ] || rm -f "$g${NOTICE_THIS_TURN}"
fi
printf '%s\\n%s' "$k" "$before"`
const DROP_NOTICE_UNDER_EVERY_TAB_ID = `for id in "$@"; do f="${remoteNoticeFile('$id')}"; rm -f "$f" "$f${NOTICE_THIS_TURN}"; done`

const SAVE_PICK = `d="${MACHINE_PICTURES_DIR}"
mkdir -p "$d" && cd "$d" || exit 1
find . -type f -mtime +0 -exec rm -f {} + 2>/dev/null
cat > "$1.part" && mv -f "$1.part" "$1" && printf '%s/%s' "$(pwd -P)" "$1"`

const RESIZE_SETTLE_MS = 200

const REMOTE_FILE_LIST_FRESH_MS = 30_000

const REQUEST_TAKEN_BACK_EXIT = 3
const CALLER_GONE_EXIT = 4
const RUNS_IN_A_NAMESPACE_EXIT = 5
const A_COMMAND_ASKS_WITHIN_S_OF_ITS_START = 10
const A_CALLER_CHECK_ANSWERS_WITHIN_MS = 10_000

// PLATFORM§35
const NO_TAB_NAME_IS_ANOTHERS_PREFIX = '-t'

export class SshHost implements Host, Machine {
  readonly github: GithubRepos
  readonly tmux: Machine['tmux'] = {
    open: (named) => this.openTmux(named),
    end: (tmuxName, tabId) => this.endTmux(tmuxName, tabId),
    endedByKoloft: (sessionId) => this.tmuxEndedByKoloft(sessionId),
    rename: (tabId, from, to) => this.renameTmux(tabId, from, to),
    sessionStartedUnder: (tabId) => this.tmuxSessionStartedUnder(tabId),
    speakForWhoRanThere: async (tabId, tmuxName) => {
      if (!this.startedWithoutAsking.delete(tabId)) return
      const env = await this.envNoOtherKoloftUses(tabItRanUnderCmd(tmuxName, tabId))
      if (env) letTheTabItRanUnderSpeakFor(env, tabId)
      else this.startedWithoutAsking.add(tabId)
    }
  }
  private git: GitOps
  private killedSessions = new Set<string>()
  private startedWithoutAsking = new Set<string>()
  private kills = new Map<string, Promise<unknown>>()
  private renamesOnTheWire = new Map<string, string>()
  private resizes = new Map<string, ReturnType<typeof setTimeout>>()
  private fileLists = new Map<string, Promise<{ rel: string; ignored: boolean }[] | null>>()
  private wholeReads = 0
  private wholeReadsWaiting: (() => void)[] = []

  private resized = (tabId: string, cols: number, rows: number): void => {
    clearTimeout(this.resizes.get(tabId))
    this.resizes.set(
      tabId,
      setTimeout(() => {
        this.resizes.delete(tabId)
        void this.deps.run(resizeStandInCmd(tabId, cols, rows))
      }, RESIZE_SETTLE_MS)
    )
  }

  constructor(
    readonly machine: string,
    private deps: SshHostDeps
  ) {
    this.git = gitOps({
      id: `ssh:${machine}`,
      git: async (args, opts) => {
        const r = await this.sh(GIT, args, { timeoutMs: opts.timeout })
        const stdout = r.stdout.toString('utf8')
        if (r.code === 0) return { stdout, stderr: r.stderr }
        throw Object.assign(new Error(r.stderr || 'git failed'), {
          code: r.code ?? undefined,
          killed: sshLinkBroke(r),
          stdout,
          stderr: r.stderr
        })
      },
      resolveBase: async (root) => {
        const r = await this.sh(DIFF_BASE, [root], { timeoutMs: GIT_TIMEOUT_MS })
        if (r.code === null) throw Object.assign(new Error('git timed out'), { killed: true })
        return r.stdout.toString('utf8').trim() || null
      }
    })
    this.github = new GithubRepos({
      ...deps.github,
      machine: this,
      git: async (root, args, network) => {
        const r = await (network
          ? this.runGit(NETWORK_GIT, root, args, NETWORK_GIT_TIMEOUT_MS)
          : this.runGit(GIT, root, args))
        if (sshLinkBroke(r)) throw new MachineOutOfReach(problemOf(r))
        return r.code === 0 ? r.stdout.toString('utf8') : null
      }
    })
  }

  gitOut: GitOut = async (root, args, timeoutMs, onFailure) => {
    const r = await this.runGit(GIT, root, args, timeoutMs)
    if (r.code !== 0) onFailure?.(r.stderr, gaveNoAnswer(r))
    return r.code === 0 ? r.stdout.toString('utf8') : null
  }

  private runGit(
    script: string,
    root: string,
    args: string[],
    timeoutMs?: number
  ): Promise<BytesResult> {
    return this.sh(script, ['-C', this.bare(root), ...args], { timeoutMs })
  }

  readonly freshness: FreshnessRunner = {
    measure: async (root, fetchTimeoutMs) => {
      const r = await this.sh(FRESHNESS, [this.bare(root), fetchTimeoutMs === null ? '0' : '1'], {
        timeoutMs: (fetchTimeoutMs ?? 0) + GIT_TIMEOUT_MS
      })
      const snapshot = r.code === 0 ? parseFreshness(r.stdout.toString('utf8')) : null
      return {
        snapshot,
        enoent: false,
        ...(snapshot?.tracking?.fetched === false && { fetchStderr: r.stderr })
      }
    },
    pull: async (root, defBranch, from, timeoutMs) => {
      const r = await this.sh(FAST_FORWARD, [this.bare(root), defBranch, from], { timeoutMs })
      const stdout = r.stdout.toString('utf8')
      const tail = PULLED_TAIL.exec(stdout)
      return {
        ok: r.code === 0,
        stdout: tail ? stdout.slice(0, tail.index) : stdout,
        stderr: r.stderr,
        timedOut: r.code === null,
        enoent: false,
        count: tail ? Number(tail[1]) : 0,
        after: tail ? parseFreshness(tail[2]) : null
      }
    }
  }

  async gitRun(root: string, args: string[], network = false): Promise<GitRunResult> {
    const r = await this.sh(network ? NETWORK_GIT : GIT, ['-C', this.bare(root), ...args], {
      timeoutMs: GIT_STEP_TIMEOUT_MS
    })
    const stderr = needsSignIn(r) ? problemOf(r) : r.stderr
    return { code: r.code, stdout: r.stdout.toString('utf8'), stderr }
  }

  get name(): string {
    return this.machine
  }

  bare(p: string): string {
    const key = parseRemoteKey(p)
    if (!key || key.host !== this.machine) throw new Error('KOLOFT_READ_FAILED')
    return key.path
  }

  keyed(p: string): string {
    return parseRemoteKey(p) ? p : formatRemoteKey(this.machine, p)
  }

  private keyedMap<V>(m: Record<string, V>): Record<string, V> {
    const out: Record<string, V> = {}
    for (const [k, v] of Object.entries(m)) out[this.keyed(k)] = v
    return out
  }

  run(cmd: string, opts?: RunOnMachineOptions): Promise<BytesResult> {
    return this.deps.run(cmd, opts)
  }

  sh(script: string, args: string[], opts?: RunOnMachineOptions): Promise<BytesResult> {
    return this.deps.run(remoteAnswerCommand(script, args), opts)
  }

  listDir(dir: string, opts?: { showIgnored?: boolean }): Promise<DirEntry[]> {
    return this.listDirOrThrow(dir, opts).catch(() => [])
  }

  async listDirOrThrow(dir: string, opts?: { showIgnored?: boolean }): Promise<DirEntry[]> {
    const bareDir = this.bare(dir)
    const r = await this.sh(LIST_DIR, [bareDir])
    if (r.code !== 0) throw new Error(problemOf(r))
    const { entries, ignored } = parseListDir(r.stdout.toString('utf8'), bareDir)
    return this.keyedPaths(visibleEntries(entries, ignored, !!opts?.showIgnored))
  }

  private keyedPaths<T extends { path: string }>(items: T[]): T[] {
    return items.map((item) => ({ ...item, path: this.keyed(item.path) }))
  }

  private testDir(dir: string) {
    return this.sh('test -d "$1"', [this.bare(dir)])
  }

  async dirExists(dir: string): Promise<boolean> {
    return (await this.testDir(dir)).code === 0
  }

  async dirExistsOrThrow(dir: string): Promise<boolean> {
    const r = await this.testDir(dir)
    if (needsSignIn(r)) throw new WantsSignIn(problemOf(r))
    if (sshLinkBroke(r)) throw noAnswerFrom(r, problemOf(r))
    return r.code === 0
  }

  async sessionDirThere(dir: string): Promise<boolean> {
    const r = await this.testDir(dir)
    if (machineOutOfReach(r)) throw new Error(problemOf(r))
    return r.code === 0 || sshLinkBroke(r)
  }

  private async reachedWith(script: string): Promise<string | undefined> {
    const r = await this.sh(script, [])
    if (machineOutOfReach(r)) throw new MachineOutOfReach(problemOf(r))
    return r.code === 0 ? r.stdout.toString('utf8') : undefined
  }

  async reachOrThrow(): Promise<void> {
    await this.reachedWith('true')
  }

  updateSwitches(
    names: readonly string[],
    shellFiles: string | undefined
  ): () => Promise<Record<string, string>> {
    const ofEveryAgent = this.deps.tabs.updateSwitches(shellFiles)
    return async () =>
      Object.fromEntries(
        Object.entries(await ofEveryAgent()).filter(([name]) => names.includes(name))
      )
  }

  async reachAndAskForUpdateSwitches(
    names: readonly string[]
  ): Promise<() => Promise<Record<string, string>>> {
    return this.updateSwitches(names, await this.reachedWith(LOOK_AT_THE_SHELL_FILES))
  }

  async makeDir(dir: string): Promise<boolean> {
    return (await this.sh('mkdir -- "$1"', [this.bare(dir)])).code === 0
  }

  async fileExists(file: string): Promise<boolean> {
    return (await this.sh('test -f "$1"', [this.bare(file)])).code === 0
  }

  async realFiles(files: string[]): Promise<Map<string, string>> {
    const r = await this.sh(REAL_FILES, [], { input: Buffer.from(files.join('\n') + '\n') })
    if (r.code !== 0) throw new Error(problemOf(r))
    const out = new Map<string, string>()
    const parts = r.stdout.toString('utf8').split('\0')
    for (let i = 0; i + 1 < parts.length; i += 2) out.set(parts[i], parts[i + 1])
    return out
  }

  async realPath(p: string): Promise<string> {
    const r = await this.sh(REAL_PATH, [this.bare(p)])
    if (machineOutOfReach(r)) throw new Error('KOLOFT_UNREACHABLE')
    if (r.code !== 0) throw new Error('KOLOFT_GONE')
    return this.keyed(r.stdout.toString('utf8').replace(/\n$/, ''))
  }

  async search(root: string, query: string, opts?: { showIgnored?: boolean }) {
    const q = query.trim().toLowerCase()
    if (!q) return { hits: [], truncated: false }
    const showIgnored = !!opts?.showIgnored
    const bareRoot = this.bare(root)
    const found = (await this.fileList(bareRoot, showIgnored)) ?? []
    const ranked = rankFiles(found, bareRoot, q, showIgnored)
    return { ...ranked, hits: this.keyedPaths(ranked.hits) }
  }

  private fileList(bareRoot: string, showIgnored: boolean) {
    const key = `${bareRoot}\0${showIgnored}`
    const cached = this.fileLists.get(key)
    if (cached) return cached
    const listed = this.sh(SEARCH_FILES, [bareRoot, showIgnored ? '1' : '0'], {
      timeoutMs: GIT_TIMEOUT_MS
    }).then((r) => (r.code === 0 ? parseSearchFiles(r.stdout.toString('utf8')) : null))
    const forget = (): void => {
      if (this.fileLists.get(key) === listed) this.fileLists.delete(key)
    }
    this.fileLists.set(key, listed)
    void listed.then((files) => (files ? setTimeout(forget, REMOTE_FILE_LIST_FRESH_MS) : forget()))
    return listed
  }

  async searchContent(root: string, query: string, opts?: { showIgnored?: boolean }) {
    const q = query.trim()
    if (!q) return { hits: [], truncated: false }
    const showIgnored = !!opts?.showIgnored
    const bareRoot = this.bare(root)
    const timeoutMs = GIT_TIMEOUT_MS
    let r = await this.sh(RG_OR_MISSING, [bareRoot, ...rgArgs(q, showIgnored)], { timeoutMs })
    if (r.code === EXIT_NO_RG)
      r = await this.sh(GIT_GREP, [bareRoot, ...gitGrepArgs(q, showIgnored)], { timeoutMs })
    const lines = r.code === 0 ? r.stdout.toString('utf8').split('\n') : []
    const found = contentHitsOf(lines, bareRoot, showIgnored)
    return { ...found, hits: this.keyedPaths(found.hits) }
  }

  gitChanges(root: string, base: BaseChoice): Promise<GitChanges> {
    const bareRoot = this.bare(root)
    return coalesce(['ssh', this.machine, 'changes', bareRoot, base].join('\0'), async () => {
      const r = await this.sh(CHANGES, [bareRoot, base], {
        timeoutMs: GIT_TIMEOUT_MS * CHANGES_GIT_QUERIES_IN_A_ROW
      })
      const got = r.code === 0 ? parseChanges(r.stdout) : null
      if (!got) throw new Error(problemOf(r))
      return { ...got, status: this.keyedMap(got.status), numstat: this.keyedMap(got.numstat) }
    })
  }

  async gitDiff(root: string, base?: string) {
    const d = await this.git.gitDiff(this.bare(root), base)
    return { ...d, toplevel: d.toplevel === null ? null : this.keyed(d.toplevel) }
  }

  gitFileDiff(file: string, base?: string, untracked?: boolean) {
    return this.git.gitFileDiff(this.bare(file), base, untracked)
  }

  gitFileDiffFull(file: string, base?: string, untracked?: boolean) {
    return this.git.gitFileDiffFull(this.bare(file), base, untracked)
  }

  private async readWithHeader(file: string, maxBytes: number, timeoutMs?: number) {
    const r = await this.sh(READ_TEXT, [this.bare(file), String(maxBytes)], { timeoutMs })
    if (r.code !== 0) {
      const outOfReach = r.code === null || machineOutOfReach(r)
      throw failure(r, outOfReach ? 'KOLOFT_UNREACHABLE' : 'KOLOFT_NOT_READ_OVER_SSH')
    }
    const { header, body } = headerAndBody(r.stdout)
    const parts = header.split(' ')
    const fp = parseFingerprint(header)
    if (!fp) throw new Error('KOLOFT_NOT_READ_OVER_SSH')
    return { fp, body, file: parts[2] === 'w', dir: parts[3] === 'w' }
  }

  async readText(file: string): Promise<string> {
    const { body } = await this.readWithHeader(file, MAX_READ_BYTES).catch((e: Error) => {
      throw e.message === 'KOLOFT_GONE' ? new Error('KOLOFT_READ_FAILED') : e
    })
    if (looksBinary(body)) throw new Error('KOLOFT_BINARY')
    return body.toString('utf8')
  }

  async readBytes(file: string, maxBytes = WHOLE_FILE_MAX_BYTES): Promise<Buffer> {
    while (this.wholeReads >= WHOLE_FILE_READS_AT_ONCE_UNDER_DEFAULT_SSHD_MAX_SESSIONS)
      await new Promise<void>((free) => this.wholeReadsWaiting.push(free))
    this.wholeReads++
    try {
      return (await this.readWithHeader(file, maxBytes, WHOLE_FILE_MS)).body
    } finally {
      this.wholeReads--
      this.wholeReadsWaiting.shift()?.()
    }
  }

  async openForEdit(file: string) {
    const got = await this.readWithHeader(file, EDIT_OPEN_MAX_BYTES)
    return editOpenResult(got.body, got.fp, { file: got.file, dir: got.dir })
  }

  private async staleResult(file: string, fp: EditFingerprint): Promise<EditWriteResult> {
    let text: string | null = null
    if (fp.size <= EDIT_OPEN_MAX_BYTES) {
      const got = await this.readWithHeader(file, EDIT_OPEN_MAX_BYTES).catch(() => null)
      if (got && !looksBinary(got.body)) text = got.body.toString('utf8')
    }
    return { ok: false, code: 'stale', mtimeMs: fp.mtimeMs, size: fp.size, text }
  }

  async writeText(
    file: string,
    text: string,
    expect: unknown,
    opts?: { force?: unknown; eol?: unknown }
  ): Promise<EditWriteResult> {
    if (typeof text !== 'string') throw new Error('KOLOFT_WRITE_FAILED')
    if (Buffer.byteLength(text, 'utf8') > EDIT_WRITE_MAX_BYTES) throw new Error('KOLOFT_TOO_LARGE')
    const want =
      opts?.force === true
        ? [ANY_FINGERPRINT, ANY_FINGERPRINT]
        : isFingerprint(expect)
          ? [String(expect.mtimeMs), String(expect.size)]
          : [NO_FINGERPRINT, NO_FINGERPRINT]
    const r = await this.sh(WRITE_IF_UNCHANGED, [this.bare(file), ...want], {
      input: bytesToWrite(text, opts?.eol)
    })
    if (r.code !== 0) throw failure(r, 'KOLOFT_WRITE_FAILED')
    const out = r.stdout.toString('utf8').trim()
    const fp = parseFingerprint(out.slice(out.indexOf(' ') + 1))
    if (!fp) throw new Error('KOLOFT_WRITE_FAILED')
    if (out.startsWith('stale ')) return this.staleResult(file, fp)
    return { ok: true, mtimeMs: fp.mtimeMs, size: fp.size }
  }

  async createFile(dir: string, name: string, bytes?: Buffer): Promise<EditCreateResult> {
    checkNewFileName(name)
    const r = await this.sh(CREATE_FILE, [this.bare(dir), name, String(bytes?.length ?? 0)], {
      ...(bytes?.length && { input: bytes, timeoutMs: WHOLE_FILE_MS })
    })
    if (r.code === null || machineOutOfReach(r)) throw new Error('KOLOFT_UNREACHABLE')
    if (r.code !== 0) throw failure(r, 'KOLOFT_WRITE_FAILED')
    this.fileLists.clear()
    const [created, fpLine] = r.stdout.toString('utf8').split('\n')
    const fp = parseFingerprint(fpLine ?? '')
    if (!created || !fp) throw new Error('KOLOFT_WRITE_FAILED')
    return { path: this.keyed(created), mtimeMs: fp.mtimeMs, size: fp.size }
  }

  // PLATFORM§57
  async watchDir(
    dir: string,
    onChange: DirChangeListener,
    reportsWhatChangedWhileUnwatched?: boolean
  ): Promise<boolean> {
    this.deps.watch(
      this.bare(dir),
      () => onChange(dir, { listsChanged: [dir], replacedTrees: [] }),
      reportsWhatChangedWhileUnwatched
    )
    return false
  }

  unwatchDir(dir: string): void {
    this.deps.unwatch(this.bare(dir))
  }

  watchFile(
    file: string,
    onChange: (file: string, fp: { mtimeMs: number; size: number }) => void
  ): void {
    this.deps.watch(this.bare(file), (stamp) =>
      onChange(file, parseFingerprint(stamp) ?? GONE_FROM_DISK)
    )
  }

  unwatchFile(file: string): void {
    this.deps.unwatch(this.bare(file))
  }

  shell(cwd: string): ShellLaunch {
    return { ...this.deps.shell(this.bare(cwd)), cwd, resized: this.resized }
  }

  reveal(): void {}

  osOpen(): void {}

  // ADR-0044
  private endTmux(tmuxName: string, tabId?: string): Promise<string | undefined> {
    const renamingTo = this.renamesOnTheWire.get(tmuxName)
    const namesItMayHave = renamingTo ? [tmuxName, renamingTo] : [tmuxName]
    const killedIds = namesItMayHave.flatMap((name) => sessionIdOfTmux(name) ?? [])
    const kill = this.deps.run(killSessionCmd(tmuxName, renamingTo, tabId)).then((r) => {
      for (const name of namesItMayHave) if (this.kills.get(name) === kill) this.kills.delete(name)
      if (!sshLinkBroke(r)) {
        const answer = r.stdout.toString().trim().split('\n')
        for (const line of answer) {
          const left = line.startsWith(LEFT_TO_ANOTHER_TAB)
            ? sessionIdOfTmux(line.slice(LEFT_TO_ANOTHER_TAB.length))
            : null
          if (left) this.killedSessions.delete(left)
        }
        const killedOnTheMachine = sessionIdOfTmux(answer.at(-1) ?? '')
        if (killedOnTheMachine) this.killedSessions.add(killedOnTheMachine)
        return undefined
      }
      for (const id of killedIds) this.killedSessions.delete(id)
      return problemOf(r)
    })
    for (const name of namesItMayHave) this.kills.set(name, kill)
    for (const id of killedIds) this.killedSessions.add(id)
    return kill
  }

  private async tmuxEndedByKoloft(sessionId: string): Promise<boolean> {
    await this.kills.get(tmuxSessionName(sessionId))
    return this.killedSessions.has(sessionId)
  }

  private async renameTmux(tabId: string, from: string, to: string): Promise<boolean> {
    this.renamesOnTheWire.set(from, to)
    try {
      return (await this.deps.run(renameSessionCmd(tabId, from, to))).code === 0
    } finally {
      if (this.renamesOnTheWire.get(from) === to) this.renamesOnTheWire.delete(from)
    }
  }

  private async tmuxSessionStartedUnder(tabId: string): Promise<string | undefined> {
    await this.deps.tabs.firstHeartbeatDone()
    const r = await this.deps.run(sessionStartedUnderCmd(tabId))
    if (r.code === null || machineOutOfReach(r)) throw new MachineOutOfReach(problemOf(r))
    return r.stdout.toString('utf8').trim() || undefined
  }

  async answerRequest(requestId: string, reply: string | null): Promise<void> {
    if (reply === null) await this.sh(TAKE_AWAY_AGENT_REQUEST, [requestId])
    else
      await this.sh(ANSWER_AGENT_REQUEST, [requestId], {
        input: Buffer.from(reply),
        timeoutMs: AN_ANSWER_ARRIVES_WITHIN_MS
      })
  }

  // PLATFORM§107
  async requestCallerWaits(
    requestId: string,
    pid: number
  ): Promise<RequestCallerState | undefined> {
    const r = await this.sh(
      `[ -f "${REMOTE_HOOK_DIR}/req-$1.json" ] || exit ${REQUEST_TAKEN_BACK_EXIT}
for p in "$2" $(grep -l "^NSpid:.*[[:space:]]$2$" /proc/[0-9]*/status 2>/dev/null | tr -dc '0-9\\n'); do
  case "$(ps -o args= -p "$p" 2>/dev/null || tr '\\000' ' ' < "/proc/$p/cmdline" 2>/dev/null) " in */koloft[[:space:]]*) ;; *) continue ;; esac
  [ "$p" = "$2" ] && exit 0
  began=$(($(awk '/^btime/ { print $2 }' /proc/stat) + $(sed 's/.*) //' "/proc/$p/stat" | cut -d ' ' -f 20) / $(getconf CLK_TCK)))
  asked=$(($(stat -c %Y "${REMOTE_HOOK_DIR}/req-$1.json") - began))
  [ "$asked" -ge -1 ] && [ "$asked" -le ${A_COMMAND_ASKS_WITHIN_S_OF_ITS_START} ] && exit ${RUNS_IN_A_NAMESPACE_EXIT}
done
exit ${CALLER_GONE_EXIT}`,
      [requestId, String(pid)],
      { timeoutMs: A_CALLER_CHECK_ANSWERS_WITHIN_MS }
    )
    if (r.code === 0) return 'runs'
    if (r.code === RUNS_IN_A_NAMESPACE_EXIT) return 'runs-in-a-namespace'
    if (r.code === CALLER_GONE_EXIT) return 'gone'
    return r.code === REQUEST_TAKEN_BACK_EXIT ? 'request-gone' : undefined
  }

  async requestAgeMs(requestId: string): Promise<number | undefined> {
    const r = await this.sh(
      `f="${REMOTE_HOOK_DIR}/req-$1.json"
at=$(stat -c %Y "$f" 2>/dev/null || stat -f %m "$f" 2>/dev/null) || exit 1
echo $(($(date +%s) - $at))`,
      [requestId],
      { timeoutMs: A_CALLER_CHECK_ANSWERS_WITHIN_MS }
    )
    return r.code === 0 ? Number(r.stdout.toString('utf8')) * 1000 : undefined
  }

  async savePick(name: string, png: Buffer): Promise<string> {
    const r = await this.sh(SAVE_PICK, [name], { input: png })
    if (r.code !== 0) throw new Error(problemOf(r))
    return r.stdout.toString('utf8')
  }

  // ADR-0028
  async noteSent(tabIds: string[], note: SentNote): Promise<void> {
    const [script, line] =
      'id' in note ? [NOTE_SENT_ID, `${note.id}\n`] : [NOTE_SENT_WORDS, sentWordsLine(note.words)]
    const r = await this.sh(script, tabIds, { input: Buffer.from(line) })
    if (r.code !== 0) throw new Error(problemOf(r))
  }

  notice(tabIds: string[], unreadUnder?: string): NoticeFile {
    return {
      leave: async (fresh, merged) => {
        const both = `${noticeLine(fresh)}\n${merged === undefined ? '' : noticeLine(merged)}\n`
        const r = await this.sh(LEAVE_NOTICE_UNDER_EVERY_TAB_ID, [unreadUnder ?? '', ...tabIds], {
          input: Buffer.from(both)
        })
        if (r.code !== 0) throw new Error(problemOf(r))
        const said = r.stdout.toString('utf8')
        const newline = said.indexOf('\n')
        const kept = said.slice(0, newline) === 'merged' ? 'merged' : 'fresh'
        return { kept, unread: textOfNoticeLines(said.slice(newline + 1)) }
      },
      drop: async () => {
        await this.sh(
          DROP_NOTICE_UNDER_EVERY_TAB_ID,
          unreadUnder ? [...tabIds, unreadUnder] : tabIds
        )
      }
    }
  }

  async ready(): Promise<void> {
    await this.deps.sshEnvReady?.()
    ensureControlDir(this.deps.tabs.controlDir)
  }

  loginPath(): Promise<string> {
    return this.deps.tabs.loginPath().catch(() => '')
  }

  sshArgs(background: boolean): string[] {
    const { controlDir } = this.deps.tabs
    ensureControlDir(controlDir)
    return background ? backgroundOptions(this.machine, controlDir) : sshOptions(controlDir, false)
  }

  noteRoomWhenItEnds(backgroundSsh: ChildProcess): void {
    noteMasterRoomWhenItEnds(this.machine, backgroundSsh)
  }

  packageName(): string {
    return this.deps.tabs.machinePackage().name
  }

  tabFiles(tabId: string): { dir: string; pushedLine(): string } {
    const tabs = this.deps.tabs
    const dir = tabPackageDir(tabs.userData, tabId)
    return {
      dir,
      pushedLine: () =>
        tabPushed({
          host: this.machine,
          sshOptions: sshOptions(tabs.controlDir, false),
          machine: tabs.machinePackage(),
          tabId,
          tabDir: dir
        })
    }
  }

  // ADR-0052
  private async envNoOtherKoloftUses(cmd: string): Promise<string[] | undefined> {
    const r = await this.deps.run(cmd).catch(() => undefined)
    if (r?.code !== 0) return undefined
    const env = r.stdout.toString().split('\n')
    const id = env.find((l) => l.startsWith(`${TAB_ID_ENV}=`))?.slice(TAB_ID_ENV.length + 1)
    const usedByAnother =
      env.includes(A_CLIENT_IS_ATTACHED) && !(id && this.deps.tabs.wasATabHere(id))
    return usedByAnother ? [] : env
  }

  // PLATFORM§35 ADR-0044
  private async attachOrStart(sid: string): Promise<'start' | 'attach'> {
    await this.deps.tabs.firstHeartbeatDone()
    while (this.kills.size && this.deps.tabs.alive().has(sid))
      await Promise.all(this.kills.values())
    const mode = launchMode({
      alive: this.deps.tabs.alive(),
      killed: this.killedSessions,
      sessionId: sid
    })
    await this.kills.get(tmuxSessionName(sid))
    return mode
  }

  private tabLaunchLine(
    machine: MachinePackage,
    tabDir: string,
    tabId: string,
    mode: 'start' | 'attach'
  ): string {
    return launchLine({
      host: this.machine,
      sshOptions: sshOptions(this.deps.tabs.controlDir, false),
      machine,
      tabDir,
      tabId,
      mode
    })
  }

  async runScript(
    script: string,
    args: string[],
    timeoutMs = GIT_TIMEOUT_MS
  ): Promise<string | null> {
    const r = await this.sh(script, args, { timeoutMs })
    return r.code === 0 ? r.stdout.toString('utf8') : null
  }

  async listSkills(root: string, backend: BackendId): Promise<SkillSuggestion[]> {
    const workspace = this.bare(root)
    const places = (inFolder: string, home: string): SkillPlaces => ({
      workspace: inFolder,
      home,
      moreInTheHome: this.deps
        .moreSkillFoldersInTheHome(backend)
        .map((folder) => path.posix.join(home, folder))
    })
    const r = await this.sh(skillFilesScript(backend, places('$1', '$HOME')), [workspace])
    if (r.code !== 0) return []
    const [home, ...rest] = r.stdout.toString('utf8').split('\0')
    const files = new Map<string, string>()
    for (let i = 0; i + 1 < rest.length; i += 2)
      files.set(path.posix.normalize(rest[i]), rest[i + 1])
    return listSkills(skillFsOf(files), backend, places(workspace, home))
  }

  // PLATFORM§35 ADR-0044 ADR-0052
  private async openTmux(named: TmuxSessionNamedFor): Promise<OpenedTmux> {
    const asked = this.loginPath()
    const sessionKnownBeforeItStarts = 'session' in named
    const tmuxName = sessionKnownBeforeItStarts
      ? tmuxSessionName(named.session)
      : `m-${named.tab}${NO_TAB_NAME_IS_ANOTHERS_PREFIX}`
    const mode = sessionKnownBeforeItStarts ? await this.attachOrStart(named.session) : 'start'
    const ranUnder =
      mode === 'attach' ? await this.envNoOtherKoloftUses(tabItRunsUnderCmd(tmuxName)) : undefined
    const tabs = this.deps.tabs
    const pkg = tabs.machinePackage()
    return {
      mode,
      tmuxName,
      packageName: pkg.name,
      loginPath: asked,
      spawnCwd: os.homedir(),
      shell: POSIX_SHELL_FOR_REMOTE_LAUNCH_LINE,
      resized: this.resized,
      launchCommand: (tabId, content) => {
        if (sessionKnownBeforeItStarts && mode === 'start') {
          this.killedSessions.delete(named.session)
          this.startedWithoutAsking.add(tabId)
        }
        const dir = tabPackageDir(tabs.userData, tabId)
        markStartedBeforeTabPasses(tabId, mode === 'attach' && !ranUnder)
        if (ranUnder) letTheTabItRanUnderSpeakFor(ranUnder, tabId)
        markAttached(tabId, mode === 'attach')
        try {
          writeTabPackage(dir, { ...content, tabId, tmuxName, machineName: pkg.name })
        } catch (error) {
          try {
            fs.rmSync(dir, { recursive: true, force: true })
          } catch {}
          throw error
        }
        return this.tabLaunchLine(pkg, dir, tabId, mode)
      }
    }
  }
}
