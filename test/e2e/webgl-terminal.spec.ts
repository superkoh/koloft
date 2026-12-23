import fs from 'fs'
import type { Page } from '@playwright/test'
import { test, expect } from './helpers/app'
import {
  centerTerm,
  clickAppMenuItem,
  launchWithWebGL,
  openSessionTerminal,
  rowTitled,
  setNextSessionTitle,
  shownCenterTerm,
  startSessionIn,
  switchToRow,
  termIds,
  wipeGlyphTexturesTheWayTheGpuLosesThem,
  writeTo
} from './helpers/p1'
import { WORKBENCH } from './helpers/workbench'

async function expectDrawnByWebGL(page: Page, tabId: string): Promise<void> {
  const hasGlyphAtlas = await page.evaluate((id) => {
    const t = (window as unknown as { __koloftTerms: Record<string, unknown> }).__koloftTerms[
      id
    ] as {
      _core?: { _renderService?: { _renderer?: { value?: { _charAtlas?: unknown } } } }
    }
    return !!t?._core?._renderService?._renderer?.value?._charAtlas
  }, tabId)
  expect(hasGlyphAtlas, `${tabId} draws through the WebGL glyph atlas`).toBe(true)
}

async function idsDrawnByWebGL(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const terms = (window as unknown as { __koloftTerms: Record<string, unknown> }).__koloftTerms
    return Object.keys(terms).filter(
      (id) =>
        !!(
          terms[id] as {
            _core?: { _renderService?: { _renderer?: { value?: { _charAtlas?: unknown } } } }
          }
        )._core?._renderService?._renderer?.value?._charAtlas
    )
  })
}

async function pixelsOf(page: Page, tabId: string): Promise<Buffer> {
  const box = await page.evaluate((id) => {
    ;(document.activeElement as HTMLElement | null)?.blur()
    const el = (window as unknown as { __koloftTerms: Record<string, { element?: HTMLElement }> })
      .__koloftTerms[id]?.element
    const r = el?.getBoundingClientRect()
    return r && r.width > 0 && r.height > 0
      ? { x: r.x, y: r.y, width: r.width, height: r.height }
      : null
  }, tabId)
  if (!box) throw new Error(`${tabId} is not on screen`)
  return page.screenshot({ clip: box })
}

const INK_BLOCK_PX = 8
const INK_LUMINANCE_ABOVE_THE_DARK_BACKGROUND = 128
const REDRAWN_GLYPHS_MAY_SHIFT_A_FEW_BLOCKS = 0.05

interface Picture {
  png: Buffer
  ink: string
  rowInk: number[]
}

async function pictureOf(page: Page, tabId: string): Promise<Picture> {
  const png = await pixelsOf(page, tabId)
  const { ink, rowInk } = await page.evaluate(
    async ({ b64, id, block, luminance }) => {
      const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob()
      const bmp = await createImageBitmap(blob)
      const canvas = new OffscreenCanvas(bmp.width, bmp.height)
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(bmp, 0, 0)
      const { data, width, height } = ctx.getImageData(0, 0, bmp.width, bmp.height)
      const rows = (window as unknown as { __koloftTerms: Record<string, { rows: number }> })
        .__koloftTerms[id].rows
      const bw = Math.ceil(width / block)
      const bh = Math.ceil(height / block)
      const blocks = new Uint8Array(bw * bh)
      const rowInk = new Array<number>(rows).fill(0)
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4
          if (0.3 * data[i] + 0.59 * data[i + 1] + 0.11 * data[i + 2] <= luminance) continue
          blocks[Math.floor(y / block) * bw + Math.floor(x / block)] = 1
          rowInk[Math.min(rows - 1, Math.floor((y * rows) / height))]++
        }
      }
      return { ink: blocks.join(''), rowInk }
    },
    {
      b64: png.toString('base64'),
      id: tabId,
      block: INK_BLOCK_PX,
      luminance: INK_LUMINANCE_ABOVE_THE_DARK_BACKGROUND
    }
  )
  return { png, ink, rowInk }
}

function inkDifference(a: Picture, b: Picture): number {
  let inked = 0
  let differing = 0
  for (let i = 0; i < a.ink.length; i++) {
    if (a.ink[i] === '1' || b.ink[i] === '1') inked++
    if (a.ink[i] !== b.ink[i]) differing++
  }
  return inked === 0 || a.ink.length !== b.ink.length ? 1 : differing / inked
}

async function settledPictureOf(page: Page, tabId: string): Promise<Picture> {
  let last: Picture | null = null
  await expect
    .poll(async () => {
      const now = await pictureOf(page, tabId).catch(() => null)
      const same = !!now && !!last && now.ink === last.ink
      last = now
      return same
    })
    .toBe(true)
  return last!
}

async function expectSamePictureAgain(page: Page, tabId: string, before: Picture): Promise<void> {
  let now: Picture | null = null
  try {
    await expect
      .poll(async () => {
        now = await pictureOf(page, tabId).catch(() => null)
        return !!now && inkDifference(now, before) <= REDRAWN_GLYPHS_MAY_SHIFT_A_FEW_BLOCKS
      })
      .toBe(true)
  } catch (e) {
    fs.writeFileSync(test.info().outputPath('before.png'), before.png)
    if (now) fs.writeFileSync(test.info().outputPath('after.png'), (now as Picture).png)
    throw e
  }
}

async function viewportRowOf(page: Page, tabId: string, needle: string): Promise<number> {
  return page.evaluate(
    ({ id, needle }) => {
      const t = (
        window as unknown as {
          __koloftTerms: Record<
            string,
            {
              rows: number
              buffer: {
                active: {
                  viewportY: number
                  getLine(i: number): { translateToString(): string } | undefined
                }
              }
            }
          >
        }
      ).__koloftTerms[id]
      const b = t.buffer.active
      for (let r = 0; r < t.rows; r++) {
        if (
          b
            .getLine(b.viewportY + r)
            ?.translateToString()
            .includes(needle)
        )
          return r
      }
      return -1
    },
    { id: tabId, needle }
  )
}

const CJK_FIRST = 0x4e00
const CJK_COUNT_THAT_FILLS_SEVERAL_ATLAS_PAGES = 4000
const ANSI_COLOURS = [31, 32, 33, 34, 35, 36]

function cjkColorStorm(): string {
  let s = ''
  for (const c of ANSI_COLOURS) {
    s += `\x1b[${c}m`
    for (let i = 0; i < CJK_COUNT_THAT_FILLS_SEVERAL_ATLAS_PAGES; i++) {
      s += String.fromCodePoint(CJK_FIRST + i)
    }
  }
  return s + '\x1b[0m'
}

const CJK_FIRST_OF_THE_SHELL = 0x6e00
const ROWS_LEFT_FOR_WHAT_THE_PROGRAM_PRINTS_BELOW = 16
const LATE_REDRAW_SETTLE_MS = 300
const RED_GREEN_BLUE_SUM_ABOVE_THE_DARK_BACKGROUND = 96
const CHARACTER_IS_WRONG_ONCE_THIS_SHARE_OF_ITS_INK_DIFFERS = 0.3

interface ChineseText {
  tabId: string
  characters: string
  perRow: number
  rows: number
  png: Buffer
}

function colsOf(page: Page, tabId: string): Promise<number> {
  return page.evaluate(
    (id) =>
      (window as unknown as { __koloftTerms: Record<string, { cols: number }> }).__koloftTerms[id]
        .cols,
    tabId
  )
}

async function countOfTermsOnTheAtlasOf(page: Page, tabId: string): Promise<number> {
  return page.evaluate((id) => {
    const terms = (window as unknown as { __koloftTerms: Record<string, any> }).__koloftTerms
    const atlasOf = (t: any): unknown => t._core._renderService._renderer.value?._charAtlas
    const atlas = atlasOf(terms[id])
    return atlas ? Object.values(terms).filter((t) => atlasOf(t) === atlas).length : 0
  }, tabId)
}

async function countCharactersDrawnIntoAnyAtlas(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as {
      __koloftTerms: Record<string, any>
      __timesDrawn: Record<string, number>
    }
    const atlas = Object.values(w.__koloftTerms)
      .map((t) => t._core._renderService._renderer.value?._charAtlas)
      .find(Boolean)
    const proto = Object.getPrototypeOf(atlas)
    const draw = proto._drawToCache
    w.__timesDrawn = {}
    proto._drawToCache = function (codeOrChars: number | string, ...rest: unknown[]) {
      const c = typeof codeOrChars === 'number' ? String.fromCodePoint(codeOrChars) : codeOrChars
      w.__timesDrawn[c] = (w.__timesDrawn[c] ?? 0) + 1
      return draw.call(this, codeOrChars, ...rest)
    }
  })
}

async function charactersNotDrawnExactlyOnce(page: Page, text: ChineseText): Promise<number> {
  return page.evaluate((characters) => {
    const times = (window as unknown as { __timesDrawn: Record<string, number> }).__timesDrawn
    return [...characters].filter((c) => times[c] !== 1).length
  }, text.characters)
}

async function shotOfText(
  page: Page,
  { tabId, perRow, rows }: Omit<ChineseText, 'png'>
): Promise<Buffer> {
  const clip = await page.evaluate(
    ({ id, perRow, rows }) => {
      const t = (
        window as unknown as {
          __koloftTerms: Record<string, { cols: number; rows: number; element: HTMLElement }>
        }
      ).__koloftTerms[id]
      const r = t.element.querySelector('.xterm-screen')!.getBoundingClientRect()
      return {
        x: Math.round(r.x),
        y: Math.round(r.y),
        width: Math.floor((r.width / t.cols) * 2 * perRow),
        height: Math.floor((r.height / t.rows) * rows)
      }
    },
    { id: tabId, perRow, rows }
  )
  return page.screenshot({ clip })
}

async function wrongCharacters(page: Page, text: ChineseText, now: Buffer): Promise<number> {
  return page.evaluate(
    async ({ before, now, perRow, rows, background, wrongShare }) => {
      const read = async (b64: string): Promise<ImageData> => {
        const bmp = await createImageBitmap(
          await (await fetch(`data:image/png;base64,${b64}`)).blob()
        )
        const ctx = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d')!
        ctx.drawImage(bmp, 0, 0)
        return ctx.getImageData(0, 0, bmp.width, bmp.height)
      }
      const [a, b] = [await read(before), await read(now)]
      if (a.width !== b.width || a.height !== b.height) return perRow * rows
      const ink = (d: ImageData, i: number): number =>
        Math.max(0, d.data[i] + d.data[i + 1] + d.data[i + 2] - background)
      const all = new Array<number>(perRow * rows).fill(0)
      const differing = new Array<number>(perRow * rows).fill(0)
      for (let y = 0; y < a.height; y++) {
        for (let x = 0; x < a.width; x++) {
          const i = (y * a.width + x) * 4
          const cell =
            Math.floor((y * rows) / a.height) * perRow + Math.floor((x * perRow) / a.width)
          all[cell] += Math.max(ink(a, i), ink(b, i))
          differing[cell] += Math.abs(ink(a, i) - ink(b, i))
        }
      }
      return all.filter((n, cell) => n === 0 || differing[cell] / n > wrongShare).length
    },
    {
      before: text.png.toString('base64'),
      now: now.toString('base64'),
      perRow: text.perRow,
      rows: text.rows,
      background: RED_GREEN_BLUE_SUM_ABOVE_THE_DARK_BACKGROUND,
      wrongShare: CHARACTER_IS_WRONG_ONCE_THIS_SHARE_OF_ITS_INK_DIFFERS
    }
  )
}

async function fillWithChinese(page: Page, tabId: string, first: number): Promise<ChineseText> {
  const size = await page.evaluate((id) => {
    const t = (
      window as unknown as { __koloftTerms: Record<string, { cols: number; rows: number }> }
    ).__koloftTerms[id]
    return { cols: t.cols, rows: t.rows }
  }, tabId)
  const perRow = Math.floor(size.cols / 2) - 1
  const rows = size.rows - ROWS_LEFT_FOR_WHAT_THE_PROGRAM_PRINTS_BELOW
  const lines = Array.from({ length: rows }, (_, row) =>
    String.fromCodePoint(...Array.from({ length: perRow }, (_, i) => first + row * perRow + i))
  )
  await writeTo(
    page,
    tabId,
    '\x1b[2J\x1b[H' +
      lines
        .map((line, row) => `\x1b[${ANSI_COLOURS[row % ANSI_COLOURS.length]}m${line}\x1b[0m\r\n`)
        .join('')
  )
  const text: ChineseText = {
    tabId,
    characters: lines.join(''),
    perRow,
    rows,
    png: Buffer.alloc(0)
  }
  await expect.poll(() => charactersNotDrawnExactlyOnce(page, text)).toBe(0)
  await expect
    .poll(async () => {
      text.png = await shotOfText(page, text)
      return wrongCharacters(page, text, await shotOfText(page, text))
    })
    .toBe(0)
  return text
}

async function expectSameCharactersOnScreen(
  page: Page,
  text: ChineseText,
  press: string
): Promise<void> {
  const now = await shotOfText(page, text)
  const wrong = await wrongCharacters(page, text, now)
  if (wrong > 0) {
    fs.writeFileSync(test.info().outputPath('before.png'), text.png)
    fs.writeFileSync(test.info().outputPath('after.png'), now)
  }
  expect(wrong, `characters blank or scrambled: ${press}`).toBe(0)
}

// PLATFORM§20
async function loseTheDrawingBufferUntilTheCanvasIsResizedOnScreen(
  page: Page,
  tabId: string
): Promise<void> {
  await page.evaluate((id) => {
    const t = (window as unknown as { __koloftTerms: Record<string, any> }).__koloftTerms[id]
    const gl = t._core._renderService._renderer.value._gl as WebGL2RenderingContext
    const canvas = gl.canvas as HTMLCanvasElement
    const width = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'width')!
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.scissor(0, 0, 0, 0)
    gl.enable(gl.SCISSOR_TEST)
    Object.defineProperty(canvas, 'width', {
      configurable: true,
      get: () => width.get!.call(canvas),
      set: (px: number) => {
        width.set!.call(canvas, px)
        if (canvas.clientWidth > 0) gl.disable(gl.SCISSOR_TEST)
      }
    })
  }, tabId)
}

test.describe('the WebGL terminal users run (the suite otherwise draws with the DOM renderer): common moves leave it drawn, judged by where its screenshot has ink', () => {
  test('switching to another session and back shows the same picture when nothing changed, and the new line when one arrived while it was hidden', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const { app, page } = await launchWithWebGL(env)
    try {
      setNextSessionTitle(env, 'S1')
      await startSessionIn(page, 'ws-a')
      const [s1] = await termIds(page)
      setNextSessionTitle(env, 'S2')
      await startSessionIn(page, 'ws-a')
      await expectDrawnByWebGL(page, s1)

      await rowTitled(page, 'S1').click()
      await expect(rowTitled(page, 'S1')).toHaveClass(/active/)
      await writeTo(page, s1, '\r\nwebgl-before-switch\r\n')
      const before = await settledPictureOf(page, s1)

      await rowTitled(page, 'S2').click()
      await expect(rowTitled(page, 'S2')).toHaveClass(/active/)
      await rowTitled(page, 'S1').click()
      await expect(rowTitled(page, 'S1')).toHaveClass(/active/)
      await expectSamePictureAgain(page, s1, before)

      await rowTitled(page, 'S2').click()
      await expect(rowTitled(page, 'S2')).toHaveClass(/active/)
      await writeTo(page, s1, 'webgl-written-while-hidden\r\n')
      await rowTitled(page, 'S1').click()
      await expect(rowTitled(page, 'S1')).toHaveClass(/active/)
      const row = await viewportRowOf(page, s1, 'webgl-written-while-hidden')
      expect(row).toBeGreaterThanOrEqual(0)
      const after = await settledPictureOf(page, s1)
      expect(after.rowInk[row]).toBeGreaterThan(2 * before.rowInk[row])
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('a session terminal left behind three newer ones loses its WebGL context instead of waiting for garbage collection, and shown again draws the same picture through WebGL', async ({
    env
  }) => {
    test.setTimeout(240_000)
    const { app, page } = await launchWithWebGL(env)
    try {
      setNextSessionTitle(env, 'S1')
      await startSessionIn(page, 'ws-a')
      const [s1] = await termIds(page)
      await expectDrawnByWebGL(page, s1)
      await writeTo(page, s1, '\r\nwebgl-before-handing-back 中文\r\n')
      const before = await settledPictureOf(page, s1)
      await page.evaluate((id) => {
        const t = (window as unknown as { __koloftTerms: Record<string, unknown> }).__koloftTerms[
          id
        ] as { _core: { _renderService: { _renderer: { value: { _gl: unknown } } } } }
        ;(window as unknown as { __firstContextOfS1: unknown }).__firstContextOfS1 =
          t._core._renderService._renderer.value._gl
      }, s1)

      let beforeTheNewest: string[] = []
      for (const title of ['S2', 'S3', 'S4']) {
        beforeTheNewest = await termIds(page)
        setNextSessionTitle(env, title)
        await startSessionIn(page, 'ws-a')
      }
      const s4 = (await termIds(page)).find((id) => !beforeTheNewest.includes(id))!
      await expect.poll(() => idsDrawnByWebGL(page)).not.toContain(s1)
      expect(
        await page.evaluate(() =>
          (
            window as unknown as { __firstContextOfS1: WebGL2RenderingContext }
          ).__firstContextOfS1.isContextLost()
        )
      ).toBe(true)
      expect(await idsDrawnByWebGL(page)).toHaveLength(3)
      await writeTo(page, s4, '\r\nwebgl-stays-while-others-come-and-go 中文\r\n')
      const s4Before = await settledPictureOf(page, s4)

      await switchToRow(page, rowTitled(page, 'S1'))
      await expectDrawnByWebGL(page, s1)
      await expectSamePictureAgain(page, s1, before)
      await expect.poll(async () => (await idsDrawnByWebGL(page)).length).toBe(3)
      await expectSamePictureAgain(page, s1, before)

      await switchToRow(page, rowTitled(page, 'S4'))
      await expectDrawnByWebGL(page, s4)
      await expectSamePictureAgain(page, s4, s4Before)
    } finally {
      await app.close().catch(() => {})
    }
  })

  for (const { tabs, sessionTabs } of [
    { tabs: 'one session tab open', sessionTabs: 1 },
    { tabs: 'two session tabs sharing one glyph atlas', sessionTabs: 2 }
  ]) {
    test(`with ${tabs}, closing, opening and widening the Workbench and coming back keeps the Chinese text of the session terminal and of the shell on screen, and draws none of their characters a second time`, async ({
      env
    }) => {
      test.setTimeout(180_000)
      const { app, page } = await launchWithWebGL(env)
      try {
        for (let i = 0; i < sessionTabs; i++) await startSessionIn(page, 'ws-a')
        const session = (await shownCenterTerm(page))!.id
        const beforeTheShell = await termIds(page)
        await openSessionTerminal(app, page)
        const shell = (await termIds(page)).find((id) => !beforeTheShell.includes(id))!
        expect(await countOfTermsOnTheAtlasOf(page, session)).toBe(sessionTabs)
        expect(await countOfTermsOnTheAtlasOf(page, shell)).toBe(1)

        await countCharactersDrawnIntoAnyAtlas(page)
        const sessionText = await fillWithChinese(page, session, CJK_FIRST)
        const shellText = await fillWithChinese(page, shell, CJK_FIRST_OF_THE_SHELL)
        const sessionCols = await colsOf(page, session)
        const shellCols = await colsOf(page, shell)

        const expectTextKept = async (press: string, onScreen: ChineseText[]): Promise<void> => {
          await page.waitForTimeout(LATE_REDRAW_SETTLE_MS)
          for (const text of onScreen) await expectSameCharactersOnScreen(page, text, press)
          expect(
            {
              session: await charactersNotDrawnExactlyOnce(page, sessionText),
              shell: await charactersNotDrawnExactlyOnce(page, shellText)
            },
            `characters drawn again: ${press}`
          ).toEqual({ session: 0, shell: 0 })
        }

        await clickAppMenuItem(app, page, 'toggle-browser')
        await expect.poll(() => colsOf(page, session)).toBeGreaterThan(sessionCols)
        await expectTextKept('Workbench closed', [sessionText])

        await clickAppMenuItem(app, page, 'toggle-browser')
        await expect.poll(() => colsOf(page, session)).toBe(sessionCols)
        await expectTextKept('Workbench opened', [sessionText, shellText])

        await clickAppMenuItem(app, page, 'toggle-focus-mode')
        await expect(centerTerm(page)).toBeHidden()
        await expect.poll(() => colsOf(page, shell)).toBeGreaterThan(shellCols)
        await expectTextKept('Workbench full width', [shellText])

        await clickAppMenuItem(app, page, 'toggle-focus-mode')
        await expect(centerTerm(page)).toBeVisible()
        await expect.poll(() => colsOf(page, shell)).toBe(shellCols)
        await expectTextKept('back from full width', [sessionText, shellText])
      } finally {
        await app.close().catch(() => {})
      }
    })
  }

  test('a session terminal that loses its glyph textures or its drawing buffer while a full-width Workbench hides it comes back with its whole text, also when an instructions question came and was answered meanwhile', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const { app, page } = await launchWithWebGL(env)
    try {
      await startSessionIn(page, 'ws-a')
      const [session] = await termIds(page)
      await countCharactersDrawnIntoAnyAtlas(page)
      const text = await fillWithChinese(page, session, CJK_FIRST)

      const losesWhileHiddenAndComesBack = async (
        what: string,
        whileHidden: () => Promise<void>
      ): Promise<void> => {
        await clickAppMenuItem(app, page, 'toggle-focus-mode')
        await expect(centerTerm(page)).toBeHidden()
        await whileHidden()
        await clickAppMenuItem(app, page, 'toggle-focus-mode')
        await expect(centerTerm(page)).toBeVisible()
        await page.waitForTimeout(LATE_REDRAW_SETTLE_MS)
        await expectSameCharactersOnScreen(page, text, what)
      }

      await losesWhileHiddenAndComesBack('glyph textures lost while hidden', () =>
        wipeGlyphTexturesTheWayTheGpuLosesThem(page, session)
      )

      await losesWhileHiddenAndComesBack(
        'drawing buffer lost while hidden, a question answered',
        async () => {
          await page.evaluate(
            (id) => window.api.terminal.write(id, '/koloft instructions add -- Run the tests.\r'),
            session
          )
          const keepThem = page.locator('.terminals [role="dialog"] .modal-foot .mini')
          await expect(keepThem).toBeAttached({ timeout: 20_000 })
          await keepThem.dispatchEvent('click')
          await expect(keepThem).toHaveCount(0)
          await expect
            .poll(() => viewportRowOf(page, session, 'koloft exit='))
            .toBeGreaterThanOrEqual(0)
          await page.waitForTimeout(LATE_REDRAW_SETTLE_MS)
          await loseTheDrawingBufferUntilTheCanvasIsResizedOnScreen(page, session)
        }
      )
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('a Workbench shell that loses its glyph textures and its drawing buffer while the Workbench is closed, after its session was switched away from and back to, shows its whole text when the Workbench opens', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const { app, page } = await launchWithWebGL(env)
    try {
      const closedWorkbench = page.locator(`${WORKBENCH.column}.off`)
      setNextSessionTitle(env, 'S1')
      await startSessionIn(page, 'ws-a')
      await clickAppMenuItem(app, page, 'toggle-browser')
      await expect(closedWorkbench).toHaveCount(1)
      setNextSessionTitle(env, 'S2')
      await startSessionIn(page, 'ws-a')
      const beforeTheShell = await termIds(page)
      await openSessionTerminal(app, page)
      const shell = (await termIds(page)).find((id) => !beforeTheShell.includes(id))!
      const shellTab = page.locator(`.wb-term[data-pty="${shell}"]`)
      await countCharactersDrawnIntoAnyAtlas(page)
      const text = await fillWithChinese(page, shell, CJK_FIRST_OF_THE_SHELL)

      await clickAppMenuItem(app, page, 'toggle-browser')
      await expect(closedWorkbench).toHaveCount(1)
      await switchToRow(page, rowTitled(page, 'S1'))
      await expect(shellTab).toHaveCSS('display', 'none')
      await expect(closedWorkbench).toHaveCount(1)
      await switchToRow(page, rowTitled(page, 'S2'))
      await expect(shellTab).not.toHaveCSS('display', 'none')
      await expect(closedWorkbench).toHaveCount(1)
      await page.waitForTimeout(LATE_REDRAW_SETTLE_MS)
      await wipeGlyphTexturesTheWayTheGpuLosesThem(page, shell)
      await loseTheDrawingBufferUntilTheCanvasIsResizedOnScreen(page, shell)

      await clickAppMenuItem(app, page, 'toggle-browser')
      await expect(closedWorkbench).toHaveCount(0)
      await page.waitForTimeout(LATE_REDRAW_SETTLE_MS)
      await expectSameCharactersOnScreen(page, text, 'Workbench opened again')
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('opening a Workbench shell, filling it with new glyphs and closing it leaves the session terminal painted as before', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const { app, page } = await launchWithWebGL(env)
    try {
      await startSessionIn(page, 'ws-a')
      const [tui] = await termIds(page)
      await writeTo(page, tui, '\r\nwebgl-before-shell\r\n')

      await openSessionTerminal(app, page)
      const shell = (await termIds(page)).find((id) => id !== tui)!
      await expectDrawnByWebGL(page, tui)
      await expectDrawnByWebGL(page, shell)
      const before = await settledPictureOf(page, tui)

      // PLATFORM§23
      await writeTo(page, shell, cjkColorStorm() + '\r\nwebgl-shell-done\r\n')
      await expect
        .poll(() => viewportRowOf(page, shell, 'webgl-shell-done'))
        .toBeGreaterThanOrEqual(0)
      await page
        .locator(`${WORKBENCH.panel} .wb-tab:not(.pinned)`)
        .locator(WORKBENCH.tabCloseIn)
        .click()
      await expect(page.locator('.wb-panel .wb-term')).toHaveCount(0, { timeout: 20_000 })

      await expectSamePictureAgain(page, tui, before)
    } finally {
      await app.close().catch(() => {})
    }
  })
})
