export interface GuestPage {
  url(): string
  run(script: string): Promise<unknown>
  reload(): Promise<void>
}

export const PAGE_CAPTURE_STILL_ATTACHED =
  'koloft: run "playwright-cli close" first. Koloft reads the token only while no tool is attached to the browser, so the token never shows in a snapshot.'

export type PageCaptureOutcome<R> =
  | { status: 'attached' }
  | { status: 'no-page' }
  | { status: 'no-secret' }
  | { status: 'captured'; result: R }

export async function captureSecretFromPage<R>(
  pages: readonly GuestPage[],
  attached: boolean,
  urlPattern: RegExp,
  script: string,
  save: (rawSecret: string) => Promise<R>
): Promise<PageCaptureOutcome<R>> {
  if (attached) return { status: 'attached' }
  const page = pages.find((p) => urlPattern.test(p.url()))
  if (!page) return { status: 'no-page' }
  const raw = await page.run(script).catch(() => '')
  const reloaded = page.reload().catch(() => undefined)
  if (typeof raw !== 'string' || !raw.trim()) {
    await reloaded
    return { status: 'no-secret' }
  }
  const result = await save(raw)
  await reloaded
  return { status: 'captured', result }
}

export type PageReloadOutcome = 'attached' | 'no-page' | 'reloaded'

export async function reloadMatchingPages(
  pages: readonly GuestPage[],
  attached: boolean,
  urlPattern: RegExp
): Promise<PageReloadOutcome> {
  if (attached) return 'attached'
  const matching = pages.filter((p) => urlPattern.test(p.url()))
  if (matching.length === 0) return 'no-page'
  await Promise.all(matching.map((p) => p.reload()))
  return 'reloaded'
}
