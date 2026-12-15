import { describe, expect, it } from 'vitest'
import { TitleSources } from '../../src/agents/claude/main/titleSources'
import { pastedPicturesIn, pictureFolderIn } from '../../src/shared/pastedPictures'

const DIR = '/Users/me/Library/Application Support/koloft (dev)/palette-pictures'
const A = `${DIR}/0b0e7a52-6f0c-4c1e-9f44-2f1d1c5a9a10.png`
const B = `${DIR}/7c9e6679-7425-40de-944b-e07fc1f90ae7.jpg`

describe('a prompt with pasted pictures', () => {
  it("names Koloft's own folder its pictures are in, past a picture line naming any other folder, and none when no picture is in Koloft's own folder", () => {
    const own = (folder: string): boolean => folder === DIR
    expect(pictureFolderIn(`fix it\n\nPicture: ${A}\nPicture: ${B}`, own)).toBe(DIR)
    expect(pictureFolderIn(`Picture: /tmp/x.png\nfix it\n\nPicture: ${A}`, own)).toBe(DIR)
    expect(pictureFolderIn('fix it\n\nPicture: /Users/me/Desktop/a.png', own)).toBeUndefined()
    expect(pictureFolderIn('fix it', own)).toBeUndefined()
  })

  it('titles its session by the words alone, never by a picture’s path', () => {
    const titles = new TitleSources()
    titles.notePrompt({ title: `fix it\n\nPicture: ${A}`, commandArgs: null, commandName: null })
    expect(titles.title(null)).toBe('fix it')
  })
})

describe('pastedPicturesIn', () => {
  it('finds each pasted picture once wherever a prompt names it, also after a helper reworded the line, and nothing outside the folder', () => {
    const prompt = `fix it\n\nPicture: ${A}\nSee also (${B}) and again ${A}.\nPicture: /tmp/other.png`
    expect(pastedPicturesIn(prompt, DIR)).toEqual([A, B])
    expect(pastedPicturesIn('no picture here', DIR)).toEqual([])
  })
})
