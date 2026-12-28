import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawnSync } from 'child_process'

export const PERL5OPT_THAT_KILLS_PERL = '-Mno::such::module'

export function perlIsOn(PATH: string): boolean {
  return spawnSync('/bin/sh', ['-c', 'command -v perl'], { env: { PATH } }).status === 0
}

export function perlRunsOn(PATH: string, env: Record<string, string> = {}): boolean {
  return spawnSync('/bin/sh', ['-c', 'perl -e 1'], { env: { PATH, ...env } }).status === 0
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

export function aPerlThatCannotRun(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-broken-perl-'))
  fs.writeFileSync(
    path.join(dir, 'perl'),
    '#!/bin/sh\necho "perl: no version picked" >&2\nexit 2\n',
    { mode: 0o755 }
  )
  return dir
}
