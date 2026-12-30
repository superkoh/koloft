import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

// PLATFORM§52
export const BASE_IMAGE = 'ghcr.io/cirruslabs/macos-golden-gate-vanilla:latest'
export const GUEST_LOGIN = 'admin'
export const GUEST_UID = 501
export const GUEST_HOME = '/Users/admin'
export const GUEST_SHARES = '/Volumes/My Shared Files'
export const IP_WAIT_SECONDS = 300
const SSH_READY_TRIES = 60
const SECONDS_BETWEEN_SIGNS_OF_LIFE = 15
const SIGNS_OF_LIFE_MISSED_BEFORE_SSH_GIVES_UP = 3
export const SSH_LINK_BROKE_EXIT = 255

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export function quote(text) {
  return `'${String(text).replaceAll("'", "'\\''")}'`
}

export function asGuestUser(command) {
  return `sudo launchctl asuser ${GUEST_UID} sudo -u ${GUEST_LOGIN} HOME=${GUEST_HOME} USER=${GUEST_LOGIN} ${command}`
}

export function run(command, args, opts = {}) {
  const r = spawnSync(command, args, { encoding: 'utf8', ...opts })
  if (r.error) throw new Error(`${command} could not run: ${r.error.message}`)
  if (r.status !== 0)
    throw new Error(`${command} ${args.join(' ')} failed: ${r.stderr || `exit ${r.status}`}`)
  return (r.stdout ?? '').trim()
}

export const tart = (args, opts) => run('tart', args, opts)

export function writeAskpass(kit) {
  fs.writeFileSync(path.join(kit, 'askpass'), `#!/bin/sh\necho ${GUEST_LOGIN}\n`, { mode: 0o700 })
}

export function sshArgs(ip, remote) {
  return [...SSH_OPTIONS, `${GUEST_LOGIN}@${ip}`, remote]
}

export const SSH_OPTIONS = [
  '-F',
  '/dev/null',
  '-o',
  'UserKnownHostsFile=/dev/null',
  '-o',
  'StrictHostKeyChecking=no',
  '-o',
  'LogLevel=ERROR',
  '-o',
  'PubkeyAuthentication=no',
  '-o',
  'IdentityAgent=none',
  '-o',
  'PreferredAuthentications=password,keyboard-interactive',
  '-o',
  'NumberOfPasswordPrompts=1',
  '-o',
  'ConnectTimeout=5',
  '-o',
  `ServerAliveInterval=${SECONDS_BETWEEN_SIGNS_OF_LIFE}`,
  '-o',
  `ServerAliveCountMax=${SIGNS_OF_LIFE_MISSED_BEFORE_SSH_GIVES_UP}`
]

export function sshEnv(kit) {
  return {
    ...process.env,
    SSH_ASKPASS: path.join(kit, 'askpass'),
    SSH_ASKPASS_REQUIRE: 'force'
  }
}

export function ssh(ip, kit, remote, opts = {}) {
  return spawnSync('ssh', sshArgs(ip, remote), { encoding: 'utf8', ...opts, env: sshEnv(kit) })
}

export async function waitForSsh(ip, kit) {
  for (let i = 0; i < SSH_READY_TRIES; i++) {
    if (ssh(ip, kit, 'true').status === 0) return
    await sleep(1000)
  }
  throw new Error(`no ssh login on ${ip}`)
}
