import { execFileSync } from 'child_process'

// PLATFORM§3
const WINDOWSERVER_PORT_LIMIT = 305_834
const ROOM_FOR_ABOUT_FIVE_DAYS_OF_GROWTH = 105_834
const REFUSE_RUN_ABOVE_PORTS = WINDOWSERVER_PORT_LIMIT - ROOM_FOR_ABOUT_FIVE_DAYS_OF_GROWTH

const READ_TIMEOUT_MS = 10_000

const count = (n: number): string => n.toLocaleString('en-US')

export function portGateRefusal(ports: number | null): string | null {
  if (ports === null || ports <= REFUSE_RUN_ABOVE_PORTS) return null
  return [
    `WindowServer holds ${count(ports)} Mach ports; this run is refused above ${count(REFUSE_RUN_ABOVE_PORTS)}.`,
    `At ${count(WINDOWSERVER_PORT_LIMIT)} macOS kills WindowServer and ends the whole login session.`,
    'Restart the Mac when convenient, then run again (logging out usually keeps the same WindowServer).'
  ].join('\n')
}

// PLATFORM§3
export function portsFromTop(out: string): number | null {
  const found = /^#PORTS\s*\n\s*(\d+)\s*$/m.exec(out)
  return found ? Number(found[1]) : null
}

function run(command: string, args: string[]): string {
  return execFileSync(command, args, { encoding: 'utf8', timeout: READ_TIMEOUT_MS })
}

function readWindowServerPorts(): number | null {
  if (process.platform !== 'darwin') return null
  try {
    const pid = run('pgrep', ['-n', '-x', 'WindowServer']).trim()
    return portsFromTop(run('top', ['-l', '1', '-pid', pid, '-stats', 'ports']))
  } catch {
    return null
  }
}

function logPorts(when: string, ports: number | null): void {
  console.log(
    `[port gate] WindowServer Mach ports ${when}: ${ports === null ? 'unreadable' : count(ports)}`
  )
}

export default function windowServerPortGate(): () => void {
  const atStart = readWindowServerPorts()
  logPorts('at start', atStart)
  const refusal = portGateRefusal(atStart)
  if (refusal) throw new Error(refusal)
  return () => logPorts('at end', readWindowServerPorts())
}
