import fs from 'fs'
import path from 'path'

export function setUpAccountFolder(agentName: string, home: string, setUp: () => void): void {
  try {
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
