import sys, os, pty, time, select, shutil, subprocess, json, signal, struct, fcntl, termios, re, glob

sys.path.insert(0, os.environ.get('PYTE_SITE', ''))
import pyte

CODEX = os.environ['PROBE_CODEX']
AUTH = os.environ['PROBE_AUTH_JSON']
ROOT = os.environ['PROBE_ROOT']

case = json.load(open(sys.argv[1]))
name = case['name']
base = os.path.join(ROOT, name)
shutil.rmtree(base, ignore_errors=True)
home = os.path.join(base, 'h')
server_home = os.path.join(base, 'sc')
tui_home = os.path.join(base, 'tc') if case.get('split') else server_home
proj = os.path.join(base, 'proj')
if case.get('copyHomeFrom'):
    shutil.copytree(os.path.join(ROOT, case['copyHomeFrom'], 'sc'), server_home)
    proj = os.path.join(ROOT, case['copyHomeFrom'], 'proj')
for d in (home, server_home, tui_home, proj):
    os.makedirs(d, exist_ok=True)


def config(model):
    lines = ['cli_auth_credentials_store = "file"']
    if model:
        lines.insert(0, 'model = "%s"' % model)
    if case.get('effort'):
        lines.insert(0, 'model_reasoning_effort = "%s"' % case['effort'])
    lines += ['', '[projects."%s"]' % proj, 'trust_level = "trusted"', '']
    return '\n'.join(lines)


for h, model in ((server_home, case.get('serverModel')), (tui_home, case.get('tuiModel', case.get('serverModel')))):
    shutil.copy(AUTH, os.path.join(h, 'auth.json'))
    if case.get('keepConfig'):
        continue
    with open(os.path.join(h, 'config.toml'), 'w') as f:
        f.write(config(model))

sock = os.path.join('/tmp', 'p3410-%s.sock' % name)
if os.path.exists(sock):
    os.remove(sock)

senv = dict(os.environ, HOME=home, CODEX_HOME=server_home)
if case.get('rustLog'):
    senv['RUST_LOG'] = case['rustLog']
status = 'tui.status_line=["context-used","five-hour-limit","weekly-limit","git-branch","codex-version","model-with-reasoning","estimated-thread-cost","pull-request-number","current-dir"]'
slog = open(os.path.join(base, 'server.log'), 'wb')
server = subprocess.Popen([CODEX, 'app-server', '--listen', 'unix://' + sock,
                           '-c', status, '-c', 'check_for_update_on_startup=false',
                           '-c', 'sandbox_workspace_write.network_access=true',
                           '-c', 'features.default_mode_request_user_input=true'],
                          env=senv, stdout=slog, stderr=slog, cwd=proj)
for _ in range(100):
    if os.path.exists(sock):
        break
    time.sleep(0.1)

argv = [CODEX, '--remote', 'unix://' + sock, '-C', proj, '-c', status,
        '-c', 'check_for_update_on_startup=false', '-c', 'disable_paste_burst=true',
        '-c', 'features.tui_workspace=false', '-c', 'features.default_mode_request_user_input=true']
argv += case.get('tuiArgs', [])
if case.get('prompt'):
    argv.append(case['prompt'])

tenv = dict(os.environ, HOME=home, CODEX_HOME=tui_home, TERM='xterm-256color', COLORTERM='truecolor')
pid, fd = pty.fork()
if pid == 0:
    os.chdir(proj)
    os.execve(CODEX, argv, tenv)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 120, 0, 0))

screen = pyte.Screen(120, 40)
stream = pyte.ByteStream(screen)
raw = open(os.path.join(base, 'raw.bin'), 'wb')
out = open(os.path.join(base, 'screens.txt'), 'w')
t0 = time.time()


def pump(seconds):
    end = time.time() + seconds
    while time.time() < end:
        r, _, _ = select.select([fd], [], [], 0.1)
        if not r:
            continue
        try:
            data = os.read(fd, 65536)
        except OSError:
            return
        raw.write(data)
        stream.feed(data)
        if b'\x1b[6n' in data:
            os.write(fd, ('\x1b[%d;%dR' % (screen.cursor.y + 1, screen.cursor.x + 1)).encode())
        if b'\x1b[c' in data or b'\x1b[0c' in data:
            os.write(fd, b'\x1b[?1;2c')
        if b'\x1b]10;?' in data:
            os.write(fd, b'\x1b]10;rgb:ffff/ffff/ffff\x1b\\')
        if b'\x1b]11;?' in data:
            os.write(fd, b'\x1b]11;rgb:0000/0000/0000\x1b\\')
        if b'\x1b[?u' in data:
            os.write(fd, b'\x1b[?0u')


def snap(label):
    out.write('==== %s at %.1fs ====\n' % (label, time.time() - t0))
    for line in screen.display:
        out.write(line.rstrip() + '\n')
    out.flush()


def text():
    return '\n'.join(screen.display)


def wait_for(needle, seconds):
    end = time.time() + seconds
    while time.time() < end:
        pump(0.5)
        if needle in text():
            return True
    return False


seen = wait_for(case.get('waitFor', 'Use existing model'), case.get('firstWait', 20))
snap('first (question seen=%s)' % seen)
pump(case.get('holdBeforeKey', 0))
if case.get('holdBeforeKey'):
    snap('after holding %ss with no key' % case['holdBeforeKey'])
stamps = {'tuiStartedAt': time.strftime('%H:%M:%S', time.gmtime(t0)) + ('.%03d' % int((t0 % 1) * 1000))}
for key in case.get('keys', []):
    now = time.time()
    stamps['key %r at' % key] = time.strftime('%H:%M:%S', time.gmtime(now)) + ('.%03d' % int((now % 1) * 1000))
    os.write(fd, key.encode())
    pump(case.get('afterKey', 3))
    snap('after key %r' % key)
end = time.time() + case.get('tail', 0)
while time.time() < end:
    pump(1)
    if case.get('untilIdle') and 'Working (' not in text() and time.time() - t0 > 8:
        break
snap('end')

os.kill(pid, signal.SIGTERM)
time.sleep(0.5)
server.terminate()
try:
    server.wait(5)
except Exception:
    server.kill()

report = {'name': name, 'stamps': stamps}
for label, h in (('server', server_home), ('tui', tui_home)):
    with open(os.path.join(h, 'config.toml')) as f:
        report[label + 'Config'] = f.read()
rollouts = glob.glob(os.path.join(server_home, 'sessions', '**', '*.jsonl'), recursive=True)
report['rollouts'] = []
for path in rollouts:
    models, users = set(), []
    with open(path) as f:
        for line in f:
            try:
                item = json.loads(line)
            except Exception:
                continue
            p = item.get('payload') or {}
            if item.get('type') == 'turn_context':
                models.add('%s/%s' % (p.get('model'), p.get('effort') or p.get('reasoning_effort')))
            if p.get('type') == 'user_message':
                users.append('USER: ' + str(p.get('message', ''))[:80])
            if p.get('type') == 'agent_message':
                users.append('AGENT: ' + str(p.get('message', ''))[:80])
            if p.get('type') in ('task_complete', 'turn_complete', 'task_started'):
                users.append(p['type'] + ' @ ' + str(item.get('timestamp')))
    report['rollouts'].append({'file': os.path.basename(path), 'models': sorted(models), 'messages': users})
with open(os.path.join(base, 'report.json'), 'w') as f:
    json.dump(report, f, indent=1)
print(json.dumps(report, indent=1))
