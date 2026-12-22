import { app } from 'electron'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { shq } from '@shared/shellQuote'
import { LEVEL_CHANGED_EVENT, LEVEL_SHOWN_SUFFIX, STATUS_LOG_SUFFIX } from './hookFiles'
import { REMOTE_ENV_LINES } from './remote/install'
import { REMOTE_COMPILE_CACHE } from './remote/paths'
import { shippedNode } from './shippedFiles'
import { bundlePath, compileCacheIn, EXEC_MARKER, type StatuslinePaths } from './statuslineParts'

export {
  bundlePath,
  EXEC_MARKER,
  statusLineSetting,
  type StatusLineSetting,
  type StatuslinePaths
} from './statuslineParts'

// CC§6 AGY§11 PLATFORM§36
const PROMPT_CACHE_SEGMENT_COMMAND = String.raw`p=$(sed -n 's/.*"prompt_cache":{\([^}]*\).*/\1/p')
case $p in ''|*'"caching_observed":false'*) exit 0 ;; *'"warm":false'*) echo 'cache cold'; exit 0 ;; esac
e=$(expr "$p" : '.*"expires_at":\([0-9][0-9]*\)')
[ -n "$e" ] || exit 0
s=$((e - $(date +%s)))
if [ "$s" -gt 0 ]; then echo "cache $(((s + 59) / 60))m"; else echo 'cache cold'; fi`

// CC§6
export const DEFAULT_THEME = {
  version: 3,
  lines: [
    [
      {
        id: 'd2f479ac-df95-42cd-b7a4-1159d9afdfd4',
        type: 'custom-command',
        backgroundColor: 'bgBrightMagenta',
        commandPath: 'echo $ANT_ACCOUNT'
      },
      { id: '6edf5b07-78f9-4bf8-bc6f-d6b0b235c90d', type: 'context-percentage' },
      { id: '1d0acad2-a059-406f-810d-0ab46929d34d', type: 'git-changes' },
      {
        id: 'b329fb24-6efe-4f8d-b6ec-e9375fc1246c',
        type: 'git-branch',
        backgroundColor: 'bgBrightCyan'
      },
      {
        id: 'cdf12122-7c89-4d9d-80cf-3f342232f59d',
        type: 'git-worktree',
        backgroundColor: 'bgBrightBlue'
      }
    ],
    [
      { id: 'c2bac7fd-4ed4-4c7b-a07b-42de719cb731', type: 'version' },
      { id: 'caf386ef-9bb2-4a6b-84f1-f02ff9292b43', type: 'model' },
      { id: '5a7c1e02-3b6d-4f8e-9c21-7d0e4b9a6f13', type: 'thinking-effort' },
      {
        id: 'ec3f5b06-7289-41e6-a252-0d5b3674a952',
        type: 'custom-command',
        commandPath: PROMPT_CACHE_SEGMENT_COMMAND
      },
      { id: '2d3200c7-33ee-40c8-9910-76db5eb917c9', type: 'session-cost' },
      {
        id: 'c789245c-7aca-443c-9606-047a87f4f5d6',
        type: 'git-review',
        backgroundColor: 'bgYellow'
      }
    ],
    [
      {
        id: '3eb24189-c494-4770-8af8-07046a1c1948',
        type: 'current-working-dir',
        metadata: { abbreviateHome: 'true' }
      }
    ]
  ],
  flexMode: 'full',
  compactThreshold: 60,
  colorLevel: 2,
  defaultPadding: ' ',
  inheritSeparatorColors: false,
  globalBold: true,
  gitCacheTtlSeconds: 5,
  minimalistMode: true,
  powerline: {
    enabled: true,
    separators: [''],
    separatorInvertBackground: [false],
    startCaps: [],
    endCaps: [''],
    theme: 'nord-aurora',
    autoAlign: false,
    continueThemeAcrossLines: true
  }
}

// ADR-0004
export function perInstallHash(): string {
  return crypto.createHash('sha256').update(process.execPath).digest('hex').slice(0, 10)
}

function perInstallWrapperName(): string {
  return `run-${perInstallHash()}.sh`
}

// CC§3 CC§6
const REPORT_A_CHANGED_LEVEL_FN = `report_a_changed_level() {
  [ -n "$2" ] || return
  shown="$1/$2${LEVEL_SHOWN_SUFFIX}"
  model='"model":\\{"id":"([^" ]+)"'; [[ $input =~ $model ]] || return; model="\${BASH_REMATCH[1]}"
  level='"effort":\\{"level":"([a-z]+)"'; [[ $input =~ $level ]] || return; level="\${BASH_REMATCH[1]}"
  before=""; [ -f "$shown" ] && read -r before < "$shown"
  [ "$before" = "$model $level" ] && return
  if [ "\${before% *}" = "$model" ]; then
    session='"session_id":"([^"]+)"'; [[ $input =~ $session ]] || return; session="\${BASH_REMATCH[1]}"
    tm=""
    [ "$KOLOFT_TMUX_FOLLOW" = "1" ] && [ -n "$TMUX" ] && tm="$(tmux display-message -p -t "$TMUX_PANE" '#S' | tr -d '"\\\\[:cntrl:]')"
    printf '{"tabId":"%s","event":"${LEVEL_CHANGED_EVENT}","sessionId":"%s","tmux":"%s","level":"%s","at":%s}\\n' "$2" "$session" "$tm" "$level" "$(date +%s)" >> "$1/$2${STATUS_LOG_SUFFIX}"
  fi
  printf '%s\\n' "$model $level" > "$shown"
}`

interface WrapperParts {
  head: string
  node: string
  bundle: string
  config: string
  cacheDir: string
}

function wrapperScript(p: WrapperParts): string {
  return `#!/usr/bin/env bash
# PLATFORM§36
IFS= read -r -t 10 input
${REPORT_A_CHANGED_LEVEL_FN}
report_a_changed_level "$1" "$2" 2>/dev/null
${p.head}
# PLATFORM§36
export NODE_COMPILE_CACHE=${p.cacheDir}
[ -d "$(pwd -P 2>/dev/null)" ] || cd / 2>/dev/null
# CC§6 PLATFORM§36
[ -n "$COLUMNS" ] && export CCSTATUSLINE_WIDTH="$COLUMNS"
# CC§6 PLATFORM§2 PLATFORM§36
printf '%s' "$input" | ${p.node} ${p.bundle} --config ${p.config} &
pid=$!
( sleep 10; kill "$pid" 2>/dev/null ) >/dev/null 2>&1 & wd=$!
wait "$pid"; rc=$?
kill "$wd" 2>/dev/null
exit $rc
`
}

function localWrapperScript(config: string, cacheDir: string): string {
  return wrapperScript({
    head: `${EXEC_MARKER}${process.execPath}`,
    node: shq(shippedNode()),
    bundle: shq(bundlePath()),
    config: shq(config),
    cacheDir: shq(cacheDir)
  })
}

export function remoteWrapperScript(): string {
  return wrapperScript({
    head: `${REMOTE_ENV_LINES}
D="$(cd "$(dirname "$0")" && pwd)"
node="$HOME/.koloft/node/bin/node"
[ -x "$node" ] || node="$(command -v node 2>/dev/null)"
[ -n "$node" ] || exit 0`,
    node: '"$node"',
    bundle: '"$D/ccstatusline.js"',
    config: '"$D/theme.json"',
    cacheDir: `"${REMOTE_COMPILE_CACHE}"`
  })
}

// ADR-0004
export function pruneDeadInstalls(
  dir: string,
  keep: string,
  markerFile: (entry: string) => string | undefined
): void {
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch {
    return
  }
  for (const name of names) {
    const full = path.join(dir, name)
    const file = name === keep ? undefined : markerFile(full)
    if (!file) continue
    try {
      const marker = fs
        .readFileSync(file, 'utf8')
        .split('\n')
        .find((l) => l.startsWith(EXEC_MARKER))
      if (marker && !fs.existsSync(marker.slice(EXEC_MARKER.length))) {
        fs.rmSync(full, { recursive: true, force: true })
      }
    } catch {}
  }
}

function pruneDeadWrappers(dir: string, keep: string): void {
  pruneDeadInstalls(dir, keep, (entry) =>
    /^([a-z]+-)?run-[0-9a-f]+\.sh$/.test(path.basename(entry)) ? entry : undefined
  )
}

export function setupStatusline(): StatuslinePaths {
  const dir = path.join(app.getPath('userData'), 'statusline')
  const cacheDir = compileCacheIn(dir)
  fs.mkdirSync(cacheDir, { recursive: true })

  const config = path.join(dir, 'settings.json')
  fs.writeFileSync(config, JSON.stringify(DEFAULT_THEME, null, 2))

  const name = perInstallWrapperName()
  const wrapper = path.join(dir, name)
  fs.writeFileSync(wrapper, localWrapperScript(config, cacheDir), { mode: 0o755 })
  fs.chmodSync(wrapper, 0o755)
  pruneDeadWrappers(dir, name)

  return { wrapper, config }
}
