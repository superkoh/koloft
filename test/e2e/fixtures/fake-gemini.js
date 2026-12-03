#!/usr/bin/env node
const fs = require('fs')
const http = require('http')

const [port, title, reply, log, turnTakesMs] = process.argv.slice(2)
const STREAM = /\/models\/([^/:]+):streamGenerateContent/
const RUN_COMMAND_ASKED = /^run_command: (.+)$/m
// AGY§13
const RUN_COMMAND_WAITS_AT_MOST_MS = 10_000

function lastUserText(request) {
  const turns = (request.contents ?? []).filter((c) => c.role === 'user')
  const parts = turns.length ? (turns[turns.length - 1].parts ?? []) : []
  return parts.map((p) => p.text ?? '').join('')
}

function commandOutput(request) {
  const contents = request.contents ?? []
  const parts = contents.length ? (contents[contents.length - 1].parts ?? []) : []
  const answered = parts.find((p) => p.functionResponse)
  return answered ? JSON.stringify(answered.functionResponse.response ?? {}) : undefined
}

function answerFor(tools, request) {
  if (!tools) return { text: title }
  const asked = lastUserText(request)
  const ran = commandOutput(request)
  const command = ran === undefined ? RUN_COMMAND_ASKED.exec(asked)?.[1] : undefined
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
