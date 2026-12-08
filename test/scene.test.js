import test from 'node:test'
import assert from 'node:assert/strict'

import {
  applySceneChanges,
  detectScene,
  formatSituation,
  migrateScene,
  nextTexts,
  renderScene,
  sceneHint,
  sceneTogether,
} from '../src/core/scene.js'

const NAMES = { her: '千问', him: '何昊燃' }

/* ---------------- 兼容层 ---------------- */

test('场景：共处线索', () => {
  assert.equal(detectScene('手给你，摸吧'), 'together')
  assert.equal(detectScene('我抱着你呢'), 'together')
  assert.equal(detectScene('今天天气不错'), 'unknown')
})

test('场景：提示语', () => {
  assert.match(sceneHint('together'), /异地措辞/)
  assert.match(sceneHint('remote'), /见面/)
  assert.equal(sceneHint('unknown'), '')
})

test('情景：带起始时间与时长', () => {
  const now = Date.now()
  const text = formatSituation({ situation: '在等锅底', since: now - 7 * 60000 }, now)
  assert.match(text, /在等锅底/)
  assert.match(text, /约 7 分钟/)
})

/* ---------------- 迁移 ---------------- */

test('迁移：v1 的 place/activity/present 变成每人一份', () => {
  const scene = migrateScene({
    place: '展馆二楼',
    activity: '看老相机',
    present: ['何昊燃', '千问'],
    next: '准备去买奶茶',
    together: true,
  }, NAMES)
  assert.equal(scene.version, 2)
  assert.equal(scene.roles.her, '千问')
  assert.equal(scene.roles.him, '何昊燃')
  assert.equal(scene.entities['千问'].place, '展馆二楼')
  assert.equal(scene.entities['何昊燃'].place, '展馆二楼')
  assert.equal(scene.togetherOverride, true)
  assert.deepEqual(nextTexts(scene.next), ['准备去买奶茶'])
})

test('迁移：已经是 v2 的原样保留', () => {
  const scene = migrateScene({
    version: 2,
    roles: NAMES,
    entities: { 千问: { place: '老街', activity: '等面', since: 1 }, 何昊燃: { place: '家' } },
    next: [{ text: '吃面', who: 'her' }],
  }, NAMES)
  assert.equal(scene.entities['千问'].place, '老街')
  assert.equal(scene.entities['何昊燃'].place, '家')
  assert.equal(scene.next[0].who, 'her')
})

/* ---------------- 渲染 ---------------- */

test('渲染：在一起时只写一个地点', () => {
  const text = renderScene({
    version: 2,
    roles: NAMES,
    entities: {
      千问: { place: '展馆二楼', activity: '看老相机', since: Date.now() - 8 * 60000 },
      何昊燃: { place: '展馆二楼', activity: '看老相机' },
    },
    next: [{ text: '去买奶茶', who: 'both' }],
  })
  assert.match(text, /- 地点：展馆二楼/)
  assert.match(text, /- 正在：看老相机（从 \d\d:\d\d 起，约 8 分钟）/)
  assert.match(text, /- 接下来：去买奶茶/)
})

test('渲染：地点带上归属（卧室 → 何昊燃家（卧室））', () => {
  const scene = {
    version: 2,
    roles: NAMES,
    entities: { 千问: { place: '卧室' }, 何昊燃: { place: '卧室' } },
  }
  const places = [
    { id: 'place_home', name: '何昊燃家', parent: null },
    { id: 'place_bed', name: '卧室', parent: 'place_home' },
  ]
  assert.match(renderScene(scene, Date.now(), places), /- 地点：何昊燃家（卧室）/)
  // 不传地点库时退回裸名字
  assert.match(renderScene(scene), /- 地点：卧室/)
})

test('渲染：分开时分别写她和他在哪', () => {
  const text = renderScene({
    version: 2,
    roles: NAMES,
    entities: {
      千问: { place: '老街', activity: '等着开门' },
      何昊燃: { place: '家', activity: '刷手机' },
    },
  })
  assert.match(text, /- 千问：在老街，等着开门/)
  assert.match(text, /- 何昊燃：在家，刷手机（何昊燃说的）/)
  assert.equal(sceneTogether({ version: 2, roles: NAMES, entities: { 千问: { place: '老街' }, 何昊燃: { place: '家' } } }), false)
})

test('渲染：多人在场时列出来', () => {
  const text = renderScene({
    version: 2,
    roles: NAMES,
    entities: {
      千问: { place: '展馆' },
      何昊燃: { place: '展馆' },
      大肥鱼: { place: '展馆' },
    },
  })
  assert.match(text, /- 在场：千问、何昊燃、大肥鱼/)
})

test('渲染：不知道他在哪时明确说不知道', () => {
  const text = renderScene({ version: 2, roles: NAMES, entities: { 千问: { place: '老街' } } })
  assert.match(text, /- 何昊燃：不知道在哪/)
})

/* ---------------- 事件 ---------------- */

test('变化：move 只动指定的人，另一人留在原地', () => {
  const base = {
    version: 2,
    roles: NAMES,
    entities: { 千问: { place: '面馆' }, 何昊燃: { place: '面馆' } },
  }
  const result = applySceneChanges(base, [{ type: 'move', who: 'him', to: '家' }], Date.now(), { names: NAMES })
  assert.equal(result.scene.entities['千问'].place, '面馆')
  assert.equal(result.scene.entities['何昊燃'].place, '家')
  assert.equal(sceneTogether(result.scene), false)
})

test('变化：move 不写 who 时两人一起动', () => {
  const base = { version: 2, roles: NAMES, entities: { 千问: { place: '面馆' }, 何昊燃: { place: '面馆' } } }
  const result = applySceneChanges(base, [{ type: 'move', to: '家' }], Date.now(), { names: NAMES })
  assert.equal(result.scene.entities['千问'].place, '家')
  assert.equal(result.scene.entities['何昊燃'].place, '家')
  assert.equal(sceneTogether(result.scene), true)
})

test('变化：move 到同一个地方被丢弃', () => {
  const base = { version: 2, roles: NAMES, entities: { 千问: { place: '家' }, 何昊燃: { place: '家' } } }
  const result = applySceneChanges(base, [{ type: 'move', who: 'her', to: '家' }], Date.now(), { names: NAMES })
  assert.equal(result.applied.length, 0)
  assert.equal(result.dropped[0].reason, 'same-place')
})

test('变化：activity 只改指定的人', () => {
  const base = { version: 2, roles: NAMES, entities: { 千问: { place: '家', activity: '睡觉' }, 何昊燃: { place: '家', activity: '刷手机' } } }
  const result = applySceneChanges(base, [{ type: 'activity', who: 'her', text: '醒了' }], Date.now(), { names: NAMES })
  assert.equal(result.scene.entities['千问'].activity, '醒了')
  assert.equal(result.scene.entities['何昊燃'].activity, '刷手机')
})

test('变化：join 让新人进来，leave 让新人离开', () => {
  const base = migrateScene({ place: '展馆', present: ['千问', '何昊燃'] }, NAMES)
  const joined = applySceneChanges(base, [{ type: 'join', who: '大肥鱼' }], Date.now(), { names: NAMES })
  assert.equal(joined.scene.entities['大肥鱼'].place, '展馆')

  const left = applySceneChanges(joined.scene, [{ type: 'leave', who: '大肥鱼' }], Date.now(), { names: NAMES })
  assert.equal(left.scene.entities['大肥鱼'], undefined)
})

test('变化：她自己不能被 leave 掉', () => {
  const base = migrateScene({ place: '奶茶店', present: ['千问', '何昊燃'] }, NAMES)
  const result = applySceneChanges(base, [{ type: 'leave', who: '她' }], Date.now(), { names: NAMES })
  assert.equal(result.applied.length, 0)
  assert.equal(result.dropped[0].reason, 'self')
  assert.equal(result.scene.entities['千问'].place, '奶茶店')
})

test('变化：intent 记归属，只有她的事写她', () => {
  const base = migrateScene({ place: '家', present: ['千问', '何昊燃'] }, NAMES)
  const result = applySceneChanges(base, [{ type: 'intent', text: '去买药', who: 'her' }], Date.now(), { names: NAMES })
  assert.deepEqual(result.scene.next, [{ text: '去买药', who: 'her' }])
  assert.match(renderScene(result.scene), /- 接下来：去买药（千问）/)
})

test('变化：intent 合并时新的优先、旧的保留', () => {
  const base = migrateScene({ place: '影院', next: ['打车回家'] }, NAMES)
  const result = applySceneChanges(base, [{ type: 'intent', text: '看电影' }], Date.now(), { names: NAMES })
  assert.deepEqual(nextTexts(result.scene.next), ['看电影', '打车回家'])
})

test('变化：intent 空字符串清空', () => {
  const base = migrateScene({ place: '展馆', next: ['看完这层'] }, NAMES)
  const result = applySceneChanges(base, [{ type: 'intent', text: '' }], Date.now(), { names: NAMES })
  assert.deepEqual(result.scene.next, [])
})

test('变化：非法事件被丢弃，不污染状态', () => {
  const base = migrateScene({ place: '展馆', present: ['千问'] }, NAMES)
  const result = applySceneChanges(base, [
    { type: 'leave', who: '不存在的人' },
    { type: 'move', who: '千问' },
    { type: '乱写' },
  ], Date.now(), { names: NAMES })
  assert.equal(result.applied.length, 0)
  assert.equal(result.scene.entities['千问'].place, '展馆')
})

test('变化：正在做/已经做完的计划从「接下来」里去掉', () => {
  const base = migrateScene({ place: '家', present: ['千问', '何昊燃'], next: ['去书房'] }, NAMES)
  const started = applySceneChanges(base, [{ type: 'activity', who: 'her', text: '往书房走' }], Date.now(), { names: NAMES })
  assert.deepEqual(started.scene.next, [])

  const arrived = applySceneChanges(base, [{ type: 'move', who: 'her', to: '书房' }], Date.now(), { names: NAMES })
  assert.deepEqual(arrived.scene.next, [])
})

test('变化：不相干的活动不会清掉计划', () => {
  const base = migrateScene({ place: '家', next: ['大肥鱼想来家里玩'] }, NAMES)
  const result = applySceneChanges(base, [{ type: 'activity', who: 'her', text: '喝水' }], Date.now(), { names: NAMES })
  assert.deepEqual(nextTexts(result.scene.next), ['大肥鱼想来家里玩'])
})

test('变化：不改传入的状态对象', () => {
  const base = migrateScene({ place: '展馆', present: ['千问', '何昊燃'] }, NAMES)
  const snapshot = JSON.stringify(base)
  applySceneChanges(base, [{ type: 'join', who: '大肥鱼' }], Date.now(), { names: NAMES })
  assert.equal(JSON.stringify(base), snapshot)
})
