const { execFileSync, spawnSync } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const MACH_O_64_LITTLE_ENDIAN_MAGIC = 0xfeedfacf
const MACH_O_64_HEADER_SIZE = 32
const LC_UUID = 0x1b
const UUID_BYTES = 16
const NAME_BASED_SHA1_VERSION = 0x50
const RFC_4122_VARIANT = 0x80

function plistValue(app, key) {
  const read = spawnSync(
    'plutil',
    ['-extract', key, 'raw', '-o', '-', path.join(app, 'Contents', 'Info.plist')],
    { encoding: 'utf8' }
  )
  return read.status === 0 ? read.stdout.trim() : ''
}

function mainExecutable(app) {
  return path.join(app, 'Contents', 'MacOS', plistValue(app, 'CFBundleExecutable'))
}

function uuidOffset(binary, file) {
  if (binary.readUInt32LE(0) !== MACH_O_64_LITTLE_ENDIAN_MAGIC) {
    throw new Error(`${file} is not a thin 64-bit Mach-O binary`)
  }
  const commands = binary.readUInt32LE(16)
  let offset = MACH_O_64_HEADER_SIZE
  for (let i = 0; i < commands; i++) {
    if (binary.readUInt32LE(offset) === LC_UUID) return offset + 8
    offset += binary.readUInt32LE(offset + 4)
  }
  throw new Error(`${file} has no LC_UUID`)
}

function uuidOf(file) {
  const binary = fs.readFileSync(file)
  const at = uuidOffset(binary, file)
  return binary.subarray(at, at + UUID_BYTES)
}

function ownUuid(electronUuid, bundleId) {
  const id = crypto.createHash('sha1').update(electronUuid).update(bundleId).digest()
  id[6] = (id[6] & 0x0f) | NAME_BASED_SHA1_VERSION
  id[8] = (id[8] & 0x3f) | RFC_4122_VARIANT
  return id.subarray(0, UUID_BYTES)
}

function printed(uuid) {
  const hex = uuid.toString('hex').toUpperCase()
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20)
  ].join('-')
}

// PLATFORM§84
function giveAppItsOwnUuid(app) {
  const file = mainExecutable(app)
  const binary = fs.readFileSync(file)
  const at = uuidOffset(binary, file)
  ownUuid(binary.subarray(at, at + UUID_BYTES), plistValue(app, 'CFBundleIdentifier')).copy(
    binary,
    at
  )
  fs.writeFileSync(file, binary)
  execFileSync('codesign', ['-s', '-', '-f', file], { stdio: 'ignore' })
}

function assertAppIdentity(app, electronBinary = require('electron')) {
  const electronUuid = uuidOf(electronBinary)
  const expected = ownUuid(electronUuid, plistValue(app, 'CFBundleIdentifier'))
  const actual = uuidOf(mainExecutable(app))
  if (!actual.equals(expected)) {
    throw new Error(
      `${app}: main executable's LC_UUID is ${printed(actual)}, expected ${printed(expected)} (Electron's own is ${printed(electronUuid)})`
    )
  }
  if (!plistValue(app, 'NSLocalNetworkUsageDescription')) {
    throw new Error(`${app}: Info.plist has no NSLocalNetworkUsageDescription`)
  }
}

module.exports = { giveAppItsOwnUuid, assertAppIdentity }

if (require.main === module) {
  assertAppIdentity(process.argv[2])
  console.log(`app-identity: OK (${process.argv[2]})`)
}
