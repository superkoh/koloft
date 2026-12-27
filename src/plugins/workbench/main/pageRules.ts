import { madeInsideAPage, routeFor } from '@shared/browserRoute'

export function certHostOf(url: string): string {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' ? u.hostname.toLowerCase() : ''
  } catch {
    return ''
  }
}

export function certTrusted(hosts: ReadonlySet<string>, hostname: string): boolean {
  return hostname !== '' && hosts.has(hostname.toLowerCase())
}

export function authPromptFor(
  details: { url: string; isRequestForNavigation: boolean },
  authInfo: { isProxy: boolean; realm: string },
  busy: boolean
): { origin: string; realm: string } | null {
  if (busy || authInfo.isProxy || !details.isRequestForNavigation) return null
  try {
    return { origin: new URL(details.url).origin, realm: authInfo.realm }
  } catch {
    return null
  }
}

// PLATFORM§11
export const GESTURE_WINDOW_MS = 1000

export function gestureFresh(at: number | undefined, now: number): boolean {
  return at !== undefined && now - at <= GESTURE_WINDOW_MS
}

const JS_DIALOG_KINDS = ['alert', 'confirm', 'prompt'] as const
const DIALOG_TEXT_MAX = 1000

function dialogText(value: unknown): string {
  return typeof value === 'string' ? value.slice(0, DIALOG_TEXT_MAX) : ''
}

export function jsDialogFor(
  request: { kind?: unknown; message?: unknown; defaultValue?: unknown },
  frameUrl: string,
  busy: boolean
): {
  kind: (typeof JS_DIALOG_KINDS)[number]
  origin: string
  message: string
  defaultValue: string
} | null {
  if (busy) return null
  const kind = JS_DIALOG_KINDS.find((k) => k === request.kind)
  if (!kind) return null
  let frame: URL
  try {
    frame = new URL(frameUrl)
  } catch {
    return null
  }
  return {
    kind,
    origin: frame.origin === 'null' ? `${frame.protocol}//` : frame.origin,
    message: dialogText(request.message),
    defaultValue: kind === 'prompt' ? dialogText(request.defaultValue) : ''
  }
}

export function standardUserAgent(fallback: string, appName: string): string {
  const app = appName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return fallback
    .replace(new RegExp(`\\s*\\b(?:Electron|${app})/\\S+`, 'gi'), '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

// PLATFORM§14
export function chromeClientHints(ua: string): Record<string, string> | null {
  const major = /Chrome\/(\d+)/.exec(ua)
  if (!major) return null
  const v = major[1]
  const platform = /Windows/.test(ua)
    ? 'Windows'
    : /Mac/.test(ua)
      ? 'macOS'
      : /(Linux|X11|CrOS)/.test(ua)
        ? 'Linux'
        : 'Unknown'
  return {
    'Sec-CH-UA': `"Not;A=Brand";v="8", "Chromium";v="${v}", "Google Chrome";v="${v}"`,
    'Sec-CH-UA-Mobile': '?0',
    'Sec-CH-UA-Platform': `"${platform}"`
  }
}

// PLATFORM§13
export function isAttachmentResponse(headers: Record<string, string | string[]>): boolean {
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() !== 'content-disposition') continue
    const values = Array.isArray(value) ? value : [value]
    if (values.some((v) => /^\s*attachment\s*(;|$)/i.test(String(v)))) return true
  }
  return false
}

export type GuestMenuAction = 'copy-link' | 'open-link' | 'save-image'

export interface GuestMenuEntry {
  action: GuestMenuAction
  label: string
  target: string
}

function opensInNewTab(link: string, downloadsAs: string, inTheOverlay: boolean): boolean {
  if (madeInsideAPage(link)) return !inTheOverlay && !downloadsAs
  const decision = routeFor(link, 'user')
  return decision.dest === 'browser' && !decision.target.toLowerCase().startsWith('file:')
}

export function guestMenuItems(
  params: {
    linkURL: string
    srcURL: string
    mediaType: string
    suggestedFilename: string
  },
  inTheOverlay: boolean
): GuestMenuEntry[] {
  const items: GuestMenuEntry[] = []
  if (params.linkURL) {
    items.push({ action: 'copy-link', label: 'Copy Link', target: params.linkURL })
    if (opensInNewTab(params.linkURL, params.suggestedFilename, inTheOverlay)) {
      items.push({ action: 'open-link', label: 'Open Link in New Tab', target: params.linkURL })
    }
  }
  if (params.mediaType === 'image' && params.srcURL) {
    items.push({ action: 'save-image', label: 'Save Image', target: params.srcURL })
  }
  return items
}
