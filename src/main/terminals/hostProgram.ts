import net from 'net'
import { serveTerminals } from './serveTerminals'
import { KOLOFTS_FD } from './wire'

process.on('uncaughtException', (error) => console.error(error))

serveTerminals(new net.Socket({ fd: KOLOFTS_FD, readable: true, writable: true }), () =>
  // PLATFORM§27
  process.kill(process.pid, 'SIGKILL')
)
