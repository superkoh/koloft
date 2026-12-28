import { spawn } from 'node:child_process'

// ADR-0040
const RUNS = 2
const LEVEL = 'high'
const MODEL = 'claude-opus-5-6'
const RUN_TIME_LIMIT_MINUTES = 25
const PARENT_SESSION_VARS = [
  'CLAUDECODE',
  'CLAUDE_EFFORT',
  'CLAUDE_JOB_DIR',
  'CLAUDE_PID',
  'AI_AGENT'
]
const range = process.argv[2] ?? 'origin/main...HEAD'

// CC§9
function freshSessionEnv() {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (key.startsWith('CLAUDE_CODE_') || PARENT_SESSION_VARS.includes(key)) delete env[key]
  }
  // CC§20
  env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1'
  return env
}

// CC§20
const holdsTheFindingsBlock = (text) => text.includes('```json')

// CC§20
const theModelCallFailed = (text) => text.startsWith('API Error:')

// CC§9
const AUTO_MODE_SKIPPED_AN_ACTION = '[auto_mode_unchecked]'

// CC§9
function actionsAutoModeSkipped(result) {
  const ranToTheEnd = result?.is_error && result.subtype === 'success'
  const errors = ranToTheEnd && Array.isArray(result.errors) ? result.errors : []
  return errors.length &&
    errors.every((e) => String(e).trimEnd().endsWith(AUTO_MODE_SKIPPED_AN_ACTION))
    ? errors
    : null
}

const errorsOf = (result) =>
  Array.isArray(result?.errors) && result.errors.length ? `${result.errors.join('\n')}\n\n` : ''

// CC§20
function review(n) {
  const args = [
    '-p',
    `/code-review ${LEVEL} ${range}`,
    '--model',
    MODEL,
    '--output-format',
    'json',
    '--allowedTools',
    'Bash(git:*)',
    'Read',
    'Grep',
    'Glob',
    'Agent'
  ]
  const head = `## Review ${n} of ${RUNS}`
  return new Promise((resolve) => {
    const child = spawn('claude', args, {
      env: freshSessionEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: RUN_TIME_LIMIT_MINUTES * 60 * 1000
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (d) => (stdout += d))
    child.stderr.setEncoding('utf8').on('data', (d) => (stderr += d))
    child.on('error', (error) => (stderr += error.message))
    child.on('close', (code, signal) => {
      let result = null
      try {
        result = JSON.parse(stdout.trim().split('\n').at(-1))
      } catch {}
      const answer = typeof result?.result === 'string' ? result.result : ''
      const skipped = actionsAutoModeSkipped(result)
      if ((!result?.is_error || skipped) && holdsTheFindingsBlock(answer)) {
        const note = skipped ? `\n\nSome of its actions did not run:\n${skipped.join('\n')}` : ''
        console.log(`${head}${note}\n\n${answer}\n`)
        return resolve(skipped ? 'with-skipped-actions' : 'whole')
      }
      const why = child.killed
        ? `stopped at the ${RUN_TIME_LIMIT_MINUTES}-minute limit`
        : code !== 0
          ? `exit ${code ?? signal}`
          : !result
            ? 'no result line'
            : result.is_error
              ? 'claude reported an error'
              : theModelCallFailed(answer)
                ? 'the model API call failed'
                : 'its answer holds no findings block'
      console.log(
        `${head} failed (${why})\n\n${errorsOf(result)}${(answer || stderr || stdout).trim()}\n`
      )
      resolve(null)
    })
  })
}

const finished = await Promise.all(Array.from({ length: RUNS }, (_, i) => review(i + 1)))
const done = finished.filter(Boolean).length
const thin = finished.filter((r) => r === 'with-skipped-actions').length
const thinNote = thin ? ` ${thin} of them had actions that did not run.` : ''
console.log(`${done} of ${RUNS} reviews finished.${thinNote}`)
if (done < RUNS) process.exitCode = 1
