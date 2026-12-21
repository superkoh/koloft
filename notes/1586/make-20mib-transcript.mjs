import fs from 'node:fs'
import path from 'node:path'
const dir = process.argv[2]
const id = process.argv[3]
const mib = Number(process.argv[4])
const proj = path.join(dir, 'projects', 'bucket')
fs.mkdirSync(proj, { recursive: true })
const file = path.join(proj, id + '.jsonl')
const fd = fs.openSync(file, 'w')
const filler = 'x'.repeat(1800)
fs.writeSync(
  fd,
  JSON.stringify({
    type: 'attachment',
    attachment: { type: 'model', identity: { modelId: 'claude-opus-5-5' } }
  }) + '\n'
)
let size = 0
let i = 0
while (size < mib * 1024 * 1024) {
  const line =
    JSON.stringify({
      type: 'user',
      message: { role: 'user', content: `prompt ${i} ${filler.slice(0, 200)}` }
    }) +
    '\n' +
    JSON.stringify({
      type: 'assistant',
      message: {
        model: 'claude-opus-5-5',
        id: `m${i}`,
        role: 'assistant',
        content: [{ type: 'text', text: filler }]
      }
    }) +
    '\n'
  fs.writeSync(fd, line)
  size += line.length
  i++
}
fs.closeSync(fd)
console.log(file, size)
