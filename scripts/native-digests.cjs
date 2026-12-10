const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const KEY = 'KoloftNativeDigests'
const CHECKED_FOLDER = path.join('node_modules', 'node-pty')
const PLIST_BUDDY = '/usr/libexec/PlistBuddy'

const unpackedDir = (app) => path.join(app, 'Contents', 'Resources', 'app.asar.unpacked')

function nativeFilesIn(app) {
  return fs
    .readdirSync(path.join(unpackedDir(app), CHECKED_FOLDER), {
      recursive: true,
      withFileTypes: true
    })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
}

// ADR-0058
function sealNativeDigests(app) {
  const plist = path.join(app, 'Contents', 'Info.plist')
  try {
    execFileSync(PLIST_BUDDY, ['-c', `Delete :${KEY}`, plist], { stdio: 'ignore' })
  } catch {}
  execFileSync(PLIST_BUDDY, ['-c', `Add :${KEY} dict`, plist])
  for (const file of nativeFilesIn(app)) {
    const digest = createHash('sha256').update(fs.readFileSync(file)).digest('hex')
    const rel = path.relative(unpackedDir(app), file)
    execFileSync(PLIST_BUDDY, ['-c', `Add :${KEY}:${rel} string ${digest}`, plist])
  }
}

exports.nativeFilesIn = nativeFilesIn
exports.sealNativeDigests = sealNativeDigests
