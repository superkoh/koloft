import { execFile } from 'child_process'
import { COMMAND_ALREADY_ENDED } from '@shared/backgroundItem'

const NOT_THE_SHELL_OF_THAT_TASK = 3
const KILL_REFUSED = 4
const LIVED_ON = 5
const COULD_NOT_LOOK = 6
export const STOP_DEADLINE_MS = 10_000

// CC§8 PLATFORM§84
export const STOP_TOOL_SHELL = `p=$1
f="/$2/tasks/$3.output"
kill -0 "$p" 2>/dev/null || exit ${NOT_THE_SHELL_OF_THAT_TASK}
set -- $(ps -o pgid= -p "$p" 2>/dev/null)
[ -n "$1" ] || exit ${COULD_NOT_LOOK}
[ "$1" = "$p" ] || exit ${NOT_THE_SHELL_OF_THAT_TASK}
fds=$(if [ -d "/proc/$p/fd" ]; then ls -l "/proc/$p/fd" 2>/dev/null | cut -c3-; else lsof -n -P -a -p "$p" -Fan 2>/dev/null | awk '/^a/ { a = substr($0, 2) } /^n/ { print a $0 }'; fi)
[ -n "$fds" ] || exit ${COULD_NOT_LOOK}
printf '%s\\n' "$fds" | grep '^[wu]' | grep -qF "$f" || exit ${NOT_THE_SHELL_OF_THAT_TASK}
kill -TERM -"$p" || exit ${KILL_REFUSED}
for i in 1 2 3 4 5 6; do ps -A -o pgid= -o stat= | grep -Eq "^ *$p +[^Z]" || exit 0; sleep 0.5; done
exit ${LIVED_ON}`

export function whyNotStopped(code: number | null): string | null {
  switch (code) {
    case 0:
      return null
    case NOT_THE_SHELL_OF_THAT_TASK:
      return COMMAND_ALREADY_ENDED
    case LIVED_ON:
      return 'That command did not stop when Koloft asked it to.'
    default:
      return 'Koloft could not stop that command.'
  }
}

export const stopToolShellHere = (args: string[]): Promise<number | null> =>
  new Promise((resolve) => {
    execFile(
      '/bin/sh',
      ['-c', STOP_TOOL_SHELL, 'sh', ...args],
      { timeout: STOP_DEADLINE_MS },
      (error) => resolve(error ? (typeof error.code === 'number' ? error.code : null) : 0)
    )
  })
