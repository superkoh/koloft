import fs from 'fs'
import path from 'path'

export function fileNamingTheRunningKoloft(dir: string, pid: number | string): string {
  const file = path.join(dir, `koloft-is-${pid}`)
  fs.writeFileSync(file, String(pid))
  return file
}
