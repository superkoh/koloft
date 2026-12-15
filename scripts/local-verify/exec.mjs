import { spawn } from 'node:child_process'

const running = new Set()

export function stopExecChildren() {
  for (const child of running) {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      child.kill('SIGKILL')
    }
  }
}

export function exec(cmd, args, { cwd, input, env, inherit = false } = {}) {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    const child = spawn(cmd, args, {
      cwd,
      env: env ? { ...process.env, ...env } : process.env,
      detached: inherit,
      stdio: inherit ? 'inherit' : [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe']
    })
    if (inherit) running.add(child)
    const settle = (result) => {
      running.delete(child)
      resolve(result)
    }
    child.stdout?.on('data', (d) => (stdout += d))
    child.stderr?.on('data', (d) => (stderr += d))
    child.on('error', (error) => settle({ status: null, stdout, stderr, error }))
    child.on('close', (status) => settle({ status, stdout, stderr }))
    if (input !== undefined) {
      child.stdin.on('error', () => {})
      child.stdin.end(input)
    }
  })
}

export async function git(run, cwd, args) {
  const r = await run('git', args, { cwd })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr.trim()}`)
  return r.stdout.trim()
}

const NOT_AN_ANCESTOR = 1

export async function isAncestor(run, cwd, older, newer) {
  const r = await run('git', ['merge-base', '--is-ancestor', older, newer], { cwd })
  if (r.status === 0) return true
  if (r.status === NOT_AN_ANCESTOR) return false
  throw new Error(`git merge-base --is-ancestor ${older} ${newer} failed: ${r.stderr.trim()}`)
}

export async function isClean(run, cwd) {
  return (await git(run, cwd, ['status', '--porcelain'])) === ''
}
