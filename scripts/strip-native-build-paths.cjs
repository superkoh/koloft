const { execFileSync, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { giveAppItsOwnUuid, assertAppIdentity } = require('./app-identity.cjs')
const { nativeFilesIn } = require('./terminal-host-digests.cjs')

const DOWNLOADED_PROGRAMS = new Set(Object.keys(require('./vendor-release.json')))

exports.default = function stripNativeBuildPaths(context) {
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  const resources = path.join(app, 'Contents', 'Resources')
  for (const file of nativeFilesIn(app)) {
    execFileSync('strip', ['-S', file])
    execFileSync('codesign', ['-s', '-', '-f', file], { stdio: 'ignore' })
  }
  const builtHere = fs
    .readdirSync(resources)
    .filter((name) => !DOWNLOADED_PROGRAMS.has(name))
    .map((name) => path.join(resources, name))
  const leaks = spawnSync('grep', ['-rlaF', os.homedir(), ...builtHere], { encoding: 'utf8' })
  if (leaks.stdout.trim()) {
    throw new Error(`the app still contains ${os.homedir()}:\n${leaks.stdout}`)
  }
  giveAppItsOwnUuid(app)
  assertAppIdentity(app)
}
