import { GitMachineAccounts } from '../../../src/main/gitMachineAccounts'
import { LOOK_AT_THE_SHELL_FILES } from '../../../src/main/remote/gitAccounts'
import { remoteAnswerCommand } from '../../../src/main/remote/install'
import type { RunResult } from '../../../src/main/remote/ssh'
import { MACHINE, shellOnThisMacAsTheMachine, type MachineSetup } from './agentTabs'
import type { SshConnection } from './machineWithOwnCopies'
import { writeProgram } from './ownCopy'

export const scriptIn = (cmd: string): string =>
  Buffer.from(cmd.slice(cmd.lastIndexOf(' ') + 1), 'base64').toString('utf8')
export const looksAtTheShellFiles = (cmd: string): boolean =>
  scriptIn(cmd).includes(LOOK_AT_THE_SHELL_FILES)

export function theirLoginShellThere(there: {
  inHome: (...name: string[]) => string
  write: (file: string, text: string) => void
}) {
  const { inHome, write } = there
  let shell: string
  let environmentSetBySshd: Record<string, string>
  let says: Partial<MachineSetup>
  let answers: Promise<unknown>[]

  const inItsShell = shellOnThisMacAsTheMachine(
    () => inHome(),
    () => shell,
    () => environmentSetBySshd
  )
  const run: MachineSetup['run'] = (cmd, opts) => inItsShell(`export SHELL=${shell}; ${cmd}`, opts)

  const theirProfileSays = (file: string, ...lines: string[]): void => {
    const profile = [
      'echo Welcome to the box',
      'export A_KEY_OF_THEIR_SHELL=made-up',
      'export PATH="$HOME/.local/bin:/usr/bin:/bin"',
      ...lines
    ]
    write(inHome(file), `${profile.join('\n')}\n`)
  }

  const theirLoginShellReads = (itsShell: string, file: string, ...lines: string[]): void => {
    theirProfileSays(file, ...lines)
    shell = itsShell
    let aTabHasNothingElseToDo = (): void => {}
    const accounts = new GitMachineAccounts((_machine, script, args) => {
      const slowUnlessTheFirst = answers.length
        ? new Promise<void>((done) => (aTabHasNothingElseToDo = done))
        : undefined
      const answer = async (): Promise<RunResult> => {
        await slowUnlessTheFirst
        const said = await run(remoteAnswerCommand(script, args))
        return { ...said, stdout: said.stdout.toString() }
      }
      const answered = answer()
      answers.push(answered)
      return answered
    })
    says = {
      loginPath: () => accounts.loginPath(MACHINE),
      updateSwitches: (shellFiles) => {
        const switches = accounts.updateSwitches(MACHINE, shellFiles)
        return () => {
          const got = switches()
          aTabHasNothingElseToDo()
          return got
        }
      }
    }
  }

  const aFishThatRewritesItsOwnFileAtEachStart = (
    readsItsConfigWhen: string
  ): { file: string; given: () => string } => ({
    file: '.config/fish/config.fish',
    given: () => {
      const config = '"$HOME/.config/fish/config.fish"'
      const itsOwnFile = '"$HOME/.config/fish/fish_variables"'
      const starts = `${readsItsConfigWhen} && { . ${config}; echo started >> ${itsOwnFile}; }`
      writeProgram(inHome('fish'), `#!/bin/sh\n${starts}\nshift\nexec sh -c "$@"\n`)
      return inHome('fish')
    }
  })

  return {
    theirProfileSays,
    theirLoginShellReads,
    run,
    says: () => says,
    sshdSetsForEveryShell: (name: string, value: string): void => {
      environmentSetBySshd[name] = value
    },
    connection: (): SshConnection => ({ loginShell: shell, environmentSetBySshd }),
    hasAnsweredEveryAsk: () => Promise.all(answers),
    isAPlainShThatIsNeverAsked: (): void => {
      shell = '/bin/sh'
      environmentSetBySshd = {}
      says = {}
      answers = []
    },
    aBashWhoseProfileLoadsItsBashrc: {
      shell: 'bash',
      file: '.bashrc',
      given: () => {
        write(inHome('.profile'), '. "$HOME/.bashrc"\n')
        return '/bin/bash'
      }
    },
    aFishThatReadsItsFileForEveryCommand: {
      shell: 'a stand-in for fish',
      ...aFishThatRewritesItsOwnFileAtEachStart('true')
    },
    aFishWhoseFileIsForTypedCommandsOnly: {
      shell: 'a stand-in for fish',
      ...aFishThatRewritesItsOwnFileAtEachStart('[ "$1" != -c ]')
    }
  }
}
