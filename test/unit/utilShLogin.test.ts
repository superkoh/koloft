import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawnSync } from 'child_process'
import { UTIL_SH_LOGIN, UTIL_SH_LOGIN_FILE } from '../../src/main/remote/install'

const DASH = '/bin/dash'

let root = ''
let home = ''
let machineDir = ''

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'util-sh-login-'))
  home = path.join(root, 'home')
  machineDir = path.join(root, 'm')
  fs.mkdirSync(home)
  fs.mkdirSync(machineDir)
  fs.writeFileSync(path.join(machineDir, UTIL_SH_LOGIN_FILE), UTIL_SH_LOGIN)
  fs.writeFileSync(path.join(home, '.shrc'), 'LAB_RC=ran\n')
})

afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

function workbenchShellSays(inheritedEnv: string): { path: string; rc: string } {
  const r = spawnSync(DASH, ['-i'], {
    env: {
      HOME: home,
      PATH: '/usr/bin:/bin',
      ENV: path.join(machineDir, UTIL_SH_LOGIN_FILE),
      KOLOFT_LOGIN_ENV: inheritedEnv
    },
    input: 'echo "said:$PATH|$LAB_RC"; exit\n',
    encoding: 'utf8'
  })
  const [p, rc] = (/said:(.*)$/m.exec(r.stdout)?.[1] ?? '|').split('|')
  return { path: p, rc }
}

describe.skipIf(!fs.existsSync(DASH))(
  'the file a dash Workbench shell on a remote machine starts from',
  () => {
    it('runs the rc file named by an ENV the shell came with, when the profile names none, and puts the machine folders first', () => {
      const said = workbenchShellSays('$HOME/.shrc')
      expect(said.rc).toBe('ran')
      expect(said.path.startsWith(`${machineDir}/util-bin:${machineDir}/bin:`)).toBe(true)
    })

    it('still runs the rc file and puts the machine folders first when the profile stops on a line dash cannot read', () => {
      fs.writeFileSync(
        path.join(home, '.profile'),
        'ENV=$HOME/.shrc; export ENV\nfunction f { echo hi; }\n'
      )
      const said = workbenchShellSays('')
      expect(said.rc).toBe('ran')
      expect(said.path.startsWith(`${machineDir}/util-bin:${machineDir}/bin:`)).toBe(true)
    })
  }
)
