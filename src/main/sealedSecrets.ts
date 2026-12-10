import { app, safeStorage } from 'electron'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'

export type SealedRead = { found: string } | 'none' | 'unreadable'

const SEALED_FOLDER = 'sealed-secrets'

function fileOf(service: string, account: string): string {
  const name = crypto.createHash('sha256').update(`${service}\0${account}`).digest('hex')
  return path.join(app.getPath('userData'), SEALED_FOLDER, name)
}

// ADR-0001 PLATFORM§84
export async function sealedRead(service: string, account: string): Promise<SealedRead> {
  let sealed: Buffer
  try {
    sealed = await fs.promises.readFile(fileOf(service, account))
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'none' : 'unreadable'
  }
  let opened: { result: string; shouldReEncrypt: boolean }
  try {
    opened = await safeStorage.decryptStringAsync(sealed)
  } catch {
    return 'unreadable'
  }
  if (opened.shouldReEncrypt) await sealedWrite(service, account, opened.result)
  return { found: opened.result }
}

async function onDisk(
  target: string,
  flags: 'w' | 'r',
  work: (handle: fs.promises.FileHandle) => Promise<void>
): Promise<void> {
  const handle = await fs.promises.open(target, flags, 0o600)
  try {
    await work(handle)
    await handle.sync()
  } finally {
    await handle.close()
  }
}

export async function sealedWrite(
  service: string,
  account: string,
  secret: string
): Promise<boolean> {
  const file = fileOf(service, account)
  const tmp = `${file}.${crypto.randomUUID()}.tmp`
  try {
    const sealed = await safeStorage.encryptStringAsync(secret)
    await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    await onDisk(tmp, 'w', (handle) => handle.writeFile(sealed))
    await fs.promises.rename(tmp, file)
    await onDisk(path.dirname(file), 'r', async () => {})
    return true
  } catch {
    await fs.promises.rm(tmp, { force: true }).catch(() => {})
    return false
  }
}

export async function sealedDelete(service: string, account: string): Promise<boolean> {
  try {
    await fs.promises.rm(fileOf(service, account), { force: true })
    return true
  } catch {
    return false
  }
}
