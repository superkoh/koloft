// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import type { GithubInfo, PrChecks, SessionInfo } from '../../../../src/shared/types'

let info: GithubInfo | null = null
let githubAnswers: Promise<void> = Promise.resolve()
let checks: PrChecks = { state: 'ok', checks: [] }
let failingText: string | null = null
let anAccountSignedInOrOut: () => void = () => {}

;(window as unknown as { api: unknown }).api = {
  github: {
    info: async () => {
      const answer = info
      await githubAnswers
      return answer
    },
    onInfo: () => () => {},
    checks: async () => checks,
    failingChecksText: async () => failingText
  },
  gitAccounts: {
    onUpdate: (cb: () => void) => {
      anAccountSignedInOrOut = cb
      return () => {}
    }
  },
  terminal: { paste: async () => {} }
}

const { render, renderHook, cleanup, act, waitFor } = await import('@testing-library/react')
const { useStore } = await import('../../../../src/renderer/src/store')
const { useWorkbenchGithub, GithubButton, GithubMenu } =
  await import('../../../../src/plugins/github/renderer/workbench')

afterEach(cleanup)

const SESSION = { tabId: 'pty-1', alive: true } as SessionInfo
const at = (over: Partial<GithubInfo>): GithubInfo => ({
  repoUrl: 'https://github.com/acme/widgets',
  pullsUrl: 'https://github.com/acme/widgets/pulls',
  branch: 'feature/login',
  pr: 265,
  pending: false,
  failed: false,
  canPush: true,
  ...over
})
const LINK = 'https://github.com/acme/widgets/actions/runs/1/job/2'

async function hookFor(next: GithubInfo, nextChecks: PrChecks) {
  info = next
  checks = nextChecks
  const hook = renderHook(() => useWorkbenchGithub(true, '/repo', SESSION, () => {}, 0))
  await waitFor(() => expect(hook.result.current.info).not.toBeNull())
  if (next.pr !== null) await waitFor(() => expect(hook.result.current.checksText).not.toBeNull())
  return hook
}

async function toastAfter(run: () => void): Promise<string> {
  useStore.setState({ toast: null })
  await act(async () => run())
  await waitFor(() => expect(useStore.getState().toast).not.toBeNull())
  return useStore.getState().toast ?? ''
}

describe('the full text of the Workbench GitHub button, its menu and its toasts, pinned so that moving them changes no character', () => {
  it('what the button, its menu and the toasts say', async () => {
    const lines: string[] = []
    const failing: PrChecks = {
      state: 'ok',
      checks: [
        { name: 'test', bucket: 'fail', link: LINK, workflow: 'CI' },
        { name: 'lint', bucket: 'pass', link: LINK, workflow: 'CI' }
      ]
    }
    const cases: [string, GithubInfo, PrChecks][] = [
      ['a pull request whose checks fail', at({}), failing],
      ['no pull request', at({ pr: null }), { state: 'ok', checks: [] }],
      [
        'no pull request, in a repository Koloft does not push to',
        at({ pr: null, canPush: false }),
        { state: 'ok', checks: [] }
      ]
    ]
    for (const [name, next, nextChecks] of cases) {
      const hook = await hookFor(next, nextChecks)
      const gh = hook.result.current
      const button = render(
        <GithubButton
          info={next}
          dot={gh.dot}
          label={gh.label}
          onOpen={() => {}}
          onMenu={() => {}}
        />
      )
      const menu = render(
        <GithubMenu
          gh={gh}
          info={next}
          push={async () => true}
          onClose={() => {}}
          onOpen={() => {}}
        />
      )
      lines.push(
        `== ${name}`,
        `button label: ${gh.label}`,
        `button text: ${button.container.textContent}`,
        ...[...menu.container.querySelectorAll('.mi')].map((m) => `menu: ${m.textContent}`)
      )
      hook.unmount()
      button.unmount()
      menu.unmount()
    }

    const sending = await hookFor(at({}), failing)
    failingText = null
    lines.push(
      `send with nothing failing: ${await toastAfter(() => void sending.result.current.sendFailingChecks())}`
    )
    sending.unmount()

    const failed = await hookFor(at({ pr: null }), { state: 'ok', checks: [] })
    info = at({ pr: null, failed: true })
    lines.push(
      `check again, GitHub unreachable: ${await toastAfter(failed.result.current.recheck)}`
    )
    failed.unmount()

    const none = await hookFor(at({ pr: null }), { state: 'ok', checks: [] })
    info = at({ pr: null })
    lines.push(`check again, no pull request: ${await toastAfter(none.result.current.recheck)}`)
    info = at({ pr: null, branch: null })
    lines.push(`check again, detached: ${await toastAfter(none.result.current.recheck)}`)
    none.unmount()

    await expect(lines.join('\n') + '\n').toMatchFileSnapshot('./text/workbench.txt')
  })
})

describe('the Workbench GitHub menu while an account signs in or out with the panel open', () => {
  it('Check again still ends with its message when the accounts change before GitHub answered', async () => {
    const { result } = await hookFor(at({ pr: null }), { state: 'ok', checks: [] })
    useStore.setState({ toast: null })
    let answer: () => void = () => {}
    githubAnswers = new Promise((resolve) => (answer = resolve))
    act(() => result.current.recheck())
    act(() => anAccountSignedInOrOut())
    await act(async () => answer())
    await waitFor(() =>
      expect(useStore.getState().toast).toBe('No pull request found for feature/login.')
    )
  })

  it('Open pull request… goes and comes back with whether Koloft may push there, and the repository with whether Koloft can tell which is the owner’s, without a click', async () => {
    const Menu = () => {
      const gh = useWorkbenchGithub(true, '/repo', SESSION, () => {}, 0)
      return (
        gh.info && (
          <GithubMenu
            gh={gh}
            info={gh.info}
            push={async () => true}
            onClose={() => {}}
            onOpen={() => {}}
          />
        )
      )
    }
    const pushable = at({ pr: null })
    const onlyShown = at({ pr: null, canPush: false })
    info = pushable
    const { findByText, queryByText } = render(<Menu />)
    await findByText('Open pull request…')
    for (const next of [onlyShown, pushable, null, pushable]) {
      info = next
      act(() => anAccountSignedInOrOut())
      await waitFor(() =>
        expect({
          repository: queryByText('Open repository') !== null,
          newPullRequest: queryByText('Open pull request…') !== null
        }).toEqual({ repository: next !== null, newPullRequest: next === pushable })
      )
    }
  })
})
