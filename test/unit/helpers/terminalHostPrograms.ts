import fs from 'fs'
import os from 'os'
import path from 'path'
import { oneNodeFile } from '../../../scripts/oneNodeFile'
import { startTerminalHost, TerminalHost } from '../../../src/main/terminals/terminalHost'
import { processAlive } from '../../e2e/helpers/processAlive'

const REPO = path.resolve(__dirname, '..', '..', '..')

export interface TerminalHostPrograms {
  dir: string
  hostProgram: string
  koloftStandIn: string
}

async function asOnePlainNodeProgram(dir: string, entry: string, name: string): Promise<string> {
  const file = path.join(dir, name)
  const code = await oneNodeFile(path.join(REPO, entry), {
    '@shared': path.join(REPO, 'src', 'shared'),
    '@core': path.join(REPO, 'src', 'core')
  })
  fs.writeFileSync(file, code)
  return file
}

export async function buildTerminalHostPrograms(): Promise<TerminalHostPrograms> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-terminal-host-'))
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'))
  return {
    dir,
    hostProgram: await asOnePlainNodeProgram(
      dir,
      'src/main/terminals/hostProgram.ts',
      'terminalHost.cjs'
    ),
    koloftStandIn: await asOnePlainNodeProgram(
      dir,
      'test/unit/helpers/koloftStandIn.ts',
      'koloft.cjs'
    )
  }
}

export const aHostOf = (
  { hostProgram }: Pick<TerminalHostPrograms, 'hostProgram'>,
  folder: string,
  wentWrong: string[] = [],
  node = process.execPath
): TerminalHost =>
  new TerminalHost(
    () => startTerminalHost(node, hostProgram, folder, (what) => wentWrong.push(what)),
    () => {}
  )

export function killWhatIsLeftOf(pids: number[]): void {
  for (const pid of pids) if (processAlive(pid)) process.kill(pid, 'SIGKILL')
}
