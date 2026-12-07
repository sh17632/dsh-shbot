import test from 'node:test'
import assert from 'node:assert/strict'

import {
  CHANGE_TYPES,
  buildAnalyzerPrompt,
  describeChange,
  normalizeChanges,
  parseAnalysis,
  validateChanges,
} from '../src/core/analyzer.js'
import { migrateScene } from '../src/core/scene.js'

function wrap(body) {
  return '```json\n' + JSON.stringify(body) + '\n```'
}

test('分析器：完整输出被正确解析', () => {
  const parsed = parseAnalysis(wrap({
    emotion: { delta: { affection: 1, valence: 0.1, trust: 0 }, reason: '被夸了' },
    scene: { changes: [{ type: 'move', who: ['千问'], to: '展馆门口' }] },
    together: true,
    run: { canon: false },
  }))
  assert.deepEqual(parsed.emotion.delta, { affection: 1, valence: 0.1 })
  assert.equal(parsed.emotion.reason, '被夸了')
  assert.equal(parsed.changes.length, 1)
  assert.equal(parsed.changes[0].to, '展馆门口')
  assert.equal(parsed.together, true)
  assert.equal(parsed.canon, false)
})

test('分析器：非 JSON 返回 null', () => {
  assert.equal(parseAnalysis('我觉得挺好的'), null)
  assert.equal(parseAnalysis(''), null)
})

test('分析器：各块互相独立，缺 emotion 不影响 changes', () => {
  const parsed = parseAnalysis(wrap({
    scene: { changes: [{ type: 'leave', who: ['大肥鱼'] }] },
  }))
  assert.equal(parsed.emotion, null)
  assert.equal(parsed.changes.length, 1)
  assert.equal(parsed.together, null)
  assert.equal(parsed.canon, null)
})

test('分析器：without run 时 canon 为 null（不知道，不是 false）', () => {
  const parsed = parseAnalysis(wrap({ scene: { changes: [] } }))
  assert.equal(parsed.canon, null)
})

test('分析器：together 只认 true/false，其他一律 null', () => {
  assert.equal(parseAnalysis(wrap({ together: true })).together, true)
  assert.equal(parseAnalysis(wrap({ together: false })).together, false)
  assert.equal(parseAnalysis(wrap({ together: 'unknown' })).together, null)
  assert.equal(parseAnalysis(wrap({ together: 'true' })).together, null)
})

test('分析器：未知事件类型被丢弃', () => {
  const parsed = parseAnalysis(wrap({
    scene: { changes: [{ type: 'teleport', who: ['千问'] }, { type: 'leave', who: ['大肥鱼'] }] },
  }))
  assert.equal(parsed.changes.length, 1)
  assert.equal(parsed.changes[0].type, 'leave')
  assert.equal(parsed.dropped[0].reason, 'unknown-type')
})

test('分析器：move 缺 to 被丢弃', () => {
  const parsed = parseAnalysis(wrap({ scene: { changes: [{ type: 'move', who: ['千问'] }] } }))
  assert.equal(parsed.changes.length, 0)
  assert.equal(parsed.dropped[0].reason, 'no-target')
})

test('分析器：activity 缺 text 被丢弃', () => {
  const parsed = parseAnalysis(wrap({ scene: { changes: [{ type: 'activity', who: ['千问'], text: '  ' }] } }))
  assert.equal(parsed.changes.length, 0)
  assert.equal(parsed.dropped[0].reason, 'no-text')
})

test('分析器：intent 空字符串是合法输入（取消意图）', () => {
  const parsed = parseAnalysis(wrap({ scene: { changes: [{ type: 'intent', text: '' }] } }))
  assert.equal(parsed.changes.length, 1)
  assert.equal(parsed.changes[0].type, 'intent')
  assert.equal(parsed.changes[0].text, '')
})

test('分析器：intent 完全没有 text 字段被丢弃', () => {
  const parsed = parseAnalysis(wrap({ scene: { changes: [{ type: 'intent' }] } }))
  assert.equal(parsed.changes.length, 0)
  assert.equal(parsed.dropped[0].reason, 'no-text')
})

test('分析器：join/leave 必须点名，both 被丢弃', () => {
  const parsed = parseAnalysis(wrap({ scene: { changes: [{ type: 'join', who: 'both' }] } }))
  assert.equal(parsed.changes.length, 0)
  assert.equal(parsed.dropped[0].reason, 'no-who')
})

test('分析器：who 归一成角色键，代词也能认', () => {
  const her = parseAnalysis(wrap({ scene: { changes: [{ type: 'activity', who: '她', text: '醒了' }] } }))
  assert.equal(her.changes[0].who, 'her')
  const him = parseAnalysis(wrap({ scene: { changes: [{ type: 'activity', who: '用户', text: '到家' }] } }))
  assert.equal(him.changes[0].who, 'him')
  const two = parseAnalysis(wrap({ scene: { changes: [{ type: 'move', who: ['她', '他'], to: '家' }] } }))
  assert.equal(two.changes[0].who, 'both')
  const npc = parseAnalysis(wrap({ scene: { changes: [{ type: 'leave', who: '大肥鱼' }] } }))
  assert.equal(npc.changes[0].who, '大肥鱼')
})

test('分析器：activity 只留动作，超长被截断', () => {
  const parsed = parseAnalysis(wrap({
    scene: { changes: [{ type: 'activity', who: 'her', text: '正往书房走，嘴上说着这就过去，还回头看了一眼' }] },
  }), { activityMaxChars: 12 })
  assert.equal(parsed.changes.length, 1)
  assert.ok(parsed.changes[0].text.length <= 12)
})

test('分析器：move 可以带 parent', () => {
  const parsed = parseAnalysis(wrap({ scene: { changes: [{ type: 'move', who: 'her', to: '客厅', parent: '何昊燃家' }] } }))
  assert.equal(parsed.changes[0].parent, '何昊燃家')
  const bare = parseAnalysis(wrap({ scene: { changes: [{ type: 'move', who: 'her', to: '客厅' }] } }))
  assert.equal(bare.changes[0].parent, undefined)
})

test('分析器：placeDetails 最多 3 条、单条截断', () => {
  const parsed = parseAnalysis(wrap({
    scene: { changes: [] },
    placeDetails: ['书桌', '窗台的茶', '便签', '第四个', 'x'.repeat(60)],
  }))
  assert.equal(parsed.placeDetails.length, 3)
  assert.ok(parsed.placeDetails.every((item) => item.length <= 24))
})

test('分析器：没有 placeDetails 时是空数组', () => {
  const parsed = parseAnalysis(wrap({ scene: { changes: [] } }))
  assert.deepEqual(parsed.placeDetails, [])
})

test('分析器：超过 maxChanges 的事件被丢弃', () => {
  const changes = Array.from({ length: 4 }, (_, index) => ({ type: 'intent', text: `t${index}` }))
  const parsed = parseAnalysis(wrap({ scene: { changes } }), { maxChanges: 2 })
  assert.equal(parsed.changes.length, 2)
  assert.equal(parsed.dropped.filter((item) => item.reason === 'over-limit').length, 2)
})

test('分析器：长文本按 maxChars 截断', () => {
  const parsed = parseAnalysis(wrap({ scene: { changes: [{ type: 'activity', text: 'x'.repeat(80) }] } }), { maxChars: 10 })
  assert.equal(parsed.changes[0].text.length, 10)
})

const NAMES = { her: '千问', him: '何昊燃' }
const baseScene = () => migrateScene({ place: '展馆', present: ['千问', '何昊燃'] }, NAMES)

test('校验：join 新人成功，重复加入被丢弃', () => {
  const ok = validateChanges(baseScene(), [{ type: 'join', who: '大肥鱼' }])
  assert.equal(ok.applied.length, 1)
  assert.equal(ok.scene.entities['大肥鱼'].place, '展馆')

  const dup = validateChanges(ok.scene, [{ type: 'join', who: '大肥鱼' }])
  assert.equal(dup.applied.length, 0)
  assert.equal(dup.dropped[0].reason, 'already-present')
})

test('校验：leave 不在场的人被丢弃', () => {
  const result = validateChanges(baseScene(), [{ type: 'leave', who: '大肥鱼' }])
  assert.equal(result.applied.length, 0)
  assert.equal(result.dropped[0].reason, 'not-present')
})

test('校验：leave 在场的人成功移除', () => {
  const state = validateChanges(baseScene(), [{ type: 'join', who: '大肥鱼' }]).scene
  const result = validateChanges(state, [{ type: 'leave', who: '大肥鱼' }])
  assert.equal(result.applied.length, 1)
  assert.equal(result.scene.entities['大肥鱼'], undefined)
})

test('校验：move 到原地被丢弃', () => {
  const result = validateChanges(baseScene(), [{ type: 'move', who: 'her', to: '展馆' }])
  assert.equal(result.applied.length, 0)
  assert.equal(result.dropped[0].reason, 'same-place')
})

test('校验：move 只改指定的人', () => {
  const result = validateChanges(baseScene(), [{ type: 'move', who: 'him', to: '家' }])
  assert.equal(result.applied.length, 1)
  assert.equal(result.scene.entities['何昊燃'].place, '家')
  assert.equal(result.scene.entities['千问'].place, '展馆')
})

test('校验：不改动传入的状态对象', () => {
  const state = baseScene()
  const snapshot = JSON.stringify(state)
  validateChanges(state, [{ type: 'join', who: '大肥鱼' }])
  assert.equal(JSON.stringify(state), snapshot)
})

test('提示词：占位符全部替换', () => {
  const prompt = buildAnalyzerPrompt({
    template: 'u={user} a={assistant} e={emotion} s={scene}',
    userText: '你好',
    assistantText: '嗨',
    emotion: { valence: 0.1 },
    scene: { present: ['千问'] },
  })
  assert.ok(prompt.includes('u=你好'))
  assert.ok(prompt.includes('a=嗨'))
  assert.ok(prompt.includes('"valence":0.1'))
  assert.ok(prompt.includes('千问'))
})

test('提示词：模板为空时返回空串而不是 undefined', () => {
  assert.equal(buildAnalyzerPrompt({ template: undefined }), '')
})

test('描述：事件能读成一句话', () => {
  assert.equal(describeChange({ type: 'move', who: ['千问'], to: '展馆' }), 'move 千问→展馆')
  assert.equal(describeChange({ type: 'intent', text: '' }), 'intent (clear)')
  assert.equal(describeChange({ type: 'leave', who: ['大肥鱼'] }), 'leave 大肥鱼')
  assert.equal(describeChange(null), '')
})

test('常量：事件类型清单固定', () => {
  assert.deepEqual(CHANGE_TYPES, ['join', 'leave', 'move', 'activity', 'intent'])
})

test('规整：非数组输入返回空结果', () => {
  const result = normalizeChanges(null)
  assert.deepEqual(result.changes, [])
  assert.deepEqual(result.dropped, [])
})
