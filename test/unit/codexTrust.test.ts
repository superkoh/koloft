import { beforeEach, describe, expect, it } from 'vitest'
import fs from 'fs'
import path from 'path'
import { tempFolderGoneAfterTheTest } from './helpers/tempFolder'
import {
  acceptCodexHookTrust,
  acceptCodexTrust,
  codexHookTrusted,
  codexTrustsFolder
} from '../../src/agents/codex/main/codexTrust'

let dir: string
let repo: string
let config: string

beforeEach(() => {
  dir = fs.realpathSync(tempFolderGoneAfterTheTest('codex-trust-'))
  repo = path.join(dir, 'repo')
  fs.mkdirSync(repo)
  config = path.join(dir, 'home', 'config.toml')
})

// CODEX§11
describe('acceptCodexTrust', () => {
  it('adds a trusted projects table for the folder and keeps everything already in the file', () => {
    fs.mkdirSync(path.dirname(config))
    fs.writeFileSync(config, 'model = "gpt-5"\n[features]\napps = false')
    acceptCodexTrust(config, repo)
    expect(fs.readFileSync(config, 'utf8')).toBe(
      `model = "gpt-5"\n[features]\napps = false\n\n[projects."${repo}"]\ntrust_level = "trusted"\n`
    )
  })

  it('creates the file when Codex has none yet', () => {
    acceptCodexTrust(config, repo)
    expect(fs.readFileSync(config, 'utf8')).toBe(`[projects."${repo}"]\ntrust_level = "trusted"\n`)
  })

  it.each([
    ['nothing', ''],
    ['a comment', ' # work'],
    ['a comment with no space before it', '# work']
  ])(
    'leaves a folder the person already answered for alone, even when the answer was no, and does not rewrite the file, so a save Codex makes at that moment is never lost, with %s after the header',
    (_, comment) => {
      fs.mkdirSync(path.dirname(config))
      const answered = `[projects."${repo}"]${comment}\ntrust_level = "untrusted"\n`
      fs.writeFileSync(config, answered)
      const file = fs.statSync(config).ino
      acceptCodexTrust(config, repo)
      expect(fs.readFileSync(config, 'utf8')).toBe(answered)
      expect(fs.statSync(config).ino).toBe(file)
    }
  )

  it('takes a ] # inside the quotes as part of the folder’s name, not as a comment, so two folders alike up to there each have their own answer', () => {
    const answeredNo = path.join(dir, 'x] # y')
    const trusted = path.join(dir, 'x] # z')
    fs.mkdirSync(answeredNo)
    fs.mkdirSync(trusted)
    fs.mkdirSync(path.dirname(config))
    const before = `[projects."${answeredNo}"] # work\ntrust_level = "untrusted"\n`
    fs.writeFileSync(config, before)
    acceptCodexTrust(config, answeredNo)
    acceptCodexTrust(config, trusted)
    expect(fs.readFileSync(config, 'utf8')).toBe(
      `${before}\n[projects."${trusted}"]\ntrust_level = "trusted"\n`
    )
    expect(codexTrustsFolder(config, answeredNo)).toBe(false)
    expect(codexTrustsFolder(config, trusted)).toBe(true)
  })
})

// CODEX§15 PLATFORM§43
it("a trust written through an account home's link to the shared config lands in the shared file and leaves the link in place", () => {
  const shared = path.join(dir, 'shared.toml')
  fs.writeFileSync(shared, 'model = "gpt-5"\n')
  fs.mkdirSync(path.dirname(config))
  fs.symlinkSync(shared, config)
  acceptCodexTrust(config, repo)
  acceptCodexHookTrust(config, 'k', 'sha256:1')
  expect(fs.lstatSync(config).isSymbolicLink()).toBe(true)
  expect(fs.readFileSync(shared, 'utf8')).toContain(`[projects."${repo}"]`)
  expect(fs.readFileSync(shared, 'utf8')).toContain('[hooks.state."k"]\ntrusted_hash = "sha256:1"')
})

// CODEX§27
describe('acceptCodexHookTrust', () => {
  const KEY = '/<session-flags>/config.toml:pre_tool_use:0:0'

  it('adds one trust table for the hook and keeps everything already in the file', () => {
    fs.mkdirSync(path.dirname(config))
    fs.writeFileSync(config, 'model = "gpt-5"\n')
    acceptCodexHookTrust(config, KEY, 'sha256:new')
    expect(fs.readFileSync(config, 'utf8')).toBe(
      `model = "gpt-5"\n\n[hooks.state."${KEY}"]\ntrusted_hash = "sha256:new"\n`
    )
  })

  it.each([
    ['nothing', ''],
    ['a comment', '  # my note'],
    ['a comment with no space before it', '# my note']
  ])(
    "replaces the hash of the hook's existing table in place, never adds a second table for it, which would stop every hook, and keeps the table's other keys, its header line and every other table, with %s after the header",
    (_, comment) => {
      fs.mkdirSync(path.dirname(config))
      const before = (hash: string): string =>
        `model = "gpt-5"\n\n[hooks.state."${KEY}"]${comment}\ntrusted_hash = "${hash}"\nenabled = true\n\n[hooks.state."other"]\ntrusted_hash = "sha256:keep"\n\n[features]\napps = false\n`
      fs.writeFileSync(config, before('sha256:old'))
      acceptCodexHookTrust(config, KEY, 'sha256:new')
      acceptCodexHookTrust(config, KEY, 'sha256:new')
      expect(fs.readFileSync(config, 'utf8')).toBe(before('sha256:new'))
      expect(codexHookTrusted(config, KEY, 'sha256:new')).toBe(true)
    }
  )

  it('leaves alone a table whose header only starts like the hook’s, or has anything but a comment after the ], and adds its own', () => {
    fs.mkdirSync(path.dirname(config))
    const before = `[hooks.state."${KEY}"] junk # my note\ntrusted_hash = "sha256:new"\n[hooks.state."${KEY}".more] # my note\ntrusted_hash = "sha256:new"\n`
    fs.writeFileSync(config, before)
    expect(codexHookTrusted(config, KEY, 'sha256:new')).toBe(false)
    acceptCodexHookTrust(config, KEY, 'sha256:new')
    expect(fs.readFileSync(config, 'utf8')).toBe(
      `${before}\n[hooks.state."${KEY}"]\ntrusted_hash = "sha256:new"\n`
    )
  })

  it('keeps a file saved with CRLF line ends all CRLF, both when it replaces a hash and when it adds a table', () => {
    fs.mkdirSync(path.dirname(config))
    fs.writeFileSync(
      config,
      `model = "gpt-5"\r\n\r\n[hooks.state."${KEY}"] # my note\r\ntrusted_hash = "sha256:old"\r\nenabled = true\r\n`
    )
    acceptCodexHookTrust(config, KEY, 'sha256:new')
    acceptCodexHookTrust(config, 'other', 'sha256:other')
    acceptCodexTrust(config, repo)
    expect(fs.readFileSync(config, 'utf8')).toBe(
      `model = "gpt-5"\r\n\r\n[hooks.state."${KEY}"] # my note\r\ntrusted_hash = "sha256:new"\r\nenabled = true\r\n\r\n[hooks.state."other"]\r\ntrusted_hash = "sha256:other"\r\n\r\n[projects."${repo}"]\r\ntrust_level = "trusted"\r\n`
    )
  })

  it('finds the LF table an older Koloft added to a CRLF file and replaces its hash in place, leaving the file all CRLF', () => {
    fs.mkdirSync(path.dirname(config))
    fs.writeFileSync(
      config,
      `model = "gpt-5"\r\n\n[hooks.state."${KEY}"]\ntrusted_hash = "sha256:old"\n`
    )
    acceptCodexHookTrust(config, KEY, 'sha256:new')
    expect(fs.readFileSync(config, 'utf8')).toBe(
      `model = "gpt-5"\r\n\r\n[hooks.state."${KEY}"]\r\ntrusted_hash = "sha256:new"\r\n`
    )
  })
})

// CODEX§14
describe('codexTrustsFolder', () => {
  it('says yes only for a table of the folder that says trusted, so a scheduled run is warned before it would stall', () => {
    expect(codexTrustsFolder(config, repo)).toBe(false)
    fs.mkdirSync(path.dirname(config))
    fs.writeFileSync(
      config,
      `[projects."${repo}"]\ntrust_level = "untrusted"\n[projects."${dir}"]\ntrust_level = "trusted"\n`
    )
    expect(codexTrustsFolder(config, repo)).toBe(false)
    fs.writeFileSync(config, '')
    acceptCodexTrust(config, repo)
    expect(codexTrustsFolder(config, repo)).toBe(true)
  })

  it.each([' # work', '# work'])(
    'reads the table of a folder as trusted with "%s" after its header',
    (comment) => {
      fs.mkdirSync(path.dirname(config))
      fs.writeFileSync(config, `[projects."${repo}"]${comment}\ntrust_level = "trusted"\n`)
      expect(codexTrustsFolder(config, repo)).toBe(true)
    }
  )

  it('reads a single-quoted trusted as trusted, as the trust script does, so the app never adds a second table for a folder the script left alone', () => {
    fs.mkdirSync(path.dirname(config))
    fs.writeFileSync(config, `[projects."${repo}"]\ntrust_level = 'trusted' # mine\n`)
    expect(codexTrustsFolder(config, repo)).toBe(true)
  })

  it('reads a trust line Codex could not parse, with unmatched quotes or text after the value, as not trusted', () => {
    fs.mkdirSync(path.dirname(config))
    for (const line of [`trust_level = "trusted'`, `trust_level = "trusted" junk`]) {
      fs.writeFileSync(config, `[projects."${repo}"]\n${line}\n`)
      expect(codexTrustsFolder(config, repo)).toBe(false)
    }
  })
})
