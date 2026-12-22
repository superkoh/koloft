const { execFileSync, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { giveAppItsOwnUuid, assertAppIdentity } = require('./app-identity.cjs')

const MACH_O_64_LITTLE_ENDIAN_MAGIC = 0xfeedfacf
const DOWNLOADED_PROGRAMS = new Set(Object.keys(require('./vendor-release.json')))

function isMachO(file) {
  const fd = fs.openSync(file, 'r')
  const head = Buffer.alloc(4)
  const read = fs.readSync(fd, head, 0, 4, 0)
  fs.closeSync(fd)
  return read === 4 && head.readUInt32LE(0) === MACH_O_64_LITTLE_ENDIAN_MAGIC
}

function isNativeBinary(rel) {
  const name = path.basename(rel)
  return name.endsWith('.node') || name === 'spawn-helper'
}

exports.default = function stripNativeBuildPaths(context) {
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  const resources = path.join(app, 'Contents', 'Resources')
  for (const folder of ['app.asar.unpacked', 'terminal-host']) {
    for (const rel of fs.readdirSync(path.join(resources, folder), { recursive: true })) {
      const file = path.join(resources, folder, rel)
      if (!isNativeBinary(rel) || !isMachO(file)) continue
      execFileSync('strip', ['-S', file])
      execFileSync('codesign', ['-s', '-', '-f', file], { stdio: 'ignore' })
    }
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
