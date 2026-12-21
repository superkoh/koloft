import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawnSync } from 'child_process'

export function perlIsOn(PATH: string): boolean {
  return spawnSync('/bin/sh', ['-c', 'command -v perl'], { env: { PATH } }).status === 0
}

export function systemToolsWithoutPerl(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-no-perl-'))
  const linked = new Set(['perl'])
  for (const folder of ['/usr/bin', '/bin']) {
    for (const name of fs.readdirSync(folder)) {
      if (linked.has(name)) continue
      linked.add(name)
      fs.symlinkSync(path.join(folder, name), path.join(dir, name))
    }
  }
  if (perlIsOn(dir)) throw new Error(`perl is still on PATH ${dir}`)
  return dir
}
