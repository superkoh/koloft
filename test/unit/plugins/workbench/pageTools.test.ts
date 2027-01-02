import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { fileUrlFor, machinePageUrl, previewFileUrl } from '@shared/browserRoute'
import { CH } from '@shared/ipcChannels'
import { formatRemoteKey } from '@shared/remoteKey'
import { CHANNELS } from '../../../../src/plugins/workbench/shared/ipc'

const partition = {}
const guest = { getType: () => 'webview', session: partition }
const pages = new Map<number, unknown>()

vi.mock('electron', () => ({
  app: { on: () => undefined },
  clipboard: { writeText: () => undefined },
  session: { fromPartition: () => partition },
  webContents: { fromId: (id: number) => pages.get(id) ?? guest, getAllWebContents: () => [] }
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

describe('the words selected in a page, for a ✎ comment', () => {
  const PAGE_ID = 31
  const END = { right: 0.5, bottom: 0.25 }
  const WORDS = { said: 'Wait', words: 'Wait', around: { before: '', after: '30s.' } }

  function pageAt(
    url: string,
    over: {
      isTabPage?: boolean
      session?: object
      renamedItselfTo?: string
      loadsOnceAsked?: string
      neverAnswers?: boolean
    } = {}
  ) {
    const asked: string[] = []
    const ipc = new EventEmitter()
    const page = Object.assign(new EventEmitter(), {
      id: PAGE_ID,
      session: over.session ?? partition,
      getURL: () => over.renamedItselfTo ?? url,
      mainFrame: {
        ipc,
        send: (channel: string) => {
          asked.push(channel)
          if (over.loadsOnceAsked) page.emit('did-navigate', {}, over.loadsOnceAsked)
          if (!over.neverAnswers) ipc.emit(CHANNELS.selectedWordsRead, {}, WORDS)
        }
      }
    })
    pages.set(PAGE_ID, page)
    const pushed: unknown[] = []
    const tools = new PageTools({
      push: (channel, news) => {
        pushed.push([channel, news])
        return true
      },
      pages: {
        isTabPage: () => over.isTabPage ?? true,
        onEveryTabPage: (watch: (contents: unknown) => void) => watch(page)
      } as never,
      machineOfTab: () => undefined,
      savePickOn: async () => '',
      savePickOnThisMac: async () => '',
      handsOn: () => undefined,
      underTest: true
    })
    tools.watchLoadedAddresses()
    page.emit('did-navigate', {}, url)
    tools.selectionEnds(page as never, END)
    return { asked, pushed, words: tools.selectedWords(PAGE_ID) }
  }

  it.each([
    ['on this Mac', fileUrlFor('/w/my page.html'), '/w/my page.html'],
    [
      'on another machine',
      machinePageUrl('devbox', '/w/a.htm'),
      formatRemoteKey('devbox', '/w/a.htm')
    ]
  ])(
    'are asked of the preload of an HTML file %s, and come with the path of the file the page shows',
    async (_where, url, path) => {
      const { words, asked, pushed } = pageAt(`${url}?q=1#part`)
      expect(await words).toEqual({ ...WORDS, path })
      expect(asked).toEqual([CHANNELS.readSelectedWords])
      expect(pushed).toEqual([[CHANNELS.selectionEnd, { guestId: PAGE_ID, end: END }]])
    }
  )

  it.each([
    ['a localhost page', 'http://localhost:5173/index.html'],
    ['a web page', 'https://example.com/a.html'],
    ['a file that is no HTML', previewFileUrl('/w/a.pdf')],
    ['a page with no address', 'about:blank']
  ])('are never read from %s, which shows no button either', async (_what, url) => {
    const { words, asked, pushed } = pageAt(url)
    expect(await words).toBeNull()
    expect(asked).toEqual([])
    expect(pushed).toEqual([[CHANNELS.selectionEnd, { guestId: PAGE_ID, end: null }]])
  })

  it('go with the file the page shows once it has answered, and nowhere when that is no HTML file any more', async () => {
    const wordsAfterMovingTo = (loadsOnceAsked: string) =>
      pageAt(fileUrlFor('/w/a.html'), { loadsOnceAsked }).words
    expect(await wordsAfterMovingTo(fileUrlFor('/w/b.html'))).toEqual({
      ...WORDS,
      path: '/w/b.html'
    })
    expect(await wordsAfterMovingTo('https://example.com/a.html')).toBeNull()
  })

  // PLATFORM§108
  it('go with the file the page was loaded from, whatever file a script of the page says it is', async () => {
    const { words } = pageAt(fileUrlFor('/w/a.html'), {
      renamedItselfTo: fileUrlFor('/w/secret.html')
    })
    expect(await words).toEqual({ ...WORDS, path: '/w/a.html' })
  })

  it('end in an error the window can tell the owner of, when the page does not answer', async () => {
    vi.useFakeTimers()
    try {
      const { words } = pageAt(fileUrlFor('/w/a.html'), { neverAnswers: true })
      const failed = expect(words).rejects.toThrow()
      await vi.advanceTimersByTimeAsync(5000)
      await failed
    } finally {
      vi.useRealTimers()
    }
  })

  it('are never read from a page that is no Workbench web tab, or that another part of Koloft shows', async () => {
    for (const over of [{ isTabPage: false }, { session: {} }]) {
      const { words, asked } = pageAt(fileUrlFor('/w/a.html'), over)
      expect(await words).toBeNull()
      expect(asked).toEqual([])
    }
  })
})
