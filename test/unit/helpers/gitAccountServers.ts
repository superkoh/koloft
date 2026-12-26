import http from 'http'
import type { AddressInfo } from 'net'
import { startFakeForge } from '../../e2e/helpers/fakeForge'
import { startFakeGithub } from '../../e2e/helpers/fakeGithub'

export interface CodeServer {
  url: string
  addUser(key: string, user: { login: string; name?: string }): void
  removeToken(key: string): void
  close(): Promise<void>
}

function keyIn(authorization = ''): string {
  const [kind, value = ''] = authorization.split(' ')
  return kind === 'Basic' ? Buffer.from(value, 'base64').toString().split(':')[1] : value
}

async function startServerThatOnlySaysWhoAKeyBelongsTo(): Promise<CodeServer> {
  const users = new Map<string, { login: string; name?: string }>()
  const server = http.createServer((req, res) => {
    const user = users.get(keyIn(req.headers.authorization))
    res.writeHead(user ? 200 : 401, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify(
        user
          ? {
              id: 7,
              username: user.login,
              name: user.name,
              authenticatedUser: { providerDisplayName: user.login }
            }
          : {}
      )
    )
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    addUser: (key, user) => void users.set(key, user),
    removeToken: (key) => void users.delete(key),
    close: () =>
      new Promise<void>((r) => {
        server.close(() => r())
        server.closeAllConnections()
      })
  }
}

export const github = await startFakeGithub()
export const forge = await startFakeForge('gitea')
export const gitlabBitbucketAndAzure = await startServerThatOnlySaysWhoAKeyBelongsTo()

process.env.KOLOFT_GITHUB_API_URL = github.url
process.env.KOLOFT_BITBUCKET_API_URL = gitlabBitbucketAndAzure.url
