import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildGapPrompt,
  decideReconcile,
  formatGap,
  parseGapResult,
  renderGapBlock,
} from '../src/core/reconcile.js'

const NOW = new Date('2026-12-06T22:19:00+08:00').getTime()
const LAST = new Date('2026-12-06T19:30:00+08:00').getTime()

test('对齐器：间隔文案', () => {
  assert.equal(formatGap(null), '刚聊过')
  assert.equal(formatGap(30_000), '刚刚')
  assert.equal(formatGap(5 * 60_000), '5 分钟前')
  assert.equal(formatGap(3 * 3_600_000), '3 小时前')
  assert.equal(formatGap(2 * 86_400_000), '2 天前')
})

test('对齐器：提示词带上现在、上次状态和计划', () => {
  const prompt = buildGapPrompt({
    nowMs: NOW,
    lastTurnAtMs: LAST,
    scene: { place: '电影院八号厅', activity: '看电影', next: ['打车回家'] },
    chatTail: ['他：看完电影回家吗', '她：嗯'],
  })
  assert.match(prompt, /12月6日 22:19/)
  assert.match(prompt, /12月6日 19:30/)
  assert.match(prompt, /电影院八号厅/)
  assert.match(prompt, /打车回家/)
  assert.match(prompt, /confidence/)
  assert.match(prompt, /唯一可能/)
})

test('对齐器：叙事模式要求不要硬推', () => {
  const prompt = buildGapPrompt({ nowMs: NOW, lastTurnAtMs: LAST, scene: {}, mode: 'narrative' })
  assert.match(prompt, /叙事模式/)
})

test('对齐器：解析带围栏的 JSON', () => {
  const parsed = parseGapResult('```json\n{"confidence":"low","options":["还在影院","已经到家"],"note":"说不准"}\n```')
  assert.equal(parsed.confidence, 'low')
  assert.deepEqual(parsed.options, ['还在影院', '已经到家'])
  assert.equal(parsed.note, '说不准')
})

test('对齐器：置信度非法或缺字段一律降级成 none', () => {
  assert.equal(parseGapResult('{"confidence":"maybe"}').confidence, 'none')
  assert.equal(parseGapResult('{"place":"家"}').confidence, 'none')
  assert.equal(parseGapResult('随便说说'), null)
  assert.equal(parseGapResult(''), null)
})

test('对齐器：截断的 JSON 不抛错', () => {
  assert.equal(parseGapResult('{"confidence":"low","options":["a"'), null)
})

test('对齐器：字段超长会被截断', () => {
  const parsed = parseGapResult(JSON.stringify({ confidence: 'low', note: 'x'.repeat(200), options: ['1', '2', '3', '4'] }))
  assert.equal(parsed.note.length, 80)
  assert.equal(parsed.options.length, 3)
})

test('对齐器：唯一可能才允许动场景', () => {
  const decision = decideReconcile({ parsed: { confidence: 'high', place: '家', activity: '到家了', clearNext: ['看电影'], options: [], note: '' } })
  assert.deepEqual(decision.advance, { place: '家', activity: '到家了', clearNext: ['看电影'] })
  assert.equal(decision.inject, null)
})

test('对齐器：多个可能时不许改场景，只能注入不确定', () => {
  const decision = decideReconcile({ parsed: { confidence: 'low', place: '', activity: '', clearNext: [], options: ['还在影院', '已经到家'], note: '' } })
  assert.equal(decision.advance, null)
  assert.equal(decision.inject, 'uncertain')
})

test('对齐器：说了 high 却没有任何落地字段，等于没结论', () => {
  const decision = decideReconcile({ parsed: { confidence: 'high', place: '', activity: '', clearNext: [], options: [], note: '' } })
  assert.equal(decision.advance, null)
  assert.equal(decision.inject, 'gap-only')
  assert.equal(decision.reason, 'high-without-patch')
})

test('对齐器：推不出时只报间隔，不动场景', () => {
  const decision = decideReconcile({ parsed: { confidence: 'none', place: '', activity: '', clearNext: [], options: [], note: '' } })
  assert.equal(decision.advance, null)
  assert.equal(decision.inject, 'gap-only')
})

test('对齐器：解析失败不许改任何东西', () => {
  const decision = decideReconcile({ parsed: null })
  assert.equal(decision.advance, null)
  assert.equal(decision.inject, 'none')
})

test('对齐器：不确定时注入要写明无法确定，并让她问', () => {
  const block = renderGapBlock({
    gapMs: NOW - LAST,
    scene: { place: '电影院八号厅', activity: '看电影', next: ['打车回家'] },
    parsed: { confidence: 'low', options: ['还在影院', '已经到家'], place: '', activity: '', clearNext: [], note: '' },
    decision: { advance: null, inject: 'uncertain' },
  })
  assert.match(block, /3 小时前/)
  assert.match(block, /电影院八号厅/)
  assert.match(block, /无法确定/)
  assert.match(block, /不要替他决定/)
})

test('对齐器：只有间隔时不写地点猜测', () => {
  const block = renderGapBlock({
    gapMs: NOW - LAST,
    scene: { place: '家', activity: '待着', next: [] },
    parsed: { confidence: 'none', options: [], place: '', activity: '', clearNext: [], note: '' },
    decision: { advance: null, inject: 'gap-only' },
  })
  assert.match(block, /只知道隔了这么久/)
  assert.doesNotMatch(block, /无法确定/)
})
