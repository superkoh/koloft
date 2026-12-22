import { LISTENING, LOOPBACK_IN_PROC_NET_TCP, THIS_TABS_PLAYWRIGHT_OUTPUT } from './playwrightCli'
import { remoteBrowserAddressFile } from './paths'

export const BROWSER_RELAY_FILE = 'browser-relay.cjs'

const LOOKS_FOR_A_NEW_ADDRESS_EVERY_MS = 1000

// PLATFORM§17 PLATFORM§33 ADR-0062
export const BROWSER_RELAY_JS = `const http = require('http')
const net = require('net')
const fs = require('fs')
const key = require('crypto').randomBytes(16).toString('hex')
const addressFile = process.argv[2]
const open = new Set()

function currentAddress() {
  try {
    return new URL(fs.readFileSync(addressFile, 'utf8'))
  } catch {
    return null
  }
}

function heldByThisUser(port) {
  let table
  try {
    table = fs.readFileSync('/proc/net/tcp', 'utf8')
  } catch {
    return true
  }
  const listener = '${LOOPBACK_IN_PROC_NET_TCP}:' + port.toString(16).toUpperCase().padStart(4, '0')
  return table.split('\\n').some((line) => {
    const column = line.trim().split(/\\s+/)
    return column[1] === listener && column[3] === '${LISTENING}' && Number(column[7]) === process.getuid()
  })
}

function refuse(socket, status, why) {
  socket.end('HTTP/1.1 ' + status + '\\r\\nConnection: close\\r\\nContent-Length: ' + Buffer.byteLength(why) + '\\r\\n\\r\\n' + why)
}

const server = http.createServer((_, res) => res.writeHead(403).end())
server.on('upgrade', (req, client, head) => {
  client.on('error', () => client.destroy())
  if (req.url !== '/?' + key) return refuse(client, '403 Forbidden', '')
  const address = currentAddress()
  if (!address) return refuse(client, '503 Service Unavailable', "koloft: this session has no way to the Workbench browser right now: the session has only just started (try again in a few seconds), browser control is off in Koloft, Koloft is not connected to this machine, or this machine's sshd refuses port forwarding (AllowTcpForwarding)")
  const port = Number(address.port)
  if (!heldByThisUser(port)) return refuse(client, '503 Service Unavailable', "koloft: the Workbench browser's port on this machine is not held by Koloft's ssh connection right now (it dropped); try again once Koloft is connected")
  const browser = net.connect(port, '127.0.0.1')
  open.add(client)
  client.on('close', () => {
    open.delete(client)
    browser.destroy()
  })
  browser.on('error', () => client.destroy())
  let request = 'GET ' + address.pathname + ' HTTP/1.1\\r\\n'
  for (let i = 0; i < req.rawHeaders.length; i += 2) request += req.rawHeaders[i] + ': ' + req.rawHeaders[i + 1] + '\\r\\n'
  browser.write(request + '\\r\\n')
  browser.write(head)
  client.pipe(browser).pipe(client)
})
fs.watchFile(addressFile, { interval: ${LOOKS_FOR_A_NEW_ADDRESS_EVERY_MS} }, () => {
  for (const client of open) client.destroy()
})
for (const signal of ['SIGINT', 'SIGQUIT']) process.on(signal, () => {})
server.listen(0, '127.0.0.1', () => console.log('ws://127.0.0.1:' + server.address().port + '/?' + key))
`

export const workbenchBrowserForMcp = (
  tabId: string
): string => `  ${THIS_TABS_PLAYWRIGHT_OUTPUT.replaceAll('\n', '\n  ')}
  koloft_browser=$({ node "$M/${BROWSER_RELAY_FILE}" "${remoteBrowserAddressFile(tabId)}" </dev/null 2>/dev/null & } | head -n 1)
  if [ -n "$koloft_browser" ]; then
    PLAYWRIGHT_MCP_CDP_ENDPOINT="$koloft_browser"; PLAYWRIGHT_MCP_ALLOW_UNRESTRICTED_FILE_ACCESS=1
    export PLAYWRIGHT_MCP_CDP_ENDPOINT PLAYWRIGHT_MCP_ALLOW_UNRESTRICTED_FILE_ACCESS
  fi
`
