import test from 'node:test'
import assert from 'node:assert/strict'

import {
  addQuestions,
  markAsked,
  normalizeBacklog,
  pickQuestion,
  pruneQuestions,
} from '../src/modules/curiosity/model.js'
import { createCuriosityModule, meta } from '../src/modules/curiosity/index.js'

const NOW = new Date('2026-12-09T01:00:00Z').getTime()

test('好奇：清单归一化，同一话题只留一条', () => {
  const backlog = normalizeBacklog({
    questions: [
      { about: '上海', question: '去上海上什么课', salience: 0.6 },
      { about: '上海', question: '什么时候去', salience: 0.9 },
      { about: '', question: '空话题' },
    ],
  })
  assert.equal(backlog.questions.length, 1)
  assert.equal(backlog.questions[0].question, '去上海上什么课')
})

test('好奇：新问题进清单，重复话题不重复加', () => {
  const first = addQuestions(null, [{ about: '上海', question: '上什么课' }], NOW)
  assert.equal(first.added.length, 1)
  const second = addQuestions(first.backlog, [{ about: '上海', question: '去几天' }], NOW)
  assert.equal(second.added.length, 0)
  assert.equal(second.backlog.questions.length, 1)
})

test('好奇：太久没问的会被清掉', () => {
  const old = normalizeBacklog({
    questions: [{ about: '旧话题', question: '还惦记吗', createdAt: NOW - 8 * 86_400_000 }],
  })
  assert.equal(pruneQuestions(old, NOW).questions.length, 0)
})

test('好奇：话题相关时优先问相关的那条', () => {
  const backlog = addQuestions(null, [
    { about: '上海', question: '去上海上什么课', salience: 0.9 },
    { about: '相机', question: '相机什么型号', salience: 0.4 },
  ], NOW).backlog
  const picked = pickQuestion(backlog, '我明天要去上海', NOW, { idleTurns: 0 })
  assert.equal(picked.about, '上海')
})

test('好奇：话题不相关、又没闲下来时不问', () => {
  const backlog = addQuestions(null, [{ about: '上海', question: '上什么课' }], NOW).backlog
  assert.equal(pickQuestion(backlog, '今天好累', NOW, { idleTurns: 0 }), null)
  assert.notEqual(pickQuestion(backlog, '今天好累', NOW, { idleTurns: 2 }), null)
})

test('好奇：刚问过的不重复问', () => {
  const backlog = addQuestions(null, [{ about: '上海', question: '上什么课' }], NOW).backlog
  const marked = markAsked(backlog, backlog.questions[0], NOW)
  assert.equal(pickQuestion(marked, '上海呢', NOW, { idleTurns: 3 }), null)
})

test('好奇模块：有可问的就注入一块', async () => {
  const mod = createCuriosityModule()
  const backlog = addQuestions(null, [{ about: '上海', question: '去上海上什么课' }], NOW).backlog
  const out = await mod.onTurnBefore({ text: '我明天去上海', backlog, nowMs: NOW, config: {} })
  assert.match(out.block, /\[她的好奇\]/)
  assert.match(out.block, /去上海上什么课/)
  assert.equal(out.report.hasQuestion, true)
})

test('好奇模块：没可问的不注块', async () => {
  const mod = createCuriosityModule()
  const out = await mod.onTurnBefore({ text: '随便说说', backlog: normalizeBacklog({}), nowMs: NOW, config: {} })
  assert.equal(out.block, undefined)
  assert.equal(out.report.hasQuestion, false)
})

test('好奇模块：回复里带了问号才标记已问', async () => {
  const mod = createCuriosityModule()
  const backlog = addQuestions(null, [{ about: '上海', question: '去上海上什么课' }], NOW).backlog
  const asked = await mod.onTurnAfter({ backlog, assistantText: '你去上海上什么课？', nowMs: NOW, config: {} })
  assert.equal(asked.writes[0].type, 'curiosity')
  assert.ok(asked.writes[0].backlog.questions[0].askedAt)
  const notAsked = await mod.onTurnAfter({ backlog, assistantText: '早点睡。', nowMs: NOW, config: {} })
  assert.equal(notAsked, null)
})

test('好奇模块：契约', () => {
  assert.equal(meta.id, 'curiosity')
  assert.equal(meta.inject.position, 'before-now')
})
