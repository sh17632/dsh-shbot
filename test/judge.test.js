import test from 'node:test'
import assert from 'node:assert/strict'

import { buildJudgePrompt, lengthFor, normalizeDecision, parseJudge, renderDecision, withAskGuard , hasNewInfo, upgradeAsk, buildCuriosityHint } from '../src/core/judge.js'

const posture = { energy: 'high', warmth: 'warm', talk: 'expansive' }

test('判断：提示词要求搜索、素材编号与 topic，不允许万能过渡词', () => {
  const prompt = buildJudgePrompt({ userText: '现在日本机票多少钱', posture, recentReplies: [45, 42], candidates: [{ text: '她说三月机票便宜' }] })
  assert.match(prompt, /search: true/)
  assert.match(prompt, /topic/)
  assert.match(prompt, /不要用「对了」/)
  assert.match(prompt, /上一轮角色回复/)
  assert.match(prompt, /她说三月机票便宜/)
  assert.doesNotMatch(prompt, /bridge/)
})

test('判断：解析合法 JSON', () => {
  const decision = parseJudge('{"mode":"share","demand":"some","willingness":"normal","lines":2,"search":false,"topic":"我上次查到的票价","anchor":0,"reason":"想接话"}')
  assert.equal(decision.mode, 'share')
  assert.equal(decision.demand, 'some')
  assert.equal(decision.willingness, 'normal')
  assert.equal(decision.length, 'short')
  assert.equal(decision.lines, 2)
  assert.equal(decision.topic, '我上次查到的票价')
  assert.equal(decision.anchor, 0)
})

test('判断：非法或缺失字段回退', () => {
  assert.equal(parseJudge('no json'), null)
  const fallback = parseJudge('{"mode":"unknown","length":"huge","lines":9,"search":"yes"}')
  assert.equal(fallback.mode, 'answer')
  assert.equal(fallback.length, 'short')
  assert.equal(fallback.lines, 3)
  assert.equal(fallback.search, false)
})

test('判断：share 缺少 topic 时降级为 react', () => {
  const decision = normalizeDecision({ mode: 'share', length: 'long', lines: 2, topic: '' })
  assert.equal(decision.mode, 'react')
  assert.equal(decision.lines, 1)
  assert.notEqual(decision.length, 'long')
})

test('判断：渲染用上限，并说明过渡交给正文', () => {
  const decision = { mode: 'share', length: 'normal', lines: 2, search: true, topic: '我查到的事' }
  const text = renderDecision(decision, { tone: 'playful', emotionHint: '兴奋' })
  assert.match(text, /总字数不超过 90/)
  assert.doesNotMatch(text, /约 45/)
  assert.match(text, /web_search/)
  assert.match(text, /主动分享「我查到的事」/)
  assert.match(text, /先接住他上一句/)
  assert.match(text, /语气：playful/)
})

test('判断：注入最近对话与提问/间隔信号', () => {
  const prompt = buildJudgePrompt({
    userText: '嗯',
    posture,
    history: [{ role: 'her', text: '睡吧，两点多了' }, { role: 'you', text: '嗯' }],
    signals: { lastWasQuestion: true, gapText: '3 小时前' },
  })
  assert.match(prompt, /\[最近对话\]/)
  assert.match(prompt, /角色：睡吧，两点多了/)
  assert.match(prompt, /用户：嗯/)
  assert.match(prompt, /上一轮角色提问：是/)
  assert.match(prompt, /距上一条：3 小时前/)
})

test('判断：需求 × 意愿决定长度', () => {
  assert.equal(lengthFor('high', 'high'), 'long')
  assert.equal(lengthFor('high', 'low'), 'normal')
  assert.equal(lengthFor('some', 'high'), 'normal')
  assert.equal(lengthFor('some', 'low'), 'short')
  assert.equal(lengthFor('none', 'high'), 'tiny')
})

test('判断：react 会压短，不因高需求变长', () => {
  const decision = normalizeDecision({ mode: 'react', demand: 'high', willingness: 'high', topic: '' })
  assert.equal(decision.length, 'short')
  assert.equal(decision.lines, 1)
})

test('判断：兼容旧 schema（只给 length）', () => {
  const decision = parseJudge('{"mode":"answer","length":"long","lines":0,"search":true,"topic":""}')
  assert.equal(decision.demand, 'high')
  assert.equal(decision.willingness, 'high')
  assert.equal(decision.length, 'long')
  const normalized = normalizeDecision(decision)
  assert.equal(normalized.lines, 2)
})

test('判断：closing 收尾时压短且不追问', () => {
  const decision = normalizeDecision({ mode: 'answer', demand: 'some', willingness: 'high', closing: true, topic: '' })
  assert.ok(['short', 'tiny'].includes(decision.length))
  assert.equal(decision.lines, 1)
})

test('判断：closing 渲染收尾提示', () => {
  const text = renderDecision({ mode: 'react', demand: 'none', willingness: 'low', closing: true, length: 'tiny', lines: 1, search: false, topic: '' }, { tone: 'low' })
  assert.match(text, /这是收尾/)
  assert.match(text, /不要追问/)
})

test('判断：conflict 解析与渲染', () => {
  const decision = parseJudge('{"mode":"answer","demand":"some","willingness":"normal","conflict":true,"conflictWith":"下周五是 12 月 11 日","search":false,"closing":false,"topic":""}')
  assert.equal(decision.conflict, true)
  assert.equal(decision.conflictWith, '下周五是 12 月 11 日')
  const text = renderDecision(decision, { tone: 'neutral' })
  assert.match(text, /不一致/)
  assert.match(text, /先指出来/)
})

test('判断：contact 与 replyTo 解析和渲染', () => {
  const decision = parseJudge('{"mode":"answer","demand":"some","willingness":"normal","contact":{"to":"千问·cd7","message":"今晚来食堂吗"},"replyTo":"大肥鱼·ddad","topic":""}')
  assert.equal(decision.contact.to, '千问·cd7')
  assert.equal(decision.replyTo, '大肥鱼·ddad')
  const text = renderDecision(decision, { tone: 'neutral' })
  assert.match(text, /agents_send/)
  assert.match(text, /千问·cd7/)
  assert.match(text, /这条来自「大肥鱼·ddad」/)
})

test('判断：contact 提示词要求不替用户自称', () => {
  const prompt = buildJudgePrompt({ userText: '跟她说我是她男朋友', posture, peers: [{ label: '大肥鱼' }] })
  assert.match(prompt, /不要替用户自称/)
  assert.match(prompt, /他让我告诉你/)
})

test('判断：ask 解析与渲染', () => {
  const decision = parseJudge('{"mode":"answer","demand":"some","willingness":"normal","ask":"none","topic":""}')
  assert.equal(decision.ask, 'none')
  assert.match(renderDecision(decision, {}), /不要提问/)
  const one = parseJudge('{"mode":"answer","demand":"some","willingness":"normal","ask":"one","topic":""}')
  assert.match(renderDecision(one, {}), /最多问一个问题/)
})

test('判断：ask 缺省为 one', () => {
  const decision = parseJudge('{"mode":"answer","demand":"some","willingness":"normal","topic":""}')
  assert.equal(decision.ask, 'one')
})

test('兜底：判断器失败时互通消息仍禁止提问', () => {
  const text = withAskGuard('本轮表达：短', true)
  assert.match(text, /不要提问/)
  assert.equal(withAskGuard('本轮表达：短', false), '本轮表达：短')
  assert.equal(withAskGuard('不要提问', true), '不要提问')
})

test('判断：scene 解析与渲染', () => {
  const decision = parseJudge('{"mode":"answer","demand":"some","willingness":"normal","scene":"together","topic":""}')
  assert.equal(decision.scene, 'together')
  assert.match(renderDecision(decision, {}), /异地措辞/)
  assert.equal(parseJudge('{"mode":"answer","demand":"some","willingness":"normal","topic":""}').scene, 'unknown')
})



test('好奇：短附和不算新信息，陈述算', () => {
  assert.equal(hasNewInfo('好'), false)
  assert.equal(hasNewInfo('嗯嗯'), false)
  assert.equal(hasNewInfo('睡吧'), false)
  assert.equal(hasNewInfo('我可能不会经过那里'), true)
})

test('好奇：有新信息时把「不要提问」升级成「可以问一个」', () => {
  const base = { ask: 'none', length: 'tiny', lines: 1, closing: false }
  const next = upgradeAsk(base, '我可能不会经过那里')
  assert.equal(next.ask, 'one')
  assert.equal(next.length, 'short')
  assert.equal(next.lines, 2)
})

test('好奇：收尾时仍然不许提问', () => {
  const base = { ask: 'none', length: 'tiny', lines: 1, closing: true }
  assert.equal(upgradeAsk(base, '我可能不会经过那里').ask, 'none')
})

test('好奇：没新信息就不升级', () => {
  const base = { ask: 'none', length: 'tiny', lines: 1, closing: false }
  assert.equal(upgradeAsk(base, '好').ask, 'none')
})

test('好奇：素材取他的设定，且避开最近说过的', () => {
  const hint = buildCuriosityHint({
    userFacts: [{ text: '他要去上海上课' }, { text: '他有一台相机' }],
    recentText: '上次说到相机',
  })
  assert.match(hint, /上海/)
  assert.doesNotMatch(hint, /相机/)
})


test('好奇：不再靠词表判断附和，长度说话', () => {
  assert.equal(hasNewInfo('好'), false)
  assert.equal(hasNewInfo('行吧那就这样'), true)
  const upgraded = upgradeAsk({ ask: 'none', length: 'tiny', lines: 1, closing: false }, '行吧那就这样')
  assert.equal(upgraded.ask, 'one')
})


test('好奇：上一轮刚问过就不升级（隔一轮）', () => {
  const base = { ask: 'none', length: 'tiny', lines: 1, closing: false }
  assert.equal(upgradeAsk(base, '我可能不会经过那里', { allow: false }).ask, 'none')
  assert.equal(upgradeAsk(base, '我可能不会经过那里', { allow: true }).ask, 'one')
})
