import fs from 'fs'
import path from 'path'
import { TAB_ID_ENV, TAB_PASS_ENV } from '../../../src/main/tabPass'

export interface TmuxRunningOneSession {
  holds(tabId: string, pass: string): void
  holdsNothing(): void
  aClientIsAttached(attached: boolean): void
  startedBy(tabId: string): void
  environment(): string
  everyCommandLine(): string
}

export function tmuxRunningOneSession(machineHome: string, name: string): TmuxRunningOneSession {
  const [environment, clients, startCommand, commandLines] = [
    'environment',
    'clients',
    'start-command',
    'command-lines'
  ].map((file) => path.join(machineHome, `tmux-${file}`))
  const tmux = path.join(machineHome, '.local', 'bin', 'tmux')
  fs.mkdirSync(path.dirname(tmux), { recursive: true })
  fs.writeFileSync(
    tmux,
    `#!/bin/sh
printf '%s\\n' "$*" >> "$HOME/tmux-command-lines"
held="$HOME/tmux-environment"
case "$1 $2 $3 $4 $5" in
  "-L koloft list-clients -t ${name}") exec cat "$HOME/tmux-clients" ;;
  "-L koloft show-environment -t ${name}") exec grep "^$6=" "$held" ;;
  "-L koloft source-file "*)
    while read -r set t session key value; do
      [ "$set $t $session" = "set-environment -t ${name}" ] || exit 1
      value=\${value#\\"}; value=\${value%\\"}
      { grep -v "^$key=" "$held"; printf '%s=%s\\n' "$key" "$value"; } > "$held.new"
      mv "$held.new" "$held"
    done < "$4"
    exit 0 ;;
esac
case "$*" in
  "-L koloft list-panes -a -F #{session_name} #{pane_start_command}") exec sed 's/^/${name} /' "$HOME/tmux-start-command" ;;
  "-L koloft list-panes -s -t =${name}: -F #{pane_start_command}") exec cat "$HOME/tmux-start-command" ;;
esac
case " $* " in *" has-session -t =${name} "*|*" attach "*) exit 0 ;; esac
exit 1
`,
    { mode: 0o755 }
  )
  for (const file of [environment, clients, startCommand, commandLines]) fs.writeFileSync(file, '')
  return {
    holds: (tabId, pass) =>
      fs.writeFileSync(environment, `${TAB_ID_ENV}=${tabId}\n${TAB_PASS_ENV}=${pass}\n`),
    holdsNothing: () => fs.writeFileSync(environment, ''),
    aClientIsAttached: (attached) =>
      fs.writeFileSync(clients, attached ? `/dev/pts/1: ${name} [80x24 xterm]\n` : ''),
    startedBy: (tabId) =>
      fs.writeFileSync(startCommand, `"sh \\"\\$HOME/.koloft/tabs/${tabId}.sh\\" run"\n`),
    environment: () => fs.readFileSync(environment, 'utf8'),
    everyCommandLine: () => fs.readFileSync(commandLines, 'utf8')
  }
}
