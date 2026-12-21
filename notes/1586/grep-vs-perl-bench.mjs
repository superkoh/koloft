import { spawnSync } from 'node:child_process'
const acfg = process.argv[2]
const ar = process.argv[3]
const variants = {
  today: `am="$(grep -h -o '"modelId":"[^"]*"' "$acfg"/projects/*/"$ar".jsonl 2>/dev/null | tail -n 1)"
[ -n "$am" ] || am="$(grep -h -o '"message":{"model":"claude-[^"]*"' "$acfg"/projects/*/"$ar".jsonl 2>/dev/null | tail -n 1)"
printf '%s' "$am"`,
  todayCLocale: `am="$(LC_ALL=C grep -h -o '"modelId":"[^"]*"' "$acfg"/projects/*/"$ar".jsonl 2>/dev/null | tail -n 1)"
printf '%s' "$am"`,
  fixedFirst: `am="$(LC_ALL=C grep -h -F '"modelId":"' "$acfg"/projects/*/"$ar".jsonl 2>/dev/null | tail -n 1 | grep -o '"modelId":"[^"]*"' | tail -n 1)"
[ -n "$am" ] || am="$(LC_ALL=C grep -h -F '"message":{"model":"claude-' "$acfg"/projects/*/"$ar".jsonl 2>/dev/null | tail -n 1 | grep -o '"message":{"model":"claude-[^"]*"' | tail -n 1)"
printf '%s' "$am"`,
  fixedSecondOnly: `am="$(LC_ALL=C grep -h -F '"message":{"model":"claude-' "$acfg"/projects/*/"$ar".jsonl 2>/dev/null | tail -n 1 | grep -o '"message":{"model":"claude-[^"]*"' | tail -n 1)"
printf '%s' "$am"`,
  todaySecondOnly: `am="$(grep -h -o '"message":{"model":"claude-[^"]*"' "$acfg"/projects/*/"$ar".jsonl 2>/dev/null | tail -n 1)"
printf '%s' "$am"`,
  reverseStop: `am="$(tail -r "$acfg"/projects/*/"$ar".jsonl 2>/dev/null | LC_ALL=C grep -m 1 -o '"modelId":"[^"]*"' | tail -n 1)"
printf '%s' "$am"`,
  reverseStopFixed: `am="$(tail -r "$acfg"/projects/*/"$ar".jsonl 2>/dev/null | LC_ALL=C grep -m 1 -F '"modelId":"' | grep -o '"modelId":"[^"]*"' | tail -n 1)"
printf '%s' "$am"`,
  reverseSecond: `am="$(tail -r "$acfg"/projects/*/"$ar".jsonl 2>/dev/null | LC_ALL=C grep -m 1 -F '"message":{"model":"claude-' | grep -o '"message":{"model":"claude-[^"]*"' | tail -n 1)"
printf '%s' "$am"`,
  perl: `am="$(perl -ne 'while (/("modelId":"[^"]*")/g) { $named = $1 } while (/("message":[{]"model":"claude-[^"]*")/g) { $replied = $1 } END { print defined $named ? $named : $replied }' "$acfg"/projects/*/"$ar".jsonl 2>/dev/null)"
printf '%s' "$am"`,
  awkBoth: `am="$(LC_ALL=C awk 'index($0, "\\"modelId\\":\\"") { a = $0 } index($0, "\\"message\\":{\\"model\\":\\"claude-") { b = $0 } END { print (a != "" ? a : b) }' "$acfg"/projects/*/"$ar".jsonl 2>/dev/null | grep -o -e '"modelId":"[^"]*"' -e '"message":{"model":"claude-[^"]*"' | tail -n 1)"
printf '%s' "$am"`,
  catOnly: `cat "$acfg"/projects/*/"$ar".jsonl > /dev/null`
}
for (const [name, script] of Object.entries(variants)) {
  const times = []
  let out = ''
  for (let i = 0; i < 5; i++) {
    const t0 = process.hrtime.bigint()
    const r = spawnSync('/bin/sh', ['-c', script], {
      env: { ...process.env, acfg, ar },
      encoding: 'utf8'
    })
    times.push(Number(process.hrtime.bigint() - t0) / 1e6)
    out = r.stdout
  }
  console.log(name, JSON.stringify(out), times.map((t) => Math.round(t)).join(' '))
}
