import test from 'node:test'
import assert from 'node:assert/strict'

import {
  acceptOutgoing,
  buildFollowUpPrompt,
  buildProactivePrompt,
  decideFollowUp,
  decideSecondFollowUp,
  gapFor,
  isQuietHour,
  normalizeFollowUpConfig,
  normalizeProactiveConfig,
  pickTopic,
  shouldProactive,
  tooSimilar,
} from '../src/core/multimsg.js'

const now = new Date('2026-12-11T12:00:00').getTime()

test('配置：补话参数会被夹到合法范围', () => {
  const cfg = normalizeFollowUpConfig({ chance: 9, max: 9, gapMinMs: 1, gapMaxMs: 999999, maxChars: 1 })
  assert.equal(cfg.chance, 1)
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

test('补话：关闭、收尾、低情绪、概率不中都不发', () => {
  assert.equal(decideFollowUp({ config: { enabled: false } }).send, false)
  assert.equal(decideFollowUp({ decision: { closing: true }, config: {} }).reason, 'closing')
  assert.equal(decideFollowUp({ emotion: { valence: -0.2 }, config: {} }).reason, 'low-mood')
  assert.equal(decideFollowUp({ decision: { mode: 'deflect' }, config: {} }).reason, 'deflect')
  assert.equal(decideFollowUp({ config: { chance: 0.5 }, random: () => 0.9 }).reason, 'chance')
  assert.equal(decideFollowUp({ config: { chance: 0.5 }, random: () => 0.1 }).send, true)
})

test('补话：第二条概率更低，且受 max 限制', () => {
  assert.equal(decideSecondFollowUp({ config: { max: 1 }, random: () => 0 }).reason, 'disabled')
  assert.equal(decideSecondFollowUp({ config: { max: 2, secondChance: 0.2 }, random: () => 0.9 }).send, false)
  assert.equal(decideSecondFollowUp({ config: { max: 2, secondChance: 0.2 }, random: () => 0.1 }).send, true)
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

test('提示词：不含性别限定，带字数限制', () => {
  const follow = buildFollowUpPrompt({ lastLine: '好', maxChars: 20 })
  assert.doesNotMatch(follow, /她|他/)
  assert.match(follow, /20/)
  const proactive = buildProactivePrompt({ topic: { text: '刚下班' }, maxChars: 24 })
  assert.doesNotMatch(proactive, /她|他/)
  assert.match(proactive, /在吗/)
})
