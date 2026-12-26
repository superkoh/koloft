import http from 'http'
import type { AddressInfo } from 'net'
import { startFakeForge } from '../../e2e/helpers/fakeForge'
import { startFakeGithub } from '../../e2e/helpers/fakeGithub'

export interface CodeServer {
  url: string
  addUser(key: string, user: { login: string }): void
  removeToken(key: string): void
  close(): Promise<void>
}

function keyIn(authorization = ''): string {
  const [kind, value = ''] = authorization.split(' ')
  return kind === 'Basic' ? Buffer.from(value, 'base64').toString().split(':')[1] : value
}

async function startServerThatOnlySaysWhoAKeyBelongsTo(): Promise<CodeServer> {
  const logins = new Map<string, string>()
  const server = http.createServer((req, res) => {
    const login = logins.get(keyIn(req.headers.authorization))
    res.writeHead(login ? 200 : 401, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify(
        login ? { id: 7, username: login, authenticatedUser: { providerDisplayName: login } } : {}
      )
    )
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    addUser: (key, { login }) => void logins.set(key, login),
    removeToken: (key) => void logins.delete(key),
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
