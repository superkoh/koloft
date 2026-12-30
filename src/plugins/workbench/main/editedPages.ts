import { webFrameMain, type WebContents, type WebFrameMain } from 'electron'
import type { WebPages } from './webPages'

// PLATFORM§8
export class EditedPages {
  private frames = new WeakMap<WebContents, Map<number, string>>()

  constructor(pages: WebPages) {
    pages.onEveryTabPage((page) => {
      page.on('did-frame-navigate', (_e, _url, _code, _status, _isMain, processId, routingId) => {
        const frame = webFrameMain.fromId(processId, routingId)
        if (frame) this.frames.get(page)?.delete(frame.frameTreeNodeId)
      })
      page.on('render-process-gone', () => this.frames.delete(page))
    })
  }

  reported(page: WebContents, frame: WebFrameMain | null, holdsAnEdit: boolean): void {
    if (!frame) return
    const edited = this.frames.get(page) ?? new Map<number, string>()
    const teller = `${frame.processId}:${frame.routingId}`
    const lateGoodbyeOfThePageBefore = edited.get(frame.frameTreeNodeId) !== teller
    if (holdsAnEdit) edited.set(frame.frameTreeNodeId, teller)
    else if (!lateGoodbyeOfThePageBefore) edited.delete(frame.frameTreeNodeId)
    this.frames.set(page, edited)
  }

  holdsAnEdit(page: WebContents): boolean {
    const edited = this.frames.get(page)
    return (
      !!edited && page.mainFrame.framesInSubtree.some((frame) => edited.has(frame.frameTreeNodeId))
    )
  }
}
