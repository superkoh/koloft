const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const KEY = 'KoloftNativeDigests'
const NATIVE_FILES = [
  'node_modules/node-pty/build/Release/pty.node',
  'node_modules/node-pty/build/Release/spawn-helper'
]
const PLIST_BUDDY = '/usr/libexec/PlistBuddy'

const unpackedDir = (app) => path.join(app, 'Contents', 'Resources', 'app.asar.unpacked')

function nativeFilesIn(app) {
  return NATIVE_FILES.map((rel) => path.join(unpackedDir(app), rel))
}

// ADR-0058
function sealNativeDigests(app) {
  const plist = path.join(app, 'Contents', 'Info.plist')
  try {
    execFileSync(PLIST_BUDDY, ['-c', `Delete :${KEY}`, plist], { stdio: 'ignore' })
  } catch {}
  execFileSync(PLIST_BUDDY, ['-c', `Add :${KEY} dict`, plist])
  for (const rel of NATIVE_FILES) {
    const digest = createHash('sha256')
      .update(fs.readFileSync(path.join(unpackedDir(app), rel)))
      .digest('hex')
    execFileSync(PLIST_BUDDY, ['-c', `Add :${KEY}:${rel} string ${digest}`, plist])
  }
}

exports.nativeFilesIn = nativeFilesIn
exports.sealNativeDigests = sealNativeDigests
