import test from 'node:test'
import assert from 'node:assert/strict'

import { createReconcileModule, meta } from '../src/modules/reconcile/index.js'

const SCENE = {
  version: 2,
  roles: { her: '千问', him: '何昊燃' },
  entities: {
    千问: { place: '楼下面馆', activity: '吃面' },
    何昊燃: { place: '楼下面馆' },
  },
}

test('对齐器模块：契约声明了注入位置', () => {
  assert.equal(meta.id, 'reconcile')
  assert.equal(meta.inject.position, 'before-now')
  assert.equal(meta.configKey, 'reconcile')
})

test('对齐器模块：空档不够时什么都不返回', async () => {
  const mod = createReconcileModule()
  assert.equal(await mod.onTurnBefore({ gapMs: 30_000, scene: SCENE, config: {} }), null)
})

test('对齐器模块：短空档只给一行，不调模型', async () => {
  const mod = createReconcileModule()
  let called = false
  const out = await mod.onTurnBefore({
    gapMs: 12 * 60_000,
    previousGapMs: 40 * 60_000,
    scene: SCENE,
    config: {},
    complete: () => { called = true },
  })
  assert.match(out.block, /中间没有对话/)
  assert.equal(called, false)
})

test('对齐器模块：长空档调模型并渲染 [时间] 块', async () => {
  const mod = createReconcileModule()
  const out = await mod.onTurnBefore({
    gapMs: 3 * 3_600_000,
    previousGapMs: 5 * 60_000,
    scene: SCENE,
    config: {},
    complete: async () => ({
      raw: JSON.stringify({
        confidence: 'low',
        certainGone: true,
        possible: [{ place: '家', activity: '刚到家' }],
        note: '吃面不会这么久',
      }),
      attempts: 1,
    }),
  })
  assert.match(out.block, /距上一条/)
  // 场景里两人在一起，所以走「别问他你在哪」那一支
  assert.match(out.block, /别问他/)
  assert.equal(out.report.attempts, 1)
  assert.equal(out.report.decision.inject, 'gone')
})

test('对齐器模块：模型返回空正文时不注入任何块', async () => {
  const mod = createReconcileModule()
  const out = await mod.onTurnBefore({
    gapMs: 3 * 3_600_000,
    scene: SCENE,
    config: {},
    complete: async () => ({ raw: '', attempts: 2 }),
  })
  assert.equal(out.block, '')
  assert.equal(out.report.attempts, 2)
})

test('对齐器模块：关掉开关就不跑', async () => {
  const mod = createReconcileModule()
  const out = await mod.onTurnBefore({ gapMs: 3 * 3_600_000, scene: SCENE, config: { enabled: false } })
  assert.equal(out, null)
})

test('对齐器模块：没有 complete 时只报跳过', async () => {
  const mod = createReconcileModule()
  const out = await mod.onTurnBefore({ gapMs: 3 * 3_600_000, scene: SCENE, config: {} })
  assert.equal(out.report.skipped, 'no-complete')
})
