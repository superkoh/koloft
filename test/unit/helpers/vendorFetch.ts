import { spawn, spawnSync, type ChildProcess, type SpawnSyncReturns } from 'child_process'
import { once } from 'events'
import fs from 'fs'
import path from 'path'

export const FETCH_VENDOR_CALL = 'node scripts/fetch-vendor.cjs'
export const WORKTREE_DEPS_SCRIPTS = [
  'worktree-deps.mjs',
  'worktree-deps-state.mjs',
  'fetch-vendor.cjs',
  'vendor-release.json'
]

export function copyWorktreeDepsScripts(checkout: string): void {
  fs.mkdirSync(path.join(checkout, 'scripts'), { recursive: true })
  for (const name of WORKTREE_DEPS_SCRIPTS)
    fs.copyFileSync(
      path.resolve(__dirname, '../../../scripts', name),
      path.join(checkout, 'scripts', name)
    )
}

export function vendorUpToDate(checkout: string): void {
  const release = JSON.parse(
    fs.readFileSync(path.join(checkout, 'scripts', 'vendor-release.json'), 'utf8')
  )
  const stamps: Record<string, string> = {
    gh: release.gh.version,
    git: release.git.dugiteTag,
    gcm: release.gcm.version,
    node: release.node.version
  }
  for (const [name, version] of Object.entries(stamps)) {
    fs.mkdirSync(path.join(checkout, 'vendor', name), { recursive: true })
    fs.writeFileSync(path.join(checkout, 'vendor', name, 'VERSION'), `${version}\n`)
  }
}

export function vendorBehind(checkout: string): void {
  vendorUpToDate(checkout)
  fs.rmSync(path.join(checkout, 'vendor', 'gcm'), { recursive: true, force: true })
  fs.writeFileSync(path.join(checkout, 'vendor', 'node', 'VERSION'), '0.0.0\n')
}

export type FetchMode = 'works' | 'fails' | 'hangs'

export function fakeNode(bin: string, calls: string): void {
  fs.writeFileSync(
    path.join(bin, 'node'),
    [
      '#!/bin/sh',
      `echo "node $*" >> "${calls}"`,
      'if [ "$1" = scripts/fetch-vendor.cjs ]; then',
      `  [ -f "${path.join(bin, 'fetch-fails')}" ] && exit 1`,
      `  if [ -f "${path.join(bin, 'fetch-hangs')}" ]; then echo $$ > "${path.join(bin, 'fetch.pid')}"; exec sleep 600; fi`,
      'fi',
      'exit 0',
      ''
    ].join('\n'),
    { mode: 0o755 }
  )
}

export function fetchFromNowOn(bin: string, mode: FetchMode): void {
  for (const m of ['fails', 'hangs']) fs.rmSync(path.join(bin, `fetch-${m}`), { force: true })
  fs.rmSync(path.join(bin, 'fetch.pid'), { force: true })
  if (mode !== 'works') fs.writeFileSync(path.join(bin, `fetch-${mode}`), '')
}

const leftovers: number[] = []

export function killLeftovers(): void {
  for (const pid of leftovers.splice(0))
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      continue
    }
}

export type RunningFetch = { hook: ChildProcess; fetchPid: number }

export async function sessionStartWhoseFetchHangs(
  checkout: string,
  bin: string
): Promise<RunningFetch> {
  fetchFromNowOn(bin, 'hangs')
  const hook = spawn(process.execPath, [path.join(checkout, 'scripts', 'worktree-deps.mjs')], {
    cwd: checkout,
    stdio: ['pipe', 'ignore', 'ignore'],
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }
  })
  leftovers.push(hook.pid!)
  hook.stdin!.end(JSON.stringify({ cwd: checkout }))
  const pidFile = path.join(bin, 'fetch.pid')
  const deadline = Date.now() + 10_000
  let fetchPid = 0
  while (!(fetchPid > 0)) {
    if (Date.now() > deadline) throw new Error('the vendor fetch never started')
    await new Promise((r) => setTimeout(r, 25))
    fetchPid = fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8').trim()) : 0
  }
  leftovers.push(fetchPid)
  return { hook, fetchPid }
}

export function sessionStart(checkout: string, bin: string): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, [path.join(checkout, 'scripts', 'worktree-deps.mjs')], {
    cwd: checkout,
    input: JSON.stringify({ cwd: checkout }),
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }
  })
}

export async function killMidway({ hook, fetchPid }: RunningFetch): Promise<void> {
  const exited = once(hook, 'exit')
  hook.kill('SIGKILL')
  await exited
  process.kill(fetchPid, 'SIGKILL')
}

export const locksIn = (gitDir: string): string[] =>
  fs.readdirSync(gitDir).filter((name) => name.endsWith('.lock'))
