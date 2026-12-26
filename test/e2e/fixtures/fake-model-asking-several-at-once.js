#!/usr/bin/env node
const http = require('http')

const [port, outside] = process.argv.slice(2)
const CALL_ORDERED_IN_A_PROMPT = /\+(run|write|read|helper|look)=([\w.-]+)/g
const HAS_NOTHING_MORE_TO_DO = 'fake model done'
let n = 0

const textOf = (content) =>
  typeof content === 'string' ? content : (content ?? []).map((part) => part.text ?? '').join('\n')
const ordersIn = (content) => [...textOf(content).matchAll(CALL_ORDERED_IN_A_PROMPT)]
const touch = (name) => `touch '${outside}/${name}'`

const CLAUDE_TOOL = {
  run: (name) => ['Bash', { command: touch(name), description: 'stand-in command' }],
  write: (name) => ['Write', { file_path: `${outside}/${name}`, content: name }],
  read: (name) => ['Read', { file_path: `${outside}/${name}.txt` }],
  look: (name) => ['Read', { file_path: name }],
  helper: (name) => [
    'Agent',
    { description: 'a helper', prompt: `+run=${name}`, subagent_type: 'general-purpose' }
  ]
}

const functionCall = (name, args, more) => ({
  type: 'function_call',
  name,
  arguments: JSON.stringify(args),
  ...more
})
const CODEX_TOOL = {
  run: (name) =>
    functionCall('exec_command', {
      cmd: touch(name),
      sandbox_permissions: 'require_escalated',
      justification: 'the stand-in model wants out of the sandbox'
    }),
  write: (name) => ({
    type: 'custom_tool_call',
    name: 'apply_patch',
    input: `*** Begin Patch\n*** Add File: ${outside}/${name}\n+${name}\n*** End Patch`
  }),
  look: (name) => functionCall('exec_command', { cmd: `cat ${name}` }),
  helper: (name) =>
    functionCall('spawn_agent', { message: `+run=${name}` }, { namespace: 'multi_agent_v1' })
}

function claudeBlocks({ messages = [], tools = [] }) {
  const at = messages.findLastIndex((m) => m.role === 'user' && ordersIn(m.content).length)
  const answered = messages
    .slice(at + 1)
    .some((m) => Array.isArray(m.content) && m.content.some((part) => part.type === 'tool_result'))
  if (at < 0 || answered || !tools.some((tool) => tool.name === 'Bash'))
    return [{ type: 'text', text: HAS_NOTHING_MORE_TO_DO }]
  return ordersIn(messages[at].content).map(([, kind, what]) => {
    const [name, input] = CLAUDE_TOOL[kind](what)
    return { type: 'tool_use', id: `toolu_${++n}`, name, input }
  })
}

function answerClaude(request, res) {
  const content = claudeBlocks(request)
  const stop_reason = content[0].type === 'tool_use' ? 'tool_use' : 'end_turn'
  const usage = { input_tokens: 1, output_tokens: 1 }
  const message = {
    id: `msg_${++n}`,
    type: 'message',
    role: 'assistant',
    model: request.model,
    stop_sequence: null,
    usage
  }
  if (!request.stream) {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ...message, content, stop_reason }))
    return
  }
  const send = eventsOn(res)
  send('message_start', { message: { ...message, content: [], stop_reason: null } })
  content.forEach((block, index) => {
    const isText = block.type === 'text'
    send('content_block_start', {
      index,
      content_block: isText ? { ...block, text: '' } : { ...block, input: {} }
    })
    send('content_block_delta', {
      index,
      delta: isText
        ? { type: 'text_delta', text: block.text }
        : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) }
    })
    send('content_block_stop', { index })
  })
  send('message_delta', { delta: { stop_reason, stop_sequence: null }, usage })
  send('message_stop', {})
  res.end()
}

function codexItems({ input = [], tools = [] }) {
  const at = input.findLastIndex((item) => item.role === 'user' && ordersIn(item.content).length)
  const answered = input.slice(at + 1).some((item) => /_call_output$/.test(item.type))
  if (at < 0 || answered || !tools.some((tool) => tool.name === 'exec_command'))
    return [
      {
        type: 'message',
        role: 'assistant',
        id: `msg_${++n}`,
        content: [{ type: 'output_text', text: HAS_NOTHING_MORE_TO_DO }]
      }
    ]
  return ordersIn(input[at].content).map(([, kind, what]) => ({
    ...CODEX_TOOL[kind](what),
    call_id: `call_${++n}`
  }))
}

function answerCodex(request, res) {
  const id = `resp_${++n}`
  const send = eventsOn(res)
  send('response.created', { response: { id } })
  for (const item of codexItems(request)) send('response.output_item.done', { item })
  const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 }
  send('response.completed', { response: { id, usage } })
  res.end()
}

function eventsOn(res) {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  return (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
}

http
  .createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      if (/\/v1\/messages(\?|$)/.test(req.url)) answerClaude(JSON.parse(body), res)
      else if (req.url.endsWith('/responses')) answerCodex(JSON.parse(body), res)
      else res.writeHead(404, { 'content-type': 'application/json' }).end('{}')
    })
  })
  .listen(Number(port), '127.0.0.1')
