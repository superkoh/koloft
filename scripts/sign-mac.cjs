const { execFileSync } = require('node:child_process')
const { signAsync } = require('@electron/osx-sign')
const { nativeFilesIn, sealNativeDigests } = require('./native-digests.cjs')

const AD_HOC = '-'

// ADR-0058
exports.default = async function signNativeFilesFirst(opts) {
  const natives = nativeFilesIn(opts.app)
  for (const file of natives) {
    const { entitlements } = opts.optionsForFile(file)
    execFileSync('codesign', [
      '--sign',
      opts.identity,
      '--force',
      ...(opts.keychain ? ['--keychain', opts.keychain] : []),
      ...(opts.identity === AD_HOC ? [] : ['--timestamp']),
      '--options',
      'runtime',
      '--entitlements',
      entitlements,
      file
    ])
  }
  sealNativeDigests(opts.app)
  await signAsync({ ...opts, ignore: (file) => natives.includes(file) || opts.ignore(file) })
}
