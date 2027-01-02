import { afterEach, describe, it, expect, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import { ownFilesOfPreload } from './helpers/preloadFiles'

const SRC = path.join(__dirname, '..', '..', 'src')
const GUEST = ownFilesOfPreload('guest.ts')
const MAIN = path.join(SRC, 'main', 'index.ts')
const PARTITION = path.join(SRC, 'plugins', 'workbench', 'main', 'browserPartition.ts')

function pluginMains(): string[] {
  const plugins = path.join(SRC, 'plugins')
  return fs
    .readdirSync(plugins, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(plugins, d.name, 'main')))
    .flatMap((d) =>
      fs
        .readdirSync(path.join(plugins, d.name, 'main'))
        .filter((f) => f.endsWith('.ts'))
        .map((f) => code(path.join(plugins, d.name, 'main', f)))
    )
}

function code(file: string): string {
  return fs
    .readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
}

describe('the guest preload', () => {
  it('exposes nothing to the page: no bridged object, no node, no app IPC', () => {
    const src = GUEST.map(code).join('\n')
    expect(src).not.toMatch(/exposeInMainWorld|exposeInIsolatedWorld/)
    expect(src).not.toMatch(/\brequire\s*\(/)
    expect(src).not.toMatch(/\bprocess\b/)
    expect(src).not.toMatch(/webFrame|shell|clipboard/)
  })

  it('hands the page’s own scripts two functions, the dialog and the undecided permission, and never the one that reads the selected words', () => {
    const src = GUEST.map(code).join('\n')
    expect(src.match(/executeInMainWorld/g)).toHaveLength(1)
    expect(src.match(/^ {2}args: .*$/gm)).toEqual(['  args: [ask, undecided]'])
  })

  it('speaks eleven channels and no others: the dialog, the undecided permission, the refused link, the background open, the bare word that the user edited something, the word the user is typing, the input method someone needs back, the input method to hand back, where the selected words end, the question which words are selected, the answer to it', () => {
    const src = GUEST.map(code).join('\n')
    expect(src.match(/ipcRenderer\.\w+/g)).toEqual([
      'ipcRenderer.sendSync',
      'ipcRenderer.sendSync',
      'ipcRenderer.send',
      'ipcRenderer.send',
      'ipcRenderer.send',
      'ipcRenderer.send',
      'ipcRenderer.send',
      'ipcRenderer.on',
      'ipcRenderer.send',
      'ipcRenderer.on',
      'ipcRenderer.send'
    ])
    expect(src.match(/'browser:[^']+'/g)).toEqual([
      "'browser:js-dialog'",
      "'browser:permission-undecided'",
      "'browser:link-blocked'",
      "'browser:open-background'",
      "'browser:page-edited'",
      "'browser:user-composing'",
      "'browser:input-method-back-needed'",
      "'browser:take-input-method-back'",
      "'browser:selection-end'",
      "'browser:read-selected-words'",
      "'browser:selected-words-read'"
    ])
  })

  it('is registered on the browser partition alone, once', () => {
    const main = code(MAIN)
    const mainSide = [main, ...pluginMains()].join('\n')
    expect(main).not.toMatch(/registerPreloadScript/)
    const partition = code(PARTITION)
    expect(partition.match(/registerPreloadScript/g)).toHaveLength(1)
    const partitionSetup = partition.slice(partition.indexOf('function setupBrowserPartition'))
    expect(partitionSetup).toMatch(/registerPreloadScript\(\{[^}]*filePath: d\.guestPreload/)
    expect(mainSide.match(/preload\/guest\.js/g)).toHaveLength(1)
    const handedIn = main.slice(main.indexOf('setUpBrowserPartition({'))
    expect(handedIn.slice(0, handedIn.indexOf('})'))).toContain(
      "guestPreload: path.join(__dirname, '../preload/guest.js')"
    )
  })
})

describe('what the guest preload tells of the words selected in a page', () => {
  const sent: [string, unknown][] = []
  const heard = new Map<string, () => void>()
  vi.doMock('electron', () => ({
    contextBridge: { executeInMainWorld: () => undefined },
    ipcRenderer: {
      on: (channel: string, fn: () => void) => heard.set(channel, fn),
      send: (channel: string, news: unknown) => sent.push([channel, news])
    }
  }))

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  async function ownerSelectsWordsIn(protocol: string, top: unknown): Promise<void> {
    sent.length = 0
    heard.clear()
    const listeners = new Map<string, () => void>()
    const insideAWebComponent = { getRootNode: () => ({}) }
    const globals = {
      top,
      location: { protocol },
      document: { addEventListener: () => undefined, activeElement: null },
      innerWidth: 400,
      innerHeight: 200,
      addEventListener: (type: string, fn: () => void) => listeners.set(type, fn),
      requestAnimationFrame: (fn: () => void) => fn(),
      getSelection: () => ({
        isCollapsed: false,
        rangeCount: 1,
        toString: () => 'some words',
        getRangeAt: () => ({
          commonAncestorContainer: insideAWebComponent,
          getClientRects: () => [{ right: 100, top: 30, bottom: 50, width: 90 }]
        })
      })
    }
    for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value)
    await import('../../src/preload/guest')
    listeners.get('selectionchange')?.()
    heard.get('browser:read-selected-words')?.()
  }

  it.each(['file:', 'koloft-machine:'])(
    'a %s page first takes back what the page before it left, then says where the words end, and the words only when asked',
    async (protocol) => {
      await ownerSelectsWordsIn(protocol, globalThis)
      expect(sent).toEqual([
        ['browser:selection-end', null],
        ['browser:selection-end', { right: 0.25, bottom: 0.25 }],
        ['browser:selected-words-read', { said: 'some words', words: 'somewords', around: null }]
      ])
    }
  )

  it.each(['http:', 'https:'])('an %s page only takes back what was left', async (protocol) => {
    await ownerSelectsWordsIn(protocol, globalThis)
    expect(sent).toEqual([['browser:selection-end', null]])
    expect(heard.has('browser:read-selected-words')).toBe(false)
  })

  it('a frame inside a page says nothing and answers nothing', async () => {
    await ownerSelectsWordsIn('file:', {})
    expect(sent).toEqual([])
    expect(heard.has('browser:read-selected-words')).toBe(false)
  })
})
