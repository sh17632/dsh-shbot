/**
 * 一次性数据修正：
 *  - 新建「千问家的卧室」（挂在千问家下）
 *  - 把 12-09 之后记在「卧室」名下的细节搬到它下面
 *  - 场景里她的位置指过去
 *
 * 用法：node scripts/fix-bedroom-owner.mjs [sessionId] [--write]
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

import { normalizePlace, placeId } from '../src/modules/place/model.js'

const root = path.join(os.homedir(), '.dsh', 'storages', 'companion', 'sessions')
const session = process.argv[2]
const write = process.argv.includes('--write')
if (!session) {
  console.error('用法: node scripts/fix-bedroom-owner.mjs <sessionId> [--write]')
  process.exit(1)
}

const dir = path.join(root, session)
const memoryPath = path.join(dir, 'memories.jsonl')
const scenePath = path.join(dir, 'scene.json')

const rows = fs.readFileSync(memoryPath, 'utf8').split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line))
const places = rows.filter((record) => record.kind === 'place')
const home = places.find((place) => place.name === '千问家')
const bedroom = places.find((place) => place.name === '卧室')
if (!home || !bedroom) {
  console.error('找不到千问家或卧室，先确认数据')
  process.exit(1)
}

const cutoff = Date.parse('2026-12-09T00:00:00+08:00')
const moving = (bedroom.facts ?? []).filter((fact) => Number(fact.at) >= cutoff)
const staying = (bedroom.facts ?? []).filter((fact) => Number(fact.at) < cutoff)
const now = Date.now()

console.log('千问家:', home.id)
console.log('原卧室:', bedroom.id, '| 细节', bedroom.facts?.length ?? 0)
console.log('要搬走:', moving.length, '条')
for (const fact of moving) console.log('  -', fact.text)
console.log('留在原处:', staying.length, '条')
for (const fact of staying) console.log('  -', fact.text)

const newBedroom = normalizePlace({
  id: placeId('千问家的卧室'),
  name: '卧室',
  parent: home.id,
  aliases: ['千问家的卧室', '她家卧室'],
  facts: moving,
  refCount: 1,
  origin: 'imagination',
  lastSeenAt: now,
}, now)
console.log('\n新建:', newBedroom.id, '| parent:', newBedroom.parent)

if (!write) {
  console.log('\n（只读预览，加 --write 才会写盘）')
  process.exit(0)
}

const updated = rows.map((record) => {
  if (record.kind !== 'place') return record
  if (record.id === bedroom.id) return { ...record, facts: staying, updatedAt: now }
  return record
})
// 记录 id 冲突保护
if (!updated.some((record) => record.id === newBedroom.id)) updated.push(newBedroom)

fs.copyFileSync(memoryPath, `${memoryPath}.bak-bedroom-owner`)
fs.writeFileSync(memoryPath, updated.map((record) => JSON.stringify(record)).join('\n') + '\n', 'utf8')

const scene = JSON.parse(fs.readFileSync(scenePath, 'utf8'))
fs.copyFileSync(scenePath, `${scenePath}.bak-bedroom-owner`)
const roles = scene.roles ?? { her: '千问', him: '何昊燃' }
scene.entities = scene.entities ?? {}
if (scene.entities[roles.her]) {
  scene.entities[roles.her] = { ...scene.entities[roles.her], place: newBedroom.id }
}
scene.updatedAt = now
fs.writeFileSync(scenePath, JSON.stringify(scene, null, 2) + '\n', 'utf8')

console.log('\n已写盘')
console.log('她现在的 place:', scene.entities[roles.her]?.place)
