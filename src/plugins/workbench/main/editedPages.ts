import { webFrameMain, type WebContents, type WebFrameMain } from 'electron'
import type { WebPages } from './webPages'

// PLATFORM§8
export class EditedPages {
  private frames = new WeakMap<WebContents, Set<number>>()

  constructor(pages: WebPages) {
    pages.onEveryTabPage((page) => {
      page.on('did-frame-navigate', (_e, _url, _code, _status, _isMain, processId, routingId) => {
        const frame = webFrameMain.fromId(processId, routingId)
        if (frame) this.frames.get(page)?.delete(frame.frameTreeNodeId)
      })
      page.on('render-process-gone', () => this.frames.delete(page))
    })
  }

  edited(page: WebContents, frame: WebFrameMain | null): void {
    if (!frame) return
    this.frames.set(page, (this.frames.get(page) ?? new Set()).add(frame.frameTreeNodeId))
  }

  holdsAnEdit(page: WebContents): boolean {
    const edited = this.frames.get(page)
    return (
      !!edited && page.mainFrame.framesInSubtree.some((frame) => edited.has(frame.frameTreeNodeId))
    )
  }
}
