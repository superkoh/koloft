import { startTerminalHost, TerminalHost } from '../../../src/main/terminals/terminalHost'
import { openAndHear, type Heard } from './realTerminals'

const [node, hostProgram] = process.argv.slice(2)
const host = new TerminalHost(() =>
  startTerminalHost(node, hostProgram, (what) => console.error(what))
)

async function openTerminals(): Promise<void> {
  const [ordinary, ignoresTheHangUp, heldBackMidOutput] = [
    'echo ready; exec sleep 600',
    "trap '' HUP; echo ready; while :; do sleep 1; done",
    'exec yes'
  ].map((script): Heard => openAndHear(host, '/bin/sh', ['-c', script]))
  while (![ordinary, ignoresTheHangUp, heldBackMidOutput].every((heard) => heard.text))
    await new Promise((resolve) => setTimeout(resolve, 10))
  heldBackMidOutput.terminal.pause()
  const pids = {
    host: host.pid,
    ordinary: ordinary.terminal.pid,
    ignoresTheHangUp: ignoresTheHangUp.terminal.pid,
    heldBackMidOutput: heldBackMidOutput.terminal.pid
  }
  process.stdout.write(JSON.stringify(pids) + '\n')
}

void openTerminals()
