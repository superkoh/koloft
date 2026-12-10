const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { nativeFilesIn, sealNativeDigests } = require('./native-digests.cjs')

const { signAsync } = require('@electron/osx-sign')

const SIGN_TRIES = 3
const TIMESTAMP_SERVER_RECOVERS_WITHIN_MS = 5000

async function retried(sign) {
  for (let tried = 1; ; tried++) {
    try {
      return await sign()
    } catch (err) {
      if (tried === SIGN_TRIES) throw err
      await new Promise((resolve) => setTimeout(resolve, TIMESTAMP_SERVER_RECOVERS_WITHIN_MS))
    }
  }
}

function codesignArgs(opts, file) {
  const own = opts.optionsForFile?.(file) ?? {}
  return [
    '--sign',
    opts.identity,
    '--force',
    ...(opts.keychain ? ['--keychain', opts.keychain] : []),
    ...(own.requirements ? ['--requirements', own.requirements] : []),
    own.timestamp ? `--timestamp=${own.timestamp}` : '--timestamp',
    ...(own.hardenedRuntime === false ? [] : ['--options', 'runtime']),
    ...(own.additionalArguments ?? []),
    '--entitlements',
    own.entitlements,
    file
  ]
}

// ADR-0058
exports.default = async function signNativeFilesFirst(opts) {
  const natives = nativeFilesIn(opts.app)
  for (const file of natives)
    await retried(() => promisify(execFile)('codesign', codesignArgs(opts, file)))
  sealNativeDigests(opts.app)
  const ignore = [opts.ignore ?? []].flat()
  await retried(() => signAsync({ ...opts, ignore: [...ignore, (f) => natives.includes(f)] }))
}
