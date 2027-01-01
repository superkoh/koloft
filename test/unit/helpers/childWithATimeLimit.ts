import { spawnSync } from 'child_process'

export const CHILD_TIME_LIMIT_MS = 20_000
const CUT_SHORT_EXIT = 124
const NO_LOCALE_WARNING_OF_PERLS_OWN = { PERL_BADLANG: '0' }

const RUN_IN_ITS_OWN_GROUP_WITH_A_LIMIT = `
use Time::HiRes qw(alarm);
my ($seconds, @command) = @ARGV;
my $pid = fork;
die "fork: $!\\n" unless defined $pid;
if ($pid == 0) {
  setpgrp(0, 0);
  delete $ENV{PERL_BADLANG};
  exec { $command[0] } @command or die "$command[0]: $!\\n";
}
setpgrp($pid, $pid);
$SIG{ALRM} = sub { kill 'KILL', -$pid; waitpid $pid, 0; exit ${CUT_SHORT_EXIT} };
$SIG{$_} = $SIG{ALRM} for qw(INT TERM HUP);
alarm $seconds;
waitpid $pid, 0;
alarm 0;
my $status = $?;
kill 'KILL', -$pid;
exit($status & 127 ? 128 + ($status & 127) : $status >> 8);
`

export interface ChildOptions {
  input?: string
  env?: NodeJS.ProcessEnv
  cwd?: string
  limitMs?: number
}

export interface ChildResult {
  status: number
  stdout: string
  stderr: string
}

export function resultWithATimeLimit(
  file: string,
  args: readonly string[],
  { input, env = process.env, cwd, limitMs = CHILD_TIME_LIMIT_MS }: ChildOptions = {}
): ChildResult {
  const command = [file, ...args].join(' ')
  const res = spawnSync(
    '/usr/bin/perl',
    ['-e', RUN_IN_ITS_OWN_GROUP_WITH_A_LIMIT, String(limitMs / 1000), file, ...args],
    { input, env: { ...env, ...NO_LOCALE_WARNING_OF_PERLS_OWN }, cwd, encoding: 'utf8' }
  )
  if (res.error) throw new Error(`${command} could not run: ${res.error.message}`)
  if (res.status === CUT_SHORT_EXIT)
    throw new Error(
      `${command} did not finish within ${limitMs} ms; it and every process it started were killed.\n${res.stderr}`
    )
  return { status: res.status!, stdout: res.stdout, stderr: res.stderr }
}

export function runWithATimeLimit(
  file: string,
  args: readonly string[],
  options?: ChildOptions
): string {
  const { status, stdout, stderr } = resultWithATimeLimit(file, args, options)
  if (status !== 0) throw new Error(`${[file, ...args].join(' ')} exited ${status}:\n${stderr}`)
  return stdout
}
