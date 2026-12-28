import { spawnSync } from 'child_process'

export function processAlive(pid: number): boolean {
  const res = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' })
  if (res.status !== 0) return false
  const stat = res.stdout.trim()
  return stat.length > 0 && !stat.startsWith('Z')
}
