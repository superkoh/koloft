import { app, dialog } from 'electron'
import { execFileSync } from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import tls from 'tls'

export const NATIVE_DIGESTS_KEY = 'KoloftNativeDigests'
export const NATIVE_FILE_CHANGED_EXIT = 93
const LAUNCHCTL_ANSWERS_WITHIN_MS = 2000

// ADR-0058
export function nativeDigestsIn(infoPlist: string): Record<string, string> | undefined {
  const block = new RegExp(`<key>${NATIVE_DIGESTS_KEY}</key>\\s*<dict>([\\s\\S]*?)</dict>`).exec(
    infoPlist
  )
  if (!block) return undefined
  const digests: Record<string, string> = {}
  for (const [, file, digest] of block[1].matchAll(
    /<key>([^<]+)<\/key>\s*<string>([0-9a-f]{64})<\/string>/g
  ))
    digests[file] = digest
  return Object.keys(digests).length ? digests : undefined
}

// ADR-0058
export function changedNativeFiles(
  unpackedDir: string,
  digests: Record<string, string> | undefined
): string[] {
  if (!digests) return ['(no digests in Info.plist)']
  return Object.entries(digests)
    .filter(([file, digest]) => {
      try {
        const bytes = fs.readFileSync(path.join(unpackedDir, file))
        return crypto.createHash('sha256').update(bytes).digest('hex') !== digest
      } catch {
        return true
      }
    })
    .map(([file]) => file)
}

export function certificatesIn(pem: string): string[] {
  return pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? []
}

function launchdExtraCaCerts(): string {
  try {
    return execFileSync('/bin/launchctl', ['getenv', 'NODE_EXTRA_CA_CERTS'], {
      encoding: 'utf8',
      timeout: LAUNCHCTL_ANSWERS_WITHIN_MS
    }).trim()
  } catch {
    return ''
  }
}

// PLATFORM§83
export function restoreExtraCaCerts(fromLaunchd: () => string = launchdExtraCaCerts): void {
  if (process.env.NODE_EXTRA_CA_CERTS) return
  const file = fromLaunchd()
  if (!file) return
  process.env.NODE_EXTRA_CA_CERTS = file
  let certs: string[]
  try {
    certs = certificatesIn(fs.readFileSync(file, 'utf8'))
  } catch {
    return
  }
  if (certs.length) tls.setDefaultCACertificates([...tls.getCACertificates('default'), ...certs])
}

// PLATFORM§83
function dropDebuggingSwitches(): void {
  app.commandLine.removeSwitch('remote-debugging-port')
  app.commandLine.removeSwitch('remote-debugging-pipe')
}

export function lockThePackagedApp(): boolean {
  dropDebuggingSwitches()
  restoreExtraCaCerts()
  const infoPlist = fs.readFileSync(path.join(process.resourcesPath, '..', 'Info.plist'), 'utf8')
  const changed = changedNativeFiles(
    path.join(process.resourcesPath, 'app.asar.unpacked'),
    nativeDigestsIn(infoPlist)
  )
  if (!changed.length) return true
  const message = `These files inside Koloft.app were changed after it was built:\n\n${changed.join('\n')}\n\nKoloft will not start. Install it again from koloft.ai.`
  console.error(message)
  if (process.env.KOLOFT_TEST_BACKGROUND !== '1')
    dialog.showErrorBox('Koloft cannot start', message)
  app.exit(NATIVE_FILE_CHANGED_EXIT)
  return false
}
