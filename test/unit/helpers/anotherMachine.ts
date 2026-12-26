import fs from 'fs'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { barePath, formatRemoteKey, isRemoteKey } from '@shared/remoteKey'
import type { GitOut } from '@core/worktree'
import type { TreeIo } from '../../../src/main/sessionWorktrees'
import type { BytesResult } from '../../../src/main/remote/ssh'
import { localGitOut, localGitRun } from '../../../src/main/host/localHost'

export const MACHINE = 'lab'
export const WANTS_A_SIGN_IN = {
  code: 255,
  stderr: 'dev@lab: Permission denied (publickey,password).'
}
// PLATFORM§33
export const SHARED_CONNECTION_IS_FULL = {
  code: 255,
  stderr:
    'mux_client_request_session: session request failed: Session open refused by peer\nPermission denied (password).\n'
}

type AsksAMachine = NonNullable<TreeIo['machine']>

function shOnMachine(script: string, args: string[]): Promise<BytesResult> {
  return new Promise((resolve) => {
    const child = execFile(
      'sh',
      ['-c', script, 'sh', ...args],
      { encoding: 'buffer' },
      (_error, stdout, stderr) =>
        resolve({ code: child.exitCode, stdout, stderr: stderr.toString() })
    )
  })
}

const asking = (sh: typeof shOnMachine): AsksAMachine => ({
  sh,
  runScript: async (script, args) => {
    const r = await sh(script, args)
    return r.code === 0 ? r.stdout.toString() : null
  }
})

export const machineThatAnswers = asking(shOnMachine)

export const machineIo: TreeIo = {
  git: async (dir, args) =>
    (await promisify(execFile)('git', ['-C', barePath(dir), ...args])).stdout.trimEnd(),
  exists: async (p) => fs.existsSync(barePath(p)),
  real: (p) => p,
  keyed: (listed) => formatRemoteKey(MACHINE, listed),
  machine: machineThatAnswers
}

export const machineHost = {
  keyed: (p: string) => (isRemoteKey(p) ? p : formatRemoteKey(MACHINE, p)),
  dirExists: async (p: string) => fs.existsSync(barePath(p)),
  dirExistsOrThrow: async (p: string) => fs.existsSync(barePath(p)),
  gitOut: ((dir, args, timeoutMs, onFailure) =>
    localGitOut(barePath(dir), args, timeoutMs, (stderr) => onFailure?.(stderr, false))) as GitOut,
  gitRun: (dir: string, args: string[]) => localGitRun(barePath(dir), args)
}

const failedCall = (r: { code: number; stderr: string }): never => {
  throw Object.assign(new Error(r.stderr), { code: r.code })
}

export const machineIoThatWantsASignIn: TreeIo = {
  ...machineIo,
  git: async () => failedCall(WANTS_A_SIGN_IN),
  exists: async () => false,
  machine: asking(async () => ({ ...WANTS_A_SIGN_IN, stdout: Buffer.from('') }))
}

const LINK_IS_UP = { from: Infinity, long: 0 }
const STRETCHES_OF_FAILED_CALLS = [1, 2]
export const EVERY_STRETCH_TAKES_UP_TO_MS = 120_000

export function anotherMachineWhoseLinkBreaks() {
  let broken = LINK_IS_UP
  let calls = 0
  let foldersLookGone = false
  const connects = (): boolean => {
    calls++
    return calls < broken.from || calls >= broken.from + broken.long
  }
  const DID_NOT_CONNECT = { code: 255, stdout: '', stderr: 'ssh: connect refused' }
  const linkBroke = (): never => failedCall(DID_NOT_CONNECT)
  const machine = asking(async (script, args) =>
    connects() ? shOnMachine(script, args) : { ...DID_NOT_CONNECT, stdout: Buffer.from('') }
  )
  const io: TreeIo = {
    ...machineIo,
    git: async (dir, args) => (connects() ? machineIo.git(dir, args) : linkBroke()),
    exists: async (p) => connects() && !foldersLookGone && machineIo.exists(p),
    machine
  }
  const host: typeof machineHost = {
    ...machineHost,
    dirExists: async (p) => connects() && !foldersLookGone && machineHost.dirExists(p),
    dirExistsOrThrow: async (p) => (connects() ? machineHost.dirExistsOrThrow(p) : linkBroke()),
    gitOut: async (dir, args, timeoutMs, onFailure) => {
      if (connects()) return machineHost.gitOut(dir, args, timeoutMs, onFailure)
      onFailure?.(DID_NOT_CONNECT.stderr, true)
      return null
    },
    gitRun: async (dir, args) => (connects() ? machineHost.gitRun(dir, args) : DID_NOT_CONNECT)
  }
  return {
    io,
    host,
    machine,
    lookAsIfFoldersWereGone: () => void (foldersLookGone = true),
    callsMadeSoFar: () => calls,
    async inEveryStretchOfCallsThatFails(
      whileItIsBroken: () => Promise<unknown>,
      onceItIsBack: () => Promise<void>
    ): Promise<unknown[]> {
      const answers: unknown[] = []
      for (const long of STRETCHES_OF_FAILED_CALLS)
        for (let from = 1, reached = true; reached; from++) {
          calls = 0
          broken = { from, long }
          answers.push(await whileItIsBroken().catch(() => undefined))
          reached = calls >= from
          broken = LINK_IS_UP
          await onceItIsBack().catch((error: Error) => {
            error.message = `${long} failed from call ${from} on: ${error.message}`
            throw error
          })
        }
      return answers
    }
  }
}
