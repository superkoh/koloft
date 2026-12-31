#!/usr/bin/env node
const fs = require('fs')
const path = require('path')

const SSH_UNREACHABLE_EXIT = 255

const STATE = process.env.KOLOFT_FAKE_SSH_STATE
const cfg = JSON.parse(fs.readFileSync(path.join(STATE, 'config.json'), 'utf8'))
const argv = process.argv.slice(2)

try {
  fs.appendFileSync(cfg.rsyncLog, JSON.stringify({ argv, ts: Date.now() }) + '\n')
} catch {}

// PLATFORM§33
if (['hb-fail', 'wants-a-password'].some((f) => fs.existsSync(path.join(STATE, f))))
  process.exit(SSH_UNREACHABLE_EXIT)

const dst = argv[argv.length - 1]
const src = argv[argv.length - 2] || ''
const rel = src.replace(/^[^:]*:/, '').replace(/\/+$/, '')
const from = path.isAbsolute(rel) ? rel : path.join(cfg.machine, rel)

function mirrorRewritingOnlyChangedBytesLikeInplace(fromDir, toDir) {
  fs.mkdirSync(toDir, { recursive: true })
  for (const e of fs.readdirSync(fromDir, { withFileTypes: true })) {
    const src = path.join(fromDir, e.name)
    const out = path.join(toDir, e.name)
    if (e.isDirectory()) {
      mirrorRewritingOnlyChangedBytesLikeInplace(src, out)
      continue
    }
    const buf = fs.readFileSync(src)
    let same = false
    try {
      same = fs.readFileSync(out).equals(buf)
    } catch {}
    if (!same) fs.writeFileSync(out, buf)
  }
}

const COPIES_HANG = path.join(STATE, 'copies-hang')
const WAIT_STEP_MS = 100
const step = new Int32Array(new SharedArrayBuffer(4))
while (fs.existsSync(COPIES_HANG)) Atomics.wait(step, 0, 0, WAIT_STEP_MS)

const pullsHeldBack = fs.existsSync(path.join(STATE, 'mirror-hold'))
if (fs.existsSync(from) && !pullsHeldBack) mirrorRewritingOnlyChangedBytesLikeInplace(from, dst)
process.exit(0)
