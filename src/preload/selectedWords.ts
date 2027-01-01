import type { PageSpot, PageWords } from '@shared/types'

const CHARS_TOLD_ON_EACH_SIDE = 300
const SHOW_TEXT = 4
const FILTER_ACCEPT = 1
const FILTER_REJECT = 2
const HOLDS_NO_PAGE_TEXT = new Set(['script', 'style', 'noscript'])

interface PageNode {
  data?: string
  parentElement: { localName: string } | null
  getRootNode(): PageNode
}

interface PageRange {
  startContainer: PageNode
  startOffset: number
  endContainer: PageNode
  endOffset: number
  commonAncestorContainer: PageNode
  intersectsNode(node: PageNode): boolean
  getClientRects(): Iterable<{ right: number; bottom: number; top: number; width: number }>
}

interface TextWalker {
  currentNode: PageNode
  nextNode(): PageNode | null
  previousNode(): PageNode | null
}

export interface SelectingPage {
  document: PageNode & {
    createTreeWalker(root: PageNode, show: number, filter: (node: PageNode) => number): TextWalker
  }
  innerWidth: number
  innerHeight: number
  getSelection(): {
    isCollapsed: boolean
    rangeCount: number
    getRangeAt(index: number): PageRange
    toString(): string
  } | null
}

const withoutSpaces = (text: string): string => text.replace(/\s+/g, '')

function selectedRange(page: SelectingPage): { range: PageRange; said: string } | null {
  const selection = page.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return null
  const said = selection.toString()
  return said.trim() ? { range: selection.getRangeAt(0), said } : null
}

export function endOfSelection(page: SelectingPage): PageSpot | null {
  const rects = [...(selectedRange(page)?.range.getClientRects() ?? [])]
  const end = rects.findLast((rect) => rect.width > 0)
  if (!end || end.bottom < 0 || end.top > page.innerHeight) return null
  return { right: end.right / page.innerWidth, bottom: end.bottom / page.innerHeight }
}

function textBeside(
  walker: TextWalker,
  from: PageNode,
  side: 'before' | 'after',
  inTheSameNode: string
): string {
  walker.currentNode = from
  let text = withoutSpaces(inTheSameNode)
  while (text.length < CHARS_TOLD_ON_EACH_SIDE) {
    const node = side === 'before' ? walker.previousNode() : walker.nextNode()
    if (!node) break
    const more = withoutSpaces(node.data ?? '')
    text = side === 'before' ? more + text : text + more
  }
  return side === 'before'
    ? text.slice(-CHARS_TOLD_ON_EACH_SIDE)
    : text.slice(0, CHARS_TOLD_ON_EACH_SIDE)
}

export function selectedWords(page: SelectingPage): PageWords | null {
  const selected = selectedRange(page)
  if (!selected) return null
  const { range, said } = selected
  const root = range.commonAncestorContainer.getRootNode()
  // PLATFORM§108
  if (root !== page.document) return { said, words: withoutSpaces(said), around: null }
  const walker = page.document.createTreeWalker(root, SHOW_TEXT, (node) =>
    HOLDS_NO_PAGE_TEXT.has(node.parentElement?.localName ?? '') ? FILTER_REJECT : FILTER_ACCEPT
  )
  walker.currentNode = range.commonAncestorContainer
  const isText = walker.currentNode.data !== undefined
  let node = isText ? walker.currentNode : walker.nextNode()
  const nodes: PageNode[] = []
  while (node && (!nodes.length || range.intersectsNode(node))) {
    if (node.data && range.intersectsNode(node)) nodes.push(node)
    node = walker.nextNode()
  }
  const first = nodes[0]
  const last = nodes[nodes.length - 1]
  if (!first?.data || !last.data) return null
  const from = first === range.startContainer ? range.startOffset : 0
  const to = last === range.endContainer ? range.endOffset : last.data.length
  const between = nodes.slice(1, -1).map((n) => n.data)
  const words =
    first === last
      ? first.data.slice(from, to)
      : [first.data.slice(from), ...between, last.data.slice(0, to)].join('')
  return {
    said,
    words: withoutSpaces(words),
    around: {
      before: textBeside(walker, first, 'before', first.data.slice(0, from)),
      after: textBeside(walker, last, 'after', last.data.slice(to))
    }
  }
}
