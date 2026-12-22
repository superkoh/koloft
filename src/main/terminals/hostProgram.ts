import net from 'net'
import { serveTerminals } from './serveTerminals'
import { KOLOFTS_FD } from './koloftsFd'

process.on('uncaughtException', (error) => console.error(error))

serveTerminals(new net.Socket({ fd: KOLOFTS_FD, readable: true, writable: true }), () =>
  process.exit(0)
)
