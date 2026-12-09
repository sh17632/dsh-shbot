/**
 * 只读迁移报告：看看现有 scene 里的地点引用能不能解析成 id。
 * 不写任何文件。
 *
 * 用法：node scripts/place-migrate-report.mjs [sessionId]
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

import { resolveSceneRefs } from '../src/modules/place/model.js'

const root = path.join(os.homedir(), '.dsh', 'storages', 'companion', 'sessions')
const only = process.argv[2]

const sessions = fs.existsSync(root)
  ? fs.readdirSync(root).filter((name) => name.startsWith('session-'))
  : []

for (const session of sessions) {
  if (only && !session.includes(only)) continue
  const dir = path.join(root, session)
  const scenePath = path.join(dir, 'scene.json')
  const memoryPath = path.join(dir, 'memories.jsonl')
  if (!fs.existsSync(scenePath) || !fs.existsSync(memoryPath)) continue

  const scene = JSON.parse(fs.readFileSync(scenePath, 'utf8'))
  const places = fs.readFileSync(memoryPath, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((record) => record.kind === 'place')

  const { entities, unresolved } = resolveSceneRefs(scene, places)
  console.log(`\n=== ${session} ===`)
  console.log('地点条目:', places.length)
  for (const [name, value] of Object.entries(entities)) {
    const before = scene.entities?.[name]?.place ?? ''
    const after = value.place ?? ''
    const mark = before === after ? '（已是 id 或不变）' : '→ 解析为 id'
    console.log(`  ${name}: ${before} ${mark} ${before === after ? '' : after}`)
  }
  const byName = new Map()
  const labelOf = (place) => {
    const parent = place.parent ? places.find((item) => item.id === place.parent)?.name : ''
    return parent ? `${parent}/${place.name}` : place.name
  }
  for (const place of places) {
    for (const alias of [place.name, ...(place.aliases ?? [])]) {
      if (!byName.has(alias)) byName.set(alias, [])
      byName.get(alias).push(labelOf(place))
    }
  }
  const dup = [...byName.entries()].filter(([, list]) => list.length > 1)
  if (dup.length > 0) {
    console.log('  同名/同别名:')
    for (const [alias, list] of dup) console.log(`    ${alias} → ${list.join('、')}`)
  }
  if (unresolved.length > 0) {
    console.log('  未能解析:')
    for (const item of unresolved) console.log(`    ${item.who}: ${item.ref}${item.ambiguous ? `（歧义：${item.ambiguous.join('、')}）` : '（没有这个地点）'}`)
  } else {
    console.log('  全部可解析 ✅')
  }
}
