const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const KEY = 'KoloftNativeDigests'
const CHECKED_FOLDER = 'terminal-host'
const PLIST_BUDDY = '/usr/libexec/PlistBuddy'

const resourcesDir = (app) => path.join(app, 'Contents', 'Resources')
const infoPlist = (app) => path.join(app, 'Contents', 'Info.plist')
const sha256Of = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex')

function terminalHostFilesIn(app) {
  return fs
    .readdirSync(path.join(resourcesDir(app), CHECKED_FOLDER), {
      recursive: true,
      withFileTypes: true
    })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
}

const nativeFilesIn = (app) =>
  terminalHostFilesIn(app).filter(
    (file) => file.endsWith('.node') || path.basename(file) === 'spawn-helper'
  )

// ADR-0060
function sealNativeDigests(app) {
  const plist = infoPlist(app)
  try {
    execFileSync(PLIST_BUDDY, ['-c', `Delete :${KEY}`, plist], { stdio: 'ignore' })
  } catch {}
  execFileSync(PLIST_BUDDY, ['-c', `Add :${KEY} dict`, plist])
  for (const file of terminalHostFilesIn(app)) {
    const rel = path.relative(resourcesDir(app), file)
    execFileSync(PLIST_BUDDY, ['-c', `Add :${KEY}:${rel} string ${sha256Of(file)}`, plist])
  }
}

// ADR-0060
function assertNativeDigestsSealed(app) {
  const sealed = JSON.parse(
    execFileSync('plutil', ['-extract', KEY, 'json', '-o', '-', infoPlist(app)], {
      encoding: 'utf8'
    })
  )
  const unsealed = Object.keys(sealed).length
    ? Object.entries(sealed)
        .filter(([rel, digest]) => {
          try {
            return sha256Of(path.join(resourcesDir(app), rel)) !== digest
          } catch {
            return true
          }
        })
        .map(([rel]) => rel)
    : [`(no digests in ${KEY})`]
  if (unsealed.length) {
    throw new Error(
      `these files no longer match their digest in ${KEY} (Info.plist), so the app would refuse to start:\n${unsealed.join('\n')}`
    )
  }
}

exports.nativeFilesIn = nativeFilesIn
exports.sealNativeDigests = sealNativeDigests
exports.assertNativeDigestsSealed = assertNativeDigestsSealed

if (require.main === module) {
  if (!process.argv[2]) {
    console.error('usage: node scripts/native-digests.cjs <path to .app>')
    process.exit(2)
  }
  assertNativeDigestsSealed(process.argv[2])
  console.log(`native-digests: OK (${process.argv[2]})`)
}
