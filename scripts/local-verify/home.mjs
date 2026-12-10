import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { SETUP_STEPS } from '../worktree-deps-state.mjs'
import { exec, git } from './exec.mjs'

const SCRIPT_COPIES_KEPT = 3
export const BATCH_CHECKOUT_FOLDER = '.local-verify'

const PINNED_DEPS = ['package-lock.json', path.join('scripts', 'vendor-release.json')]

function lockHash(dir) {
  const hash = crypto.createHash('sha256')
  for (const file of PINNED_DEPS) hash.update(fs.readFileSync(path.join(dir, file)))
  return hash.digest('hex')
}

function keepOutOfStatus(commonDir) {
  const exclude = path.join(commonDir, 'info', 'exclude')
  const line = `/${BATCH_CHECKOUT_FOLDER}/`
  const text = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : ''
  if (text.split('\n').includes(line)) return
  fs.mkdirSync(path.dirname(exclude), { recursive: true })
  fs.appendFileSync(exclude, `${text === '' || text.endsWith('\n') ? '' : '\n'}${line}\n`)
}

// ADR-0056 PLATFORM§82
export async function batchCheckout({ folder, base, cwd, run = exec }) {
  const commonDir = path.dirname(folder)
  const dir = path.join(path.dirname(commonDir), BATCH_CHECKOUT_FOLDER, 'batch')
  keepOutOfStatus(commonDir)
  if (fs.existsSync(path.join(dir, '.git'))) return dir
  await git(run, cwd, ['worktree', 'prune'])
  await git(run, cwd, ['fetch', '--quiet', 'origin', base])
  await git(run, cwd, ['worktree', 'add', '--quiet', '--detach', dir, `origin/${base}`])
  return dir
}

export async function ensureDeps(dir, { run = exec, log = console.log } = {}) {
  const gitDir = await git(run, dir, ['rev-parse', '--path-format=absolute', '--git-dir'])
  const installedFor = path.join(gitDir, 'local-verify-deps')
  const wanted = lockHash(dir)
  const had = fs.existsSync(installedFor) ? fs.readFileSync(installedFor, 'utf8') : null
  if (had === wanted && fs.existsSync(path.join(dir, 'node_modules'))) return
  log(
    `Installing node_modules in ${dir} (${PINNED_DEPS.join(' or ')} ${had ? 'changed' : 'never installed'}) …`
  )
  fs.rmSync(installedFor, { force: true })
  const logFile = path.join(gitDir, 'local-verify-deps.log')
  fs.writeFileSync(logFile, '')
  for (const [cmd, args] of SETUP_STEPS) {
    const r = await run(cmd, args, { cwd: dir })
    fs.appendFileSync(logFile, `$ ${cmd} ${args.join(' ')}\n${r.stdout ?? ''}${r.stderr ?? ''}\n`)
    if (r.status !== 0)
      throw new Error(
        `installing node_modules failed at ${cmd} ${args.join(' ')} (log: ${logFile})`
      )
  }
  fs.writeFileSync(installedFor, wanted)
}

function copiesFolder(folder) {
  return path.join(folder, 'script')
}

export function currentScriptCopy(folder) {
  try {
    const sha = fs.readFileSync(path.join(copiesFolder(folder), 'current'), 'utf8').trim()
    const entry = path.join(copiesFolder(folder), sha, 'scripts', 'local-verify.mjs')
    return fs.existsSync(entry) ? entry : null
  } catch {
    return null
  }
}

// ADR-0056
export async function refreshScriptCopy({ folder, base, cwd, run = exec }) {
  await git(run, cwd, ['fetch', '--quiet', 'origin', base])
  const sha = await git(run, cwd, ['rev-parse', `origin/${base}`])
  const copies = copiesFolder(folder)
  const dest = path.join(copies, sha)
  if (!fs.existsSync(dest)) {
    fs.mkdirSync(copies, { recursive: true })
    const staging = fs.mkdtempSync(path.join(copies, '.staging-'))
    const tar = path.join(staging, 'scripts.tar')
    await git(run, cwd, ['archive', '--format=tar', '-o', tar, sha, 'scripts'])
    const unpacked = path.join(staging, 'copy')
    fs.mkdirSync(unpacked)
    const r = await run('tar', ['-xf', tar, '-C', unpacked], {})
    if (r.status !== 0) throw new Error(`unpacking the script copy failed: ${r.stderr.trim()}`)
    fs.renameSync(unpacked, dest)
    fs.rmSync(staging, { recursive: true, force: true })
  }
  fs.writeFileSync(path.join(copies, 'current'), sha)
  const old = fs
    .readdirSync(copies)
    .filter((n) => n !== 'current' && n !== sha && !n.startsWith('.staging-'))
    .map((n) => ({ n, t: fs.statSync(path.join(copies, n)).mtimeMs }))
    .sort((a, b) => b.t - a.t)
    .slice(SCRIPT_COPIES_KEPT - 1)
  for (const { n } of old) fs.rmSync(path.join(copies, n), { recursive: true, force: true })
  return path.join(dest, 'scripts', 'local-verify.mjs')
}
