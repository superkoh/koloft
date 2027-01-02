import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import type { StartAsk, StartPick } from '@core/agent/agentsMain'
import { writeWholeInBackground } from './backgroundFile'
import { holdsPass, TAB_PASS_ENV } from './tabPass'

export const PICKED_SECRET_FILE_PREFIX = 'tok-'

const A_SHIM_HAS_TAKEN_OR_DROPPED_ITS_SECRET_WITHIN_MS = 10_000

const NOT_THIS_TABS_PASS = `Koloft could not tell this start comes from its tab: ${TAB_PASS_ENV} is missing here, or is not this tab's.`

export interface PickRequestDeps {
  resumeSessionIdOf(tabId: string): { resumeSessionId?: string } | undefined
  pick(backend: string | undefined, ask: StartAsk): Promise<StartPick>
}

function handPickedSecret(pickDir: string, pickId: string, secret: string): void {
  const file = path.join(pickDir, `${PICKED_SECRET_FILE_PREFIX}${pickId}`)
  const tmp = `${file}.${crypto.randomUUID()}.tmp`
  try {
    fs.writeFileSync(tmp, secret, { mode: 0o600 })
    fs.renameSync(tmp, file)
  } catch {
    fs.rmSync(tmp, { force: true })
    return
  }
  setTimeout(() => {
    try {
      fs.rmSync(file, { force: true })
    } catch {}
  }, A_SHIM_HAS_TAKEN_OR_DROPPED_ITS_SECRET_WITHIN_MS).unref()
}

export function removeSecretsLeftInPicks(pickDir: string): void {
  removeSecretsOlderThanAShimTakes(pickDir)
  setTimeout(
    () => removeSecretsOlderThanAShimTakes(pickDir),
    2 * A_SHIM_HAS_TAKEN_OR_DROPPED_ITS_SECRET_WITHIN_MS
  ).unref()
}

function removeSecretsOlderThanAShimTakes(pickDir: string): void {
  let names: string[]
  try {
    names = fs.readdirSync(pickDir)
  } catch {
    return
  }
  const now = Date.now()
  for (const name of names) {
    if (!name.startsWith(PICKED_SECRET_FILE_PREFIX)) continue
    const full = path.join(pickDir, name)
    try {
      if (now - fs.statSync(full).mtimeMs > A_SHIM_HAS_TAKEN_OR_DROPPED_ITS_SECRET_WITHIN_MS) {
        fs.rmSync(full, { force: true })
      }
    } catch {}
  }
}

export async function answerPickRequest(
  pickDir: string,
  reqName: string,
  raw: unknown,
  deps: PickRequestDeps
): Promise<void> {
  const obj = raw as { tabId?: string; pass?: unknown; backend?: string }
  const tab = obj.tabId ? deps.resumeSessionIdOf(obj.tabId) : undefined
  if (!obj.tabId || !tab) return
  const id = reqName.slice('req-'.length).replace(/\.json$/, '')
  if (!/^[A-Za-z0-9-]+$/.test(id)) return
  const resPath = path.join(pickDir, `res-${id}.json`)
  // ADR-0052
  const { answer, secret } = holdsPass(obj.tabId, obj.pass)
    ? await deps.pick(obj.backend, { tabId: obj.tabId, resumeSessionId: tab.resumeSessionId })
    : { answer: { refused: NOT_THIS_TABS_PASS }, secret: undefined }
  const shimStillWaits = fs.existsSync(path.join(pickDir, reqName))
  if (secret && shimStillWaits) handPickedSecret(pickDir, id, secret)
  try {
    await writeWholeInBackground(resPath, JSON.stringify(answer))
  } catch {}
}
