#!/usr/bin/env node
const { spawn } = require('child_process')
const readline = require('readline')

const [codex, cwd, prompt, approver] = process.argv.slice(2)
const ONLY_KOLOFTS_ACCOUNT_IS_SIGNED_IN = 'model_providers.stand-in.requires_openai_auth=false'

const server = spawn(codex, ['app-server', '--stdio', '-c', ONLY_KOLOFTS_ACCOUNT_IS_SIGNED_IN], {
  cwd,
  stdio: ['pipe', 'pipe', 'inherit']
})
const waiting = new Map()
let asked = false
let turnIsOver
const say = (frame) => server.stdin.write(JSON.stringify(frame) + '\n')
const request = (method, params) =>
  new Promise((resolve, reject) => {
    const id = waiting.size + 1
    waiting.set(id, { resolve, reject })
    say({ id, method, params })
  })
readline.createInterface({ input: server.stdout }).on('line', (line) => {
  const frame = JSON.parse(line)
  if (frame.method?.endsWith('/requestApproval')) {
    asked = true
    say({ id: frame.id, result: { decision: 'accept' } })
  } else if (frame.method === 'turn/completed') turnIsOver?.()
  else if (!frame.method && frame.error) waiting.get(frame.id).reject(frame.error)
  else if (!frame.method) waiting.get(frame.id).resolve(frame.result)
})

async function main() {
  await request('initialize', {
    clientInfo: { name: 'codex_vscode', version: '1.0.0' },
    capabilities: { experimentalApi: true }
  })
  say({ method: 'initialized' })
  const { thread, approvalsReviewer } = await request('thread/start', {
    cwd,
    approvalPolicy: 'on-request',
    sandbox: 'workspace-write',
    ...(approver && { approvalsReviewer: approver })
  })
  const over = new Promise((resolve) => (turnIsOver = resolve))
  await request('turn/start', { threadId: thread.id, input: [{ type: 'text', text: prompt }] })
  await over
  console.log(JSON.stringify({ id: thread.id, approver: approvalsReviewer, asked }))
}

main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(() => server.stdin.end())
