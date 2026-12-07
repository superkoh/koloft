import { spawn } from 'node:child_process'

export const PUSH_CHECKS = [
  {
    script: 'format:check',
    findsProblemsWith: [1, 2],
    fix: 'run `npm run format`, commit, and try again'
  },
  {
    script: 'check:comments',
    findsProblemsWith: [1],
    fix: 'remove or replace the comments it lists (see "Comments" in AGENTS.md), commit, and try again'
  },
  {
    script: 'check:agent-words',
    findsProblemsWith: [1, 2],
    fix: 'run `npm run check:agent-words` to see all it lists, do what it says, commit, and try again'
  },
  {
    script: 'check:agent-imports',
    findsProblemsWith: [1, 2],
    fix: 'run `npm run check:agent-imports` to see all it lists, do what it says, commit, and try again'
  },
  {
    script: 'check:agent-removal',
    findsProblemsWith: [1, 2],
    fix: 'run `npm run check:agent-removal` to see all it lists, do what it says, commit, and try again'
  },
  {
    script: 'typecheck',
    findsProblemsWith: [1, 2],
    fix: 'fix the type errors it lists, commit, and try again'
  }
]

export const CI_CHECKS = [
  ...PUSH_CHECKS,
  {
    script: 'check:plugin-imports',
    findsProblemsWith: [1, 2],
    fix: 'run `npm run check:plugin-imports` to see all it lists, do what it says, commit, and try again'
  }
]

const running = new Set()

function killGroup(child) {
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    child.kill('SIGKILL')
  }
}

export function stopRunningScripts() {
  for (const child of running) killGroup(child)
}

export function runNpmScript(script, cwd, timeoutMs, args = []) {
  return new Promise((resolve) => {
    let output = ''
    const child = spawn('npm', ['run', '--silent', script, ...args], { cwd, detached: true })
    running.add(child)
    const timer = setTimeout(() => killGroup(child), timeoutMs)
    const settle = (result) => {
      clearTimeout(timer)
      running.delete(child)
      resolve(result)
    }
    child.stdout.on('data', (d) => (output += d))
    child.stderr.on('data', (d) => (output += d))
    child.on('error', (error) => settle({ error }))
    child.on('close', (status, signal) => settle({ status, signal, output }))
  })
}
