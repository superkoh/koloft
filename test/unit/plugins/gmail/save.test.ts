import fs from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'
import type { FakePart } from '../../../e2e/helpers/fakeGmail'
import { gmailWith } from '../../helpers/gmailWorld'

const ID = '1850000000000000001'
const MB = 1024 * 1024
const EVERY_BYTE = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256))

const file = (filename: string, text: string | Buffer): FakePart => ({
  type: 'application/octet-stream',
  filename,
  text,
  encoding: 'base64'
})
const mailWith = (...files: FakePart[]) => ({
  id: ID,
  from: 'dana@example.org',
  subject: 'Files',
  body: { type: 'multipart/mixed', parts: [{ type: 'text/plain', text: 'Hi' }, ...files] }
})

describe('koloft gmail save', () => {
  it("saves the attachment it is asked for, byte for byte, into the session's own folder, and says where", async () => {
    const { koloftGmail, folder } = await gmailWith([
      mailWith(file('first.txt', 'first'), file('second.bin', EVERY_BYTE))
    ])
    const { exit, text } = await koloftGmail('save', ID, '2')
    expect(exit).toBe(0)
    expect(text).toContain(path.join(folder, 'second.bin'))
    expect(fs.readdirSync(folder)).toEqual(['second.bin'])
    expect(fs.readFileSync(path.join(folder, 'second.bin')).equals(EVERY_BYTE)).toBe(true)
  })

  it('never replaces a file: the next one gets a number', async () => {
    const { koloftGmail, folder } = await gmailWith([mailWith(file('list.pdf', 'theirs'))])
    fs.writeFileSync(path.join(folder, 'list.pdf'), 'mine')
    expect((await koloftGmail('save', ID, '1')).text).toContain('list 2.pdf')
    expect((await koloftGmail('save', ID, '1')).text).toContain('list 3.pdf')
    expect(fs.readFileSync(path.join(folder, 'list.pdf'), 'utf8')).toBe('mine')
    expect(fs.readFileSync(path.join(folder, 'list 2.pdf'), 'utf8')).toBe('theirs')
  })

  it.each([
    ['../../.zshrc', 'zshrc'],
    ['/etc/cron.d/job', 'job'],
    ['..\\..\\run.bat', 'run.bat'],
    ['.envrc', 'envrc'],
    ['bad\u0007na\r\nme\u202e.txt', 'badname.txt'],
    ['..', 'attachment']
  ])('a stranger who names a file %j gets it saved as %s', async (given, saved) => {
    const { koloftGmail, folder } = await gmailWith([mailWith(file(given, 'x'))])
    expect((await koloftGmail('save', ID, '1')).exit).toBe(0)
    expect(fs.readdirSync(folder)).toEqual([saved])
  })

  it('writes nothing when it is given up on while the attachment is fetched', async () => {
    const { koloftGmailWhile, folder, mailbox } = await gmailWith([
      mailWith(file('film.mp4', Buffer.alloc(MB)))
    ])
    const nothingFetchedYet = (): boolean => mailbox.bytesSent < MB
    expect((await koloftGmailWhile(nothingFetchedYet, 'save', ID, '1')).exit).toBe(1)
    expect(mailbox.bytesSent).toBeGreaterThan(MB)
    expect(fs.readdirSync(folder)).toEqual([])
  })

  it('refuses more than 32 MB and leaves nothing behind', async () => {
    const { koloftGmail, folder } = await gmailWith([
      mailWith(file('film.mp4', Buffer.alloc(32 * MB + 1)))
    ])
    const { exit, text } = await koloftGmail('save', ID, '1')
    expect(exit).toBe(1)
    expect(text).toMatch(/larger than 32/)
    expect(fs.readdirSync(folder)).toEqual([])
  })

  it('says which attachments there are when the number is wrong', async () => {
    const { koloftGmail, folder } = await gmailWith([
      mailWith(file('a.txt', 'a'), file('b.txt', 'b')),
      { id: '1850000000000000002', subject: 'No files' }
    ])
    const wrong = await koloftGmail('save', ID, '3')
    expect(wrong.exit).toBe(1)
    expect(wrong.text).toMatch(/no attachment 3.*2/)
    const none = await koloftGmail('save', '1850000000000000002', '1')
    expect(none.exit).toBe(1)
    expect(none.text).toMatch(/no attachments/)
    expect(fs.readdirSync(folder)).toEqual([])
  })
})
