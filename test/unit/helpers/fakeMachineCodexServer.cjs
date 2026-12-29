const fs = require('fs')
const http = require('http')
const { spawn } = require('child_process')
const { WebSocketServer } = require('ws')

const S = process.argv[3]
const state = () => JSON.parse(fs.readFileSync(S + '.state.json', 'utf8'))
const command = spawn('/bin/sleep', ['600'], { stdio: 'ignore' })
fs.writeFileSync(S + '.command', String(command.pid))
fs.writeFileSync(S + '.log', 'a log the server writes\n')

const server = http.createServer((_req, res) => res.writeHead(404).end())
const wss = new WebSocketServer({ server })
wss.on('connection', (ws) => {
  ws.on('close', () =>
    fs.appendFileSync(S + '.heard.jsonl', JSON.stringify({ closed: true }) + '\n')
  )
  ws.on('message', (data) => {
    const frame = JSON.parse(String(data))
    const { loaded, threads } = state()
    const thread = threads[frame.params?.threadId] ?? {}
    // CODEX§47
    const refused = frame.method === 'thread/resume' && thread.rollout === false
    fs.appendFileSync(
      S + '.heard.jsonl',
      JSON.stringify(refused ? { ...frame, refused } : frame) + '\n'
    )
    if (frame.id === undefined) return
    if (refused)
      return ws.send(
        JSON.stringify({
          id: frame.id,
          error: {
            code: -32600,
            message: `no rollout found for thread id ${frame.params?.threadId}`
          }
        })
      )
    const answers = {
      'thread/loaded/list': { data: loaded },
      'thread/resume': { thread: { id: frame.params?.threadId } },
      'thread/read': { thread: { id: frame.params?.threadId, status: thread.status } },
      'thread/backgroundTerminals/list': { data: thread.background ?? [], nextCursor: null }
    }
    ws.send(JSON.stringify({ id: frame.id, result: answers[frame.method] ?? {} }))
  })
})
server.listen(S + '.sock', () => fs.writeFileSync(S + '.pid', String(process.pid)))
