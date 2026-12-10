/**
 * 修复被实验消息打崩的会话日志：
 * 解出所有帧 → 丢掉含标记的那条 → 重新压回去（每行一帧）。
 *
 * 用法：node scripts/repair-session.mjs <sessionDir> <marker> [--write]
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const dir = process.argv[2]
const marker = process.argv[3] ?? '插件直接塞的一条'
const write = process.argv.includes('--write')
if (!dir) {
  console.error('用法: node scripts/repair-session.mjs <sessionDir> <marker> [--write]')
  process.exit(1)
}

const file = path.join(dir, 'session.v4.jsonl.zstd')
const buf = fs.readFileSync(file)
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const offsets = []
for (let i = 0; i + 4 <= buf.length; i += 1) {
  if (buf[i] === MAGIC[0] && buf[i + 1] === MAGIC[1] && buf[i + 2] === MAGIC[2] && buf[i + 3] === MAGIC[3]) offsets.push(i)
}

let text = ''
let frames = 0
for (let k = 0; k < offsets.length; k += 1) {
  const start = offsets[k]
  const end = k + 1 < offsets.length ? offsets[k + 1] : buf.length
  try {
    text += zlib.zstdDecompressSync(buf.subarray(start, end)).toString('utf8')
    frames += 1
  } catch {
    console.error('解不开的帧:', k)
  }
}

const lines = text.split('\n').filter(Boolean)
const bad = lines.filter((line) => line.includes(marker))
console.log('总帧:', offsets.length, '| 解开:', frames, '| 行数:', lines.length)
console.log('要删除的记录:', bad.length)
for (const line of bad) console.log('  ', line.slice(0, 160))

if (bad.length === 0) {
  console.log('没有找到标记，可能已经修过')
  process.exit(0)
}
if (!write) {
  console.log('（只读预览，加 --write 才写盘）')
  process.exit(0)
}

const kept = lines.filter((line) => !line.includes(marker))
const backup = `${file}.bak-append-fix-${Date.now()}`
fs.copyFileSync(file, backup)
console.log('备份:', backup)

const chunks = kept.map((line) => zlib.zstdCompressSync(Buffer.from(line + '\n', 'utf8')))
fs.writeFileSync(file, Buffer.concat(chunks))
console.log('已写回:', kept.length, '行 |', Math.round(fs.statSync(file).size / 1024), 'KB')
