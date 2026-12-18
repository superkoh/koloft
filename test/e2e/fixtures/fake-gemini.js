#!/usr/bin/env node
const fs = require('fs')
const http = require('http')

const [port, title, reply, log, turnTakesMs] = process.argv.slice(2)
const STREAM = /\/models\/([^/:]+):streamGenerateContent/
const RUN_COMMAND_ASKED = /^run_command: (.+)$/m
const QUESTION_ASKED = /^ask_question: (.+)$/m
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

function commandOutput(request) {
  const answered = partsOf(request).filter((p) => p.functionResponse)
  const last = answered[answered.length - 1]
  return last ? JSON.stringify(last.functionResponse.response ?? {}) : undefined
}

function commandAskedFor(request) {
  const parts = partsOf(request)
  const at = parts.map((p) => RUN_COMMAND_ASKED.test(p.text ?? '')).lastIndexOf(true)
  if (at < 0 || parts.slice(at).some((p) => p.functionResponse)) return undefined
  return RUN_COMMAND_ASKED.exec(parts[at].text)[1]
}

function questionAskedFor(request) {
  const parts = partsOf(request)
  const at = parts.map((p) => QUESTION_ASKED.test(p.text ?? '')).lastIndexOf(true)
  if (at < 0 || parts.slice(at).some((p) => p.functionResponse)) return undefined
  const asked = QUESTION_ASKED.exec(parts[at].text)[1]
  const [question, ...options] = asked.split('|')
  return { question, options, is_multi_select: false }
}

function answerFor(tools, request) {
  if (!tools) return { text: title }
  const question = questionAskedFor(request)
  if (question) return { functionCall: { name: 'ask_question', args: { questions: [question] } } }
  const command = commandAskedFor(request)
  if (command === undefined) return { text: reply }
  return {
    functionCall: {
      name: 'run_command',
      args: {
        CommandLine: command,
        WaitMsBeforeAsync: RUN_COMMAND_WAITS_AT_MOST_MS,
        toolSummary: 'stand-in command'
      }
    }
  }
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
      const ran = commandOutput(request)
      fs.appendFileSync(
        log,
        JSON.stringify({
          model,
          key: req.headers['x-goog-api-key'],
          tools,
          asked: lastUserText(request),
          everyUserText: everyUserText(request),
          ...(ran !== undefined && { ran })
        }) + '\n'
      )
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      setTimeout(
        () =>
          res.end(
            `data: ${JSON.stringify({
              candidates: [
                {
                  content: { role: 'model', parts: [answerFor(tools, request)] },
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
