import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'

// PLATFORM§96
const SWITCHES_FOLDER = '/var/db/com.apple.backgroundtaskmanagement'
const ALLOWED = 2
export const SWITCHES_PAGE = 'x-apple.systempreferences:com.apple.LoginItems-Settings.extension'

function printed(command: string, ...args: string[]): string {
  return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
}

export function dispositionIn(plist: string, bundleId: string): number | undefined {
  const objects = plist
    .slice(plist.indexOf('<key>$objects</key>'))
    .split(/^\t\t(?=<[^/])/m)
    .slice(1)
  const name = objects.findIndex((o) => o.startsWith(`<string>8192.${bundleId}</string>`))
  const namedSo = new RegExp(
    `<key>identifier</key>\\s*<dict>\\s*<key>CF\\$UID</key>\\s*<integer>${name}</integer>`
  )
  const item = objects.find((o) => namedSo.test(o))
  const found = item && /<key>disposition<\/key>\s*<integer>(\d+)</.exec(item)
  return found ? Number(found[1]) : undefined
}

function versionOf(file: string): number {
  return Number(/-v(\d+)-/.exec(file)?.[1])
}

export function macosLetsItRunInTheBackground(appBundle: string): boolean {
  try {
    const user = printed('dsmemberutil', 'getuuid', '-u', String(process.getuid!())).trim()
    const newest = fs
      .readdirSync(SWITCHES_FOLDER)
      .filter((name) => name.endsWith(`-${user}.btm`))
      .sort((a, b) => versionOf(b) - versionOf(a))[0]
    if (!newest) return true
    const info = path.join(appBundle, 'Contents', 'Info.plist')
    const bundleId = printed('plutil', '-extract', 'CFBundleIdentifier', 'raw', info).trim()
    const switches = path.join(SWITCHES_FOLDER, newest)
    const disposition = dispositionIn(
      printed('plutil', '-convert', 'xml1', '-o', '-', switches),
      bundleId
    )
    return disposition === undefined || !!(disposition & ALLOWED)
  } catch {
    return true
  }
}
