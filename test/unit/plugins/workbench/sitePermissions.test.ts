import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  session: { fromPartition: () => ({}) }
}))

const { SitePermissions } = await import('../../../../src/plugins/workbench/main/sitePermissions')
const { CHANNELS } = await import('../../../../src/plugins/workbench/shared/ipc')

function refusedNotesFor(overlay: boolean): unknown[] {
  const pushed: unknown[] = []
  const permissions = new SitePermissions({
    push: (channel, payload) => {
      if (channel === CHANNELS.permissionRefused) pushed.push(payload)
      return true
    },
    isOverlay: () => overlay,
    takeGesture: () => false,
    openExternally: () => undefined,
    allowFullscreen: () => undefined
  })
  const answer = vi.fn()
  permissions.request({ id: 7 } as never, 'media', answer, {
    requestingUrl: 'https://meet.example/room',
    isMainFrame: true,
    mediaTypes: []
  })
  expect(answer).toHaveBeenCalledWith(false)
  return pushed
}

describe('SitePermissions — a request Koloft refuses on its own', () => {
  it('a Workbench page that asks to share the screen is refused with a note for its Workbench', () => {
    expect(refusedNotesFor(false)).toEqual([
      { origin: 'https://meet.example', permission: 'display-capture', guestId: 7 }
    ])
  })

  it('an overlay page that asks to share the screen is refused with no note, since no Workbench holds it', () => {
    expect(refusedNotesFor(true)).toEqual([])
  })
})
