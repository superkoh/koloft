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
set -f
kill -0 "$p" 2>/dev/null || exit ${NOT_THE_SHELL_OF_THAT_TASK}
line=$(ps -o pgid= -o command= -p "$p" 2>/dev/null)
[ -n "$line" ] || exit ${COULD_NOT_LOOK}
set -- $line
[ "$1" = "$p" ] || exit ${NOT_THE_SHELL_OF_THAT_TASK}
case "$*" in *shell-snapshots*|*sh" -c "*eval*) ;; *) exit ${NOT_THE_SHELL_OF_THAT_TASK} ;; esac
fds=$(if [ -d "/proc/$p/fd" ]; then ls -l "/proc/$p/fd" 2>/dev/null; else lsof -n -P -a -p "$p" -Fn 2>/dev/null; fi)
[ -n "$fds" ] || exit ${COULD_NOT_LOOK}
printf '%s\\n' "$fds" | grep -qF "$f" || exit ${NOT_THE_SHELL_OF_THAT_TASK}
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
