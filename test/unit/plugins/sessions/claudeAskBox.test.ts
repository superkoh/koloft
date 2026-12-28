import { describe, expect, it } from 'vitest'
import fs from 'fs'
import path from 'path'
import type { AskPayload } from '../../../../src/shared/sessionEvent'
import { looksLike } from '../../../../src/agents/claude/main/askBox'
import {
  besideAScrap,
  SCRAP_OF_AN_OLDER_RULE,
  SCRAP_OF_OLDER_WORDS
} from '../../helpers/claudeBoxes'

const DRAWN_BY_THE_REAL_CLAUDE = path.join(__dirname, '../../claude-box-drawn')
const FOLDER = '/srv/ws'

const asks = (tool_name: string, tool_input: Record<string, unknown>): AskPayload => ({
  tool_name,
  tool_input,
  cwd: FOLDER
})
const touches = (tool: string, file: string): AskPayload =>
  asks(tool, {
    [tool === 'NotebookEdit' ? 'notebook_path' : 'file_path']: path.posix.join(FOLDER, file)
  })
const questions = (...texts: string[]): AskPayload =>
  asks('AskUserQuestion', { questions: texts.map((question) => ({ question })) })

const A_SCRIPT = [
  'set -e; echo start-h-100',
  ...Array.from(
    { length: 30 },
    (_, i) => `printf "line ${i} of the long script\\n" >> out-h-100.txt`
  ),
  'touch end-h-100'
].join('\n')
const A_LONG_PATH = `${['d', 'e', 'f', 'g'].map((c) => c.repeat(200)).join('/')}/x.txt`

const TELLS_ITS_ASK: Record<string, AskPayload> = {
  writes: touches('Write', 'one-100.txt'),
  wo: touches('Write', '../outside/new  101.txt'),
  editnew: touches('Edit', 'new-103.txt'),
  editrel: touches('Edit', 'there.txt'),
  over: touches('Write', 'sub/deep/there.txt'),
  twoedits: touches('Edit', 'two.txt'),
  nbdraw: touches('NotebookEdit', 'nb.ipynb'),
  helperwrite: touches('Write', 'one-108.txt'),
  fetches: asks('WebFetch', { url: 'https://example.org/b105', prompt: 'x' }),
  fetchlong: asks('WebFetch', {
    url: `https://example.com/${'path-part/'.repeat(14)}103?a=b&c=d`,
    prompt: 'Tell me "all" about\nthis page. '.repeat(30)
  }),
  q0: questions('Which  one\nof these 106?'),
  q3: questions('First 107?', 'Second 107?'),
  qmulti: questions('Which ones?'),
  qyes: questions('Should I go on with **it**?'),
  qmark: questions('Use **bold** `code` & <b>x</b>?\nSecond line  with  gaps 🚀'),
  qlong: questions(`Long ${'word '.repeat(300)}end?`),
  helperscript: asks('Bash', { command: A_SCRIPT }),
  nested: asks('mcp__shop__titled', {
    item: { name: 'chair 100', tags: ['a b', 'c'] },
    ok: true,
    none: null,
    text: 'say "hi"\nand \\ back',
    list: [1, 2],
    empty: ''
  })
}
const DOES_NOT_TELL_ITS_ASK: Record<string, AskPayload> = {
  longpath: touches('Write', A_LONG_PATH),
  'over-cut': touches('Edit', 'sub/deep/there.txt'),
  plan: asks('ExitPlanMode', { plan: '# The plan 100' })
}
const ASKS = { ...TELLS_ITS_ASK, ...DOES_NOT_TELL_ITS_ASK }

const nameOfItsFile = ({ tool_input }: AskPayload): string | undefined =>
  tool_input?.file_path === undefined
    ? undefined
    : path.posix.basename(String(tool_input.file_path))

// CC§14
describe.each(['2.1.293', '2.1.358'])('the box Claude Code %s draws', (version) => {
  const drawings = new Map(
    fs
      .readFileSync(path.join(DRAWN_BY_THE_REAL_CLAUDE, `${version}.txt`), 'utf8')
      .split('##### ')
      .slice(1)
      .map((part) => {
        const [name, ...lines] = part.trimEnd().split('\n')
        return [name, lines]
      })
  )

  it.each(Object.entries(ASKS))(
    'for "%s" is known as its own ask, or cannot be told when it shows too little, and is never taken for one of the others',
    (name, own) => {
      const lines = drawings.get(name)!
      expect(looksLike(lines, own)).toBe(name in TELLS_ITS_ASK ? 'this' : 'cannot-tell')
      const others = Object.entries(ASKS).filter(
        ([other, a]) =>
          other !== name && (!nameOfItsFile(a) || nameOfItsFile(a) !== nameOfItsFile(own))
      )
      const looks = others.map(([other, a]) => [other, looksLike(lines, a)])
      expect(looks).toEqual(others.map(([other]) => [other, 'another']))
    }
  )

  it('of a file says another for a file of the same name in another folder, also in a folder below or above', () => {
    for (const [name, elsewhere] of [
      ['over', 'other/deep/there.txt'],
      ['over', 'there.txt'],
      ['editrel', 'sub/deep/there.txt']
    ])
      expect([
        name,
        elsewhere,
        looksLike(drawings.get(name)!, touches('Write', elsewhere))
      ]).toEqual([name, elsewhere, 'another'])
  })

  it('of a file cannot be told from one of the same name when the session’s folder is not known', () => {
    const own = { ...ASKS.over, cwd: undefined }
    expect(looksLike(drawings.get('over')!, own)).toBe('cannot-tell')
  })

  it.each([
    ['words', SCRAP_OF_OLDER_WORDS],
    ['a rule', SCRAP_OF_AN_OLDER_RULE]
  ])(
    'reads the same with scraps of %s of an older, wider drawing to its right, as long as a line of its own shows how wide it is',
    (_what, scrap) => {
      const showTheirWidth = [...drawings].filter(([, lines]) => /[─╌]{10}/u.test(lines.join()))
      const readOtherwise = showTheirWidth.flatMap(([drawn, lines]) =>
        Object.entries(ASKS).flatMap(([name, a]) => {
          const [without, beside] = [lines, besideAScrap(lines, scrap)].map((seen) =>
            looksLike(seen, a)
          )
          return without === beside
            ? []
            : [`${name} in the box of ${drawn}: ${without}, then ${beside}`]
        })
      )
      expect(readOtherwise).toEqual([])
    }
  )

  it('is never taken for another ask when its first lines have scrolled away', () => {
    const wrong = Object.entries(ASKS).flatMap(([name, own]) => {
      const lines = drawings.get(name)!
      return lines.flatMap((_, gone) =>
        looksLike(lines.slice(gone), own) === 'another' ? [`${name} without ${gone}`] : []
      )
    })
    expect(wrong).toEqual([])
  })
})

// CC§14
it('the question the real Claude Code 2.1.293 drew after its window got narrower, with older text still to the right, is known as its own and not as another', () => {
  const file = path.join(DRAWN_BY_THE_REAL_CLAUDE, '2.1.293-window-made-narrower.txt')
  const lines = fs.readFileSync(file, 'utf8').split('\n')
  expect(looksLike(lines, questions('Which colour two-101?'))).toBe('this')
  expect(looksLike(lines, questions('Which colour one-101?'))).toBe('another')
})
