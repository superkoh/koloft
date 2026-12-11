import { execFileSync } from 'child_process'

// PLATFORM§3
export const WINDOWSERVER_PORT_LIMIT = 305_834
export const REFUSE_RUN_ABOVE_PORTS = 200_000

const READ_TIMEOUT_MS = 10_000

export function portGateRefusal(ports: number | null): string | null {
  if (ports === null || ports <= REFUSE_RUN_ABOVE_PORTS) return null
  return [
    `WindowServer holds ${ports.toLocaleString('en-US')} Mach ports; this run is refused above ${REFUSE_RUN_ABOVE_PORTS.toLocaleString('en-US')}.`,
    `At ${WINDOWSERVER_PORT_LIMIT.toLocaleString('en-US')} macOS kills WindowServer and ends the whole login session.`,
    'Restart the Mac when convenient, then run again (logging out usually keeps the same WindowServer).'
  ].join('\n')
}

function run(command: string, args: string[]): string {
  return execFileSync(command, args, { encoding: 'utf8', timeout: READ_TIMEOUT_MS })
}

export function readWindowServerPorts(): number | null {
  if (process.platform !== 'darwin') return null
  try {
    const pid = run('pgrep', ['-x', 'WindowServer']).trim().split('\n')[0]
    const out = run('top', ['-l', '1', '-pid', pid, '-stats', 'ports'])
    const count = /^#PORTS\s*\n\s*(\d+)/m.exec(out)
    return count ? Number(count[1]) : null
  } catch {
    return null
  }
}

function logPorts(when: string, ports: number | null): void {
  const reading = ports === null ? 'unreadable' : ports.toLocaleString('en-US')
  console.log(`[port gate] WindowServer Mach ports ${when}: ${reading}`)
}

export default function windowServerPortGate(): () => void {
  const atStart = readWindowServerPorts()
  logPorts('at start', atStart)
  const refusal = portGateRefusal(atStart)
  if (refusal) throw new Error(refusal)
  return () => logPorts('at end', readWindowServerPorts())
}
