const path = require('node:path')
const stripNativeBuildPaths = require('./strip-native-build-paths.cjs').default
const { sealTerminalHostDigests } = require('./terminal-host-digests.cjs')

exports.default = function afterPack(context) {
  stripNativeBuildPaths(context)
  sealTerminalHostDigests(
    path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  )
}
