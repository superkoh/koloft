import { startTerminalHost, TerminalHost } from '../../../src/main/terminals/terminalHost'
import { openAndHear, type Heard } from './realTerminals'

const LONGER_THAN_ANY_TEST_MS = 60 * 60_000

const [node, hostProgram, folder, key] = process.argv.slice(2)
const host = new TerminalHost(
  () => startTerminalHost(node, hostProgram, folder, (what) => console.error(what)),
  () => {}
)
if (key) {
  host.settleIn(folder, LONGER_THAN_ANY_TEST_MS)
  host.adoptableWith(key)
}

async function openTerminals(): Promise<void> {
  const [ordinary, ignoresTheHangUp, heldBackMidOutput] = [
    'echo ready; exec sleep 600',
    "trap '' HUP; echo ready; while :; do sleep 1; done",
    'exec yes'
  ].map((script): Heard => openAndHear(host, '/bin/sh', ['-c', script]))
  const kept = openAndHear(host, '/bin/cat', [], {
    outlivesKoloft: {
      tabId: 'a-tab',
      restsWhen: 'it-runs-nothing',
      note: 'a tab of the Koloft before'
    }
  })
  kept.terminal.write('typed before\r')
  while (![ordinary, ignoresTheHangUp, heldBackMidOutput, kept].every((heard) => heard.text))
    await new Promise((resolve) => setTimeout(resolve, 10))
  heldBackMidOutput.terminal.pause()
  const pids = {
    host: host.pid,
    ordinary: ordinary.terminal.pid,
    ignoresTheHangUp: ignoresTheHangUp.terminal.pid,
    heldBackMidOutput: heldBackMidOutput.terminal.pid,
    kept: kept.terminal.pid
  }
  process.stdout.write(JSON.stringify(pids) + '\n')
}

void openTerminals()
