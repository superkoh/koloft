import json
import re
import sys

SLEEP_GAP_MS = 60000


def rows(path):
    with open(path) as f:
        return [json.loads(l) for l in f if l.strip()]


def main():
    stalls_log = None
    files = []
    for a in sys.argv[1:]:
        if a.startswith('--stalls='):
            stalls_log = a.split('=', 1)[1]
        else:
            files.append(a)
    print('| run | CPU load | SessionStart hook seen (ms after launch) | prompt line on disk | its timestamp | reply line on disk | prompt line lands after hook (ms) | reply lands after hook (ms) | Koloft dropped it if it bound later than |')
    print('|---|---|---|---|---|---|---|---|---|')
    margins = {'idle': [], 'busy': []}
    reply_margins = {'idle': [], 'busy': []}
    for path in files:
        for r in rows(path):
            load = 'busy' if r['stressed'] else 'idle'
            hook = r['hook_start_seen']
            reply_margin = round(r['first_assistant_line_landed'] - hook, 1) if r['first_assistant_line_landed'] and hook else None
            flips = [int(k) for k, v in r['verdict_by_extra_koloft_latency_ms'].items() if v and v.startswith('HISTORY')]
            margins[load].append(r['margin_user_line_after_start_hook_ms'])
            reply_margins[load].append(reply_margin)
            print(f"| {r['run']} | {load} ({r['stressed']} busy procs) | {hook} | {r['first_user_line_landed']} | {r['first_user_line_stamp']} | {r['first_assistant_line_landed']} | {r['margin_user_line_after_start_hook_ms']} | {reply_margin} | {min(flips) if flips else 'never'} ms (of 0/10/50/100/250/500/1000/2000) |")
    print()
    for load in ('idle', 'busy'):
        m = [x for x in margins[load] if x is not None]
        rm = [x for x in reply_margins[load] if x is not None]
        if m:
            print(f'- {load}: {len(m)} runs; prompt line lands {min(m)}–{max(m)} ms after the SessionStart hook line; reply lands {min(rm)}–{max(rm)} ms after it')
    if stalls_log:
        gaps = []
        with open(stalls_log) as f:
            for line in f:
                hit = re.search(r'no new work in the (\d+) ms', line)
                if hit:
                    gaps.append(int(hit.group(1)))
        if gaps:
            asleep = [g for g in gaps if g > SLEEP_GAP_MS]
            gaps = sorted(g for g in gaps if g <= SLEEP_GAP_MS)
            over = lambda n: sum(1 for g in gaps if g >= n)
            print(f'- Koloft main-thread stalls logged: {len(gaps)} (left out {len(asleep)} gaps over {SLEEP_GAP_MS // 1000} s, the Mac asleep); >=200 ms: {over(200)}; >=500 ms: {over(500)}; >=1000 ms: {over(1000)}; >=2000 ms: {over(2000)}; longest {gaps[-1]} ms')


if __name__ == '__main__':
    main()
