import type { AgentHeartbeat } from '@core/agent/agentsMain'

export interface MachineTmp {
  tmpRoot: string
  uid: number
}

const UID_LINE = 'uid '
const TMP_LINE = 'tmp '
const TMP_BASE =
  'if [ "$(uname)" = Darwin ]; then b="${CLAUDE_CODE_TMPDIR:-/tmp}"; ' +
  'else b="${CLAUDE_CODE_TMPDIR:-${TMPDIR:-${TMP:-${TEMP:-/tmp}}}}"; fi'

// CC§2
export const claudeHeartbeat: AgentHeartbeat = {
  shell: `echo "${UID_LINE}$(id -u)"; ${TMP_BASE}; echo "${TMP_LINE}$(cd "$b" && pwd -P)"`,
  linesStartWith: [UID_LINE, TMP_LINE]
}

export function machineTmpFrom(said: readonly string[]): MachineTmp | undefined {
  let uid = NaN
  let tmpRoot = ''
  for (const line of said) {
    if (line.startsWith(UID_LINE)) uid = parseInt(line.slice(UID_LINE.length), 10)
    else if (line.startsWith(TMP_LINE)) tmpRoot = line.slice(TMP_LINE.length)
  }
  return tmpRoot && uid >= 0 ? { tmpRoot, uid } : undefined
}
