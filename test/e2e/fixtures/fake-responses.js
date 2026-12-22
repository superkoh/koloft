#!/usr/bin/env node
const fs = require('fs')
const http = require('http')

const [port, command, log, ...thenCommands] = process.argv.slice(2)
const commands = [command, ...thenCommands]
let n = 0
http
  .createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      if (!req.url.endsWith('/responses')) {
        res.writeHead(404).end()
        return
      }
      let request = {}
      try {
        request = JSON.parse(body)
      } catch {}
      const outputs = (request.input ?? []).filter((i) => i.type === 'function_call_output')
      fs.appendFileSync(log, JSON.stringify({ url: req.url, outputs }) + '\n')
      const textOf = (content) =>
        typeof content === 'string'
          ? content
          : (content ?? []).map((part) => part.text ?? '').join('')
      fs.appendFileSync(
        `${log}.messages.jsonl`,
        JSON.stringify({
          instructions: request.instructions ?? '',
          messages: (request.input ?? [])
            .filter((i) => i.role)
            .map((i) => ({ role: i.role, text: textOf(i.content) }))
        }) + '\n'
      )
      const send = (type, data) =>
        res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const id = `resp_${++n}`
      send('response.created', { response: { id } })
      const offersItsShell = (request.tools ?? []).some((t) => t.name === 'exec_command')
      const next = offersItsShell && commands[outputs.length]
      const item = next
        ? {
            type: 'function_call',
            name: 'exec_command',
            call_id: `call_${n}`,
            arguments: JSON.stringify({ cmd: next })
          }
        : {
            type: 'message',
            role: 'assistant',
            id: `msg_${n}`,
            content: [{ type: 'output_text', text: 'fake model done' }]
          }
      send('response.output_item.done', { item })
      send('response.completed', {
        response: { id, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } }
      })
      res.end()
    })
  })
  .listen(Number(port), '127.0.0.1')
