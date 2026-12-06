import test from 'node:test'
import assert from 'node:assert/strict'

import { applySceneChanges, detectScene, formatSituation, mergeScene, renderScene, sceneHint } from '../src/core/scene.js'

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

test('场景：合并时只在情景变化后重置 since', () => {
  const t0 = 1000
  const first = mergeScene({}, { present: ['你', '千问'], situation: '在火锅店' }, t0)
  assert.deepEqual(first.present, ['你', '千问'])
  const same = mergeScene(first, { present: ['你', '千问'], situation: '在火锅店' }, t0 + 60000)
  assert.equal(same.since, t0)
  const changed = mergeScene(first, { present: ['你', '千问', '大肥鱼'], situation: '大肥鱼到了' }, t0 + 120000)
  assert.equal(changed.since, t0 + 120000)
  assert.equal(changed.present.length, 3)
  const empty = mergeScene(changed, { situation: '' }, t0 + 180000)
  assert.equal(empty.situation, '大肥鱼到了')
})

test('场景：渲染在场与情景', () => {
  const text = renderScene({ present: ['你', '千问'], situation: '在火锅店', since: Date.now() - 60000 })
  assert.match(text, /在场：你、千问/)
  assert.match(text, /地点：在火锅店/)
})

test('场景：新格式渲染地点/正在/接下来', () => {
  const text = renderScene({
    present: ['何昊燃', '千问'],
    place: '展馆二楼',
    activity: '看老相机',
    next: '准备去买奶茶',
    since: Date.now() - 8 * 60000,
  })
  assert.match(text, /- 地点：展馆二楼/)
  assert.match(text, /- 正在：看老相机（从 \d\d:\d\d 起，约 8 分钟）/)
  assert.match(text, /- 接下来：准备去买奶茶/)
})

test('场景变化：join/leave 不重置 since，move/activity 重置', () => {
  const since = Date.now() - 60000
  const base = { place: '展馆', present: ['何昊燃', '千问'], activity: '看展', next: null, since }
  const joined = applySceneChanges(base, [{ type: 'join', who: ['大肥鱼'] }], Date.now())
  assert.equal(joined.scene.since, since)
  assert.deepEqual(joined.scene.present, ['何昊燃', '千问', '大肥鱼'])

  const moved = applySceneChanges(base, [{ type: 'move', who: ['千问'], to: '奶茶店' }], Date.now())
  assert.equal(moved.scene.place, '奶茶店')
  assert.notEqual(moved.scene.since, since)
})

test('场景变化：move 不再清空「接下来」', () => {
  const base = { place: '展馆', present: ['千问'], activity: '看展', next: ['准备去买奶茶'], since: Date.now() }
  const result = applySceneChanges(base, [{ type: 'move', to: '奶茶店' }], Date.now())
  assert.deepEqual(result.scene.next, ['准备去买奶茶'])
})

test('场景变化：intent 是完整路线，按「；」拆分', () => {
  const base = { place: '展馆', present: ['千问'], activity: '看展', next: ['回展厅把那半层看完'], since: Date.now() }
  const result = applySceneChanges(base, [{ type: 'intent', text: '回展厅补完；江边拍照；公园转转' }], Date.now())
  assert.deepEqual(result.scene.next, ['回展厅补完', '江边拍照', '公园转转'])
})

test('场景变化：新计划不覆盖旧的长线计划', () => {
  const base = { place: '影院', present: ['千问'], next: ['打车回家'], since: Date.now() }
  const result = applySceneChanges(base, [{ type: 'intent', text: '看电影' }], Date.now())
  // 「回家」没被新计划提到，要留着，否则长线计划会被短线挤掉
  assert.deepEqual(result.scene.next, ['看电影', '打车回家'])
})

test('场景变化：同一件事不重复保留', () => {
  const base = { place: '影院', present: ['千问'], next: ['打车回家'], since: Date.now() }
  const result = applySceneChanges(base, [{ type: 'intent', text: '打车回家' }], Date.now())
  assert.deepEqual(result.scene.next, ['打车回家'])
})

test('场景变化：合并后最多 3 条，新的优先', () => {
  const base = { place: '展馆', present: ['千问'], next: ['旧一', '旧二', '旧三'], since: Date.now() }
  const result = applySceneChanges(base, [{ type: 'intent', text: '新一；新二' }], Date.now())
  assert.deepEqual(result.scene.next, ['新一', '新二', '旧一'])
})

test('场景变化：intent 空字符串清空所有计划', () => {
  const base = { place: '展馆', present: ['千问'], next: ['看完这层', '去河边'], since: Date.now() }
  const result = applySceneChanges(base, [{ type: 'intent', text: '' }], Date.now())
  assert.deepEqual(result.scene.next, [])
})

test('场景变化：intent 只改「接下来」，不动 since', () => {
  const since = Date.now() - 60000
  const base = { place: '展馆', present: ['千问'], activity: '看展', next: [], since }
  const result = applySceneChanges(base, [{ type: 'intent', text: '准备去买奶茶' }], Date.now())
  assert.deepEqual(result.scene.next, ['准备去买奶茶'])
  assert.equal(result.scene.since, since)
})

test('场景变化：空 changes 什么都不改（场景不变是正确行为）', () => {
  const since = Date.now() - 60000
  const base = { place: '展馆', present: ['千问'], activity: '看展', since }
  const result = applySceneChanges(base, [], Date.now())
  assert.equal(result.scene.place, '展馆')
  assert.equal(result.scene.since, since)
  assert.equal(result.applied.length, 0)
})

test('场景变化：非法事件被丢弃，不污染状态', () => {
  const base = { place: '展馆', present: ['千问'], activity: '看展', since: Date.now() }
  const result = applySceneChanges(base, [
    { type: 'leave', who: ['不存在的人'] },
    { type: 'move', who: ['千问'] },
    { type: '乱写' },
  ], Date.now())
  assert.equal(result.applied.length, 0)
  assert.equal(result.scene.place, '展馆')
  assert.deepEqual(result.scene.present, ['千问'])
})

test('场景变化：她自己不能被 leave 掉', () => {
  const base = { place: '奶茶店', present: ['何昊燃', '千问'], activity: '等奶茶', since: Date.now() }
  const result = applySceneChanges(base, [{ type: 'leave', who: ['千问'] }], Date.now(), { protect: ['千问'] })
  assert.deepEqual(result.scene.present, ['何昊燃', '千问'])
  assert.equal(result.applied.length, 0)
  assert.equal(result.dropped[0].reason, 'self')
})

test('场景变化：一次 leave 里同时有她和别人时，只移除别人', () => {
  const base = { place: '奶茶店', present: ['何昊燃', '千问', '大肥鱼'], activity: '等奶茶', since: Date.now() }
  const result = applySceneChanges(base, [{ type: 'leave', who: ['千问', '大肥鱼'] }], Date.now(), { protect: ['千问'] })
  assert.deepEqual(result.scene.present, ['何昊燃', '千问'])
  assert.deepEqual(result.applied[0].who, ['大肥鱼'])
})

test('场景变化：不改传入的状态对象', () => {
  const base = { place: '展馆', present: ['千问'], activity: '看展', since: Date.now() }
  const snapshot = JSON.stringify(base)
  applySceneChanges(base, [{ type: 'join', who: ['大肥鱼'] }], Date.now())
  assert.equal(JSON.stringify(base), snapshot)
})
