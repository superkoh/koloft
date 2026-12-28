import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { previewFileUrl } from '@shared/browserRoute'
import { CH } from '@shared/ipcChannels'

const partition = {}
const guest = { getType: () => 'webview', session: partition }

vi.mock('electron', () => ({
  app: { on: () => undefined },
  clipboard: { writeText: () => undefined },
  session: { fromPartition: () => partition },
  webContents: { fromId: () => guest, getAllWebContents: () => [] }
}))

vi.mock('../../../../src/plugins/workbench/main/elementPick', () => ({
  pickElement: async () => ({ pictureFailed: 'the page went blank', png: Buffer.from('png') }),
  pickText: (_picked: unknown, picture: string | null) => `picture: ${picture}`,
  stopPick: () => undefined
}))

const { PageTools } = await import('../../../../src/plugins/workbench/main/pageTools')

async function toastsOfAPick(machine: string | undefined): Promise<unknown[]> {
  const toasts: unknown[] = []
  const tools = new PageTools({
    push: (_channel, text) => {
      toasts.push(text)
      return true
    },
    pages: { isTabPage: () => true } as never,
    machineOfTab: () => machine,
    savePickOn: async () => {
      throw new Error('no room left')
    },
    savePickOnThisMac: async () => {
      throw new Error('no room left')
    },
    handsOn: () => undefined,
    underTest: true
  })
  await tools.pick(7, 'tab-1')
  return toasts
}

describe('what the owner reads when a picked element has no picture, pinned so that moving it changes no character', () => {
  it('on this Mac', async () => {
    expect(await toastsOfAPick(undefined)).toEqual([
      'The picture of the element could not be taken: the page went blank',
      'The picture of the element could not be saved: no room left'
    ])
  })

  it('in a tab on another machine', async () => {
    expect(await toastsOfAPick('devbox')).toEqual([
      'The picture of the element could not be taken: the page went blank',
      'The picture of the element could not be copied to devbox: no room left'
    ])
  })
})

function commandFOn(url: string): { keptFromThePage: boolean; sentToKoloft: unknown[] } {
  const page = Object.assign(new EventEmitter(), { getURL: () => url })
  const sentToKoloft: unknown[] = []
  new PageTools({
    push: (channel) => {
      sentToKoloft.push(channel)
      return true
    },
    pages: { onEveryTabPage: (watch: (contents: unknown) => void) => watch(page) } as never,
    machineOfTab: () => undefined,
    savePickOn: async () => '',
    savePickOnThisMac: async () => '',
    handsOn: () => undefined,
    underTest: true
  }).watchKeys()

  let keptFromThePage = false
  const event = { preventDefault: () => (keptFromThePage = true) }
  page.emit('before-input-event', event, { type: 'keyDown', key: 'f', meta: true })
  if (!keptFromThePage)
    page.emit('input-event', {}, { type: 'rawKeyDown', key: 'f', modifiers: ['meta'] })
  return { keptFromThePage, sentToKoloft }
}

it("⌘F in a PDF open in the Workbench goes to the PDF's own find, and in a web page to Koloft's", () => {
  expect(commandFOn(`${previewFileUrl('/w/a.pdf')}?view=3`)).toEqual({
    keptFromThePage: false,
    sentToKoloft: []
  })
  expect(commandFOn('https://example.com/report')).toEqual({
    keptFromThePage: true,
    sentToKoloft: [CH.shortcut.find]
  })
})
