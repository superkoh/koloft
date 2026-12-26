import fs from 'fs'
import path from 'path'
import { expect, vi } from 'vitest'
import type { BackendAvailability, BackendId } from '../../../src/shared/types'
import { TestedVersions } from '../../../src/main/testedVersions'
import { LIST_PUBLIC_KEY, listMade, type ListSays } from '../../e2e/helpers/agentVersionList'
import { THIS_TEST_RUNS } from './endsWithThisTest'

export const THIS_KOLOFT = '0.90.0'
export const WHERE_THE_PERSON_HAS_IT = 'the place of the person'
const FIRST_LIST_MADE_AT = Date.parse('2026-01-01T00:00:00Z')
const BETWEEN_LISTS_MS = 60_000

export function writeProgram(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text, { mode: 0o755 })
}

export const good = (...versions: string[]): { version: string; koloft: string }[] =>
  versions.map((version) => ({ version, koloft: THIS_KOLOFT }))

export const koloftsCopyArrives = (
  agent: { availability(): Promise<BackendAvailability> },
  version: string
): Promise<unknown> =>
  vi.waitFor(
    async () => expect(await agent.availability()).toMatchObject({ version, isKoloftsCopy: true }),
    { timeout: 15_000 }
  )

export function ownCopyTestsOf(facts: {
  agent: BackendId
  home: () => string
  folderToFillIsIn: string
}) {
  let listsMade = 0
  const inHome = (name: string): string => path.join(facts.home(), name)
  const linesOf = (name: string): string[] =>
    fs.existsSync(inHome(name)) ? fs.readFileSync(inHome(name), 'utf8').trim().split('\n') : []
  const theSavedList = (): string => inHome('agent-versions.txt')

  return {
    inHome,
    linesOf,
    installs: (): string[] => linesOf('installs'),
    installOf: (into: string): string => `${facts.agent} into ${into}`,
    theDownload: {
      holds: (onlyOf = 'every-version'): void =>
        fs.writeFileSync(inHome(`installer-holds-${onlyOf}`), ''),
      goesOn: (): void => {
        for (const name of fs.readdirSync(facts.home()))
          if (name.startsWith('installer-holds-')) fs.rmSync(inHome(name))
      },
      does: (line: string): void => fs.writeFileSync(inHome('installer-first'), line),
      works: (): void => fs.rmSync(inHome('installer-first'), { force: true })
    },
    writeInstaller: (putsTheVersionInPlace: string): void =>
      writeProgram(
        inHome('installer'),
        `#!/bin/sh
into="$${facts.folderToFillIsIn}"
echo "$1 into ${'${into:-'}${WHERE_THE_PERSON_HAS_IT}}" >> "${inHome('installs')}"
version=$(basename "$into")
while { [ -f "${inHome('installer-holds-every-version')}" ] || [ -f "${inHome('installer-holds-')}$version" ]; } && ${THIS_TEST_RUNS}; do
  echo working > "${inHome('installer-works')}"
  /bin/sleep 0.02
done
[ ! -f "${inHome('installer-first')}" ] || . "${inHome('installer-first')}"
${putsTheVersionInPlace}
echo installed
`
      ),
    listFor: (koloftVersion: string): TestedVersions =>
      new TestedVersions({
        address: null,
        publicKey: LIST_PUBLIC_KEY,
        savedIn: theSavedList(),
        koloftVersion
      }),
    aNewListSays: (list: TestedVersions, says: ListSays): Promise<void> => {
      const madeAt = FIRST_LIST_MADE_AT + ++listsMade * BETWEEN_LISTS_MS
      fs.writeFileSync(theSavedList(), listMade(madeAt, says))
      return list.read()
    }
  }
}
