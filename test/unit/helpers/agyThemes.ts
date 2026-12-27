import fs from 'fs'
import path from 'path'

export interface ThemesFolders {
  accounts: string
  persons: string
  elsewhere: string
}

export const themesFoldersIn = (
  accountsHome: string,
  personsGemini: string,
  elsewhere: string
): ThemesFolders => ({
  accounts: path.join(accountsHome, 'antigravity-cli', 'themes'),
  persons: path.join(personsGemini, 'antigravity-cli', 'themes'),
  elsewhere
})

type Found = string | undefined | { [name: string]: Found }

function whatIsAt(place: string): Found {
  const there = fs.lstatSync(place, { throwIfNoEntry: false })
  if (!there) return undefined
  if (there.isSymbolicLink()) return `-> ${fs.readlinkSync(place)}`
  if (!there.isDirectory()) return fs.readFileSync(place, 'utf8')
  return Object.fromEntries(
    fs.readdirSync(place).map((name) => [name, whatIsAt(path.join(place, name))])
  )
}

const keptFolder = (f: ThemesFolders): string => `${f.accounts}.before-shared`

const behindThePersonsDeadLink = (f: ThemesFolders): string => `${f.elsewhere}-not-there.json`

export const themesNow = (f: ThemesFolders): Record<string, Found> => ({
  accounts: whatIsAt(f.accounts),
  kept: whatIsAt(keptFolder(f)),
  persons: whatIsAt(f.persons),
  elsewhere: whatIsAt(f.elsewhere),
  behindThePersonsDeadLink: whatIsAt(behindThePersonsDeadLink(f))
})

export function themesMadeInATab(f: ThemesFolders): void {
  fs.mkdirSync(f.accounts, { recursive: true })
  fs.mkdirSync(f.persons, { recursive: true })
  for (const name of ['made in a tab.json', 'both.json', 'a link of the person.json'])
    fs.writeFileSync(path.join(f.accounts, name), 'from the tab')
}

function personsThemesLeadTo(f: ThemesFolders, folder: string): void {
  fs.rmdirSync(f.persons)
  fs.symlinkSync(folder, f.persons)
}

export const THE_PERSONS_FOLDER_IS: [string, boolean][] = [
  ['a folder', false],
  ['a link to a folder elsewhere', true]
]

export function bothSidesHoldThemes(
  f: ThemesFolders,
  personsIsALink: boolean
): Record<string, Found> {
  themesMadeInATab(f)
  if (personsIsALink) {
    fs.mkdirSync(f.elsewhere)
    personsThemesLeadTo(f, f.elsewhere)
  }
  const linkedTheme = `${f.elsewhere}-one.json`
  fs.writeFileSync(linkedTheme, 'behind a link')
  fs.symlinkSync(linkedTheme, path.join(f.accounts, 'a link in the account.json'))
  fs.writeFileSync(path.join(f.persons, 'both.json'), "the person's")
  fs.symlinkSync(behindThePersonsDeadLink(f), path.join(f.persons, 'a link of the person.json'))
  const shared = {
    'both.json': "the person's",
    'a link of the person.json': `-> ${behindThePersonsDeadLink(f)}`,
    'made in a tab.json': 'from the tab',
    'a link in the account.json': 'behind a link'
  }
  return {
    accounts: `-> ${f.persons}`,
    kept: whatIsAt(f.accounts),
    persons: personsIsALink ? `-> ${f.elsewhere}` : shared,
    elsewhere: personsIsALink ? shared : undefined,
    behindThePersonsDeadLink: undefined
  }
}

export const THEMES_STAY_AS_THEY_ARE_WHEN: [string, (f: ThemesFolders) => void][] = [
  [
    "the account's themes is already a link to somewhere else",
    (f) => {
      fs.renameSync(f.accounts, f.elsewhere)
      fs.symlinkSync(f.elsewhere, f.accounts)
    }
  ],
  ['themes.before-shared is already there', (f) => fs.mkdirSync(keptFolder(f))],
  [
    "the person's themes leads to the account's own folder",
    (f) => personsThemesLeadTo(f, f.accounts)
  ],
  ["the person's themes leads nowhere", (f) => personsThemesLeadTo(f, f.elsewhere)],
  ["nothing can be written in the person's themes", (f) => fs.chmodSync(f.persons, 0o500)]
]
