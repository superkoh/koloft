import { startTerminalHost, TerminalHost } from '../../../src/main/terminals/terminalHost'
import type { Terminal } from '../../../src/main/terminals/terminalHost'

const [node, hostProgram] = process.argv.slice(2)
const host = new TerminalHost(() => startTerminalHost(node, hostProgram))

const running = (script: string): Promise<Terminal> =>
  new Promise((resolve) => {
    const terminal = host.open({
      file: '/bin/sh',
      args: ['-c', script],
      cwd: '/',
      env: { PATH: '/usr/bin:/bin' },
      cols: 80,
      rows: 24,
      namesItsProgram: false
    })
    let itSpoke = false
    terminal.onData(() => {
      if (!itSpoke) resolve(terminal)
      itSpoke = true
    })
  })

async function openTerminals(): Promise<void> {
  const [ordinary, ignoresTheHangUp, heldBackMidOutput] = await Promise.all([
    running('echo ready; exec sleep 600'),
    running("trap '' HUP; echo ready; while :; do sleep 1; done"),
    running('exec yes')
  ])
  heldBackMidOutput.pause()
  const pids = {
    host: host.pid,
    ordinary: ordinary.pid,
    ignoresTheHangUp: ignoresTheHangUp.pid,
    heldBackMidOutput: heldBackMidOutput.pid
  }
  process.stdout.write(JSON.stringify(pids) + '\n')
}

void openTerminals()
