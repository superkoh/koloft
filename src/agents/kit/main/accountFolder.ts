import fs from 'fs'
import os from 'os'
import path from 'path'
import { pathUnderThisHome } from '../../../main/movedHome'

function pointLinksFromAnOldHomeIntoThisOne(accountFolder: string): void {
  if (!fs.existsSync(accountFolder)) return
  for (const entry of fs.readdirSync(accountFolder, { withFileTypes: true })) {
    if (!entry.isSymbolicLink()) continue
    const link = path.join(accountFolder, entry.name)
    const target = pathUnderThisHome(fs.readlinkSync(link), os.homedir())
    if (!target) continue
    fs.unlinkSync(link)
    fs.symlinkSync(target, link)
  }
}

export function setUpAccountFolder(agentName: string, home: string, setUp: () => void): void {
  try {
    pointLinksFromAnOldHomeIntoThisOne(home)
    setUp()
  } catch (e) {
    const err = e as NodeJS.ErrnoException & { dest?: string }
    let where = err.dest ?? err.path ?? home
    while (!isThere(where) && path.dirname(where) !== where) where = path.dirname(where)
    throw new Error(
      `Koloft could not set up the folder of ${agentName} account "${path.basename(home)}": ${whyNotSetUp(err.code, where, err.message)}`,
      { cause: e }
    )
  }
}

function isThere(where: string): boolean {
  try {
    fs.lstatSync(where)
    return true
  } catch {
    return false
  }
}

function whyNotSetUp(code: string | undefined, where: string, message: string): string {
  if (code === 'EEXIST' || code === 'ENOTDIR')
    return `a file is in the way at ${where}. Move it, then try again.`
  if (code === 'EISDIR' || code === 'ENOTEMPTY')
    return `a folder is in the way at ${where}. Move it, then try again.`
  if (code === 'EACCES' || code === 'EPERM')
    return `Koloft may not write to ${where}. Fix its permissions, then try again.`
  return `${where} could not be changed (${message}).`
}

export const BEFORE_SHARED = '.before-shared'

const isFolder = (at: string): boolean => fs.statSync(at).isDirectory()

const holds = (folder: string, inside: string): boolean =>
  `${fs.realpathSync(inside)}${path.sep}`.startsWith(`${folder}${path.sep}`)

function canBeCopied(own: string, owners: string): boolean {
  if (!fs.existsSync(own)) return false
  const real = fs.realpathSync(own)
  if (holds(real, path.dirname(own)) || holds(real, path.dirname(owners))) return false
  if (!isThere(owners)) return true
  return fs.existsSync(owners) && isFolder(own) && isFolder(owners)
}

export function shareFolderOrLeaveItAsItWas(own: string, owners: string): void {
  try {
    fs.mkdirSync(owners, { recursive: true, mode: 0o700 })
    pointLinksFromAnOldHomeIntoThisOne(path.dirname(own))
    const there = fs.lstatSync(own, { throwIfNoEntry: false })
    if (there) {
      const kept = `${own}${BEFORE_SHARED}`
      const sameFolder = fs.realpathSync(own) === fs.realpathSync(owners)
      if (there.isSymbolicLink() || sameFolder || fs.existsSync(kept)) return
      fs.cpSync(own, owners, {
        recursive: true,
        dereference: true,
        filter: canBeCopied
      })
      fs.renameSync(own, kept)
    }
    fs.symlinkSync(owners, own)
  } catch {
    return
  }
}
