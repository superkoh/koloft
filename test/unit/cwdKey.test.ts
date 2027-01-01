import { describe, it, expect, afterEach } from 'vitest'
import { encodeCwd, NOTES_TAB, notesOwner } from '@shared/cwdKey'
import { allEditTabs, beginEdit, endEdit, getEntry } from '../../src/renderer/src/editRegistry'

const WS_WITH_SPACES = '/Users/me/My Projects/koloft app'
const LIKE_NAMED = ['/Users/me/Projects/项目', '/Users/me/Projects/文档']

const beginNote = (ws: string, text: string): void =>
  beginEdit(notesOwner(ws), NOTES_TAB, {
    path: ws + '/.notes',
    text,
    eol: 'lf',
    stamp: { mtimeMs: 1, size: 4 },
    readOnly: null
  })

afterEach(() => {
  for (const ws of [WS_WITH_SPACES, ...LIKE_NAMED]) endEdit(notesOwner(ws), NOTES_TAB)
})

describe('notesOwner', () => {
  it('keys a workspace whose path has spaces as exactly one note buffer, since the edit registry splits owner from tab on a space', () => {
    beginNote(WS_WITH_SPACES, 'todo')
    expect(allEditTabs().filter((t) => t.path === WS_WITH_SPACES + '/.notes')).toEqual([
      { ownerTabId: notesOwner(WS_WITH_SPACES), tabId: NOTES_TAB, path: WS_WITH_SPACES + '/.notes' }
    ])
  })

  it('gives two workspaces whose paths encode alike a note buffer each', () => {
    const [a, b] = LIKE_NAMED
    expect(encodeCwd(a)).toBe(encodeCwd(b))
    beginNote(a, 'one')
    beginNote(b, 'two')
    expect(LIKE_NAMED.map((ws) => getEntry(notesOwner(ws), NOTES_TAB)?.text)).toEqual([
      'one',
      'two'
    ])
  })
})
