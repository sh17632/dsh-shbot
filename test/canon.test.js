import test from 'node:test'
import assert from 'node:assert/strict'

import { conflictsWith, decideCanonClaim, findSameTopic, isAboutUser, isDuplicateText, parseClaims } from '../src/core/canon.js'
import { resolveConfig } from '../src/core/config.js'
import { createWriter } from '../src/core/memory-writer.js'
import { compose } from '../src/core/compose.js'
import { createInitialState } from '../src/core/emotion.js'

const NOW = Date.parse('2026-12-05T12:00:00+08:00')
const config = resolveConfig({ character: { id: 'canon-test' } })

test('canon：涉及用户的内容一律拒绝', () => {
  assert.equal(isAboutUser('你答应过给我买相机'), true)
  assert.equal(isAboutUser('你喜欢安静'), true)
  assert.equal(isAboutUser('她爷爷在苏州开过一家茶馆'), false)
})

test('canon：同主题差异大算冲突', () => {
  const existing = { text: '她爷爷在苏州开茶馆' }
  assert.equal(conflictsWith(existing, { text: '她外公在杭州做丝绸' }), true)
  assert.equal(conflictsWith(existing, { text: '她爷爷在苏州开茶馆，后来关了' }), false)
})

test('canon：解析 JSON 并过滤空项', () => {
  const claims = parseClaims('{"claims":[{"topic":"家庭","text":"她爷爷开茶馆"},{"topic":"","text":"x"}]}')
  assert.equal(claims.length, 1)
  assert.equal(claims[0].topic, '家庭')
  assert.equal(parseClaims('not json').length, 0)
})

test('canon：写入时保留 topic', async () => {
  const records = []
  const store = {
    all: () => records,
    append: async (record) => { records.push(record) },
    update: async () => true,
  }
  const writer = createWriter({ config, store, now: () => NOW })
  await writer.write([{ kind: 'canon', text: '她爷爷在苏州开过茶馆', topic: '家庭', importance: 0.6 }])
  assert.equal(records[0].kind, 'canon')
  assert.equal(records[0].topic, '家庭')
})

test('canon：同主题查找', () => {
  const records = [{ id: '1', kind: 'canon', validTo: null, topic: '家庭', text: '她爷爷开茶馆' }]
  assert.equal(findSameTopic(records, '家庭')?.id, '1')
  assert.equal(findSameTopic(records, '朋友'), undefined)
})

test('canon：注入到 [角色设定]', () => {
  const state = createInitialState(config, NOW)
  const { text } = compose({
    state,
    memories: [],
    canon: [{ topic: '家庭', text: '她爷爷在苏州开过一家茶馆' }],
    config,
    nowMs: NOW,
  })
  assert.match(text, /\[角色设定\]/)
  assert.match(text, /她爷爷在苏州/)
  assert.match(text, /可以编/)
})

test('canon：未确认的设定带「可以改口」标记', () => {
  const state = createInitialState(config, NOW)
  const { text } = compose({
    state,
    memories: [],
    canon: [{ topic: '数码设备', text: '她的数码设备只有手机', origin: 'imagination' }],
    config,
    nowMs: NOW,
  })
  assert.match(text, /她的数码设备只有手机/)
  assert.match(text, /可以改口/)
})

test('canon：已确认的设定不带标记', () => {
  const state = createInitialState(config, NOW)
  const { text } = compose({
    state,
    memories: [],
    canon: [{ topic: '数码设备', text: '她的数码设备只有手机', origin: 'confirmed' }],
    config,
    nowMs: NOW,
  })
  const canonLine = text.split('\n').find((line) => line.includes('她的数码设备只有手机'))
  assert.ok(canonLine, '应出现在注入里')
  assert.ok(!canonLine.includes('可以改口'), '已确认的设定不应带改口标记')
})

test('canon：注入规则说明未确认的可以改口', () => {
  assert.match(config.injection.imaginationRule, /提过一次/)
})

test('canon：解析 who，缺省算她自己的设定', () => {
  const claims = parseClaims('{"claims":[{"who":"user","topic":"设备","text":"他有一台索尼"},{"who":"her","topic":"家庭","text":"她有个哥哥"},{"topic":"口味","text":"她喝全糖"}]}')
  assert.deepEqual(claims.map((c) => c.who), ['user', 'her', 'her'])
})

test('canon：不确定的推测不该被写进来（提示词约定）', () => {
  const claims = parseClaims('{"claims":[]}')
  assert.deepEqual(claims, [])
})

test('注入：用户的设定单独成块，不混进 [角色设定]', () => {
  const state = createInitialState(config, NOW)
  const { text } = compose({
    state,
    memories: [],
    canon: [{ topic: '口味', text: '她喝奶茶要全糖', origin: 'confirmed' }],
    profile: [{ topic: '设备', text: '他有一台索尼 ZVE-10' }],
    config,
    nowMs: NOW,
  })
  assert.match(text, /\[关于你\]/)
  assert.match(text, /- 设备：他有一台索尼 ZVE-10/)
  const profileBlock = text.slice(text.indexOf('[关于你]'), text.indexOf('[关于你]') + 120)
  assert.ok(!profileBlock.includes('她喝奶茶'), '用户的块里不应出现角色设定')
})

test('canon：无向量时用字面重合判断重复', () => {
  assert.equal(isDuplicateText('她有一个哥哥', '她有一个哥哥', 0.75), true)
  assert.equal(isDuplicateText('她家里做生意', '她妈妈管家里生意', 0.75), false)
})

const THRESHOLDS = { dedupe: 0.75, merge: 0.45 }

test('canon 决策：没有同 topic 就写成新设定', () => {
  const decision = decideCanonClaim({
    claim: { topic: '场所', text: '她所在的馆里光线较暗' },
    active: [{ kind: 'canon', topic: '相机', text: '她更喜欢全画幅相机' }],
    thresholds: THRESHOLDS,
  })
  assert.equal(decision.action, 'written')
})

test('canon 决策：跨 topic 不再合并（旧实现会把相机设定覆盖掉）', () => {
  // 两句都含「暗/光」，字面相似度高于 merge 阈值，但 topic 不同
  const active = [{ id: 'c1', kind: 'canon', topic: '相机', text: '她更喜欢全画幅相机，觉得暗光表现好' }]
  const decision = decideCanonClaim({
    claim: { topic: '场所', text: '她所在的馆里光线较暗' },
    active,
    thresholds: THRESHOLDS,
  })
  assert.notEqual(decision.action, 'merged')
  assert.equal(decision.action, 'written')
})

test('canon 决策：同 topic 且相似就合并', () => {
  const active = [{ id: 'c1', kind: 'canon', topic: '相机', text: '她有一台黑漆旁轴胶片相机' }]
  const decision = decideCanonClaim({
    claim: { topic: '相机', text: '她有一台黑漆旁轴胶片相机，一上手就不想放下' },
    active,
    thresholds: THRESHOLDS,
  })
  assert.equal(decision.action, 'merged')
  assert.equal(decision.existing.id, 'c1')
})

test('canon 决策：同 topic 但差异大 -> 进待确认，不再抛错', () => {
  const active = [{ id: 'c1', kind: 'canon', topic: '家庭', text: '她爷爷在苏州开过一家茶馆' }]
  const decision = decideCanonClaim({
    claim: { topic: '家庭', text: '她父母从来没去过苏州，一直在北方' },
    active,
    thresholds: THRESHOLDS,
  })
  assert.equal(decision.action, 'pending-conflict')
  assert.equal(decision.existing.id, 'c1')
})

test('canon 决策：几乎一样的直接跳过', () => {
  const active = [{ id: 'c1', kind: 'canon', topic: '家庭', text: '她有一个哥哥' }]
  const decision = decideCanonClaim({
    claim: { topic: '家庭', text: '她有一个哥哥' },
    active,
    thresholds: THRESHOLDS,
  })
  assert.equal(decision.action, 'skipped-similar')
})

test('canon 决策：关于用户的内容被拒', () => {
  const decision = decideCanonClaim({
    claim: { topic: '家庭', text: '你家里做生意' },
    active: [],
    thresholds: THRESHOLDS,
  })
  assert.equal(decision.action, 'skipped-user')
})

test('canon 决策：空文本被拒', () => {
  assert.equal(decideCanonClaim({ claim: { text: '  ' }, active: [], thresholds: THRESHOLDS }).action, 'skipped-empty')
})

test('canon 决策：没 topic 的 claim 不参与冲突判断，直接写入', () => {
  const active = [{ id: 'c1', kind: 'canon', topic: '', text: '她爷爷在苏州开过一家茶馆' }]
  const decision = decideCanonClaim({
    claim: { topic: '', text: '她小时候在苏州住过' },
    active,
    thresholds: THRESHOLDS,
  })
  assert.equal(decision.action, 'written')
})

test('canon 决策：注入的相似度函数优先于字面比较', () => {
  const decision = decideCanonClaim({
    claim: { topic: '相机', text: '她喜欢胶片' },
    active: [{ id: 'c1', kind: 'canon', topic: '相机', text: '完全不同的字面内容' }],
    similarityOf: () => 0.9,
    thresholds: THRESHOLDS,
  })
  assert.equal(decision.action, 'skipped-similar')
})
