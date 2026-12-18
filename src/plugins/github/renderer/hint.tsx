import { Pic, type HintWords } from '@renderer/components/hintPic'

export const GITHUB_BUTTON_PART = 'github-button'

export const GITHUB_HINT: HintWords = {
  title: 'This project is on GitHub',
  body: (
    <>
      This button is the branch&apos;s <b>pull request</b>: its dot shows the checks. Click to read
      it here;
      <b> right-click</b> for the repository and the pull-request list.
    </>
  ),
  pic: (
    <Pic h={44} label="the Workbench rail's GitHub button">
      <g>
        <path d="M44 6 v32" stroke="var(--line-2)" strokeWidth="1" />
        <rect x="14" y="11" width="22" height="22" rx="6" fill="var(--bg-3)" />
        <circle cx="25" cy="22" r="6" fill="var(--fg-dim)" />
        <circle cx="33" cy="14" r="3" fill="var(--good)" />
      </g>
    </Pic>
  )
}
