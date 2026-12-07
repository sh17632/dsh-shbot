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
  const blocks = await registry.turnBefore({})
  assert.deepEqual(blocks.map((block) => block.text), ['A', 'B'])
})

test('模块：返回空块的不收', async () => {
  const registry = createRegistry([
    makeModule('empty', 100, { onTurnBefore: () => ({ block: '   ' }) }),
    makeModule('none', 200, { onTurnBefore: () => null }),
    makeModule('ok', 300, { onTurnBefore: () => ({ block: '有用的' }) }),
  ])
  const blocks = await registry.turnBefore({})
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].text, '有用的')
})

test('模块：一个模块抛错不影响其它模块', async () => {
  const registry = createRegistry([
    makeModule('boom', 100, { onTurnBefore: () => { throw new Error('炸了') } }),
    makeModule('ok', 200, { onTurnBefore: () => ({ block: '照常' }) }),
  ])
  const blocks = await registry.turnBefore({})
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

test('模块：拼块时空行分隔，空块丢弃', () => {
  assert.equal(renderBlocks([{ text: 'A' }, { text: '' }, { text: 'B' }]), 'A\n\nB')
  assert.equal(renderBlocks([]), '')
})
