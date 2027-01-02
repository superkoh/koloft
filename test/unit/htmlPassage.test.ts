// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { endOfSelection, selectedWords, type SelectingPage } from '../../src/preload/selectedWords'
import { passagePrompt, type Passage } from '../../src/renderer/src/components/changesModel'
import { passageInHtml } from '../../src/renderer/src/components/htmlPassage'

const ROWS_LONGER_THAN_THE_TEXT_COMPARED = 30
const QUOTED_CHARS_KEPT = 2000

function open(html: string): void {
  document.open()
  document.write(html)
  document.close()
}

function textNodes(root: Node): Text[] {
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const found: Text[] = []
  while (walk.nextNode()) found.push(walk.currentNode as Text)
  return found
}

function rangeOver(first: string, last = first, root: Node = document.body): Range {
  const nodes = textNodes(root).filter((n) => n.parentElement?.localName !== 'script')
  const from = nodes.find((n) => n.data.includes(first))!
  const to = nodes.find((n) => n.data.includes(last))!
  const range = document.createRange()
  range.setStart(from, from.data.indexOf(first))
  range.setEnd(to, to.data.indexOf(last) + last.length)
  return range
}

function allOf(el: Node): Range {
  const range = document.createRange()
  range.selectNodeContents(el)
  return range
}

// PLATFORM§108
const pageWith = (range: Range, said = range.toString()): SelectingPage =>
  ({
    document,
    innerWidth: 400,
    innerHeight: 200,
    getSelection: () => ({
      isCollapsed: false,
      rangeCount: 1,
      getRangeAt: () => range,
      toString: () => said
    })
  }) as unknown as SelectingPage

const commentOn = (fileNow: string, range: Range, said?: string): Promise<Passage> =>
  passageInHtml('docs/page.html', fileNow, selectedWords(pageWith(range, said))!)

const onlyTheFile = (selected: string): Passage => ({
  place: 'docs/page.html',
  source: null,
  selected
})

describe('a ✎ comment on words of an open HTML file', () => {
  it('names the lines the words stand on and quotes them as the file has them, whatever tags, entities and line breaks lie between, and passes over the same words in a comment, a style, a script or a template', async () => {
    const file = [
      '<!doctype html>',
      '<!-- Ask Tom & Ann to wait 30 s. --><style>/* Ask Tom & Ann to wait 30 s. */</style>',
      '<script>"Ask Tom & Ann to wait 30 s."</script>',
      '<template>Ask Tom &amp; Ann to wait 30 s.</template>',
      '<p class="a">Ask <b>Tom</b> &amp; Ann',
      '  to wait&nbsp;<i>30</i> s. Then go.</p>',
      '<p>end</p>'
    ].join('\r\n')
    open(file)
    const p = await commentOn(file, rangeOver('Ask', ' s.'))
    expect(passagePrompt(p, ' make it 5 ', 'html')).toEqual({
      pasted: [
        'docs/page.html:5-6',
        '```html',
        '<p class="a">Ask <b>Tom</b> &amp; Ann',
        '  to wait&nbsp;<i>30</i> s. Then go.</p>',
        '```',
        'Selected: “Ask Tom & Ann to wait 30 s.”',
        '',
        ''
      ].join('\n'),
      typed: 'make it 5'
    })
  })

  it('finds words that CSS shows in capitals, and quotes them as the owner saw them', async () => {
    const file = '<h1>Plan</h1>\n<h2 style="text-transform: uppercase">Next steps</h2>\n'
    open(file)
    expect(await commentOn(file, rangeOver('Next steps'), 'NEXT STEPS')).toEqual({
      place: 'docs/page.html:2',
      source: '<h2 style="text-transform: uppercase">Next steps</h2>',
      selected: 'NEXT STEPS'
    })
  })

  it('tells words that are there more than once apart by the text before and after them', async () => {
    const file = [
      '<table>',
      '<tr><td>Invoice for May</td><td>Open</td></tr>',
      '<tr><td>Invoice for June</td><td>Open</td></tr>',
      '<tr><td>Invoice for July</td><td>Open</td></tr>',
      '</table>'
    ].join('\n')
    open(file)
    const places: string[] = []
    for (const cell of document.querySelectorAll('td:last-child'))
      places.push((await commentOn(file, allOf(cell))).place)
    expect(places).toEqual(['docs/page.html:2', 'docs/page.html:3', 'docs/page.html:4'])
  })

  it('names the line of a script that wrote the words, when the file has them exactly once', async () => {
    const file = (again: string): string =>
      [
        '<p>Nothing to send yet</p><p id="out"></p>',
        '<script>',
        "document.getElementById('out').textContent = 'No letters today'",
        again,
        '</script>'
      ].join('\n')
    open(file(''))
    const words = allOf(document.getElementById('out')!)
    expect((await commentOn(file(''), words)).place).toBe('docs/page.html:3')
    expect(await commentOn(file("const other = 'No letters today'"), words)).toEqual(
      onlyTheFile('No letters today')
    )
  })

  it('finds Chinese words in the middle of a sentence a script wrote, as Chinese has no spaces between words', async () => {
    const file =
      "<p id='out'></p>\n<script>\ndocument.getElementById('out').textContent = '重试三次后'\n</script>"
    open(file)
    expect((await commentOn(file, rangeOver('三次'))).place).toBe('docs/page.html:3')
  })

  it('looks for words inside a web component in the whole file, so the same words elsewhere leave only the file', async () => {
    const file = (body: string): string =>
      [
        body,
        '<price-tag></price-tag>',
        '<script>',
        "const root = document.querySelector('price-tag').attachShadow({ mode: 'open' })",
        "root.innerHTML = '<b>Free of charge</b>'",
        '</script>'
      ].join('\n')
    open(file('<p>Our prices</p>'))
    const inside = rangeOver(
      'Free of charge',
      undefined,
      document.querySelector('price-tag')!.shadowRoot!
    )
    expect((await commentOn(file('<p>Our prices</p>'), inside)).place).toBe('docs/page.html:5')
    expect(await commentOn(file('<p>Free of charge</p>'), inside)).toEqual(
      onlyTheFile('Free of charge')
    )
  })
})

describe('a ✎ comment names only the file when no line can be told', () => {
  it('for words put together by a script', async () => {
    const file =
      '<p id="out"></p>\n<script>document.getElementById("out").textContent = 6 * 7 + " letters"</script>'
    open(file)
    expect(await commentOn(file, allOf(document.getElementById('out')!))).toEqual(
      onlyTheFile('42 letters')
    )
  })

  it.each([
    ['42', '<style>.card { width: 42px }</style>', "'4' + '2'"],
    ['42', '<script>const zIndex = 42</script>', "'4' + '2'"],
    ['OK', '<script>const TOKEN = 1</script>', "'O' + 'K'"],
    ['caf', "<script>'café'</script>", "'ca' + 'f'"],
    ['план', "<script>'планета'</script>", "'пл' + 'ан'"],
    ['red', '<style>p { color: red }</style>', "'re' + 'd'"],
    ['done', '<style>.done { opacity: 1 }</style>', "'do' + 'ne'"],
    ['error', '<p class="error"></p>', "'err' + 'or'"],
    ['section', '<section></section>', "'sect' + 'ion'"],
    ['draft', '<!-- draft -->', "'dra' + 'ft'"]
  ])(
    'for a script-made “%s” that the file has only as a bare number, part of a longer word, or in a style, a comment or a tag: %s',
    async (words, holdsIt, made) => {
      const file = `${holdsIt}\n<p id="out"></p>\n<script>document.getElementById('out').textContent = ${made}</script>`
      open(file)
      expect(await commentOn(file, allOf(document.getElementById('out')!))).toEqual(
        onlyTheFile(words)
      )
    }
  )

  it.each([
    ['text', '<p>A guide for new people</p>'],
    ['nothing', '']
  ])(
    'for a script-made entry of a table of contents, with %s before it, that equals a heading further down',
    async (_what, before) => {
      const file = [
        `${before}<nav id="toc"></nav>`,
        '<p>Read this first</p>',
        '<h2>How to install the program</h2>',
        '<p>Open the file</p>',
        '<script>',
        "document.getElementById('toc').textContent = document.querySelector('h2').textContent",
        '</script>'
      ].join('\n')
      open(file)
      expect(await commentOn(file, allOf(document.getElementById('toc')!))).toEqual(
        onlyTheFile('How to install the program')
      )
      expect((await commentOn(file, allOf(document.querySelector('h2')!))).place).toBe(
        'docs/page.html:3'
      )
    }
  )

  it('for words the file no longer has where the page shows them', async () => {
    open('<p>The export of all invoices is now</p><p>Open</p><p>until the end of the month</p>')
    const words = rangeOver('Open')
    expect(await commentOn('<h1>Shop hours</h1>\n<p>Open</p>\n<p>nine to five</p>', words)).toEqual(
      onlyTheFile('Open')
    )
  })

  it('for one of many equal places with equal text around them', async () => {
    const file = '<p>Ask the team again</p>\n'.repeat(2 * ROWS_LONGER_THAN_THE_TEXT_COMPARED + 1)
    open(file)
    const middle = document.querySelectorAll('p')[ROWS_LONGER_THAN_THE_TEXT_COMPARED]
    expect(await commentOn(file, allOf(middle))).toEqual(onlyTheFile('Ask the team again'))
  })

  it.each([
    [
      'far from it',
      '<p id="out"></p><p>Your changes are kept for thirty days on this machine</p><button>Save</button><p>Nothing is sent to anybody else</p>'
    ],
    [
      'right before it',
      '<p>Your changes are kept for thirty days on this machine</p><p id="out"></p>\n<button>Save</button><p>Nothing is sent to anybody else</p>'
    ],
    [
      'right after it',
      '<p>Your changes are kept for thirty days on this machine</p><button>Save</button>\n<p id="out"></p><p>Nothing is sent to anybody else</p>'
    ]
  ])(
    'for a short word a script made that only happens to equal one of the file, %s',
    async (_where, body) => {
      const file = `${body}\n<script>document.getElementById('out').textContent = ['Sa', 've'].join('')</script>`
      open(file)
      expect(await commentOn(file, allOf(document.getElementById('out')!))).toEqual(
        onlyTheFile('Save')
      )
    }
  )
})

describe('the quote of a very long line', () => {
  const filler = (word: string): string => `<i>${word}</i>`.repeat(600)

  it('is cut to 2,000 characters around the words, with … on each side that was cut', async () => {
    const line = `<p>Start here</p>${filler('left')}<b>Wait 30 s</b>${filler('right')}`
    const file = `<h1>Plan</h1>\n${line}`
    open(file)
    const middle = await commentOn(file, rangeOver('Wait 30 s'))
    expect(middle.place).toBe('docs/page.html:2')
    expect(middle.source).toMatch(/^….*<i>left<\/i><b>Wait 30 s<\/b><i>right<\/i>.*…$/)
    expect(middle.source).toHaveLength(QUOTED_CHARS_KEPT + '……'.length)
    expect(line).toContain(middle.source!.slice(1, -1))

    const start = await commentOn(file, rangeOver('Start here'))
    expect(start.source).toBe(line.slice(0, QUOTED_CHARS_KEPT) + '…')
  })

  it('never starts or ends with half an emoji', async () => {
    const file = `<p>${'😀'.repeat(QUOTED_CHARS_KEPT)}Go${'😀'.repeat(QUOTED_CHARS_KEPT)}</p>`
    open(file)
    expect((await commentOn(file, rangeOver('Go'))).source).toMatch(/^…😀+Go😀+…$/u)
  })
})

describe('where the ✎ comment button goes', () => {
  const selection = (
    isCollapsed: boolean,
    rects: { right: number; top: number; bottom: number; width: number }[]
  ): SelectingPage =>
    ({
      innerWidth: 400,
      innerHeight: 200,
      getSelection: () => ({
        isCollapsed,
        rangeCount: 1,
        getRangeAt: () => ({ getClientRects: () => rects }),
        toString: () => 'some words'
      })
    }) as unknown as SelectingPage

  // PLATFORM§108
  it('at the end of the last selected line, as a share of the page, also when the selection ends at the very start of the next paragraph', () => {
    const twoLines = [
      { right: 390, top: 10, bottom: 30, width: 380 },
      { right: 100, top: 30, bottom: 50, width: 90 }
    ]
    const startOfTheNext = { right: 10, top: 70, bottom: 90, width: 0 }
    const end = { right: 0.25, bottom: 0.25 }
    expect(endOfSelection(selection(false, twoLines))).toEqual(end)
    expect(endOfSelection(selection(false, [...twoLines, startOfTheNext]))).toEqual(end)
  })

  // PLATFORM§108
  it('nowhere for words in a text field, which the page reports as said but collapsed, nor for words scrolled out of view', () => {
    expect(endOfSelection(selection(true, []))).toBeNull()
    expect(
      endOfSelection(selection(false, [{ right: 9, top: -30, bottom: -10, width: 9 }]))
    ).toBeNull()
    expect(
      endOfSelection(selection(false, [{ right: 9, top: 210, bottom: 230, width: 9 }]))
    ).toBeNull()
  })
})
