import { app, dialog } from 'electron'
import { execFileSync } from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import tls from 'tls'

const DIGESTS_KEY = 'KoloftTerminalHostDigests'
export const TERMINAL_HOST_FOLDER = 'terminal-host'
const LEFT_BY_FINDER_IN_A_FOLDER_IT_SHOWED = '.DS_Store'
const LAUNCHCTL_ANSWERS_WITHIN_MS = 2000
// PLATFORM§92
const SWITCHES_THAT_HAND_THE_APP_TO_ANOTHER_PROGRAM = [
  'remote-debugging-port',
  'remote-debugging-pipe',
  'gpu-launcher',
  'browser-subprocess-path',
  'renderer-cmd-prefix',
  'utility-cmd-prefix'
]
// PLATFORM§92
const NODE_VARIABLES_THE_FUSE_CLEARS = ['NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS']

// ADR-0060
export function terminalHostDigestsIn(infoPlist: string): Record<string, string> | undefined {
  const block = new RegExp(`<key>${DIGESTS_KEY}</key>\\s*<dict>([\\s\\S]*?)</dict>`).exec(infoPlist)
  if (!block) return undefined
  const digests: Record<string, string> = {}
  for (const [, file, digest] of block[1].matchAll(
    /<key>([^<]+)<\/key>\s*<string>([0-9a-f]{64})<\/string>/g
  ))
    digests[file] = digest
  return Object.keys(digests).length ? digests : undefined
}

function digestOf(file: string): string | undefined {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  } catch {
    return undefined
  }
}

// ADR-0060
export function terminalHostFilesNotAsBuilt(
  resourcesDir: string,
  digests: Record<string, string> | undefined
): string[] {
  if (!digests) return ['(no digests in Info.plist)']
  let there: string[]
  try {
    there = fs
      .readdirSync(path.join(resourcesDir, TERMINAL_HOST_FOLDER), {
        recursive: true,
        withFileTypes: true
      })
      .filter(
        (entry) => !entry.isDirectory() && entry.name !== LEFT_BY_FINDER_IN_A_FOLDER_IT_SHOWED
      )
      .map((entry) => path.relative(resourcesDir, path.join(entry.parentPath, entry.name)))
  } catch {
    return [`${TERMINAL_HOST_FOLDER} (a folder in it cannot be read)`]
  }
  return [...new Set([...Object.keys(digests), ...there])].filter(
    (file) => !digests[file] || digestOf(path.join(resourcesDir, file)) !== digests[file]
  )
}

function fromLaunchd(name: string): string {
  try {
    return execFileSync('/bin/launchctl', ['getenv', name], {
      encoding: 'utf8',
      timeout: LAUNCHCTL_ANSWERS_WITHIN_MS
    }).trim()
  } catch {
    return ''
  }
}

function addCaCertificates(file: string): void {
  try {
    const certs =
      fs
        .readFileSync(file, 'utf8')
        .match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? []
    if (certs.length) tls.setDefaultCACertificates([...tls.getCACertificates('default'), ...certs])
  } catch (err) {
    console.error(`NODE_EXTRA_CA_CERTS ${file} was not added:`, err)
  }
}

// PLATFORM§92
export function restoreNodeVariables(launchd: (name: string) => string = fromLaunchd): void {
  for (const name of NODE_VARIABLES_THE_FUSE_CLEARS) {
    if (process.env[name]) continue
    const value = launchd(name)
    if (value) process.env[name] = value
  }
  if (process.env.NODE_EXTRA_CA_CERTS) addCaCertificates(process.env.NODE_EXTRA_CA_CERTS)
}

export function lockThePackagedApp(): boolean {
  // PLATFORM§92
  if (process.env.ELECTRON_RUN_AS_NODE) {
    console.error(
      'Koloft does not run as Node, and ELECTRON_RUN_AS_NODE is set: if Koloft was just updated, restart it.'
    )
    app.exit(1)
    return false
  }
  for (const name of SWITCHES_THAT_HAND_THE_APP_TO_ANOTHER_PROGRAM)
    app.commandLine.removeSwitch(name)
  restoreNodeVariables()
  const changed = terminalHostFilesNotAsBuilt(
    process.resourcesPath,
    terminalHostDigestsIn(
      fs.readFileSync(path.join(process.resourcesPath, '..', 'Info.plist'), 'utf8')
    )
  )
  if (!changed.length) return true
  const message = `These files inside Koloft.app were changed or added after it was built:\n\n${changed.join('\n')}\n\nKoloft will not start. Install it again from koloft.ai.`
  console.error(message)
  if (process.env.KOLOFT_TEST_BACKGROUND !== '1')
    dialog.showErrorBox('Koloft cannot start', message)
  app.exit(1)
  return false
}
