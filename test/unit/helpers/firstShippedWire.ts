import path from 'path'
import net from 'net'
import tls from 'tls'

// ADR-0062
export const TEXT = 0
export const MESSAGE = 1
export const HOST_ITSELF = 0

const BOTH_PROVE_THE_KEY = {
  ciphers: 'ECDHE-PSK-CHACHA20-POLY1305',
  minVersion: 'TLSv1.2',
  maxVersion: 'TLSv1.2'
} as const

export type Frame = [kind: number, terminal: number, body: unknown]

export interface FirstShipped {
  heard: Frame[]
  says(...frames: Frame[]): void
  end(): void
}

export const socketAsFirstShipped = (folder: string, hostPid: number): string =>
  path.join(folder, `${hostPid}.sock`)
export const holderFileAsFirstShipped = (folder: string, hostPid: number): string =>
  path.join(folder, `${hostPid}.koloft`)

export const macosStoppedItAsFirstShipped = (folder: string): string =>
  path.join(folder, 'stopped-by-macos')
export const stoppedAtRestAsFirstShipped = (folder: string, tabId: string): string =>
  path.join(folder, `${tabId}.rested`)

export function bytesOf([kind, terminal, body]: Frame): Buffer {
  const text = Buffer.from(kind === TEXT ? (body as string) : JSON.stringify(body), 'utf8')
  const header = Buffer.alloc(9)
  header.writeUInt32BE(text.length, 0)
  header.writeUInt8(kind, 4)
  header.writeUInt32BE(terminal, 5)
  return Buffer.concat([header, text])
}

function readInto(heard: Frame[]): (chunk: Buffer) => void {
  let waiting = Buffer.alloc(0)
  return (chunk) => {
    waiting = Buffer.concat([waiting, chunk])
    while (waiting.length >= 9 && waiting.length >= 9 + waiting.readUInt32BE(0)) {
      const end = 9 + waiting.readUInt32BE(0)
      const [kind, terminal] = [waiting.readUInt8(4), waiting.readUInt32BE(5)]
      const text = waiting.toString('utf8', 9, end)
      heard.push([kind, terminal, kind === TEXT ? text : JSON.parse(text)])
      waiting = waiting.subarray(end)
    }
  }
}

export function koloftAsFirstShipped(folder: string, hostPid: number, key: string): FirstShipped {
  const heard: Frame[] = []
  const link = tls.connect({
    ...BOTH_PROVE_THE_KEY,
    socket: net.connect(socketAsFirstShipped(folder, hostPid)),
    checkServerIdentity: () => undefined,
    pskCallback: () => ({ psk: Buffer.from(key, 'hex'), identity: 'koloft' })
  })
  link.on('error', () => {})
  link.on('data', readInto(heard))
  return {
    heard,
    says: (...frames) => void link.write(Buffer.concat(frames.map(bytesOf))),
    end: () => void link.destroy()
  }
}

export function hostAsFirstShipped(
  folder: string,
  hostPid: number,
  key: string
): Promise<FirstShipped> {
  const heard: Frame[] = []
  let koloft: tls.TLSSocket | undefined
  const server = tls.createServer(
    { ...BOTH_PROVE_THE_KEY, pskCallback: () => Buffer.from(key, 'hex') },
    (link) => {
      koloft = link
      link.on('error', () => {})
      link.on('data', readInto(heard))
    }
  )
  server.on('tlsClientError', () => {})
  return new Promise((resolve) =>
    server.listen(socketAsFirstShipped(folder, hostPid), () =>
      resolve({
        heard,
        says: (...frames) => void koloft!.write(Buffer.concat(frames.map(bytesOf))),
        end: () => {
          koloft?.destroy()
          server.close()
        }
      })
    )
  )
}
