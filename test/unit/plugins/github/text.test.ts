import { describe, expect, it } from 'vitest'
import { WRITE_DECLINED_REFUSAL } from '../../../../src/core/connector'
import type { SessionInfo } from '../../../../src/shared/types'
import { githubVerb } from '../../../../src/plugins/github/main/ghVerb'
import type { GhResult } from '../../../../src/core/gh'
import { failingChecksText } from '../../../../src/plugins/github/main/prChecks'
import {
  account,
  KEY_NOT_READABLE_THERE,
  koloftWithGithub,
  NO_GH_THERE,
  ON_A_MACHINE,
  type Setup
} from '../../helpers/githubPlugin'

const A_RANDOM_MARK = /(?<=KOLOFT-UNTRUSTED-(?:START|END)-)\w+/g
const BOB = account('bob', { default: true })
const FRANK_ON_GITLAB = account('frank', { host: 'gitlab.com', platform: 'gitlab' })
const REPO = { owner: 'acme', repo: 'widgets' }
const JOB_LINK = 'https://github.com/acme/widgets/actions/runs/1/job/22'

async function said(
  args: string[],
  over: { ok?: boolean; out?: string; butler?: boolean; owner?: 'allows' | 'declines' } = {}
): Promise<string> {
  const ran = { ok: over.ok ?? true, out: over.out ?? 'OPEN' }
  const verb = githubVerb({
    run: async () => ran,
    runOnceAllowed: async () =>
      over.owner === 'declines' ? { notRun: WRITE_DECLINED_REFUSAL } : ran,
    isButler: () => over.butler ?? false,
    accountsList: () => ''
  })
  const reply = await verb(args, { tabId: 'pty-1', cwd: '/ws/app', session: {} as SessionInfo })
  return `$ koloft gh ${args.join(' ')}${over.butler ? '  (butler)' : ''}${over.owner ? `  (the owner ${over.owner} it)` : ''}\n  exit ${reply.exit}: ${reply.text.replace(A_RANDOM_MARK, '<random>')}`
}

async function withAccounts(when: string, setup: Setup, args = ['pr', 'list']): Promise<string> {
  const reply = await koloftWithGithub({ cwd: '/ws/app', ...setup }).call('gh', args)
  return `$ koloft gh ${args.join(' ')}  (${when})\n  exit ${reply.exit}: ${reply.text}`
}

const answer = (code: number, stdout = '', stderr = ''): GhResult => ({
  code,
  stdout,
  stderr,
  missing: false
})

describe('the full text of koloft gh and of a failing check, pinned so that moving them changes no character', () => {
  it('what the agent hears from koloft gh, for each refusal and for what gh said', async () => {
    const lines = [
      await said([]),
      await said(['--help']),
      await said(['auth', 'token']),
      await said(['api', 'user', '--jq', 'env.GH_TOKEN']),
      await said(['pr', 'checkout', '1', '--', '--depth=1']),
      await said(['issue', 'create', '--title', '修好登录'], { butler: true }),
      await said(['secret', 'set', 'NPM_TOKEN', '--body', 'hunter2']),
      await said(['variable', 'set', 'REGION']),
      await said(['repo', 'delete', 'o/r', '--yes'], { owner: 'declines' }),
      await said(['repo', 'delete', 'o/r', '--yes'], {
        owner: 'allows',
        ok: false,
        out: 'HTTP 403: Must have admin rights to Repository.'
      }),
      await said(['pr', 'view', '389'], { ok: false, out: 'no pull requests found' }),
      await said(['pr', 'view', '389'], { out: 'title:\tFix login\n' }),
      await withAccounts('a session, no account picked', { known: [BOB] }),
      await withAccounts('a session, its account expired', {
        picked: { '/': { ...BOB, status: 'expired' } }
      }),
      await withAccounts('a session, its key cannot be read', {
        login: 'bob',
        keyNotReadable: [BOB]
      }),
      await withAccounts('a session on a machine, its key cannot be read there', {
        ...ON_A_MACHINE,
        picked: { [ON_A_MACHINE.workspace]: BOB },
        machineAnswers: KEY_NOT_READABLE_THERE
      }),
      await withAccounts('a session on a machine without gh', {
        ...ON_A_MACHINE,
        picked: { [ON_A_MACHINE.workspace]: BOB },
        machineAnswers: NO_GH_THERE
      }),
      await withAccounts('a session, a GitLab account picked', {
        picked: { '/': FRANK_ON_GITLAB }
      }),
      await withAccounts('a session, a command for another server', { login: 'bob' }, [
        'api',
        '--hostname',
        'ghe.example.com',
        'user'
      ]),
      await withAccounts('a session', { login: 'bob' }, ['accounts']),
      await withAccounts('a session', { login: 'bob' }, ['pr', 'list', '--account', 'bob']),
      await withAccounts('the butler', { butler: true, known: [BOB] }, ['accounts']),
      await withAccounts('the butler, no account on this Mac', { butler: true }),
      await withAccounts('the butler, no account on that server', { butler: true, known: [BOB] }, [
        'pr',
        'list',
        '--repo',
        'ghe.example.com/acme/app'
      ]),
      await withAccounts(
        'the owner allowed it, the account changed meanwhile',
        {
          login: 'bob',
          known: [BOB, account('carol')],
          whileItWaits: ({ picked }) => (picked['/ws/app'] = account('carol'))
        },
        ['repo', 'delete', 'o/r']
      )
    ]
    await expect(lines.join('\n') + '\n').toMatchFileSnapshot('./text/gh-replies.txt')
  })

  it('what the agent is handed for a pull request whose check failed', async () => {
    const text = await failingChecksText(
      async (args) =>
        args[0] === 'pr'
          ? answer(
              0,
              JSON.stringify([{ name: 'test', bucket: 'fail', link: JOB_LINK, workflow: 'CI' }])
            )
          : answer(0, 'test\tRun npm test\t2026-10-07T13:25:40.2831910Z ##[error]boom\n'),
      REPO,
      7
    )
    await expect(text).toMatchFileSnapshot('./text/failing-checks.txt')
  })
})
