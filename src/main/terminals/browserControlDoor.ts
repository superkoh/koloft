import net from 'net'

// ADR-0008
export class BrowserControlDoor {
  private server?: net.Server
  private relayPort: number | null = null
  private readonly open = new Set<net.Socket>()

  constructor(private readonly listensOn: (port: number) => void) {}

  leadsTo(relayPort: number | null): void {
    this.relayPort = relayPort
    if (relayPort === null) for (const socket of this.open) socket.destroy()
    else if (this.server) this.tellThePort(this.server)
    else this.listen()
  }

  private listen(): void {
    const server = net.createServer({ noDelay: true }, (from) => this.lead(from))
    this.server = server
    server.on('error', () => (this.server = undefined))
    server.listen(0, '127.0.0.1', () => this.tellThePort(server))
  }

  private tellThePort(server: net.Server): void {
    const address = server.address()
    if (address && typeof address === 'object') this.listensOn(address.port)
  }

  private lead(from: net.Socket): void {
    if (this.relayPort === null) return void from.destroy()
    const to = net.connect({ port: this.relayPort, host: '127.0.0.1', noDelay: true })
    for (const [socket, other] of [
      [from, to],
      [to, from]
    ]) {
      this.open.add(socket)
      socket.on('error', () => {})
      socket.on('close', () => {
        this.open.delete(socket)
        other.destroy()
      })
      socket.pipe(other)
    }
  }
}
