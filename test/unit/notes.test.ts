import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import {
  ensureNotesFile,
  keepTheOldNoteToo,
  notesFileFor,
  shareNoNoteFromNowOn
} from '../../src/main/notes'
import { encodeCwd } from '@shared/cwdKey'

const APP = 'Projects/app'

let base: string
let homes: string
let bob: string

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-notes-'))
  homes = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-homes-'))
  bob = path.join(homes, 'bob')
  fs.mkdirSync(bob)
})

afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true })
  fs.rmSync(homes, { recursive: true, force: true })
})

function writeNote(wsPath: string, text: string): string {
  const file = notesFileFor(base, wsPath)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
  return file
}

function openedNote(wsPath: string, workspacePaths: string[] = [], home = bob): string {
  const file = ensureNotesFile(base, wsPath, { home, workspacePaths })
  return fs.readFileSync(file, 'utf8')
}

describe('notesFileFor', () => {
  it('files the note under the workspace key, always as notes.md', () => {
    const ws = '/Users/someone/Projects/my app'
    expect(notesFileFor(base, ws)).toBe(path.join(base, encodeCwd(ws), 'notes.md'))
  })

  it('gives two workspaces two folders', () => {
    const a = notesFileFor(base, '/Users/someone/one')
    const b = notesFileFor(base, '/Users/someone/two')
    expect(a).not.toBe(b)
    expect(path.dirname(a)).not.toBe(path.dirname(b))
  })
})

describe('ensureNotesFile', () => {
  it('makes the folder and an empty file when there is no note yet', () => {
    const file = ensureNotesFile(base, path.join(bob, APP), { home: bob, workspacePaths: [] })
    expect(file).toBe(notesFileFor(base, path.join(bob, APP)))
    expect(fs.readFileSync(file, 'utf8')).toBe('')
  })

  it('leaves an existing note exactly as it was and where it was, even when the old home has one too', () => {
    const ws = path.join(bob, APP)
    writeNote(path.join(homes, 'alice', APP), 'old note')
    const file = path.join(base, encodeCwd(ws), 'notes.md')
    fs.mkdirSync(path.dirname(file))
    fs.writeFileSync(file, 'buy milk\n')
    for (const _time of ['first', 'second']) {
      expect(ensureNotesFile(base, ws, { home: bob, workspacePaths: [ws] })).toBe(file)
      expect(fs.readFileSync(file, 'utf8')).toBe('buy milk\n')
    }
  })
})

describe('workspaces whose folder names encode alike', () => {
  it.each([
    [['项目', '文档', '笔记']],
    [['my-app', 'my.app', 'my_app']],
    [['Üç', 'İş', 'Öğ']],
    [['My-App', 'my.app', 'my_app']]
  ])(
    'of %j the first two, which shared a note, both show it and then have one each, and the third, added later, starts blank',
    (names) => {
      const [first, second, addedLater] = names.map((name) => path.join(bob, name))
      const listed = [first, second]
      writeNote(first, 'from before')

      expect(openedNote(first, listed)).toBe('from before')
      writeNote(first, 'only here')
      expect(openedNote(second, listed)).toBe('from before')
      writeNote(second, '')

      expect(openedNote(addedLater, [...listed, addedLater])).toBe('')
      expect(openedNote(first, listed)).toBe('only here')
      expect(openedNote(second, listed)).toBe('')
    }
  )

  it('leave a note not opened since the app started to its owner alone, and one added later starts blank', () => {
    const [owner, neverHadANote, addedLater] = ['my-app', 'other', 'my.app'].map((name) =>
      path.join(bob, name)
    )
    writeNote(owner, 'from before')
    shareNoNoteFromNowOn(base, [neverHadANote, owner])
    expect(fs.readdirSync(base)).toEqual([encodeCwd(owner)])

    const listed = [neverHadANote, owner, addedLater]
    expect(openedNote(addedLater, listed)).toBe('')
    expect(openedNote(owner, listed)).toBe('from before')
  })

  it('still show the note they share while its folder cannot be written to', () => {
    const listed = ['my-app', 'my.app'].map((name) => path.join(bob, name))
    const folder = path.dirname(writeNote(listed[0], 'from before'))
    fs.chmodSync(folder, 0o555)
    try {
      expect(listed.map((ws) => openedNote(ws, listed))).toEqual(['from before', 'from before'])
    } finally {
      fs.chmodSync(folder, 0o755)
    }
  })

  it('do not both write to the file that the note they shared was a link to', () => {
    const [first, second] = ['my-app', 'my.app'].map((name) => path.join(bob, name))
    const linkedTo = path.join(homes, 'elsewhere.md')
    fs.renameSync(writeNote(first, 'from before'), linkedTo)
    fs.symlinkSync(linkedTo, notesFileFor(base, first))

    for (const ws of [first, second]) expect(openedNote(ws, [first, second])).toBe('from before')
    writeNote(first, 'by the first')
    writeNote(second, 'by the second')
    expect(fs.readFileSync(linkedTo, 'utf8')).toBe('by the first')
  })

  it('both stay empty when the person had emptied the note they shared, though the old home still has one', () => {
    const listed = [path.join(bob, 'my-app'), path.join(bob, 'my.app')]
    writeNote(path.join(homes, 'alice', 'my-app'), 'old note')
    const emptied = writeNote(listed[0], '')
    fs.writeFileSync(path.join(path.dirname(emptied), 'old-home-settled'), '')

    expect(listed.map((ws) => openedNote(ws, listed))).toEqual(['', ''])
  })

  it.each([
    ['only the letter case of their names changes', 'bob', ['my-app', 'my.app']],
    ['the home folder is renamed', 'carol', ['My-App', 'My.App']]
  ])('each keep their own note when %s', (_what, homeAfter, namesAfter) => {
    const before = ['My-App', 'My.App'].map((name) => path.join(bob, name))
    for (const ws of before) openedNote(ws, before)
    writeNote(before[0], 'dash')
    writeNote(before[1], 'dot')

    const home = path.join(homes, homeAfter)
    fs.renameSync(bob, home)
    const after = namesAfter.map((name) => path.join(home, name))
    expect(after.map((ws) => openedNote(ws, after, home))).toEqual(['dash', 'dot'])
  })
})

describe('a workspace whose path differs from an old one only by the home folder', () => {
  it.each(['no note yet', 'an empty note'])(
    'gets a copy of the old note when it has %s, and the old note stays',
    (start) => {
      const ws = path.join(bob, APP)
      const old = writeNote(path.join(homes, 'alice', APP), 'old note\n')
      if (start === 'an empty note') writeNote(ws, '')

      expect(openedNote(ws)).toBe('old note\n')
      expect(fs.readFileSync(old, 'utf8')).toBe('old note\n')
    }
  )

  it.each([
    ['still exists', (alice: string) => fs.mkdirSync(alice)],
    [
      'is a link to a disk that is not plugged in',
      (alice: string) => fs.symlinkSync(path.join(homes, 'usb', 'alice'), alice)
    ]
  ])('gets nothing while the old home folder %s', (_how, make) => {
    make(path.join(homes, 'alice'))
    writeNote(path.join(homes, 'alice', APP), 'old note')
    expect(openedNote(path.join(bob, APP))).toBe('')
  })

  it('gets nothing from a project nested deeper in the old home or in the current one', () => {
    writeNote(path.join(homes, 'alice', 'work', APP), 'nested in the old home')
    writeNote(path.join(bob, 'work', APP), 'nested in this home')
    const listed = [path.join(homes, 'alice', 'Other'), path.join(bob, 'work', APP)]

    expect(openedNote(path.join(bob, APP))).toBe('')
    expect(openedNote(path.join(bob, APP), listed)).toBe('')
  })

  it('gets the note of an old home with a symbol in its name only when a listed workspace spells that name', () => {
    const ws = path.join(bob, APP)
    writeNote(path.join(homes, 'first.last', APP), 'old note')

    expect(openedNote(ws)).toBe('')
    expect(openedNote(ws, [path.join(homes, 'first.last', 'Other')])).toBe('old note')
  })

  it('gets the note changed last when several old homes have one', () => {
    const changedAt = { alice: 1000, carol: 3000, dave: 2000 }
    for (const [name, seconds] of Object.entries(changedAt)) {
      fs.utimesSync(writeNote(path.join(homes, name, APP), `from ${name}`), seconds, seconds)
    }
    expect(openedNote(path.join(bob, APP))).toBe('from carol')
  })

  it('stays empty once the person empties the note that came over', () => {
    const ws = path.join(bob, APP)
    writeNote(path.join(homes, 'alice', APP), 'old note')
    expect(openedNote(ws)).toBe('old note')

    writeNote(ws, '')
    expect(openedNote(ws)).toBe('')
  })

  it('stays empty once the person empties a note of their own that they had come back to', () => {
    const ws = path.join(bob, APP)
    writeNote(path.join(homes, 'alice', APP), 'old note')
    writeNote(ws, 'my own note')
    expect(openedNote(ws)).toBe('my own note')

    writeNote(ws, '')
    expect(openedNote(ws)).toBe('')
  })

  it('stays empty after a second rename of the home when the note was emptied after the first', () => {
    const inAlice = writeNote(path.join(homes, 'alice', APP), 'old note')
    fs.utimesSync(inAlice, 1000, 1000)
    expect(openedNote(path.join(bob, APP))).toBe('old note')
    writeNote(path.join(bob, APP), '')

    const carol = path.join(homes, 'carol')
    fs.renameSync(bob, carol)
    expect(openedNote(path.join(carol, APP), [], carol)).toBe('')
    expect(openedNote(path.join(carol, APP), [], carol)).toBe('')
  })

  it('opens its own empty note when the old note cannot be read', () => {
    fs.mkdirSync(notesFileFor(base, path.join(homes, 'alice', APP)), { recursive: true })
    expect(openedNote(path.join(bob, APP))).toBe('')
  })

  it('gets the old note of a project named outside plain English only when that very project is still listed', () => {
    const ws = path.join(bob, '项目')
    const otherProject = path.join(homes, 'alice', '笔记')
    const sameProject = path.join(homes, 'alice', '项目')
    expect(notesFileFor(base, otherProject)).toBe(notesFileFor(base, sameProject))
    writeNote(sameProject, 'old note')

    expect(openedNote(ws)).toBe('')
    expect(openedNote(ws, [otherProject])).toBe('')
    expect(openedNote(ws, [otherProject, sameProject])).toBe('old note')
  })
})

describe('the note of a row that moves to its new path', () => {
  it.each([
    [
      'is added once below a note written at the new path, also when that one happens to contain its word',
      'test\n',
      'run the latest build\n',
      'run the latest build\n\ntest\n'
    ],
    [
      'gives only the lines the new note does not have, however they are indented',
      '# Plan\n## Now\n- [ ] sign\n- [ ] old\n',
      '# Plan\n## Now\n- [ ] new\n  - [ ] sign\n',
      '# Plan\n## Now\n- [ ] new\n  - [ ] sign\n\n- [ ] old\n'
    ],
    [
      'adds nothing to a note that is already a copy of it',
      '# Plan\n\n- [ ] ship',
      '# Plan\n\n- [ ] ship',
      '# Plan\n\n- [ ] ship'
    ],
    ['is not added to a note that is empty at the new path', 'old note\n', '', '']
  ])('%s', (_what, atTheOldPath, atTheNewPath, after) => {
    const row = { from: path.join(homes, 'alice', APP), to: path.join(bob, APP) }
    const old = writeNote(row.from, atTheOldPath)
    const file = writeNote(row.to, atTheNewPath)

    keepTheOldNoteToo(base, row)
    keepTheOldNoteToo(base, row)

    expect(fs.readFileSync(file, 'utf8')).toBe(after)
    expect(fs.readFileSync(old, 'utf8')).toBe(atTheOldPath)
  })
})

describe('a note that is not of a workspace inside the home folder', () => {
  it.each([
    ['a folder elsewhere', () => '/opt/app'],
    ['a folder whose path only begins like the home', () => path.join(`${bob}by`, APP)],
    ['a remote workspace', () => 'ssh://box/home/bob/app'],
    ['the global note', () => 'global']
  ])('is left alone: %s', (_what, scope) => {
    writeNote(path.join(homes, 'alice'), 'old note of the home itself')
    writeNote(path.join(homes, 'aliceby', APP), 'old note of another home')
    writeNote('ssh://box/home/alice/app', 'old note of another remote home')
    expect(openedNote(scope())).toBe('')
  })
})
