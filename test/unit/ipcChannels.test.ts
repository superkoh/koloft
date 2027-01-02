import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { CH } from '@shared/ipcChannels'
import { PLUGINS } from '@plugins/list'
import { ownFilesOfPreload, runtimeImports } from './helpers/preloadFiles'

const SRC = path.join(__dirname, '..', '..', 'src')
const read = (...p: string[]): string => fs.readFileSync(path.join(SRC, ...p), 'utf8')
const INDEX = read('main', 'index.ts')
const CHANNEL_FILES = fs
  .readdirSync(path.join(SRC, 'main'))
  .filter((name) => name.endsWith('Channels.ts'))
  .map((name) => ({ name, text: read('main', name) }))
const MAIN = [INDEX, ...CHANNEL_FILES.map((f) => f.text)].join('\n')
const PRELOAD = read('preload', 'index.ts')
const SANDBOXED_FILES = ['guest.ts', 'extAlias.ts'].map(ownFilesOfPreload)
const SANDBOXED = SANDBOXED_FILES.map((files) =>
  files.map((file) => fs.readFileSync(file, 'utf8')).join('\n')
)
const RENDERER_SIDE = [PRELOAD, ...SANDBOXED].join('\n')

const byPath = new Map<string, string>()
for (const [group, leaves] of Object.entries(CH))
  for (const [key, value] of Object.entries(leaves)) byPath.set(`CH.${group}.${key}`, value)
const TABLE = new Set(byPath.values())

const PRELOAD_SIDE = ['preload', 'plugins', 'shared', 'core'].flatMap((dir) =>
  fs
    .readdirSync(path.join(SRC, dir), { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.tsx?$/.test(name))
    .map((name) => path.join(SRC, dir, name))
)

const filesUnder = (dir: string): string[] =>
  fs.existsSync(dir)
    ? fs
        .readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((d) => d.isFile() && /\.tsx?$/.test(d.name))
        .map((d) => fs.readFileSync(path.join(d.parentPath, d.name), 'utf8'))
    : []
const PLUGIN_PARTS = await Promise.all(
  PLUGINS.map(async (p) => {
    const dir = path.join(SRC, 'plugins', p.id)
    const table = p.channels
      ? (
          (await import(path.join(dir, 'shared', 'ipc.ts'))) as {
            CHANNELS: Record<string, string>
          }
        ).CHANNELS
      : {}
    return {
      id: p.id,
      manifest: p.channels ?? [],
      table,
      main: filesUnder(path.join(dir, 'main')).join('\n'),
      preload: filesUnder(path.join(dir, 'preload')).join('\n')
    }
  })
)
const PLUGIN_CALL = String.raw`\b(?:ipc\.(handle|onEvent|on|push|invoke|sendSync|send|listen)\(\s*([^,)\s]+)|d\.(push)\(\s*(CHANNELS\.\w+)|mainFrame\.(ipc\.once|send)\(\s*(CHANNELS\.\w+))`
const CALL_KIND: Record<string, string> = { onEvent: 'on', sendSync: 'send' }
const CALL_KIND_TO_A_PAGE: Record<string, string> = { 'ipc.once': 'on', send: 'push' }
const pluginCalls = (p: (typeof PLUGIN_PARTS)[number]): { call: string; channel: string }[] =>
  [...`${p.main}\n${p.preload}`.matchAll(new RegExp(PLUGIN_CALL, 'g'))].map((m) => {
    const call = m[1] ?? m[3]
    const named = m[2] ?? m[4] ?? m[6]
    return {
      call: m[5] ? CALL_KIND_TO_A_PAGE[m[5]] : (CALL_KIND[call] ?? call),
      channel: p.table[named.replace(/^CHANNELS\./, '')] ?? named
    }
  })
const fromPlugins = (call: string): string[] =>
  PLUGIN_PARTS.flatMap((p) =>
    pluginCalls(p)
      .filter((c) => c.call === call)
      .map((c) => c.channel)
  )
const PLUGIN_TABLE = PLUGIN_PARTS.flatMap((p) => p.manifest)
const GROUPS = new Set([
  ...Object.keys(CH),
  ...PLUGIN_TABLE.map((channel) => channel.split(':')[0])
])

const QUOTED = String.raw`'(?:${[...GROUPS].join('|')}):[a-zA-Z0-9:-]+'`
const TOKEN = String.raw`(CH\.[a-zA-Z]+\.[a-zA-Z0-9]+|${QUOTED})`
const channelOf = (token: string): string =>
  token.startsWith('CH.') ? (byPath.get(token) ?? token) : token.slice(1, -1)
const tokens = (text: string): string[] =>
  [...text.matchAll(new RegExp(TOKEN, 'g'))].map((m) => channelOf(m[1]))
const channels = (text: string, call: string): Set<string> =>
  new Set([...text.matchAll(new RegExp(`${call}\\(\\s*${TOKEN}`, 'g'))].map((m) => channelOf(m[1])))
const without = (a: Set<string>, b: Set<string>): string[] => [...a].filter((c) => !b.has(c))

const rendererInvokes = new Set([
  ...channels(RENDERER_SIDE, String.raw`ipcRenderer\.invoke`),
  ...fromPlugins('invoke')
])
const rendererSends = new Set([
  ...channels(RENDERER_SIDE, String.raw`ipcRenderer\.(?:send|sendSync)`),
  ...fromPlugins('send')
])
const rendererListens = new Set([
  ...channels(RENDERER_SIDE, String.raw`ipcRenderer\.on`),
  ...fromPlugins('listen')
])
const mainHandles = new Set([
  ...channels(MAIN, String.raw`\bipc(?:Main)?\.handle`),
  ...fromPlugins('handle')
])
const mainOns = new Set([
  ...channels(MAIN, String.raw`\bipc(?:Main)?\.on(?:Event)?`),
  ...fromPlugins('on')
])
const menuMapStart = MAIN.indexOf('const MENU_SHORTCUT_CHANNEL')
const menuMap = MAIN.slice(menuMapStart, MAIN.indexOf('\n}\n', menuMapStart))
const PLUGIN_MAINS = PLUGIN_PARTS.map((p) => p.main).join('\n')
const AGENT_MAINS = filesUnder(path.join(SRC, 'agents')).join('\n')
const mainSends = new Set([
  ...channels(MAIN, 'sendToRenderer'),
  ...channels(AGENT_MAINS, 'sendToRenderer'),
  ...channels(PLUGIN_MAINS, String.raw`\bd\.(?:send|push)`),
  ...(MAIN.includes('sendToRenderer(MENU_SHORTCUT_CHANNEL[') ? tokens(menuMap) : []),
  ...fromPlugins('push')
])

describe('IPC channels', () => {
  it('every channel the renderer invokes has an ipcMain.handle, and every ipcMain.handle is invoked', () => {
    expect(without(rendererInvokes, mainHandles)).toEqual([])
    expect(without(mainHandles, rendererInvokes)).toEqual([])
  })

  it('every channel the renderer sends has an ipcMain.on, and every ipcMain.on has a sender', () => {
    expect(without(rendererSends, mainOns)).toEqual([])
    expect(without(mainOns, rendererSends)).toEqual([])
  })

  it('every channel the renderer listens on is sent by main, and every channel main sends is listened on', () => {
    expect(without(rendererListens, mainSends)).toEqual([])
    expect(without(mainSends, rendererListens)).toEqual([])
  })

  it('every channel in the table is used, and every channel main and the app preload use is in the table', () => {
    const used = new Set([...tokens(MAIN), ...tokens(RENDERER_SIDE)])
    expect(without(TABLE, used)).toEqual([])
    expect(without(new Set([...tokens(MAIN), ...tokens(PRELOAD)]), TABLE)).toEqual([])
  })

  // PLATFORM§6
  it('every channel a sandboxed preload spells out is in the table or a plugin’s', () => {
    const spelled = new Set(SANDBOXED.flatMap(tokens))
    expect(without(spelled, new Set([...TABLE, ...PLUGIN_TABLE]))).toEqual([])
  })

  it('a plugin’s manifest lists exactly the channels its code uses, each through its CHANNELS table', () => {
    for (const p of PLUGIN_PARTS) {
      const manifest = new Set(p.manifest)
      const used = new Set(pluginCalls(p).map((c) => c.channel))
      expect({ [p.id]: without(manifest, used) }).toEqual({ [p.id]: [] })
      expect({ [p.id]: without(used, manifest) }).toEqual({ [p.id]: [] })
    }
  })

  it('main starts every plugin with its IPC, each start registers its plugin’s channels, and the preload hands the window every plugin bridge', () => {
    const BRIDGES = read('plugins', 'bridges.ts')
    const STARTS = read('plugins', 'starts.ts')
    expect(PRELOAD).toMatch(/\.\.\.pluginBridges\(pluginIpc\)/)
    expect(MAIN).toMatch(/startPlugins\(\s*PLUGINS,\s*PLUGIN_STARTS,\s*\{[^}]*ipc: pluginIpc/)
    for (const p of PLUGIN_PARTS.filter((part) => part.manifest.length > 0)) {
      expect(STARTS).toContain(`from './${p.id}/main/start'`)
      const start = read('plugins', p.id, 'main', 'start.ts')
      const registers = [...p.main.matchAll(/export function (register\w*)\(ipc: MainIpc/g)].map(
        (m) => m[1]
      )
      expect({ [p.id]: registers.length > 0 }).toEqual({ [p.id]: true })
      for (const name of registers)
        expect({ [name]: start.includes(`${name}(ipc`) }).toEqual({ [name]: true })
      if (p.preload) expect(BRIDGES).toContain(`from './${p.id}/preload/bridge'`)
    }
  })

  it('main registers the channels of every file that holds some of its own', () => {
    for (const { name, text } of CHANNEL_FILES) {
      const registers = [...text.matchAll(/export function (register\w*)\(ipc: MainIpc/g)]
      expect({ [name]: registers.length > 0 }).toEqual({ [name]: true })
      for (const [, register] of registers)
        expect({ [register]: INDEX.includes(`${register}(pluginIpc,`) }).toEqual({
          [register]: true
        })
    }
  })

  it('a channel has one owner: no plugin names a core channel or another plugin’s', () => {
    const all = [...TABLE, ...PLUGIN_TABLE]
    expect(all.filter((c, i) => all.indexOf(c) !== i)).toEqual([])
  })

  it('main, the app preload and the plugins name every channel through a table, never as a string', () => {
    const quoted = new RegExp(QUOTED, 'g')
    const built = /(sendToRenderer|ipcMain\.\w+|ipcRenderer\.\w+|ipc\.\w+)\(\s*`/
    const pluginCode = PLUGIN_PARTS.flatMap((p) => [p.main, p.preload])
    for (const text of [MAIN, PRELOAD, ...pluginCode]) {
      expect(text.match(quoted)).toBeNull()
      expect(text).not.toMatch(built)
    }
  })

  // PLATFORM§6
  it('the two sandboxed preloads require nothing but electron when they run, so they spell their channels as strings: what else they import is a file beside them that no other preload imports, as a shared one becomes a file their sandbox cannot load', () => {
    for (const files of SANDBOXED_FILES) {
      for (const file of files) {
        const text = fs.readFileSync(file, 'utf8')
        const notBesideIt = runtimeImports(text).filter((from) => !/^\.\/[^/]+$/.test(from))
        expect({ [file]: notBesideIt.filter((from) => from !== 'electron') }).toEqual({
          [file]: []
        })
        expect(text).not.toMatch(/\b(?:require|import)\s*\(/)
      }
      const [entry, ...beside] = files
      expect(runtimeImports(fs.readFileSync(entry, 'utf8'))).toContain('electron')
      const importedElsewhere = PRELOAD_SIDE.filter((file) => !files.includes(file)).flatMap(
        (file) =>
          runtimeImports(fs.readFileSync(file, 'utf8')).map((from) => path.basename(from, '.ts'))
      )
      for (const file of beside) expect(importedElsewhere).not.toContain(path.basename(file, '.ts'))
    }
  })
})
