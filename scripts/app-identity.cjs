const { execFileSync, spawnSync } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const MACH_O_64_LITTLE_ENDIAN_MAGIC = 0xfeedfacf
const MACH_O_64_HEADER_SIZE = 32
const LC_UUID = 0x1b
const UUID_BYTES = 16
const UUID_VERSION_BYTE = 6
const UUID_VARIANT_BYTE = 8
const NAME_BASED_SHA1_VERSION = 5
const RFC_4122_VARIANT = 0x80

function plistValue(app, key) {
  const read = spawnSync(
    'plutil',
    ['-extract', key, 'raw', '-o', '-', path.join(app, 'Contents', 'Info.plist')],
    { encoding: 'utf8' }
  )
  return read.status === 0 ? read.stdout.trim() : ''
}

function requiredPlistValue(app, key) {
  const value = plistValue(app, key)
  if (!value) throw new Error(`${app}: Info.plist has no ${key}`)
  return value
}

function mainExecutable(app) {
  return path.join(app, 'Contents', 'MacOS', requiredPlistValue(app, 'CFBundleExecutable'))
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

function isNameBasedSha1(uuid) {
  return uuid[UUID_VERSION_BYTE] >> 4 === NAME_BASED_SHA1_VERSION
}

function nameBasedSha1Uuid(namespace, name) {
  const id = crypto.createHash('sha1').update(namespace).update(name).digest()
  id[UUID_VERSION_BYTE] = (id[UUID_VERSION_BYTE] & 0x0f) | (NAME_BASED_SHA1_VERSION << 4)
  id[UUID_VARIANT_BYTE] = (id[UUID_VARIANT_BYTE] & 0x3f) | RFC_4122_VARIANT
  return id.subarray(0, UUID_BYTES)
}

// PLATFORM§84
function giveAppItsOwnUuid(app) {
  const file = mainExecutable(app)
  const binary = fs.readFileSync(file)
  const uuid = binary.subarray(uuidOffset(binary, file)).subarray(0, UUID_BYTES)
  if (isNameBasedSha1(uuid)) return
  nameBasedSha1Uuid(uuid, requiredPlistValue(app, 'CFBundleIdentifier')).copy(uuid)
  fs.writeFileSync(file, binary)
  execFileSync('codesign', ['-s', '-', '-f', file], { stdio: 'ignore' })
}

// PLATFORM§84
function assertAppIdentity(app) {
  const file = mainExecutable(app)
  const binary = fs.readFileSync(file)
  const uuid = binary.subarray(uuidOffset(binary, file)).subarray(0, UUID_BYTES)
  if (!isNameBasedSha1(uuid)) {
    throw new Error(
      `${file}: LC_UUID ${uuid.toString('hex')} is still the linker's, which every app built from this Electron shares`
    )
  }
  requiredPlistValue(app, 'NSLocalNetworkUsageDescription')
}

module.exports = { giveAppItsOwnUuid, assertAppIdentity }

if (require.main === module) {
  if (!process.argv[2]) {
    console.error('usage: node scripts/app-identity.cjs <path to .app>')
    process.exit(2)
  }
  assertAppIdentity(process.argv[2])
  console.log(`app-identity: OK (${process.argv[2]})`)
}
