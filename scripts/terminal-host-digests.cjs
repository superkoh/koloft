const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const KEY = 'KoloftTerminalHostDigests'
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
    .filter((entry) => !entry.isDirectory())
    .map((entry) => path.join(entry.parentPath, entry.name))
}

const nativeFilesIn = (app) =>
  terminalHostFilesIn(app).filter(
    (file) => file.endsWith('.node') || path.basename(file) === 'spawn-helper'
  )

const digestsOfFilesIn = (app) =>
  Object.fromEntries(
    terminalHostFilesIn(app).map((file) => [path.relative(resourcesDir(app), file), sha256Of(file)])
  )

// ADR-0060
function sealTerminalHostDigests(app) {
  const plist = infoPlist(app)
  try {
    execFileSync(PLIST_BUDDY, ['-c', `Delete :${KEY}`, plist], { stdio: 'ignore' })
  } catch {}
  execFileSync(PLIST_BUDDY, ['-c', `Add :${KEY} dict`, plist])
  for (const [rel, digest] of Object.entries(digestsOfFilesIn(app)))
    execFileSync(PLIST_BUDDY, ['-c', `Add :${KEY}:${rel} string ${digest}`, plist])
}

// ADR-0060
function assertTerminalHostDigestsSealed(app) {
  const sealed = JSON.parse(
    execFileSync('plutil', ['-extract', KEY, 'json', '-o', '-', infoPlist(app)], {
      encoding: 'utf8'
    })
  )
  const now = digestsOfFilesIn(app)
  const unsealed = Object.keys({ ...sealed, ...now }).filter((rel) => sealed[rel] !== now[rel])
  if (unsealed.length) {
    throw new Error(
      `these files do not match their digest in ${KEY} (Info.plist), so the app would refuse to start:\n${unsealed.join('\n')}`
    )
  }
}

exports.nativeFilesIn = nativeFilesIn
exports.sealTerminalHostDigests = sealTerminalHostDigests
exports.assertTerminalHostDigestsSealed = assertTerminalHostDigestsSealed

if (require.main === module) {
  if (!process.argv[2]) {
    console.error('usage: node scripts/terminal-host-digests.cjs <path to .app>')
    process.exit(2)
  }
  assertTerminalHostDigestsSealed(process.argv[2])
  console.log(`terminal-host-digests: OK (${process.argv[2]})`)
}
