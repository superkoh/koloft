import { execFile } from 'child_process'
import { shq } from '@shared/shellQuote'

// CC§44
const ONLY_READS_FILES = '(version 1)(allow default)(deny network* process-fork file-write*)'
const PATH_WITH_NO_KEYCHAIN_TOOL = '/bin'
const DOCTOR_ANSWERS_WITHIN_S = 8
const SANDBOX_EXEC = '/usr/bin/sandbox-exec'

// CC§44
export function readsAllSettings(
  binary: string,
  folder: string,
  env: NodeJS.ProcessEnv | undefined
): Promise<boolean> {
  return new Promise((read) => {
    const doctor = execFile(
      SANDBOX_EXEC,
      ['-p', ONLY_READS_FILES, binary, 'doctor'],
      {
        cwd: folder,
        env: { ...env, PATH: PATH_WITH_NO_KEYCHAIN_TOOL },
        timeout: DOCTOR_ANSWERS_WITHIN_S * 1000,
        encoding: 'utf8'
      },
      (error, said) =>
        read(!error && /^Auto-updates: \w/m.test(said) && !/^Invalid settings$/m.test(said))
    )
    doctor.stdin?.end()
  })
}

// CC§44
export const UPDATES_ARE_ON_FN = `updates_are_on() {
  PERL5OPT= PATH=${PATH_WITH_NO_KEYCHAIN_TOOL} /usr/bin/perl -e 'alarm shift; exec @ARGV' ${DOCTOR_ANSWERS_WITHIN_S} ${SANDBOX_EXEC} -p ${shq(ONLY_READS_FILES)} "$1" doctor </dev/null 2>/dev/null | grep -q '^Auto-updates: enabled'
}`
