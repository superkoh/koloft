import argparse
import json
import os
import pty
import re
import select
import shutil
import signal
import subprocess
import sys
import tempfile
import termios
import struct
import fcntl
import threading
import time
import uuid

HOOK_EVENTS = {
    'PreToolUse': ('Bash', 'shell-before'),
    'SessionStart': (None, 'start'),
    'SessionEnd': (None, 'end'),
    'UserPromptSubmit': (None, 'prompt'),
    'PreCompact': (None, 'compacting'),
    'Stop': (None, 'stop'),
    'StopFailure': (None, 'stop-failed'),
}

DROP_ENV_PREFIXES = ('KOLOFT_', 'PLAYWRIGHT_')
DROP_ENV = {'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT', 'ANT_ACCOUNT'}
PROGRAM_STATUS_REPLY = b'\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\'
EXTRA_LATENCIES_MS =[0, 10, 50, 100, 250, 500, 1000, 2000]


def now_ms():
    return time.time() * 1000.0


def shq(s):
    return "'" + s.replace("'", "'\\''") + "'"


def hook_settings(hook_script, reg_dir, tab):
    hooks = {}
    for name, (matcher, event) in HOOK_EVENTS.items():
        entry = {'hooks': [{'type': 'command', 'command': f'{shq(hook_script)} {shq(reg_dir)} {shq(tab)} {event}'}]}
        if matcher:
            entry['matcher'] = matcher
        hooks[name] = [entry]
    return {'skipDangerousModePermissionPrompt': True, 'env': {'CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS': ''}, 'hooks': hooks}


def bucket_of(cwd):
    return re.sub(r'[^a-zA-Z0-9]', '-', cwd)


def parse_ts(s):
    try:
        from datetime import datetime
        return datetime.fromisoformat(s.replace('Z', '+00:00')).timestamp() * 1000.0
    except Exception:
        return None


def turn_piece(obj):
    t = obj.get('type')
    if obj.get('isSidechain'):
        return None
    msg = obj.get('message') or {}
    content = msg.get('content')
    if t == 'user':
        if obj.get('isMeta') or obj.get('isCompactSummary'):
            return None
        if isinstance(content, str) and content.strip():
            return 'user'
        if isinstance(content, list) and any(isinstance(b, dict) and b.get('type') == 'text' for b in content):
            return 'user'
        return None
    if t == 'assistant':
        if isinstance(content, list) and any(isinstance(b, dict) and b.get('type') == 'text' and (b.get('text') or '').strip() for b in content):
            return 'assistant'
    return None


class Poller(threading.Thread):
    def __init__(self, status_log, transcript, interval_s):
        super().__init__(daemon=True)
        self.status_log = status_log
        self.transcript = transcript
        self.interval_s = interval_s
        self.stop_flag = False
        self.hook_events = []
        self.lines = []
        self.first_nonempty_ms = None
        self._slog_off = 0
        self._slog_tail = b''
        self._tr_off = 0
        self._tr_tail = b''
        self.max_gap_ms = 0.0

    def _read_new(self, path, off, tail):
        try:
            size = os.path.getsize(path)
        except OSError:
            return off, tail, [], None
        if size <= off:
            return off, tail, [], size
        with open(path, 'rb') as f:
            f.seek(off)
            data = f.read(size - off)
        buf = tail + data
        parts = buf.split(b'\n')
        return off + len(data), parts[-1], parts[:-1], size

    def run(self):
        last = now_ms()
        while not self.stop_flag:
            t = now_ms()
            self.max_gap_ms = max(self.max_gap_ms, t - last)
            last = t
            self._slog_off, self._slog_tail, slines, _ = self._read_new(self.status_log, self._slog_off, self._slog_tail)
            for raw in slines:
                try:
                    obj = json.loads(raw)
                except Exception:
                    continue
                self.hook_events.append({'event': obj.get('event'), 'seen_ms': t, 'source': obj.get('source')})
            self._tr_off, self._tr_tail, tlines, size = self._read_new(self.transcript, self._tr_off, self._tr_tail)
            if size and self.first_nonempty_ms is None:
                self.first_nonempty_ms = t
            for raw in tlines:
                try:
                    obj = json.loads(raw)
                except Exception:
                    continue
                self.lines.append({
                    'type': obj.get('type'),
                    'piece': turn_piece(obj),
                    'ts_ms': parse_ts(obj.get('timestamp') or ''),
                    'landed_ms': t,
                    'bytes_end': None,
                })
            time.sleep(self.interval_s)


def verdict(poller, extra_ms):
    start = next((e for e in poller.hook_events if e['event'] == 'start'), None)
    if not start:
        return None
    bind_ms = start['seen_ms'] + extra_ms
    landed = [l for l in poller.lines if l['landed_ms'] <= bind_ms]
    if poller.first_nonempty_ms is None or poller.first_nonempty_ms > bind_ms:
        return 'live (file empty at bind)'
    pieces = [l for l in landed if l['piece']]
    if not pieces:
        return 'live (no turn line at bind)'
    last = pieces[-1]
    if last['ts_ms'] is not None and last['ts_ms'] < bind_ms:
        return 'HISTORY (dropped)'
    return 'live (turn line stamped after bind)'


def drive(args, run_no, stressed):
    work = tempfile.mkdtemp(prefix='race-', dir=args.scratch)
    reg = os.path.join(work, 'reg')
    os.makedirs(reg)
    tab = f'probe-tab-{run_no}'
    settings_path = os.path.join(work, 'settings.json')
    with open(settings_path, 'w') as f:
        json.dump(hook_settings(args.hook_script, reg, tab), f)
    sid = str(uuid.uuid4())
    cwd = os.path.realpath(args.cwd)
    transcript = os.path.join(os.path.expanduser('~/.claude/projects'), bucket_of(cwd), sid + '.jsonl')
    status_log = os.path.join(reg, tab + '.status.jsonl')
    env = {k: v for k, v in os.environ.items() if k not in DROP_ENV and not k.startswith(DROP_ENV_PREFIXES)}
    env['TERM'] = 'xterm-256color'
    if args.token:
        env['CLAUDE_CODE_OAUTH_TOKEN'] = args.token
    argv = [args.claude, '--settings', settings_path, '--session-id', sid, '--model', args.model, '--', args.task]
    poller = Poller(status_log, transcript, args.poll_ms / 1000.0)
    poller.start()
    launch_ms = now_ms()
    pid, fd = pty.fork()
    if pid == 0:
        os.chdir(cwd)
        os.execve(args.claude, argv, env)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 120, 0, 0))
    screen = b''
    trusted = False
    deadline = time.time() + args.timeout_s
    stop_seen_ms = None
    while time.time() < deadline:
        r, _, _ = select.select([fd], [], [], 0.05)
        if r:
            try:
                chunk = os.read(fd, 65536)
            except OSError:
                break
            if not chunk:
                break
            screen = (screen + chunk)[-20000:]
            if b'\x1b]7501;?' in chunk:
                os.write(fd, PROGRAM_STATUS_REPLY)
            if b'\x1b]11;?' in chunk:
                os.write(fd, b'\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\')
            if not trusted and b'trust' in screen and b'confirm' in screen:
                time.sleep(0.3)
                os.write(fd, b'\x1b[B')
                time.sleep(0.3)
                os.write(fd, b'\r')
                trusted = True
        if stop_seen_ms is None and any(e['event'] in ('stop', 'stop-failed') for e in poller.hook_events):
            stop_seen_ms = now_ms()
        if stop_seen_ms is not None and now_ms() - stop_seen_ms > 300:
            break
    try:
        os.kill(pid, signal.SIGHUP)
    except ProcessLookupError:
        pass
    end_wait = time.time() + 5
    while time.time() < end_wait:
        try:
            done, _ = os.waitpid(pid, os.WNOHANG)
        except ChildProcessError:
            break
        if done:
            break
        try:
            select.select([fd], [], [], 0.05)
            os.read(fd, 65536)
        except OSError:
            pass
    else:
        try:
            os.kill(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    time.sleep(0.3)
    poller.stop_flag = True
    poller.join()
    try:
        os.close(fd)
    except OSError:
        pass
    start = next((e for e in poller.hook_events if e['event'] == 'start'), None)
    prompt = next((e for e in poller.hook_events if e['event'] == 'prompt'), None)
    stop = next((e for e in poller.hook_events if e['event'] in ('stop', 'stop-failed')), None)
    first_user = next((l for l in poller.lines if l['piece'] == 'user'), None)
    first_asst = next((l for l in poller.lines if l['piece'] == 'assistant'), None)

    def rel(x):
        return None if x is None or launch_ms is None else round(x - launch_ms, 1)

    result = {
        'run': run_no,
        'stressed': stressed,
        'transcript_found': os.path.exists(transcript),
        'trust_dialog_answered': trusted,
        'poller_max_gap_ms': round(poller.max_gap_ms, 1),
        'hook_start_seen': rel(start and start['seen_ms']),
        'hook_prompt_seen': rel(prompt and prompt['seen_ms']),
        'hook_stop_seen': rel(stop and stop['seen_ms']),
        'transcript_first_nonempty': rel(poller.first_nonempty_ms),
        'first_user_line_landed': rel(first_user and first_user['landed_ms']),
        'first_user_line_stamp': rel(first_user and first_user['ts_ms']),
        'first_assistant_line_landed': rel(first_asst and first_asst['landed_ms']),
        'first_assistant_line_stamp': rel(first_asst and first_asst['ts_ms']),
        'line_types_before_start_hook': [l['type'] for l in poller.lines if start and l['landed_ms'] <= start['seen_ms']],
        'margin_user_line_after_start_hook_ms': (round(first_user['landed_ms'] - start['seen_ms'], 1) if first_user and start else None),
        'margin_user_stamp_after_start_hook_ms': (round(first_user['ts_ms'] - start['seen_ms'], 1) if first_user and start and first_user['ts_ms'] else None),
        'verdict_by_extra_koloft_latency_ms': {str(x): verdict(poller, x) for x in EXTRA_LATENCIES_MS},
    }
    if args.keep_transcripts:
        result['_transcript'] = transcript
    if args.screen_dump:
        with open(args.screen_dump, 'wb') as f:
            f.write(screen)
    shutil.rmtree(work, ignore_errors=True)
    return result


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--claude', required=True)
    p.add_argument('--hook-script', required=True)
    p.add_argument('--cwd', required=True)
    p.add_argument('--scratch', required=True)
    p.add_argument('--out', required=True)
    p.add_argument('--runs', type=int, default=5)
    p.add_argument('--stress', type=int, default=0)
    p.add_argument('--model', default='haiku')
    p.add_argument('--task', default='Reply with the single word: ok')
    p.add_argument('--poll-ms', type=float, default=1.0)
    p.add_argument('--timeout-s', type=float, default=90.0)
    p.add_argument('--keep-transcripts', action='store_true')
    p.add_argument('--screen-dump')
    p.add_argument('--keychain-account')
    p.add_argument('--seed-fresh-home', action='store_true')
    args = p.parse_args()
    args.token = None
    if args.seed_fresh_home:
        os.makedirs(args.cwd, exist_ok=True)
        cfg = os.path.expanduser('~/.claude.json')
        if not os.path.exists(cfg):
            with open(cfg, 'w') as f:
                json.dump({'hasCompletedOnboarding': True, 'projects': {os.path.realpath(args.cwd): {'hasTrustDialogAccepted': True}}}, f)
    if args.keychain_account:
        got = subprocess.run(['security', 'find-generic-password', '-s', 'koloft-claude-oauth', '-a', args.keychain_account, '-w'], capture_output=True, text=True)
        args.token = got.stdout.strip() or None
        if not args.token:
            sys.exit('no sign-in found for that account')
    burners = [subprocess.Popen(['yes'], stdout=subprocess.DEVNULL) for _ in range(args.stress)]
    try:
        time.sleep(1.0 if burners else 0)
        with open(args.out, 'a') as out:
            for i in range(args.runs):
                res = drive(args, i, args.stress)
                out.write(json.dumps(res) + '\n')
                out.flush()
                print(json.dumps({k: res[k] for k in ('run', 'stressed', 'hook_start_seen', 'first_user_line_landed', 'margin_user_line_after_start_hook_ms', 'verdict_by_extra_koloft_latency_ms')}), flush=True)
    finally:
        for b in burners:
            b.kill()


if __name__ == '__main__':
    main()
