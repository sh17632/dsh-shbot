import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildGapPrompt,
  buildInitiativeHint,
  decideReconcile,
  formatGap,
  parseGapResult,
  pickGapStrategy,
  renderGapBlock,
  renderShortGapNote,
  trustUserOverScene,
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
    chatTail: ['他：看完电影回家吗', '角色：嗯'],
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
  const parsed = parseGapResult('```json\n{"confidence":"low","possible":[{"place":"还在影院"},{"place":"已经到家"}],"note":"说不准"}\n```')
  assert.equal(parsed.confidence, 'low')
  assert.deepEqual(parsed.possible, [{ place: '还在影院', activity: '' }, { place: '已经到家', activity: '' }])
  assert.equal(parsed.note, '说不准')
})

test('对齐器：possible 里的纯文本也兼容', () => {
  const parsed = parseGapResult('{"confidence":"low","possible":["还在影院","已经到家"]}')
  assert.deepEqual(parsed.possible.map((item) => item.place), ['还在影院', '已经到家'])
})

test('对齐器：certainGone 只在明确 true 时成立', () => {
  assert.equal(parseGapResult('{"confidence":"low","certainGone":true}').certainGone, true)
  assert.equal(parseGapResult('{"confidence":"low","certainGone":"true"}').certainGone, false)
  assert.equal(parseGapResult('{"confidence":"low"}').certainGone, false)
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
  const parsed = parseGapResult(JSON.stringify({
    confidence: 'low',
    note: 'x'.repeat(200),
    possible: [{ place: '1' }, { place: '2' }, { place: '3' }, { place: '4' }],
  }))
  assert.equal(parsed.note.length, 80)
  assert.equal(parsed.possible.length, 3)
})

test('对齐器：唯一可能才允许动场景', () => {
  const decision = decideReconcile({ parsed: { confidence: 'high', place: '家', activity: '到家了', clearNext: ['看电影'], possible: [], certainGone: false, note: '' } })
  assert.deepEqual(decision.advance, { place: '家', activity: '到家了', clearNext: ['看电影'] })
  assert.equal(decision.inject, null)
})

test('对齐器：多个可能时不许改场景，只能注入不确定', () => {
  const decision = decideReconcile({ parsed: { confidence: 'low', place: '', activity: '', clearNext: [], possible: [{ place: '还在影院' }, { place: '已经到家' }], certainGone: false, note: '' } })
  assert.equal(decision.advance, null)
  assert.equal(decision.inject, 'uncertain')
})

test('对齐器：确定离开原地时单独成一档，只说肯定不在，不编去哪', () => {
  const decision = decideReconcile({ parsed: { confidence: 'low', place: '', activity: '', clearNext: [], possible: [{ place: '家' }, { place: '附近' }], certainGone: true, note: '' } })
  assert.equal(decision.advance, null)
  assert.equal(decision.inject, 'gone')
  assert.equal(decision.reason, 'certain-gone')
})

test('对齐器：只有 clearNext、没有地点时不许推进（防编造闭馆删计划）', () => {
  const decision = decideReconcile({ parsed: { confidence: 'high', place: '', activity: '', clearNext: ['看展'], possible: [], certainGone: true, note: '' } })
  assert.equal(decision.advance, null)
  assert.equal(decision.inject, 'gap-only')
  assert.equal(decision.reason, 'clear-without-move')
})

test('对齐器：说了 high 却没有任何落地字段，等于没结论', () => {
  const decision = decideReconcile({ parsed: { confidence: 'high', place: '', activity: '', clearNext: [], possible: [], certainGone: false, note: '' } })
  assert.equal(decision.advance, null)
  assert.equal(decision.inject, 'gap-only')
  assert.equal(decision.reason, 'high-without-patch')
})

test('对齐器：推不出时只报间隔，不动场景', () => {
  const decision = decideReconcile({ parsed: { confidence: 'none', place: '', activity: '', clearNext: [], possible: [], certainGone: false, note: '' } })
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
    scene: { place: '电影院八号厅', activity: '看电影', next: ['打车回家'], together: false },
    parsed: { confidence: 'low', possible: [{ place: '还在影院' }, { place: '已经到家' }], place: '', activity: '', clearNext: [], certainGone: false, note: '' },
    decision: { advance: null, inject: 'uncertain' },
  })
  assert.match(block, /3 小时前/)
  assert.match(block, /电影院八号厅/)
  assert.match(block, /无法确定/)
  assert.match(block, /还在影院，也可能已经到家/)
  assert.match(block, /不要替他决定/)
})

test('对齐器：确定走了时注入「肯定不在」，但不编去了哪', () => {
  const block = renderGapBlock({
    gapMs: NOW - LAST,
    scene: { place: '楼下面馆', activity: '吃面', next: [], together: false },
    parsed: { confidence: 'low', possible: [{ place: '家' }, { place: '附近' }], place: '', activity: '', clearNext: [], certainGone: true, note: '' },
    decision: { advance: null, inject: 'gone' },
  })
  assert.match(block, /肯定已经不在楼下面馆/)
  assert.match(block, /可能在家，也可能在附近/)
  assert.match(block, /别替他编/)
})

test('对齐器：只有间隔时不写地点猜测', () => {
  const block = renderGapBlock({
    gapMs: NOW - LAST,
    scene: { place: '家', activity: '待着', next: [], together: false },
    parsed: { confidence: 'none', options: [], place: '', activity: '', clearNext: [], note: '' },
    decision: { advance: null, inject: 'gap-only' },
  })
  assert.match(block, /只知道隔了这么久/)
  assert.doesNotMatch(block, /无法确定/)
})

test('场景过期：隔得久了以用户为准，近处仍信场景', () => {
  assert.equal(trustUserOverScene({ gapMs: null }), false)
  assert.equal(trustUserOverScene({ gapMs: 60_000 }), false)
  assert.equal(trustUserOverScene({ gapMs: 20 * 60_000 - 1 }), false)
  assert.equal(trustUserOverScene({ gapMs: 20 * 60_000 }), true)
  assert.equal(trustUserOverScene({ gapMs: 6 * 3_600_000 }), true)
  // 阈值可配
  assert.equal(trustUserOverScene({ gapMs: 10 * 60_000, staleAfterMs: 5 * 60_000 }), true)
})

test('空档分档：<2 分钟不管，≥20 分钟调模型', () => {
  assert.equal(pickGapStrategy({ gapMs: null }), 'none')
  assert.equal(pickGapStrategy({ gapMs: 30_000 }), 'none')
  assert.equal(pickGapStrategy({ gapMs: 2 * 60_000 - 1 }), 'none')
  assert.equal(pickGapStrategy({ gapMs: 20 * 60_000 }), 'reconcile')
  assert.equal(pickGapStrategy({ gapMs: 150 * 60_000 }), 'reconcile')
})

test('空档分档：连续对话里的停顿不加提示', () => {
  // 一直在聊（上一轮之前只隔 40 秒），这次隔了 12 分钟——只是慢了一下
  assert.equal(pickGapStrategy({ gapMs: 12 * 60_000, previousGapMs: 40_000 }), 'none')
  assert.equal(pickGapStrategy({ gapMs: 19 * 60_000, previousGapMs: 4 * 60_000 }), 'none')
})

test('空档分档：真的断过才加提示', () => {
  // 上次聊完就散了（上一轮之前也隔了很久），这次回来隔了 12 分钟
  assert.equal(pickGapStrategy({ gapMs: 12 * 60_000, previousGapMs: 40 * 60_000 }), 'short')
  assert.equal(pickGapStrategy({ gapMs: 12 * 60_000, previousGapMs: null }), 'short')
  assert.equal(pickGapStrategy({ gapMs: 12 * 60_000, isSessionStart: true, previousGapMs: 40_000 }), 'short')
})

test('空档分档：超长空档不受 previousGap 影响', () => {
  assert.equal(pickGapStrategy({ gapMs: 3 * 3_600_000, previousGapMs: 30_000 }), 'reconcile')
})

test('空档分档：短空档只加一行提示，不替换原场景', () => {
  const note = renderShortGapNote({ gapMs: 12 * 60_000 })
  assert.match(note, /12 分钟前/)
  assert.match(note, /中间没有对话/)
  assert.match(note, /以他说的为准/)
  // 只是一行；不猜地点、不宣称离开
  assert.equal(note.split('\n').length, 1)
  assert.doesNotMatch(note, /肯定/)
  assert.doesNotMatch(note, /已经不在/)
  assert.doesNotMatch(note, /地点|正在|接下来/)
})

test('主动提议：空档不大时提议下一步', () => {
  const together = buildInitiativeHint({ gapMs: 30 * 60_000, next: ['打车回家', '去河边走一圈'] })
  assert.match(together, /打车回家/)
  assert.match(together, /主动提一句/)
  assert.match(together, /带他去做/)
  const apart = buildInitiativeHint({ gapMs: 30 * 60_000, next: ['打车回家'], together: false })
  assert.match(apart, /别自己先走/)
})

test('主动提议：隔太久了，计划多半已过期，不许再问旧计划', () => {
  const hint = buildInitiativeHint({ gapMs: 3 * 3_600_000, next: ['打车回家'] })
  assert.match(hint, /大概已经做过了/)
  assert.match(hint, /别[再]?问他/)
  assert.doesNotMatch(hint, /主动提一句/)
})

test('主动提议：计划过期时顺着可能的状态起话题', () => {
  const apart = buildInitiativeHint({
    gapMs: 3 * 3_600_000,
    next: ['打车回家'],
    possible: [{ place: '家', activity: '休息' }, { place: '外面' }],
    together: false,
  })
  assert.match(apart, /大概/)
  assert.match(apart, /家/)
  assert.match(apart, /把话往下带/)
  // 在一起时不重复可能状态（上面已经写过一次）
  const together = buildInitiativeHint({
    gapMs: 3 * 3_600_000,
    next: ['打车回家'],
    possible: [{ place: '家' }],
  })
  assert.doesNotMatch(together, /更可能在/)
  assert.match(together, /自然地把话往下带/)
})

test('主动提议：被判定已完成的计划不再提', () => {
  const hint = buildInitiativeHint({
    gapMs: 30 * 60_000,
    next: ['打车回家', '去河边走一圈'],
    clearNext: ['打车回家'],
  })
  assert.match(hint, /去河边走一圈/)
  assert.doesNotMatch(hint, /打车回家/)
})

test('主动提议：没计划也不提', () => {
  assert.equal(buildInitiativeHint({ gapMs: 30 * 60_000, next: [] }), '')
  assert.equal(buildInitiativeHint({ gapMs: 30 * 60_000, next: null }), '')
  // 长空档但本来就没计划：不能说「原计划大概已经做过了」
  assert.equal(buildInitiativeHint({ gapMs: 3 * 3_600_000, next: [] }), '')
})

test('主动提议：空档不够就不提', () => {
  assert.equal(buildInitiativeHint({ gapMs: 5 * 60_000, next: ['打车回家'] }), '')
  assert.equal(buildInitiativeHint({ gapMs: null, next: ['打车回家'] }), '')
})

test('主动提议：提过的计划不再提', () => {
  assert.equal(
    buildInitiativeHint({ gapMs: 30 * 60_000, next: ['打车回家'], alreadyProposed: ['打车回家'] }),
    '',
  )
})

test('主动提议：接在 [时间] 块末尾', () => {
  const block = renderGapBlock({
    gapMs: 3 * 3_600_000,
    scene: { place: '电影院八号厅', activity: '看电影', next: ['打车回家'], together: false },
    parsed: { confidence: 'low', possible: [{ place: '家' }], place: '', activity: '', clearNext: [], certainGone: true, note: '' },
    decision: { advance: null, inject: 'gone' },
  })
  assert.match(block, /别替他编/)
  // 3 小时空档，计划算过期：末行应该是「别再问旧计划，顺着现状问」
  assert.match(block, /大概已经做过了/)
  assert.ok(block.trimEnd().split('\n').at(-1).includes('把话往下带'))
})
