import test from 'node:test'
import assert from 'node:assert/strict'

import { resolveConfig } from '../src/core/config.js'
import { compose } from '../src/core/compose.js'
import { createInitialState } from '../src/core/emotion.js'
import { estimateTokens } from '../src/core/tokenize.js'

const NOW = Date.parse('2026-12-05T12:00:00+08:00')
const config = resolveConfig({ character: { id: 'test' } })

function memory(id, text, kind, ageDays, importance = 0.5) {
  const created = new Date(NOW - ageDays * 86_400_000).toISOString()
  return { id, kind, text, createdAt: created, importance, entities: [] }
}

test('分区标题与状态块都会渲染', () => {
  const state = createInitialState(config, NOW)
  const { text } = compose({
    state,
    memories: [memory('a', '你怕吵', 'fact', 20), memory('b', '你们昨天聊了电影', 'episode', 1)],
    config,
    nowMs: NOW,
  })

  assert.match(text, /\[角色记得\]/)
  assert.match(text, /\[最近\]/)
  assert.match(text, /\[角色状态\]/)
  assert.match(text, /心情：/)
})

test('没有内容的区块不出现标题', () => {
  const state = createInitialState(config, NOW)
  const { text } = compose({ state, memories: [], config, nowMs: NOW })
  const headings = text.split('\n').filter((line) => /^\[.+\]$/.test(line.trim()))
  assert.ok(!headings.includes('[约定]'))
  assert.ok(!headings.includes('[角色记得]'))
})

test('最近区块可配置为按时间正序', () => {
  const timeConfig = resolveConfig({
    character: { id: 'test' },
    injection: {
      sections: config.injection.sections.map((section) => section.id === 'recent' ? { ...section, order: 'time' } : section),
    },
  })
  const state = createInitialState(timeConfig, NOW)
  const { text } = compose({
    state,
    memories: [memory('later', '后来发生的事', 'episode', 1), memory('earlier', '先发生的事', 'episode', 3)],
    config: timeConfig,
    nowMs: NOW,
  })
  assert.ok(text.indexOf('先发生的事') < text.indexOf('后来发生的事'))
})

test('注入不超过配置预算', () => {
  const state = createInitialState(config, NOW)
  const many = Array.from({ length: 30 }, (_, index) =>
    memory(`m${index}`, `第 ${index} 条记忆的内容写得长一点，用来把预算撑爆，确保截断逻辑真的生效`, 'fact', index),
  )
  const { text, tokens } = compose({ state, memories: many, config, nowMs: NOW })
  assert.ok(tokens <= config.injection.maxTokens)
  assert.ok(estimateTokens(text) <= config.injection.maxTokens)
})

test('注入：关系事实单独分区', () => {
  const config = resolveConfig({ character: { id: 'x' } })
  const state = createInitialState(config, NOW)
  const memories = [
    { id: 'r1', kind: 'fact', text: '他是千问的男朋友', createdAt: new Date(NOW).toISOString(), importance: 0.8 },
    { id: 'r2', kind: 'fact', text: '她喜欢喝奶茶', createdAt: new Date(NOW).toISOString(), importance: 0.6 },
  ]
  const text = compose({ state, memories, config, nowMs: NOW }).text
  assert.match(text, /\[关系\]/)
  assert.match(text, /千问的男朋友/)
  const factBlock = text.slice(text.indexOf('[角色记得]'))
  assert.doesNotMatch(factBlock, /千问的男朋友/)
})

test('注入：predicate=relation 不靠关键词也能进关系区', () => {
  const config = resolveConfig({ character: { id: 'x' } })
  const state = createInitialState(config, NOW)
  const memories = [
    { id: 'r3', kind: 'fact', text: '他俩是死党', predicate: 'relation', value: '死党', createdAt: new Date(NOW).toISOString(), importance: 0.8 },
  ]
  const text = compose({ state, memories, config, nowMs: NOW }).text
  assert.match(text, /\[关系\]/)
  assert.match(text, /死党/)
  const factBlock = text.slice(text.indexOf('[角色记得]'))
  assert.doesNotMatch(factBlock, /死党/)
})

test('注入：想象与来源规则真的进了提示词', () => {
  const config = resolveConfig({ character: { id: 'x' } })
  const state = createInitialState(config, NOW)
  const { text } = compose({ state, memories: [], config, nowMs: NOW })
  assert.match(text, /\[关于你\] 是他自己说的/)
  assert.match(text, /以事实为准/)
})

test('关系：按对方渲染成「谁 → 什么关系」', () => {
  const config = resolveConfig({ character: { id: 'x' } })
  const state = createInitialState(config, NOW)
  const relations = [
    { id: 'r1', kind: 'fact', text: '何昊燃是千问的男朋友', predicate: 'relation', value: '男朋友', entities: ['何昊燃'], createdAt: new Date(NOW).toISOString() },
    { id: 'r2', kind: 'fact', text: '好朋友是鲸鱼娘', predicate: 'relation', value: '朋友', entities: ['鲸鱼娘'], createdAt: new Date(NOW).toISOString() },
  ]
  const text = compose({ state, memories: [], relations, config, nowMs: NOW }).text
  assert.match(text, /何昊燃 → 男朋友/)
  assert.match(text, /鲸鱼娘 → 朋友/)
})

test('关系：拿不到对方的名字时退回原文', () => {
  const config = resolveConfig({ character: { id: 'x' } })
  const state = createInitialState(config, NOW)
  const relations = [
    { id: 'r1', kind: 'fact', text: '她跟邻居相处得不错', predicate: 'relation', value: '邻居', entities: [], createdAt: new Date(NOW).toISOString() },
  ]
  const text = compose({ state, memories: [], relations, config, nowMs: NOW }).text
  assert.match(text, /她跟邻居相处得不错/)
  assert.doesNotMatch(text, /→/)
})
