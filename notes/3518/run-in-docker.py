import argparse
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--image', required=True)
    p.add_argument('--linux-claude', required=True)
    p.add_argument('--hook-script', required=True)
    p.add_argument('--out-dir', required=True)
    p.add_argument('--keychain-account', required=True)
    p.add_argument('--runs', type=int, default=5)
    p.add_argument('--stress', type=int, default=0)
    p.add_argument('--out-name', required=True)
    args = p.parse_args()
    got = subprocess.run(['security', 'find-generic-password', '-s', 'koloft-claude-oauth', '-a', args.keychain_account, '-w'], capture_output=True, text=True)
    token = got.stdout.strip()
    if not token:
        sys.exit('no sign-in found for that account')
    env = dict(os.environ, CLAUDE_CODE_OAUTH_TOKEN=token)
    cmd = [
        'docker', 'run', '--rm',
        '-e', 'CLAUDE_CODE_OAUTH_TOKEN',
        '-e', 'HOME=/root',
        '-v', f'{os.path.realpath(args.linux_claude)}:/opt/claude/claude:ro',
        '-v', f'{os.path.realpath(args.hook_script)}:/opt/hook/sessionstart.sh:ro',
        '-v', f'{HERE}:/opt/probe:ro',
        '-v', f'{os.path.realpath(args.out_dir)}:/out',
        '--entrypoint', 'python3',
        args.image,
        '/opt/probe/first-turn-race.py',
        '--claude', '/opt/claude/claude',
        '--hook-script', '/opt/hook/sessionstart.sh',
        '--cwd', '/root/proj',
        '--scratch', '/tmp',
        '--seed-fresh-home',
        '--out', f'/out/{args.out_name}',
        '--runs', str(args.runs),
        '--stress', str(args.stress),
        '--timeout-s', '90',
    ]
    sys.exit(subprocess.run(cmd, env=env).returncode)


if __name__ == '__main__':
    main()
