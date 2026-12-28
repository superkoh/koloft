#!/usr/bin/env node
const http = require('http')

const [port, navigateTool, onceTheToolAnswered] = process.argv.slice(2)
const MODEL = 'claude-sonnet-5'
let n = 0

const partsOf = (message) =>
  typeof message?.content === 'string'
    ? [{ type: 'text', text: message.content }]
    : (message?.content ?? [])

function answerTo(request) {
  const messages = request.messages ?? []
  const lastFromUser = partsOf(messages.filter((m) => m.role === 'user').at(-1))
  const offersTheBrowser = (request.tools ?? []).some((tool) => tool.name === navigateTool)
  const url = lastFromUser
    .filter((part) => part.type === 'text')
    .map((part) => /go to (https?:\/\/[^\s"<]+)/.exec(part.text)?.[1])
    .find(Boolean)
  if (lastFromUser.some((part) => part.type === 'tool_result'))
    return { type: 'text', text: onceTheToolAnswered }
  if (url && offersTheBrowser)
    return { type: 'tool_use', id: `toolu_${++n}`, name: navigateTool, input: { url } }
  return { type: 'text', text: 'ready' }
}

http
  .createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      const json = (value) =>
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value))
      if (req.url.includes('count_tokens')) return json({ input_tokens: 1 })
      if (!/\/v1\/messages(\?|$)/.test(req.url)) return res.writeHead(404).end()
      let request = {}
      try {
        request = JSON.parse(body)
      } catch {}
      const block = answerTo(request)
      const message = {
        id: `msg_${++n}`,
        type: 'message',
        role: 'assistant',
        model: request.model ?? MODEL,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 }
      }
      const stop_reason = block.type === 'tool_use' ? 'tool_use' : 'end_turn'
      if (!request.stream) return json({ ...message, content: [block], stop_reason })
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (type, data) =>
        res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
      send('message_start', { message: { ...message, content: [], stop_reason: null } })
      send('content_block_start', {
        index: 0,
        content_block: block.type === 'text' ? { type: 'text', text: '' } : { ...block, input: {} }
      })
      send('content_block_delta', {
        index: 0,
        delta:
          block.type === 'text'
            ? { type: 'text_delta', text: block.text }
            : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) }
      })
      send('content_block_stop', { index: 0 })
      send('message_delta', {
        delta: { stop_reason, stop_sequence: null },
        usage: { output_tokens: 1 }
      })
      send('message_stop', {})
      res.end()
    })
  })
  .listen(Number(port), '127.0.0.1')
