import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import {
  ensureNotesFile,
  keepTheOldNoteToo,
  noteSharedByLikePaths,
  notesFileFor
} from '../../src/main/notes'
import { encodeCwd } from '@shared/cwdKey'

const APP = 'Projects/app'

const WHERE_THE_OLD_NOTE_IS: [string, typeof notesFileFor][] = [
  ['in its own place', notesFileFor],
  ['in the place older versions shared', noteSharedByLikePaths]
]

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

function writeNote(wsPath: string, text: string, fileFor = notesFileFor): string {
  const file = fileFor(base, wsPath)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
  return file
}

function openedNote(wsPath: string, workspacePaths: string[] = [], home = bob): string {
  const file = ensureNotesFile(base, wsPath, { home, workspacePaths })
  return fs.readFileSync(file, 'utf8')
}

describe('notesFileFor', () => {
  it('keeps the note at a path that never changes, so that later versions still find it', () => {
    expect(notesFileFor(base, '/Users/someone/Projects/my app')).toBe(
      path.join(base, '-Users-someone-Projects-my-app', '7953f949e1b4492a', 'notes.md')
    )
  })
})

describe('ensureNotesFile', () => {
  it.each([[['项目', '文档']], [['my-app', 'my.app', 'my_app']]])(
    'shows the one note that %j shared before the update in each of them, then keeps one for each and leaves the shared file as it was',
    (names) => {
      const [first, second, ...others] = names.map((name) => path.join(bob, 'Projects', name))
      const shared = path.join(base, encodeCwd(first), 'notes.md')
      fs.mkdirSync(path.dirname(shared))
      fs.writeFileSync(shared, 'from before\n')

      expect(openedNote(first)).toBe('from before\n')
      writeNote(first, 'only here\n')
      expect(openedNote(second)).toBe('from before\n')
      writeNote(second, '')

      expect(openedNote(first)).toBe('only here\n')
      expect(openedNote(second)).toBe('')
      for (const other of others) expect(openedNote(other)).toBe('from before\n')
      expect(fs.readFileSync(shared, 'utf8')).toBe('from before\n')
    }
  )

  it('makes the folder and an empty file when there is no note yet', () => {
    const file = ensureNotesFile(base, path.join(bob, APP), { home: bob, workspacePaths: [] })
    expect(file).toBe(notesFileFor(base, path.join(bob, APP)))
    expect(fs.readFileSync(file, 'utf8')).toBe('')
  })

  it('leaves an existing note exactly as it was, even when the old home has one too', () => {
    const ws = path.join(bob, APP)
    writeNote(path.join(homes, 'alice', APP), 'old note')
    const file = writeNote(ws, 'buy milk\n')
    expect(openedNote(ws)).toBe('buy milk\n')
    expect(fs.readFileSync(file, 'utf8')).toBe('buy milk\n')
  })
})

describe('a workspace whose path differs from an old one only by the home folder', () => {
  it.each(
    WHERE_THE_OLD_NOTE_IS.flatMap(([where, fileFor]) =>
      ['no note yet', 'an empty note'].map((start) => ({ where, fileFor, start }))
    )
  )(
    'gets a copy of the old note $where when it has $start, and the old note stays',
    ({ fileFor, start }) => {
      const ws = path.join(bob, APP)
      const old = writeNote(path.join(homes, 'alice', APP), 'old note\n', fileFor)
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

  it.each([
    ['when it is next opened', 'bob'],
    ['also when the home is renamed before it is next opened', 'carol']
  ])('stays empty after the update when the person had emptied it before, %s', (_when, name) => {
    const inAlice = writeNote(path.join(homes, 'alice', APP), 'old note', noteSharedByLikePaths)
    fs.utimesSync(inAlice, 1000, 1000)
    const emptied = writeNote(path.join(bob, APP), '', noteSharedByLikePaths)
    fs.writeFileSync(path.join(path.dirname(emptied), 'old-home-settled'), '')

    const home = path.join(homes, name)
    fs.renameSync(bob, home)
    expect(openedNote(path.join(home, APP), [], home)).toBe('')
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

  it.each(WHERE_THE_OLD_NOTE_IS)(
    'gets the old note %s of a project named outside plain English only when that very project is still listed',
    (_where, fileFor) => {
      const ws = path.join(bob, '项目')
      const otherProject = path.join(homes, 'alice', '笔记')
      const sameProject = path.join(homes, 'alice', '项目')
      expect(encodeCwd(otherProject)).toBe(encodeCwd(sameProject))
      writeNote(sameProject, 'old note', fileFor)

      expect(openedNote(ws)).toBe('')
      expect(openedNote(ws, [otherProject])).toBe('')
      expect(openedNote(ws, [otherProject, sameProject])).toBe('old note')
    }
  )

  it('gets the old note of the project with its very name, not of one whose name only looks alike', () => {
    writeNote(path.join(homes, 'alice', 'my-app'), 'dash')
    writeNote(path.join(homes, 'alice', 'my.app'), 'dot')

    expect(openedNote(path.join(bob, 'my-app'))).toBe('dash')
    expect(openedNote(path.join(bob, 'my.app'))).toBe('dot')
    expect(openedNote(path.join(bob, 'my_app'))).toBe('')
  })
})

describe.each(WHERE_THE_OLD_NOTE_IS)('the note, %s, of a row that moves', (_where, fileFor) => {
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
    const old = writeNote(row.from, atTheOldPath, fileFor)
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
