#!/usr/bin/env node
const fs = require('fs')
const path = require('path')

const tool = process.argv[2]
const home = process.env.HOME
fs.appendFileSync(path.join(home, 'fake-tool-installs.txt'), `${tool}\n`)
if (fs.existsSync(path.join(home, 'fake-tool-installer-fails'))) {
  console.log('curl: (6) Could not resolve host')
  process.exit(0)
}
const stalls = path.join(home, 'fake-tool-installer-stalls')
if (fs.existsSync(stalls)) {
  fs.writeFileSync(stalls, String(process.pid))
  setInterval(() => {}, 60_000)
} else if (process.env.CODEX_INSTALL_DIR) {
  const version = path.basename(process.env.CODEX_HOME)
  const standalone = path.join(process.env.CODEX_HOME, 'packages', 'standalone')
  const bin = path.join(standalone, 'releases', `${version}-fake-mac`, 'bin')
  fs.mkdirSync(bin, { recursive: true })
  fs.symlinkSync(path.join(__dirname, 'fake-codex.js'), path.join(bin, 'codex'))
  fs.writeFileSync(path.join(bin, 'fake-codex-version'), version)
  fs.symlinkSync(path.dirname(bin), path.join(standalone, 'current'))
  console.log(`codex ${version} installed`)
} else if (process.env.KOLOFT_COPY_FOLDER && tool === 'agy') {
  const folder = process.env.KOLOFT_COPY_FOLDER
  const version = path.basename(folder)
  fs.symlinkSync(path.join(__dirname, 'fake-agy.js'), path.join(folder, 'agy'))
  fs.writeFileSync(path.join(folder, 'fake-agy-version'), version)
  console.log(`agy ${version} installed`)
} else if (process.env.KOLOFT_COPY_FOLDER) {
  const version = path.basename(process.env.KOLOFT_COPY_FOLDER)
  const bin = path.join(process.env.KOLOFT_COPY_FOLDER, 'claude.app', 'Contents', 'MacOS')
  const script = path.join(bin, 'claude.js')
  const doctorSays = path.join(home, 'fake-claude-doctor')
  fs.mkdirSync(bin, { recursive: true })
  fs.symlinkSync(path.join(__dirname, 'fake-claude.js'), script)
  // CC§44
  fs.writeFileSync(
    path.join(bin, 'claude'),
    `#!/bin/sh
case "$1" in
  --version) echo "${version} (Claude Code)" ;;
  doctor)
    if [ -f "${doctorSays}" ]; then
      while IFS= read -r line; do printf '%s\\n' "$line"; done < "${doctorSays}"
    else echo "Auto-updates: enabled"; fi ;;
  *) exec "${process.execPath}" "${script}" "$@" ;;
esac
`,
    { mode: 0o755 }
  )
  console.log(`claude ${version} installed`)
} else {
  const bin = path.join(home, '.local', 'bin')
  fs.mkdirSync(bin, { recursive: true })
  fs.symlinkSync(path.join(__dirname, `fake-${tool}.js`), path.join(bin, tool))
  console.log(`${tool} installed`)
}
