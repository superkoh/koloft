#!/usr/bin/env node
const fs = require('fs')
const http = require('http')

const [port, title, reply, log, turnTakesMs] = process.argv.slice(2)
const STREAM = /\/models\/([^/:]+):streamGenerateContent/
// AGY§13
const RUN_COMMAND_ASKED = /(?:^|^\[Message\] .* content=)run_command: (.+)$/m
const QUESTION_ASKED = /^ask_question: (.+)$/m
const SEVERAL_CALLS_ASKED = /^at_once: (.+)$/m
const BETWEEN_CALLS = ' | '
// AGY§13
const RUN_COMMAND_WAITS_AT_MOST_MS = 10_000

function lastUserText(request) {
  const turns = (request.contents ?? []).filter((c) => c.role === 'user')
  const parts = turns.length ? (turns[turns.length - 1].parts ?? []) : []
  return parts.map((p) => p.text ?? '').join('')
}

const partsOf = (request) => (request.contents ?? []).flatMap((c) => c.parts ?? [])

const everyUserText = (request) =>
  (request.contents ?? [])
    .filter((c) => c.role === 'user')
    .flatMap((c) => (c.parts ?? []).flatMap((p) => p.text ?? []))

const everyResult = (request) =>
  partsOf(request)
    .filter((p) => p.functionResponse)
    .map((p) => JSON.stringify(p.functionResponse.response ?? {}))

function notYetAnswered(request, asked) {
  const parts = partsOf(request)
  const at = parts.map((p) => asked.test(p.text ?? '')).lastIndexOf(true)
  if (at < 0 || parts.slice(at).some((p) => p.functionResponse)) return undefined
  return asked.exec(parts[at].text)[1]
}

const CALLS = new Map([
  [
    'run_command',
    (command) => ({
      name: 'run_command',
      args: {
        CommandLine: command,
        WaitMsBeforeAsync: RUN_COMMAND_WAITS_AT_MOST_MS,
        toolSummary: 'stand-in command'
      }
    })
  ],
  ['read_file', (file) => ({ name: 'read_file', args: { Path: file } })],
  // AGY§13
  [
    'subagent_runs',
    (command) => ({
      name: 'invoke_subagent',
      args: { TypeName: 'self', Role: 'helper', Prompt: `run_command: ${command}` }
    })
  ],
  [
    'ask_question',
    (asked) => {
      const [question, ...options] = asked.split('|')
      return {
        name: 'ask_question',
        args: { questions: [{ question, options, is_multi_select: false }] }
      }
    }
  ]
])

function callOf(name, rest) {
  const make = CALLS.get(name)
  if (typeof make !== 'function') throw new Error(`fake gemini knows no call named ${name}`)
  return make(rest)
}

function callWritten(written) {
  const [, name, rest] = /^(\w+): (.+)$/.exec(written)
  return callOf(name, rest)
}

function callsFor(request) {
  const several = notYetAnswered(request, SEVERAL_CALLS_ASKED)
  if (several !== undefined) return several.split(BETWEEN_CALLS).map(callWritten)
  const question = notYetAnswered(request, QUESTION_ASKED)
  if (question !== undefined) return [callOf('ask_question', question)]
  const command = notYetAnswered(request, RUN_COMMAND_ASKED)
  return command === undefined ? [] : [callOf('run_command', command)]
}

function partsFor(tools, request) {
  if (!tools) return [{ text: title }]
  const calls = callsFor(request)
  return calls.length ? calls.map((functionCall) => ({ functionCall })) : [{ text: reply }]
}

http
  .createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      const model = STREAM.exec(req.url)?.[1]
      if (!model) {
        res.writeHead(404).end()
        return
      }
      let request = {}
      try {
        request = JSON.parse(body)
      } catch {}
      const tools = (request.tools ?? []).flatMap((t) => t.functionDeclarations ?? []).length
      const results = everyResult(request)
      fs.appendFileSync(
        log,
        JSON.stringify({
          model,
          key: req.headers['x-goog-api-key'],
          tools,
          asked: lastUserText(request),
          everyUserText: everyUserText(request),
          everyResult: results,
          ...(results.length && { ran: results.at(-1) })
        }) + '\n'
      )
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      setTimeout(
        () =>
          res.end(
            `data: ${JSON.stringify({
              candidates: [
                {
                  content: { role: 'model', parts: partsFor(tools, request) },
                  finishReason: 'STOP'
                }
              ],
              usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 }
            })}\n\n`
          ),
        tools ? Number(turnTakesMs) : 0
      )
    })
  })
  .listen(Number(port), '127.0.0.1')
