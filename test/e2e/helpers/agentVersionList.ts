import crypto from 'crypto'
import fs from 'fs'
import http from 'http'
import type { AddressInfo } from 'net'
import path from 'path'
import type { E2EEnv } from './env'

export interface ListSays {
  codex?: unknown
  bad?: unknown
  [key: string]: unknown
}

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')

export const LIST_PUBLIC_KEY = publicKey.export({ format: 'der', type: 'spki' }).toString('base64')

export const signed = (body: string, key: crypto.KeyObject = privateKey): string =>
  `${crypto.sign(null, Buffer.from(body), key).toString('base64')}\n${body}`

export const madeAt = (ms: number): string => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z')

export const listMade = (ms: number, says: ListSays): string =>
  signed(JSON.stringify({ made: madeAt(ms), ...says }))

export function installerThatPutsTheAskedVersionInPlace(env: E2EEnv): void {
  const installer = path.join(env.home, 'agent-installer')
  const script = path.join(__dirname, '..', 'fixtures', 'fake-tool-installer.js')
  fs.writeFileSync(
    installer,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`,
    { mode: 0o755 }
  )
  env.launchEnv.KOLOFT_TEST_TOOL_INSTALLER = installer
}

export function koloftReadsItsListFrom(server: ListServer, env: E2EEnv): void {
  env.launchEnv.KOLOFT_AGENT_VERSIONS_URL = server.url
  env.launchEnv.KOLOFT_AGENT_VERSIONS_KEY = LIST_PUBLIC_KEY
  env.launchEnv.KOLOFT_AGENT_VERSIONS_EVERY_MS = '1000'
}

export interface ListServer {
  url: string
  serves(text: string, status?: number): void
  stop(): Promise<void>
}

export async function startListServer(): Promise<ListServer> {
  let answer = { text: '', status: 404 }
  const server = http.createServer((_req, res) => {
    res.writeHead(answer.status, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end(answer.text)
  })
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/agent-versions.txt`,
    serves: (text, status = 200) => {
      answer = { text, status }
    },
    stop: () =>
      new Promise((stopped) => {
        server.close(() => stopped())
        server.closeAllConnections()
      })
  }
}
