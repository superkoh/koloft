#!/usr/bin/env node
const fs = require('fs')
const http = require('http')

const [port, log, ...commands] = process.argv.slice(2)
let n = 0

function toolOutputsIn(messages) {
  return messages
    .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
    .filter((part) => part.type === 'tool_result')
    .map((part) =>
      typeof part.content === 'string'
        ? part.content
        : (part.content ?? []).map((c) => c.text ?? '').join('')
    )
}

http
  .createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      if (!/\/v1\/messages(\?|$)/.test(req.url)) {
        res.writeHead(404, { 'content-type': 'application/json' }).end('{}')
        return
      }
      let request = {}
      try {
        request = JSON.parse(body)
      } catch {}
      const offersItsShell = (request.tools ?? []).some((t) => t.name === 'Bash')
      const outputs = toolOutputsIn(request.messages ?? [])
      if (offersItsShell) fs.appendFileSync(log, JSON.stringify({ outputs }) + '\n')
      const command = offersItsShell ? commands[outputs.length] : undefined
      const id = ++n
      const usage = { input_tokens: 1, output_tokens: 1 }
      const message = { id: `msg_${id}`, type: 'message', role: 'assistant', model: request.model }
      const stop_reason = command ? 'tool_use' : 'end_turn'
      const block = command
        ? {
            type: 'tool_use',
            id: `toolu_${id}`,
            name: 'Bash',
            input: { command, description: 'stand-in command' }
          }
        : { type: 'text', text: 'fake model done' }
      if (!request.stream) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({ ...message, content: [block], stop_reason, stop_sequence: null, usage })
        )
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (type, data) =>
        res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
      send('message_start', {
        message: { ...message, content: [], stop_reason: null, stop_sequence: null, usage }
      })
      send('content_block_start', {
        index: 0,
        content_block: command ? { ...block, input: {} } : { ...block, text: '' }
      })
      send('content_block_delta', {
        index: 0,
        delta: command
          ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) }
          : { type: 'text_delta', text: block.text }
      })
      send('content_block_stop', { index: 0 })
      send('message_delta', { delta: { stop_reason, stop_sequence: null }, usage })
      send('message_stop', {})
      res.end()
    })
  })
  .listen(Number(port), '127.0.0.1')
