const path = require('node:path')
const stripNativeBuildPaths = require('./strip-native-build-paths.cjs').default
const { sealNativeDigests } = require('./native-digests.cjs')

exports.default = function afterPack(context) {
  stripNativeBuildPaths(context)
  sealNativeDigests(path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`))
}
