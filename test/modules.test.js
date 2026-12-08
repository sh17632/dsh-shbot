import test from 'node:test'
import assert from 'node:assert/strict'

import { createRegistry, renderBlocks } from '../src/core/modules.js'

const makeModule = (id, order, handler) => ({
  meta: { id, inject: { id, order } },
  ...handler,
})

test('模块：注入块按 order 排序', async () => {
  const registry = createRegistry([
    makeModule('b', 300, { onTurnBefore: async () => ({ block: 'B' }) }),
    makeModule('a', 100, { onTurnBefore: async () => ({ block: 'A' }) }),
  ])
  const { blocks } = await registry.turnBefore({})
  assert.deepEqual(blocks.map((block) => block.text), ['A', 'B'])
})

test('模块：返回空块的不收', async () => {
  const registry = createRegistry([
    makeModule('empty', 100, { onTurnBefore: () => ({ block: '   ' }) }),
    makeModule('none', 200, { onTurnBefore: () => null }),
    makeModule('ok', 300, { onTurnBefore: () => ({ block: '有用的' }) }),
  ])
  const { blocks } = await registry.turnBefore({})
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].text, '有用的')
})

test('模块：一个模块抛错不影响其它模块', async () => {
  const registry = createRegistry([
    makeModule('boom', 100, { onTurnBefore: () => { throw new Error('炸了') } }),
    makeModule('ok', 200, { onTurnBefore: () => ({ block: '照常' }) }),
  ])
  const { blocks } = await registry.turnBefore({})
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].text, '照常')
})

test('模块：写入意图按模块收集', async () => {
  const registry = createRegistry([
    makeModule('p1', 100, { onSceneChanged: () => ({ writes: [{ type: 'append', place: { name: 'A' } }] }) }),
    makeModule('p2', 200, { onSceneChanged: () => ({ writes: [{ type: 'update', id: 'x' }] }) }),
    makeModule('p3', 300, { onSceneChanged: () => null }),
  ])
  const writes = await registry.sceneChanged({})
  assert.equal(writes.length, 2)
})

test('模块：设定决策按模块收集', async () => {
  const registry = createRegistry([
    makeModule('p1', 100, { onCanonClaim: () => ({ decision: 'write', reason: 'imagination' }) }),
  ])
  const decisions = await registry.canonClaim({})
  assert.deepEqual(decisions.map((item) => item.decision), ['write'])
})

test('模块：注入块带 position，配置按 configKey 分给各模块', async () => {
  const seen = []
  const registry = createRegistry([
    {
      meta: { id: 'a', configKey: 'alpha', inject: { id: 'a', order: 10, position: 'before-now' } },
      onTurnBefore: (ctx) => { seen.push(ctx.config); return { block: 'A' } },
    },
    {
      meta: { id: 'b', configKey: 'beta', inject: { id: 'b', order: 20 } },
      onTurnBefore: (ctx) => { seen.push(ctx.config); return { block: 'B' } },
    },
  ])
  const { blocks } = await registry.turnBefore({ config: { alpha: { x: 1 }, beta: { y: 2 } } })
  assert.deepEqual(seen, [{ x: 1 }, { y: 2 }])
  assert.deepEqual(blocks.map((block) => block.position), ['before-now', 'after-now'])
})

test('模块：模块可以往 ctx.report 里报诊断', async () => {
  const reports = {}
  const registry = createRegistry([
    { meta: { id: 'r', inject: { id: 'r' } }, onTurnBefore: () => ({ block: 'x', report: { ms: 12 } }) },
  ])
  await registry.turnBefore({ report: (id, data) => { reports[id] = data } })
  assert.equal(reports.r.ms, 12)
})

test('模块：拼块时空行分隔，空块丢弃', () => {
  assert.equal(renderBlocks([{ text: 'A' }, { text: '' }, { text: 'B' }]), 'A\n\nB')
  assert.equal(renderBlocks([]), '')
})
