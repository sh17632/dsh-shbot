import test from 'node:test'
import assert from 'node:assert/strict'

import {
  acceptOutgoing,
  buildFollowUpPrompt,
  buildProactivePrompt,
  gapFor,
  isQuietHour,
  normalizeFollowUpConfig,
  normalizeProactiveConfig,
  parseFollowUpReply,
  pickTopic,
  shouldAttemptFollowUp,
  shouldProactive,
  tooSimilar,
} from '../src/core/multimsg.js'

const now = new Date('2026-12-11T12:00:00').getTime()

test('配置：补话参数会被夹到合法范围', () => {
  const cfg = normalizeFollowUpConfig({ max: 9, gapMinMs: 1, gapMaxMs: 999999, maxChars: 1 })
  assert.equal(cfg.max, 3)
  assert.equal(cfg.gapMinMs, 300)
  assert.equal(cfg.gapMaxMs, 60000)
  assert.equal(cfg.maxChars, 4)
})

test('配置：主动默认关闭，参数有下限', () => {
  assert.equal(normalizeProactiveConfig({}).enabled, false)
  const cfg = normalizeProactiveConfig({ enabled: true, idleMinutes: 1, dailyLimit: 99 })
  assert.equal(cfg.idleMinutes, 5)
  assert.equal(cfg.dailyLimit, 10)
})

test('安静时段：支持跨零点', () => {
  assert.equal(isQuietHour(3, 0, 7), true)
  assert.equal(isQuietHour(22, 0, 7), false)
  assert.equal(isQuietHour(23, 22, 7), true)
  assert.equal(isQuietHour(12, 22, 7), false)
  assert.equal(isQuietHour(5, 5, 5), false)
})

test('补话门：关闭、收尾、防御、低情绪都不问模型', () => {
  assert.equal(shouldAttemptFollowUp({ config: { enabled: false } }).reason, 'disabled')
  assert.equal(shouldAttemptFollowUp({ decision: { closing: true }, config: {} }).reason, 'closing')
  assert.equal(shouldAttemptFollowUp({ decision: { mode: 'deflect' }, config: {} }).reason, 'deflect')
  assert.equal(shouldAttemptFollowUp({ emotion: { valence: -0.2 }, config: {} }).reason, 'low-mood')
  assert.equal(shouldAttemptFollowUp({ config: {} }).ok, true)
})

test('解析：say=true 取 lines，超长截断', () => {
  const parsed = parseFollowUpReply('{"say":true,"lines":["汤要凉了","先吃口热的"]}', { maxLines: 2, maxChars: 20 })
  assert.equal(parsed.say, true)
  assert.deepEqual(parsed.lines, ['汤要凉了', '先吃口热的'])
})

test('解析：最多取 maxLines 条', () => {
  const parsed = parseFollowUpReply('{"say":true,"lines":["一","二","三"]}', { maxLines: 1, maxChars: 10 })
  assert.deepEqual(parsed.lines, ['一'])
})

test('解析：say=false、坏 JSON、空串都当不补', () => {
  assert.equal(parseFollowUpReply('{"say":false}').say, false)
  assert.equal(parseFollowUpReply('不补').say, false)
  assert.equal(parseFollowUpReply('').say, false)
  assert.equal(parseFollowUpReply('{"say":true,"lines":[]}').say, false)
})

test('解析：容忍前后有多余文字', () => {
  const parsed = parseFollowUpReply('好的，结果如下：{"say":true,"lines":["嗯"]} 完毕', { maxChars: 10 })
  assert.equal(parsed.say, true)
  assert.deepEqual(parsed.lines, ['嗯'])
})

test('解析：text 字段兼容成一条 lines', () => {
  const parsed = parseFollowUpReply('{"say":true,"text":"走啦"}', { maxChars: 10 })
  assert.deepEqual(parsed.lines, ['走啦'])
})

test('间隔：落在配置区间内', () => {
  const cfg = normalizeFollowUpConfig({ gapMinMs: 1000, gapMaxMs: 3000 })
  assert.equal(gapFor(cfg, () => 0), 1000)
  assert.equal(gapFor(cfg, () => 1), 3000)
  assert.equal(gapFor(cfg, () => 0.5), 2000)
})

test('主动：默认关闭', () => {
  assert.equal(shouldProactive({ config: {} }).reason, 'disabled')
})

test('主动：安静时段、太近、冷却、上限、忙碌都挡住', () => {
  const base = { config: { enabled: true }, now, hour: 12, lastUserAt: now - 60 * 60_000 }
  assert.equal(shouldProactive({ ...base, hour: 3 }).reason, 'quiet-hours')
  assert.equal(shouldProactive({ ...base, lastUserAt: now - 60_000 }).reason, 'too-soon')
  assert.equal(shouldProactive({ ...base, lastProactiveAt: now - 10 * 60_000 }).reason, 'cooldown')
  assert.equal(shouldProactive({ ...base, todayCount: 5 }).reason, 'daily-limit')
  assert.equal(shouldProactive({ ...base, schedule: { items: [{ status: 'doing' }] } }).reason, 'busy')
  assert.equal(shouldProactive({ ...base, emotion: { valence: -0.4 } }).reason, 'low-mood')
})

test('主动：条件都满足才发', () => {
  const out = shouldProactive({
    config: { enabled: true, idleMinutes: 10 },
    now,
    hour: 12,
    lastUserAt: now - 30 * 60_000,
    todayCount: 0,
    schedule: { items: [{ status: 'done' }] },
    emotion: { valence: 0.2 },
  })
  assert.equal(out.send, true)
})

test('由头：优先用日程里刚做完的事', () => {
  const topic = pickTopic({
    schedule: { items: [{ what: '在菜市场买菜', status: 'done' }, { what: '看展', status: 'doing' }] },
    scene: { place: '千问家' },
  })
  assert.equal(topic.kind, 'schedule')
  assert.match(topic.text, /菜市场/)
})

test('由头：没有日程就用地点', () => {
  const topic = pickTopic({ schedule: null, scene: { place: '千问家' } })
  assert.equal(topic.kind, 'place')
})

test('由头：什么都没有就返回 null', () => {
  assert.equal(pickTopic({}), null)
})

test('相似度：重复内容会被拒', () => {
  assert.equal(tooSimilar('汤要凉了', '汤要凉了'), true)
  assert.equal(tooSimilar('汤要凉了', '我先走了'), false)
})

test('发送校验：空、超长、重复都拒', () => {
  assert.equal(acceptOutgoing('', {}).reason, 'empty')
  assert.equal(acceptOutgoing('这是一句非常非常长的话超过二十个字了吧', { maxChars: 10 }).reason, 'too-long')
  assert.equal(acceptOutgoing('汤要凉了', { previous: ['汤要凉了'], maxChars: 20 }).reason, 'too-similar')
  const ok = acceptOutgoing('“汤要凉了。”', { maxChars: 20 })
  assert.equal(ok.ok, true)
  assert.equal(ok.text, '汤要凉了。')
})

test('提示词：不含性别限定，带字数和条数限制', () => {
  const follow = buildFollowUpPrompt({ replyText: '好', userText: '吃了吗', maxChars: 20, maxLines: 2 })
  assert.doesNotMatch(follow, /她|他/)
  assert.match(follow, /20/)
  assert.match(follow, /"say"/)
  const proactive = buildProactivePrompt({ topic: { text: '刚下班' }, maxChars: 24 })
  assert.doesNotMatch(proactive, /她|他/)
  assert.match(proactive, /在吗/)
})
