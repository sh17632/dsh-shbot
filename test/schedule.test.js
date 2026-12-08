import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_WINDOWS,
  isTerminal,
  normalizeItem,
  normalizeSchedule,
  nowWindowIndex,
  resolveByWeight,
  statusOf,
  windowBoundsMs,
  windowEndIndex,
  windowIndex,
} from '../src/modules/schedule/model.js'
import { advanceSchedule } from '../src/modules/schedule/advance.js'
import { renderScheduleBlock } from '../src/modules/schedule/render.js'
import { applyScheduleEdits } from '../src/modules/schedule/edit.js'
import { buildSchedulePrompt, parseSchedule } from '../src/modules/schedule/generate.js'
import { createScheduleModule, meta } from '../src/modules/schedule/index.js'

const W = DEFAULT_WINDOWS

test('模型：窗口序号取最靠前', () => {
  assert.equal(windowIndex(['下午', '傍晚']), 2)
  assert.equal(windowEndIndex(['下午', '傍晚']), 3)
  assert.equal(windowIndex(['不存在']), null)
})

test('模型：条目归一化与默认值', () => {
  const item = normalizeItem({ what: '去书店', window: ['下午', '傍晚'], kind: 'own', weight: 2 })
  assert.equal(item.status, 'planned')
  assert.equal(item.weight, 1)
  assert.deepEqual(item.window, ['下午', '傍晚'])
  assert.equal(normalizeItem({ what: '' }), null)
})

test('模型：约定默认权重 0.8、owner 默认 both', () => {
  const item = normalizeItem({ what: '一起吃饭', kind: 'commitment', window: ['晚上'] })
  assert.equal(item.weight, 0.8)
  assert.equal(item.owner, 'both')
})

test('模型：状态判定三种', () => {
  const item = normalizeItem({ what: '看展', window: ['下午', '傍晚'] })
  assert.equal(statusOf(item, 1), 'planned')
  assert.equal(statusOf(item, 2), 'doing')
  assert.equal(statusOf(item, 4), 'expired')
})

test('模型：终态不再变', () => {
  const item = { ...normalizeItem({ what: 'x', window: ['下午'] }), status: 'done' }
  assert.equal(isTerminal(item), true)
  assert.equal(statusOf(item, 5), null)
})

test('模型：权重兜底四种取舍', () => {
  assert.equal(resolveByWeight({ kind: 'commitment' }), 'keep')
  assert.equal(resolveByWeight({ kind: 'routine' }), 'interrupt')
  assert.equal(resolveByWeight({ kind: 'own', weight: 0.8 }), 'keep')
  assert.equal(resolveByWeight({ kind: 'own', weight: 0.55 }), 'invite')
  assert.equal(resolveByWeight({ kind: 'own', weight: 0.2 }), 'postpone')
  assert.equal(resolveByWeight({ kind: 'own', weight: 0.9 }, { urgent: true }), 'interrupt')
})

test('模型：时段边界毫秒', () => {
  const ref = new Date('2026-12-08T10:00:00')
  const bounds = windowBoundsMs(['下午'], ref.getTime(), W)
  assert.equal(new Date(bounds.startMs).getHours(), 13)
  assert.equal(new Date(bounds.endMs).getHours(), 17)
})

test('模型：现在时段能算出来', () => {
  const at = (hour) => new Date(2026, 11, 8, hour, 30).getTime()
  assert.equal(nowWindowIndex(at(8), W), 0)
  assert.equal(nowWindowIndex(at(12), W), 1)
  assert.equal(nowWindowIndex(at(15), W), 2)
  assert.equal(nowWindowIndex(at(18), W), 3)
  assert.equal(nowWindowIndex(at(21), W), 4)
  assert.equal(nowWindowIndex(at(2), W), 5)
})

test('推进：进入时段就 doing 并给出 move 事件', () => {
  const schedule = normalizeSchedule({ date: '2026-12-08', items: [{ what: '看展', place: '展厅', window: ['下午', '傍晚'] }] })
  const out = advanceSchedule(schedule, { nowIndex: 2, userPresent: false })
  assert.equal(out.schedule.items[0].status, 'doing')
  assert.deepEqual(out.events[0], { type: 'move', who: 'her', to: '展厅', reason: 'schedule' })
})

test('推进：用户不在时过期算做完并报事件', () => {
  const schedule = normalizeSchedule({ date: '2026-12-08', items: [{ what: '买菜', window: ['上午'], kind: 'routine' }] })
  const out = advanceSchedule(schedule, { nowIndex: 3, userPresent: false, nowMs: new Date(2026, 11, 8, 20).getTime() })
  assert.equal(out.schedule.items[0].status, 'done')
  assert.equal(out.events[0].type, 'schedule-done')
})

test('推进：用户在场时过期算被带走', () => {
  const schedule = normalizeSchedule({ items: [{ what: '买菜', window: ['上午'] }] })
  const out = advanceSchedule(schedule, { nowIndex: 3, userPresent: true, nowMs: new Date(2026, 11, 8, 20).getTime() })
  assert.equal(out.schedule.items[0].status, 'cancelled')
})

test('推进：当天有过对话时，过期约定不算失约', () => {
  const schedule = normalizeSchedule({ items: [{ what: '一起吃饭', window: ['晚上'], kind: 'commitment', owner: 'both' }] })
  const out = advanceSchedule(schedule, {
    nowIndex: 5,
    userPresent: false,
    userActiveToday: true,
    nowMs: new Date(2026, 11, 8, 23, 45).getTime(),
  })
  assert.equal(out.schedule.items[0].status, 'done')
  assert.equal(out.events[0].type, 'schedule-kept')
})

test('推进：约定过期且用户没来 → missed，missedBy=him', () => {
  const schedule = normalizeSchedule({ items: [{ what: '一起吃饭', window: ['晚上'], kind: 'commitment', owner: 'both' }] })
  const out = advanceSchedule(schedule, { nowIndex: 5, userPresent: false, nowMs: new Date(2026, 11, 8, 23, 45).getTime() })
  assert.equal(out.schedule.items[0].status, 'missed')
  assert.equal(out.schedule.items[0].missedBy, 'him')
  assert.equal(out.events[0].type, 'schedule-missed')
})

test('推进：约定过期但还在宽限期内 → 先挂 expired，不判失约', () => {
  const schedule = normalizeSchedule({ items: [{ what: '一起吃饭', window: ['晚上'], kind: 'commitment', owner: 'both' }] })
  const out = advanceSchedule(schedule, { nowIndex: 5, userPresent: false, nowMs: new Date(2026, 11, 8, 23, 10).getTime() })
  assert.equal(out.schedule.items[0].status, 'expired')
  assert.equal(out.events.length, 0)
})

test('推进：用户在场时约定过期算接住', () => {
  const schedule = normalizeSchedule({ items: [{ what: '一起吃饭', window: ['晚上'], kind: 'commitment' }] })
  const out = advanceSchedule(schedule, { nowIndex: 5, userPresent: true, nowMs: new Date(2026, 11, 8, 23, 30).getTime() })
  assert.equal(out.schedule.items[0].status, 'done')
  assert.equal(out.events[0].type, 'schedule-kept')
})

test('推进：没有变化的日程不重写', () => {
  const schedule = normalizeSchedule({ items: [{ what: '看展', window: ['傍晚'] }] })
  const out = advanceSchedule(schedule, { nowIndex: 0 })
  assert.equal(out.changed, false)
})

test('渲染：三段各最多两条、带预算', () => {
  const schedule = normalizeSchedule({
    items: [
      { what: '买菜', window: ['上午'] },
      { what: '看展', window: ['下午'] },
    ],
  })
  schedule.items[0].status = 'done'
  schedule.items[1].status = 'doing'
  const block = renderScheduleBlock(schedule, { nowIndex: 2, maxChars: 80 })
  assert.match(block, /- 已做：买菜/)
  assert.match(block, /- 正在：看展/)
  assert.match(block, /\[她今天\]/)
})

test('渲染：超预算先砍「已做」', () => {
  const schedule = normalizeSchedule({
    items: [
      { what: '一条特别特别长的已经做完的事情描述', window: ['上午'] },
      { what: '下午要做的事', window: ['下午'] },
    ],
  })
  schedule.items[0].status = 'done'
  const block = renderScheduleBlock(schedule, { nowIndex: 2, maxChars: 24 })
  assert.doesNotMatch(block, /已做/)
})

test('渲染：空日程不输出', () => {
  assert.equal(renderScheduleBlock(normalizeSchedule({ items: [] })), '')
})

test('修正：没有证据不收', () => {
  const schedule = normalizeSchedule({ items: [{ what: '看展', window: ['下午'] }] })
  const out = applyScheduleEdits(schedule, [{ op: 'cancel', target: '看展' }])
  assert.equal(out.applied.length, 0)
  assert.equal(out.skipped[0].reason, 'no-evidence')
})

test('修正：取消命中目标', () => {
  const schedule = normalizeSchedule({ items: [{ what: '去旧书店', window: ['下午'] }] })
  const out = applyScheduleEdits(schedule, [{ op: 'cancel', target: '旧书店', evidence: '不去了' }])
  assert.equal(out.applied.length, 1)
  assert.equal(out.schedule.items[0].status, 'cancelled')
})

test('修正：推迟换时段', () => {
  const schedule = normalizeSchedule({ items: [{ what: '看展', window: ['下午'] }] })
  const out = applyScheduleEdits(schedule, [{ op: 'postpone', target: '看展', to: '傍晚', evidence: '晚点去' }])
  assert.deepEqual(out.schedule.items[0].window, ['傍晚', '傍晚'])
})

test('修正：新增会顶掉同时段低权重的安排', () => {
  const schedule = normalizeSchedule({ items: [{ what: '发呆', window: ['下午'], kind: 'routine', weight: 0.3 }] })
  const out = applyScheduleEdits(schedule, [{
    op: 'add', what: '陪你去医院', window: ['下午'], kind: 'commitment', with: ['both'], evidence: '我陪你去',
  }])
  const cancelled = out.schedule.items.find((item) => item.what === '发呆')
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(out.schedule.items.at(-1).what, '陪你去医院')
})

test('修正：一天最多五条', () => {
  const schedule = normalizeSchedule({ items: [{ what: '看展', window: ['下午'] }], editsToday: 5 })
  const out = applyScheduleEdits(schedule, [{ op: 'cancel', target: '看展', evidence: '不去了' }])
  assert.equal(out.skipped[0].reason, 'daily-limit')
})

test('修正：找不到目标就丢弃', () => {
  const schedule = normalizeSchedule({ items: [{ what: '看展', window: ['下午'] }] })
  const out = applyScheduleEdits(schedule, [{ op: 'cancel', target: '看电影', evidence: '不去了' }])
  assert.equal(out.skipped[0].reason, 'no-target')
})

test('生成：提示词不写死性别与世界设定', () => {
  const prompt = buildSchedulePrompt({ date: '2026-12-08', weekday: '周一', canonLines: ['在书店工作'], knownPlaces: ['旧书店'] })
  assert.match(prompt, /角色/)
  assert.match(prompt, /用户/)
  assert.doesNotMatch(prompt, /她|他|手机|地铁/)
  assert.match(prompt, /旧书店/)
})

test('生成：解析脏 JSON 与条目上限', () => {
  const raw = '好的：{"items":[{"what":"看展","window":["下午"],"place":"展厅"},{"what":"买菜","window":["上午"]},{"what":"a"},{"what":"b"},{"what":"c"}]}'
  const items = parseSchedule(raw, { maxItems: 4 })
  assert.equal(items.length, 4)
  assert.equal(items[0].place, '展厅')
  assert.deepEqual(parseSchedule('不是 JSON'), [])
})

import {
  CONFLICT_SYSTEM,
  applyConflict,
  buildConflictPrompt,
  fallbackConflict,
  parseConflict,
} from '../src/modules/schedule/conflict.js'

test('冲突：提示词通用、带情绪与选项', () => {
  const prompt = buildConflictPrompt({
    item: { what: '看展', kind: 'own', weight: 0.7 },
    userText: '在吗',
    emotion: { affection: 50, trust: 0.6, valence: 0.1, arousal: 0.5, dominance: 0.5 },
    memories: ['上次一起吃饭'],
  })
  assert.match(prompt, /interrupt/)
  assert.match(prompt, /commitment/)
  assert.doesNotMatch(prompt, /她|他/)
  assert.match(prompt, /valence/)
})

test('冲突：解析合法与非法输出', () => {
  assert.equal(parseConflict('{"action":"keep","reason":"x"}').action, 'keep')
  assert.equal(parseConflict('{"action":"乱写"}'), null)
  assert.equal(parseConflict('不是 json'), null)
})

test('冲突：模型失败时按权重兜底', () => {
  assert.equal(fallbackConflict({ kind: 'commitment' }).action, 'keep')
  assert.equal(fallbackConflict({ kind: 'routine' }).action, 'interrupt')
  assert.equal(fallbackConflict({ kind: 'own', weight: 0.55 }).action, 'invite')
  assert.equal(fallbackConflict({ kind: 'own', weight: 0.9 }).action, 'keep')
})

test('冲突：四种决定落到条目上', () => {
  const item = normalizeItem({ what: '看展', window: ['下午'], kind: 'own' })
  item.status = 'doing'
  assert.equal(applyConflict(item, { action: 'interrupt' }).status, 'cancelled')
  assert.deepEqual(applyConflict(item, { action: 'postpone', to: '傍晚' }).window, ['傍晚', '傍晚'])
  assert.equal(applyConflict(item, { action: 'invite' }).with.includes('him'), true)
  assert.equal(applyConflict(item, { action: 'keep' }).status, 'doing')
})

test('模块：用户在场且手上有事时调一次模型', async () => {
  const mod = createScheduleModule()
  const schedule = normalizeSchedule({ items: [{ what: '看展', place: '展厅', window: ['下午'], kind: 'own', weight: 0.5 }] })
  let called = 0
  const out = await mod.onTurnBefore({
    schedule,
    nowMs: new Date(2026, 11, 8, 15).getTime(),
    userPresent: true,
    userText: '在吗',
    config: {},
    completeWithRetry: async () => { called += 1; return { raw: '{"action":"invite","reason":"一起去"}' } },
  })
  assert.equal(called, 1)
  assert.equal(out.report.conflict.action, 'invite')
  assert.equal(out.writes[0].schedule.items[0].with.includes('him'), true)
})

test('模块：模型出错时回退权重', async () => {
  const mod = createScheduleModule()
  const schedule = normalizeSchedule({ items: [{ what: '看展', window: ['下午'], kind: 'commitment' }] })
  const out = await mod.onTurnBefore({
    schedule,
    nowMs: new Date(2026, 11, 8, 15).getTime(),
    userPresent: true,
    userText: '在吗',
    config: {},
    completeWithRetry: async () => { throw new Error('boom') },
  })
  assert.equal(out.report.conflict.action, 'keep')
  assert.equal(out.report.conflict.fallback, true)
})

test('模块：用户不在场时不调冲突判定', async () => {
  const mod = createScheduleModule()
  const schedule = normalizeSchedule({ items: [{ what: '看展', window: ['下午'] }] })
  let called = 0
  await mod.onTurnBefore({
    schedule,
    nowMs: new Date(2026, 11, 8, 15).getTime(),
    userPresent: false,
    config: {},
    completeWithRetry: async () => { called += 1; return { raw: '{}' } },
  })
  assert.equal(called, 0)
})

test('模块：契约与推进回报', async () => {
  assert.equal(meta.id, 'schedule')
  assert.equal(meta.inject.order, 150)
  const mod = createScheduleModule()
  const schedule = normalizeSchedule({ items: [{ what: '看展', place: '展厅', window: ['下午'] }] })
  const out = await mod.onTurnBefore({ schedule, nowMs: new Date(2026, 11, 8, 15).getTime(), userPresent: false, config: {} })
  assert.match(out.block, /正在：看展/)
  assert.equal(out.writes[0].type, 'schedule')
  assert.equal(out.events[0].type, 'move')
})

test('模块：回复后把做完的事报成事件，且只报一次', async () => {
  const mod = createScheduleModule()
  const schedule = normalizeSchedule({ items: [{ what: '买菜', window: ['上午'] }] })
  schedule.items[0].status = 'done'
  const first = await mod.onTurnAfter({ schedule, config: {} })
  assert.equal(first.writes.filter((write) => write.type === 'episode').length, 1)
  const next = first.writes[0].schedule
  assert.equal(await mod.onTurnAfter({ schedule: next, config: {} }), null)
})

test('模块：关闭后什么都不做', async () => {
  const mod = createScheduleModule()
  const schedule = normalizeSchedule({ items: [{ what: '看展', window: ['下午'] }] })
  assert.equal(await mod.onTurnBefore({ schedule, config: { enabled: false } }), null)
  assert.equal(await mod.onTurnAfter({ schedule, config: { enabled: false } }), null)
})
