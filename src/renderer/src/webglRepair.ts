import type { WebglAddon } from '@xterm/addon-webgl'

type Entry = {
  addon: WebglAddon
  refresh: () => void
  offMerge: () => void
}

const live = new Map<string, Entry>()
const REPAIR_COALESCE_MS = 50
let repairTimer: ReturnType<typeof setTimeout> | undefined
let pendingAtlasWipe = false

function refreshAll(): void {
  for (const e of live.values()) e.refresh()
}

function armRepair(wipeAtlas: boolean): void {
  pendingAtlasWipe = pendingAtlasWipe || wipeAtlas
  clearTimeout(repairTimer)
  repairTimer = setTimeout(() => {
    const wipe = pendingAtlasWipe
    pendingAtlasWipe = false
    if (wipe) repairAllWebgl()
    else refreshAll()
  }, REPAIR_COALESCE_MS)
}

function onMergeSignal(): void {
  armRepair(false)
}

type SharedAtlas = { pages: { currentRow: { x: number }; canvas: { width: number } }[] }

function sharedAtlasOf(addon: WebglAddon): SharedAtlas | undefined {
  return (addon as unknown as { _renderer?: { _charAtlas?: SharedAtlas } })._renderer?._charAtlas
}

type LinkLayer = { _refreshCharAtlas: (...args: unknown[]) => void }

// PLATFORM§23
const WIDEST_PAGE_OF_AN_ATLAS_WORTH_KEEPING_PX = 2048

// PLATFORM§23
export function keepAtlasThroughResizesUntilItIsHuge(addon: WebglAddon): void {
  const layers = (addon as unknown as { _renderer?: { _renderLayers?: LinkLayer[] } })._renderer
    ?._renderLayers
  for (const layer of layers ?? []) {
    const leaveTheAtlas = layer._refreshCharAtlas.bind(layer)
    layer._refreshCharAtlas = (...args) => {
      const huge = sharedAtlasOf(addon)?.pages.some(
        (p) => p.canvas.width > WIDEST_PAGE_OF_AN_ATLAS_WORTH_KEEPING_PX
      )
      if (huge) leaveTheAtlas(...args)
    }
  }
}

// PLATFORM§20
export function disposeThenReturnGpuMemory(addon: WebglAddon | null, dispose: () => void): void {
  const gl = (addon as unknown as { _renderer?: { _gl?: WebGL2RenderingContext } } | null)
    ?._renderer?._gl
  try {
    dispose()
  } finally {
    try {
      gl?.getExtension('WEBGL_lose_context')?.loseContext()
    } catch {}
  }
}

// PLATFORM§20 PLATFORM§23
export function repairAllWebgl(): void {
  const clearedAtlases = new Set<SharedAtlas>()
  for (const e of live.values()) {
    try {
      const atlas = sharedAtlasOf(e.addon)
      if (atlas && !clearedAtlases.has(atlas)) {
        clearedAtlases.add(atlas)
        atlas.pages[0].currentRow.x = 1
      }
      e.addon.clearTextureAtlas()
    } catch {}
  }
  refreshAll()
}

// PLATFORM§23
export function registerWebglRepair(id: string, addon: WebglAddon, refresh: () => void): void {
  let offMerge = (): void => {}
  try {
    const ev = addon.onRemoveTextureAtlasCanvas
    if (typeof ev === 'function') {
      const d = ev(onMergeSignal)
      offMerge = (): void => d.dispose()
    }
  } catch {}
  live.get(id)?.offMerge()
  live.set(id, { addon, refresh, offMerge })
  armRepair(false)
}

// PLATFORM§23
export function forgetWebglThatLeftItsAtlasAsItWas(id: string): boolean {
  const e = live.get(id)
  if (!e) return false
  e.offMerge()
  live.delete(id)
  return true
}

// PLATFORM§23
export function unregisterWebglRepair(id: string): void {
  if (forgetWebglThatLeftItsAtlasAsItWas(id)) armRepair(true)
}
