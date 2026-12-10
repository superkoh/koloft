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

// ADR-0001 PLATFORM§83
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
    await fs.promises.writeFile(tmp, sealed, { mode: 0o600 })
    await fs.promises.rename(tmp, file)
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
