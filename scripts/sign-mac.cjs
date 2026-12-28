const { execFile } = require('node:child_process')
const path = require('node:path')
const { promisify } = require('node:util')
const {
  nativeFilesIn,
  sealTerminalHostDigests,
  assertTerminalHostDigestsSealed
} = require('./terminal-host-digests.cjs')

const { signAsync } = require('@electron/osx-sign')

const SIGN_TRIES = 3
const TIMESTAMP_SERVER_RECOVERS_WITHIN_MS = 5000
const SHIPPED_NODE = path.join('Contents', 'Resources', 'node', 'bin', 'node')
const NODE_ENTITLEMENTS = path.join(__dirname, '..', 'build', 'entitlements.node.plist')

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

const NO_DEVELOPER = '-'

// ADR-0059
function withNodeEntitlements(optionsForFile) {
  return (file) => {
    const own = optionsForFile?.(file)
    return file.endsWith(SHIPPED_NODE) ? { ...own, entitlements: NODE_ENTITLEMENTS } : own
  }
}

function codesignArgs(opts, file) {
  const own = opts.optionsForFile?.(file) ?? {}
  const flags = [own.signatureFlags ?? []]
    .flat()
    .flatMap((f) => f.split(','))
    .map((f) => f.trim())
    .filter(Boolean)
  if (own.hardenedRuntime !== false) flags.push('runtime')
  const requirements = !own.requirements
    ? []
    : own.requirements.startsWith('=')
      ? [`-r${own.requirements}`]
      : ['--requirements', own.requirements]
  return [
    '--sign',
    opts.identity,
    '--force',
    ...(opts.keychain ? ['--keychain', opts.keychain] : []),
    ...requirements,
    own.timestamp ? `--timestamp=${own.timestamp}` : '--timestamp',
    ...(flags.length ? ['--options', [...new Set(flags)].join(',')] : []),
    ...(own.additionalArguments ?? []),
    ...(own.entitlements ? ['--entitlements', own.entitlements] : []),
    file
  ]
}

// ADR-0060
exports.default = async function signNativeFilesFirst(given) {
  const opts =
    given.identity === NO_DEVELOPER
      ? given
      : { ...given, optionsForFile: withNodeEntitlements(given.optionsForFile) }
  const natives = nativeFilesIn(opts.app)
  for (const file of natives)
    await retried(() => promisify(execFile)('codesign', codesignArgs(opts, file)))
  sealTerminalHostDigests(opts.app)
  const ignoredByBuilder = opts.ignore
  // PLATFORM§93
  const ignore = (file) => natives.includes(file) || Boolean(ignoredByBuilder?.(file))
  await retried(() => signAsync({ ...opts, ignore }))
  assertTerminalHostDigestsSealed(opts.app)
}
