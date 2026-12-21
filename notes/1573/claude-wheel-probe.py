import os, pty, sys, json, time, uuid, select, struct, fcntl, termios, signal, re, tempfile, codecs
import pyte


class Screen(pyte.Screen):
    def scroll_up_n(self, count=None, *a, **k):
        top, bottom = self.margins or pyte.screens.Margins(0, self.lines - 1)
        saved = self.cursor.y
        for _ in range(count or 1):
            self.cursor.y = bottom
            self.index()
        self.cursor.y = saved

    def scroll_down_n(self, count=None, *a, **k):
        top, bottom = self.margins or pyte.screens.Margins(0, self.lines - 1)
        saved = self.cursor.y
        for _ in range(count or 1):
            self.cursor.y = top
            self.reverse_index()
        self.cursor.y = saved


class Stream(pyte.Stream):
    csi = dict(pyte.Stream.csi, S='scroll_up_n', T='scroll_down_n')


screen = Screen(120, 45)
stream = Stream(screen)
decoder = codecs.getincrementaldecoder('utf-8')('replace')
SCREEN_LINE = re.compile(r'turn (\d+) line (\d+):')


def top_line():
    for row in screen.display:
        m = SCREEN_LINE.search(row)
        if m:
            return [int(m.group(1)), int(m.group(2))]
    return None

BIN = sys.argv[1]
OUT = sys.argv[2]
REPEATS = int(sys.argv[3]) if len(sys.argv) > 3 else 3
COLS, ROWS = 120, 45

home = tempfile.mkdtemp(prefix='cw-', dir=os.path.dirname(OUT))
home = os.path.realpath(home)
cwd = os.path.join(home, 'proj')
os.makedirs(cwd)
os.makedirs(os.path.join(home, '.claude'))
json.dump({'tui': 'fullscreen', 'apiKeyHelper': 'echo sk-ant-fake-key',
           'skipDangerousModePermissionPrompt': True},
          open(os.path.join(home, '.claude', 'settings.json'), 'w'))
json.dump({'hasCompletedOnboarding': True, 'bypassPermissionsModeAccepted': True,
           'projects': {cwd: {'hasTrustDialogAccepted': True}}},
          open(os.path.join(home, '.claude.json'), 'w'))
enc = re.sub(r'[^A-Za-z0-9]', '-', cwd)
pdir = os.path.join(home, '.claude', 'projects', enc)
os.makedirs(pdir)
sid = str(uuid.uuid4())
with open(os.path.join(pdir, sid + '.jsonl'), 'w') as f:
    parent = None
    base = 1762000000
    common = {'isSidechain': False, 'userType': 'external', 'cwd': cwd, 'sessionId': sid,
              'version': '2.1.353', 'gitBranch': 'main'}
    for t in range(1, 301):
        u1 = str(uuid.uuid4())
        f.write(json.dumps({**common, 'parentUuid': parent, 'type': 'user',
                            'message': {'role': 'user', 'content': 'question %d about the module' % t},
                            'uuid': u1, 'timestamp': time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime(base + t * 3))}) + '\n')
        u2 = str(uuid.uuid4())
        text = '\n'.join('turn %d line %d: a line of the answer that fills some width on screen' % (t, k) for k in range(1, 21))
        f.write(json.dumps({**common, 'parentUuid': u1, 'type': 'assistant',
                            'message': {'id': 'msg_%d' % t, 'type': 'message', 'role': 'assistant',
                                        'model': 'claude-opus-4-1-20250805',
                                        'content': [{'type': 'text', 'text': text}],
                                        'stop_reason': 'end_turn',
                                        'usage': {'input_tokens': 100, 'output_tokens': 100}},
                            'uuid': u2, 'timestamp': time.strftime('%Y-%m-%dT%H:%M:%S.500Z', time.gmtime(base + t * 3))}) + '\n')
        parent = u2

env = {'HOME': home, 'PATH': '/usr/bin:/bin', 'TERM': 'xterm-256color', 'LANG': 'en_US.UTF-8',
       'CLAUDE_CODE_FORCE_SYNC_OUTPUT': '1', 'CLAUDE_CODE_DECSTBM': '1',
       'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC': '1', 'DISABLE_AUTOUPDATER': '1'}

pid, fd = pty.fork()
if pid == 0:
    os.chdir(cwd)
    os.execve(BIN, [BIN, '--resume', sid], env)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', ROWS, COLS, 0, 0))

buf = bytearray()

def pump(seconds):
    end = time.time() + seconds
    while True:
        left = end - time.time()
        if left <= 0:
            return
        r, _, _ = select.select([fd], [], [], left)
        if r:
            try:
                data = os.read(fd, 65536)
            except OSError:
                return
            buf.extend(data)
            stream.feed(decoder.decode(data))

def settle(quiet=1.0, cap=30):
    start = time.time()
    while time.time() - start < cap:
        n = len(buf)
        pump(quiet)
        if len(buf) == n:
            return

pump(4)
settle(2.0, 40)
ready = {'mouse1006': b'\x1b[?1006h' in buf, 'altScreen': b'\x1b[?1049h' in buf, 'bytes': len(buf),
         'sawTurnText': bool(re.search(rb'turn (\d+) line (\d+):', bytes(buf)))}
open(OUT + '.start.bin', 'wb').write(bytes(buf))

def report(up):
    return ('\x1b[<%d;60;20M' % (64 if up else 65)).encode()

LINE_RE = re.compile(rb'turn (\d+) line (\d+):')

def to_bottom():
    for _ in range(5):
        os.write(fd, report(False) * 100)
        pump(0.05)
    settle(0.8, 10)

def run(name, writes, per_write, gap_ms, up):
    if up:
        to_bottom()
    settle(0.6, 10)
    start_top = top_line()
    start_len = len(buf)
    t0 = time.time()
    last_write = t0
    for i in range(writes):
        os.write(fd, report(up) * per_write)
        last_write = time.time()
        pump(gap_ms / 1000.0)
    tail_start = len(buf)
    settle(0.5, 10)
    out = bytes(buf[start_len:])
    frames = out.count(b'\x1b[?2026h')
    top = top_line()
    return {'startTop': start_top,'case': name, 'up': up, 'writes': writes, 'reportsPerWrite': per_write,
            'reports': writes * per_write, 'gapMs': gap_ms, 'claudeFrames': frames,
            'bytesOut': len(out), 'topLineReached': top}

FRAME_MS = 16


def plan(policy, times):
    sends = []
    if policy == 'today':
        return [(t, 1) for t in times]
    if policy == 'trailing':
        i = 0
        while i < len(times):
            end = times[i] + FRAME_MS
            n = 0
            while i < len(times) and times[i] < end:
                n += 1
                i += 1
            sends.append((end, n))
        return sends
    if policy == 'leading':
        i = 0
        window_end = None
        held = 0
        while i < len(times) or held:
            t = times[i] if i < len(times) else None
            if window_end is not None and (t is None or t >= window_end):
                if held:
                    sends.append((window_end, held))
                    held = 0
                    window_end = window_end + FRAME_MS
                else:
                    window_end = None
                continue
            if window_end is None:
                sends.append((t, 1))
                window_end = t + FRAME_MS
            else:
                held += 1
            i += 1
        return sends


def latencies(times, sends):
    out = []
    k = 0
    for (st, n) in sends:
        for _ in range(n):
            out.append(st - times[k])
            k += 1
    return out


def run_plan(name, policy, times, up):
    if up:
        to_bottom()
    settle(0.6, 10)
    start_top = top_line()
    start_len = len(buf)
    sends = plan(policy, times)
    t0 = time.time() + 0.01
    for (st, n) in sends:
        wait = t0 + st / 1000.0 - time.time()
        if wait > 0:
            pump(wait)
        os.write(fd, report(up) * n)
    settle(0.5, 10)
    out = bytes(buf[start_len:])
    lat = sorted(latencies(times, sends))
    return {'case': name, 'policy': policy, 'up': up, 'reports': len(times), 'writes': len(sends),
            'claudeFrames': out.count(b'\x1b[?2026h'), 'bytesOut': len(out),
            'startTop': start_top, 'topLineReached': top_line(),
            'addedLatencyP50Ms': lat[len(lat) // 2], 'addedLatencyMaxMs': lat[-1]}


GESTURES = [
    ('fast flick: 60 reports 11 ms apart', [i * 11 for i in range(60)]),
    ('trackpad burst: 16 reports 14 ms apart', [i * 14 for i in range(16)]),
    ('trackpad at 120 Hz, slow: 25 reports 26 ms apart', [i * 26 for i in range(25)]),
    ('mouse notches: 20 reports 40 ms apart', [i * 40 for i in range(20)]),
]

results = []
for rep in range(REPEATS):
    for (name, times) in GESTURES:
        for policy in ('today', 'trailing', 'leading'):
            results.append({'rep': rep, **run_plan(name, policy, times, True)})
            results.append({'rep': rep, **run_plan(name, policy, times, False)})

os.kill(pid, signal.SIGTERM)
json.dump({'ready': ready, 'results': results}, open(OUT, 'w'), indent=1)
print(json.dumps(ready))
for r in results:
    print(json.dumps(r))
