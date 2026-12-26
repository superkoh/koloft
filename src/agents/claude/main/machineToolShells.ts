import { STAT_OF_NAME_TIME_AND_SIZE_SET_BEFORE_THE_SHELL_TABS } from '@core/agent/agentsMain'
import { parsePsDuration } from '../../../main/processTable'

export interface ToolShellOnMachine {
  output: string
  pid: number
  ageMs: number
  outputBytes: number
  listening: boolean
  cpuMsByPid: Map<number, number>
}

export interface ToolShellsOnMachine {
  outputs: string[]
  shells: ToolShellOnMachine[] | null
}

const TOOL_SHELL_LINE = 'toolshell '
const TOOL_PROC_LINE = 'toolproc '
const TOOL_LISTEN_LINE = 'toollisten '
const TOOL_SIZE_LINE = 'toolsize '
const TOOL_SHELLS_LOOKED_FOR = 'toolscan'
const TOOL_PROCS_LISTED = 'toolps'
export const TOOL_SHELL_LINES_START_WITH = [
  TOOL_SHELL_LINE,
  TOOL_PROC_LINE,
  TOOL_LISTEN_LINE,
  TOOL_SIZE_LINE,
  TOOL_SHELLS_LOOKED_FOR,
  TOOL_PROCS_LISTED
]
const LOOKED = 'looked'
// CC§8
const ONE_TASK_OUTPUT_PER_SHELL =
  `$1 == "${LOOKED}" { print; next } NF >= 3 ` +
  `{ p = $1; f = $2; sub(/^[^ ]+ [^ ]+ /, ""); if (!(p in o) || f == "1") o[p] = $0 } END { for (p in o) print p, o[p] }`
// CC§8 PLATFORM§67
export const TOOL_SHELLS_IN_FLIGHT =
  `if [ -d /proc ]; then ts="$(find /proc/self/fd/1 /proc/[0-9]*/fd -maxdepth 1 ` +
  `\\( -path /proc/self/fd/1 -printf '${LOOKED}\\n' \\) -o \\( ` +
  `-lname '*/tasks/*.output' -perm -200 -printf '%h %f %l\\n' \\) 2>/dev/null | ` +
  `while read -r td tf tl; do d="\${td%/fd}"; if [ "$td" = ${LOOKED} ]; then echo ${LOOKED}; ` +
  `else { read -r st < "$d/stat"; } 2>/dev/null || continue; set -- \${st##*[!0-9A-Za-z -] }; ` +
  `[ "$3" = "\${d#/proc/}" ] && grep -qsi claude "/proc/$2/cmdline" && ` +
  `! ls -l "/proc/$2/fd" 2>/dev/null | grep '^l.w' | grep -qF "$tl" && echo "\${d#/proc/} $tf $tl"; fi; done | awk '${ONE_TASK_OUTPUT_PER_SHELL}')"; ` +
  `else ts="$(ps -axww -o pid= -o ppid= -o pgid= -o command= | LC_ALL=C awk '$1 == $3 { from[$1] = $2 } tolower($0) ~ /claude/ { claude[$1] = 1 } ` +
  `END { for (p in from) if (from[p] in claude) printf ",%s:%s", p, from[p] }')"; ` +
  `if [ -z "$ts" ]; then ts=${LOOKED}; else o="$(lsof -n -P -a -p "$$$(printf '%s' "$ts" | tr : ,)" -Fpfan 2>/dev/null)"; kids="$ts"; ts=; ` +
  `[ -n "$o" ] && ts="${LOOKED}$(printf '\\n'; printf '%s\\n' "$o" | ` +
  `awk '/^p/ { p = substr($0, 2) } /^f/ { f = substr($0, 2); w = 0 } /^a/ { w = /[wu]/ } w && /^n.*\\/tasks\\/.*\\.output$/ { print p, f, substr($0, 2) }' | ` +
  `awk '${ONE_TASK_OUTPUT_PER_SHELL}' | awk -v kids="$kids" 'BEGIN { n = split(kids, k, ","); ` +
  `for (i = 1; i <= n; i++) { split(k[i], a, ":"); from[a[1]] = a[2] } } { p = $1; sub(/^[^ ]+ /, ""); o[p] = $0 } ` +
  `END { for (p in o) if (p in from && !(from[p] in o && o[from[p]] == o[p])) print p, o[p] }')"; fi; fi; ` +
  `printf '%s\\n' "$ts" | awk '$1 == "${LOOKED}" { print "${TOOL_SHELLS_LOOKED_FOR}"; next } NF { print "${TOOL_SHELL_LINE}" $0 }'; ` +
  `r="$(printf '%s\\n' "$ts" | awk '$1 != "${LOOKED}" && NF { printf "%s ", $1 }')"; ` +
  `if [ -n "$r" ]; then printf '%s\\n' "$ts" | awk '$1 != "${LOOKED}" && NF { sub(/^[^ ]+ /, ""); print }' | ` +
  `tr '\\n' '\\000' | xargs -0 $${STAT_OF_NAME_TIME_AND_SIZE_SET_BEFORE_THE_SHELL_TABS} 2>/dev/null | sed 's/^/${TOOL_SIZE_LINE}/'; tp="$(ps -A -o pid= -o ppid= -o etime= -o time= 2>/dev/null | awk -v r="$r" ` +
  `'{ e[$1] = $3; c[$1] = $4; k[$2] = k[$2] " " $1 } END { if (NR) print "${TOOL_PROCS_LISTED}"; n = split(r, s, " "); for (i = 1; i <= n; i++) { ` +
  `h = 1; t = 1; q[1] = s[i]; while (h <= t) { p = q[h++]; if (p in e) print "${TOOL_PROC_LINE}" s[i] " " p " " e[p] " " c[p]; ` +
  `m = split(k[p], x, " "); for (j = 1; j <= m; j++) q[++t] = x[j] } } }')"; printf '%s\\n' "$tp"; ` +
  `q="$(printf '%s\\n' "$tp" | awk 'NF == 5 { print $3 }')"; ` +
  `if [ -z "$q" ]; then :; elif [ -d /proc ]; then { awk '$4 == "0A" { print "i", $10 }' /proc/net/tcp /proc/net/tcp6 2>/dev/null; ` +
  `find $(printf '%s\\n' "$q" | sed 's|.*|/proc/&/fd|') -lname 'socket:*' -printf '%h %l\\n' 2>/dev/null; } | ` +
  `awk '$1 == "i" { l["socket:[" $2 "]"] = 1; next } $2 in l { split($1, a, "/"); print "${TOOL_LISTEN_LINE}" a[3] }'; ` +
  `else lsof -n -P -a -p "$(printf '%s\\n' "$q" | paste -sd, -)" -iTCP -sTCP:LISTEN -Fp 2>/dev/null | sed -n 's/^p/${TOOL_LISTEN_LINE}/p'; fi; fi`

export function toolShellsSaid(said: readonly string[]): ToolShellsOnMachine | null {
  const shellLines: string[] = []
  const procLines: string[] = []
  const sizeLines: string[] = []
  const listening = new Set<number>()
  let lookedForToolShells = false
  let procsListed = false
  for (const line of said) {
    if (line.startsWith(TOOL_SHELL_LINE)) shellLines.push(line.slice(TOOL_SHELL_LINE.length))
    else if (line.startsWith(TOOL_PROC_LINE)) procLines.push(line.slice(TOOL_PROC_LINE.length))
    else if (line.startsWith(TOOL_SIZE_LINE)) sizeLines.push(line.slice(TOOL_SIZE_LINE.length))
    else if (line.startsWith(TOOL_LISTEN_LINE))
      listening.add(Number(line.slice(TOOL_LISTEN_LINE.length)))
    else if (line === TOOL_SHELLS_LOOKED_FOR) lookedForToolShells = true
    else if (line === TOOL_PROCS_LISTED) procsListed = true
  }
  return lookedForToolShells
    ? toolShellsFrom(shellLines, sizeLines, procLines, listening, procsListed)
    : null
}

function toolShellsFrom(
  shellLines: string[],
  sizeLines: string[],
  procLines: string[],
  listening: Set<number>,
  procsListed: boolean
): ToolShellsOnMachine {
  const found = shellLines.flatMap((line) => {
    const m = /^(\d+) (.+)$/.exec(line)
    return m ? [{ pid: Number(m[1]), output: m[2] }] : []
  })
  const sizes = new Map(
    sizeLines.flatMap((line): [string, number][] => {
      const m = /^(.*):[^:]*:(\d+)$/.exec(line)
      return m ? [[m[1], Number(m[2])]] : []
    })
  )
  const trees = new Map<number, { pid: number; ageMs: number; cpuMs: number }[]>()
  for (const line of procLines) {
    const [root, pid, elapsed, cpu] = line.split(' ')
    const tree = trees.get(Number(root)) ?? []
    tree.push({ pid: Number(pid), ageMs: parsePsDuration(elapsed), cpuMs: parsePsDuration(cpu) })
    trees.set(Number(root), tree)
  }
  const forkedFromAnotherWithTheSameOutput = (pid: number, output: string): boolean =>
    found.some(
      (other) =>
        other.pid !== pid &&
        other.output === output &&
        (trees.get(other.pid) ?? []).some((p) => p.pid === pid)
    )
  const shells = found.flatMap(({ pid, output }): ToolShellOnMachine[] => {
    const tree = trees.get(pid) ?? []
    const itself = tree.find((p) => p.pid === pid)
    if (!itself || forkedFromAnotherWithTheSameOutput(pid, output)) return []
    return [
      {
        output,
        pid,
        ageMs: itself.ageMs,
        outputBytes: sizes.get(output) ?? 0,
        listening: tree.some((p) => listening.has(p.pid)),
        cpuMsByPid: new Map(tree.map((p) => [p.pid, p.cpuMs]))
      }
    ]
  })
  return {
    outputs: found.map(({ output }) => output),
    shells: procsListed || !found.length ? shells : null
  }
}
