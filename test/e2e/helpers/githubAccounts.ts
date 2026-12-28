import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { seedGitAccount, seedSettings, type E2EEnv } from './env'
import { startFakeGithub, type FakeGithub } from './fakeGithub'
import { gitInit } from './p1'

export const BOB_TOKEN = 'gho_e2e_bob'
export const CAROL_TOKEN = 'gho_e2e_carol'

export async function withFakeGithubFor(env: E2EEnv): Promise<FakeGithub> {
  const github = await startFakeGithub()
  env.launchEnv.KOLOFT_GITHUB_URL = github.url
  env.launchEnv.KOLOFT_GITHUB_API_URL = github.url
  seedSettings(env, { gitAutoFetch: false })
  return github
}

export function addAccount(
  env: E2EEnv,
  github: FakeGithub,
  login: string,
  token: string,
  picks: string[] = []
): void {
  github.addUser(token, { login })
  seedGitAccount(env, login, token, picks)
}

export function cloneOf(remote: string, dir: string): void {
  fs.writeFileSync(path.join(dir, '.gitignore'), 'NOTES.md\n')
  gitInit(dir)
  execFileSync('git', ['remote', 'add', 'origin', remote], { cwd: dir })
}

export async function withBobSignedIn(env: E2EEnv, body: () => Promise<void>): Promise<void> {
  const github = await withFakeGithubFor(env)
  addAccount(env, github, 'bob', BOB_TOKEN)
  try {
    await body()
  } finally {
    await github.close()
  }
}
