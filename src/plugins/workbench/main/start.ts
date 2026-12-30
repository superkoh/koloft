import type { MainIpc } from '@core/ipc'
import type { BuildLater, PluginStart } from '@core/pluginStart'
import { HTML_HEADERS, setupBrowserPartition, type BrowserPartitionDeps } from './browserPartition'
import { pushOpenFile, registerChannels } from './channels'
import { fileNotFoundHtml } from './dirListing'
import {
  adoptGuest,
  onExtensionsChanged,
  setupExtensions,
  type ExtensionHost
} from './extensionManager'
import { compositionDone, userIsComposing } from './userComposition'
import { PageDialogs } from './pageDialogs'
import { PageDownloads } from './pageDownloads'
import { PageRouting, type PageRoutingDeps } from './pageRouting'
import { EditedPages } from './editedPages'
import { pagePushes, registerPageChannels } from './pageChannels'
import { pagesInUse, type PagesInUseDeps } from './pagesInUse'
import { PageTools, type PageToolsDeps } from './pageTools'
import { PopupTabs } from './popupTabs'
import { ReaderDocs, type ReaderDocsDeps } from './readerDocs'
import { pickDocsOfEachTurn } from './sessionHooks'
import { SitePermissions, type SitePermissionsDeps } from './sitePermissions'
import { WebPages, type WebPagesDeps } from './webPages'
import { registerWorkbenchCommands } from './workbenchVerbs'

type BuiltHere =
  | 'push'
  | 'pages'
  | 'popupTabs'
  | 'openFile'
  | 'isOverlay'
  | 'takeGesture'
  | 'held'
  | 'modalPages'
  | 'signInWindowOpeners'
  | 'soundedLately'
  | 'holdsAnEdit'

export type WorkbenchPagesDeps = Omit<
  WebPagesDeps & SitePermissionsDeps & PageRoutingDeps & PageToolsDeps & PagesInUseDeps,
  BuiltHere
>

export interface WorkbenchStartDeps {
  pages: WorkbenchPagesDeps
  commands: Parameters<typeof registerWorkbenchCommands>[1]
  readerDocs: ReaderDocsDeps
  channels: Parameters<typeof registerChannels>[1]
}

function buildPages(ipc: MainIpc, d: WorkbenchPagesDeps) {
  const push = ipc.push
  const webPages = new WebPages(d)
  webPages.start()
  const sitePermissions = new SitePermissions({
    ...d,
    push,
    isOverlay: (page) => webPages.isOverlay(page),
    takeGesture: (page) => webPages.takeGesture(page)
  })
  const pageDialogs = new PageDialogs({
    push,
    isOverlay: (page) => webPages.isOverlay(page),
    ownerOf: (page) => webPages.ownerOf(page),
    tabPageBehind: (page) => webPages.tabPageBehind(page)
  })
  const pushOpenRequest = pushOpenFile(ipc)
  const popupTabs = new PopupTabs({ push, mainWindow: d.mainWindow })
  const pageRouting = new PageRouting({
    ...d,
    push,
    pages: webPages,
    popupTabs,
    openFile: pushOpenRequest
  })
  const pageTools = new PageTools({ ...d, push, pages: webPages })
  const editedPages = new EditedPages(webPages)
  const pageDownloads = new PageDownloads({
    push,
    startedFrom: (page) => pageRouting.downloadStartedFrom(page)
  })
  const inUse: PagesInUseDeps = {
    ...d,
    pages: webPages,
    held: () => [...pageDownloads.pagesDownloading(), ...sitePermissions.pagesHeld()],
    modalPages: () => pageDialogs.modalPages(),
    signInWindowOpeners: () => pageRouting.signInWindowOpeners(),
    soundedLately: (page) => pageTools.soundedLately(page),
    holdsAnEdit: (page) => editedPages.holdsAnEdit(page)
  }
  return {
    webPages,
    sitePermissions,
    pageDialogs,
    pageDownloads,
    pageRouting,
    pageTools,
    popupTabs,
    editedPages,
    pagesInUse: () => pagesInUse(inUse),
    pushOpenRequest,
    pushToPages: pagePushes(ipc)
  }
}

export const start: PluginStart<
  WorkbenchStartDeps,
  ReturnType<typeof buildPages> & {
    readerDocs: ReaderDocs
    setUpBrowserPartition: BuildLater<
      Omit<BrowserPartitionDeps, 'permissions' | 'downloads' | 'mayNotLoad'>
    >
    setUpExtensions: BuildLater<Pick<ExtensionHost, 'window'>>
    compositionDone: typeof compositionDone
    userIsComposing: typeof userIsComposing
    fileNotFoundHtml: typeof fileNotFoundHtml
    HTML_HEADERS: typeof HTML_HEADERS
  }
> = ({ commands, moments, ipc }, d) => {
  const pages = buildPages(ipc, d.pages)
  const readerDocs = new ReaderDocs(d.readerDocs)
  registerWorkbenchCommands(commands, d.commands)
  pickDocsOfEachTurn(moments, readerDocs)
  registerPageChannels(ipc, { ...pages, openExternal: d.pages.openExternally })
  registerChannels(ipc, d.channels)
  return {
    ...pages,
    readerDocs,
    setUpBrowserPartition: (later) =>
      setupBrowserPartition({
        ...later,
        permissions: pages.sitePermissions,
        downloads: pages.pageDownloads,
        mayNotLoad: (guestId) => pages.pageRouting.mayNotLoad(guestId)
      }),
    setUpExtensions: ({ window }) => {
      // PLATFORM§15
      setupExtensions({
        window,
        isTabPage: (page) => pages.webPages.isTabPage(page),
        openTab: (url) => pages.pageRouting.openExtensionTab(url),
        ask: (request) => pages.pushToPages.extensionAsks(request)
      })
      pages.webPages.onEveryTabPage(adoptGuest)
      onExtensionsChanged(() => pages.pushToPages.extensionsChanged())
    },
    compositionDone,
    userIsComposing,
    fileNotFoundHtml,
    HTML_HEADERS
  }
}
