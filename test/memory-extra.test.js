import test from 'node:test'
import assert from 'node:assert/strict'

import { parseDueAt } from '../src/core/time-parse.js'
import { resolveConfig } from '../src/core/config.js'
import { createWriter } from '../src/core/memory-writer.js'
import { retrieve } from '../src/core/retrieval.js'
import { compose } from '../src/core/compose.js'
import { createInitialState } from '../src/core/emotion.js'

const NOW = Date.parse('2026-12-05T12:00:00+08:00')

test('相对时间：明天下午三点', () => {
  const iso = parseDueAt('明天下午三点见面', NOW)
  const date = new Date(iso)
  assert.equal(date.getDate(), 6)
  assert.equal(date.getHours(), 15)
})

test('相对时间：下周三', () => {
  const iso = parseDueAt('下周三一起吃饭', NOW)
  const date = new Date(iso)
  assert.equal(date.getDay(), 3)
  assert.ok(date.getTime() > NOW)
})

test('相对时间：解析不出来返回 null', () => {
  assert.equal(parseDueAt('改天再说吧', NOW), null)
})

function makeStore() {
  const records = []
  return {
    all: () => records,
    append: async (record) => { records.push(record) },
    update: async (id, patch) => {
      const record = records.find((item) => item.id === id)
      if (record) Object.assign(record, patch)
      return Boolean(record)
    },
    remove: async (id) => {
      const index = records.findIndex((item) => item.id === id)
      if (index >= 0) records.splice(index, 1)
      return index >= 0
    },
  }
}

const config = resolveConfig({ character: { id: 'test' } })

test('写入：默认不置顶、保留 dueAt、近重复合并', async () => {
  const store = makeStore()
  const writer = createWriter({ config, store, now: () => NOW })
  await writer.write([{ kind: 'commitment', text: '明天下午三点见面', dueAt: parseDueAt('明天下午三点见面', NOW), importance: 0.8 }])
  assert.equal(store.all()[0].pinned, false)
  assert.ok(store.all()[0].dueAt)

  const stats = await writer.write([{ kind: 'commitment', text: '明天下午三点见面！', importance: 0.8 }])
  assert.equal(store.all().length, 1)
  assert.equal(stats.merged.length, 1)
  assert.ok(['exact', 'similar'].includes(stats.merged[0].reason))
})

test('检索：pinned 标记优先进入结果', () => {
  const records = [
    { id: 'p', kind: 'fact', text: '无关的置顶记忆', importance: 0.3, pinned: true, createdAt: new Date(NOW - 200 * 86400000).toISOString() },
    ...Array.from({ length: 10 }, (_, index) => ({
      id: `m${index}`,
      kind: 'fact',
      text: `普通记忆 ${index}`,
      importance: 0.4,
      createdAt: new Date(NOW - index * 86400000).toISOString(),
    })),
  ]
  const result = retrieve({ query: '普通记忆', records, config, nowMs: NOW })
  assert.equal(result.selected[0].record.id, 'p')
})

test('注入：反思进入「角色想法」', () => {
  const state = createInitialState(config, NOW)
  const { text } = compose({
    state,
    memories: [{ id: 'r1', kind: 'reflection', text: '她开始在意你有没有好好吃饭', createdAt: new Date(NOW - 86400000).toISOString(), importance: 0.8 }],
    config,
    nowMs: NOW,
  })
  assert.match(text, /\[角色想法\]/)
  assert.match(text, /好好吃饭/)
})
