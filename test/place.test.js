import test from 'node:test'
import assert from 'node:assert/strict'

import {
  collectPlaces,
  findPlace,
  mergePlace,
  normalizePlace,
  placeChain,
  placeId,
  resolvePlaceRef,
  resolveSceneRefs,
} from '../src/modules/place/model.js'
import { matchPlace } from '../src/modules/place/match.js'
import { renderPlaceBlock } from '../src/modules/place/render.js'
import { decidePlaceFact, shouldCreatePlace } from '../src/modules/place/decide.js'
import { createPlaceModule } from '../src/modules/place/index.js'

test('地点：稀疏条目只存名字', () => {
  const place = normalizePlace({ name: '老街茶馆' })
  assert.equal(place.kind, 'place')
  assert.equal(place.name, '老街茶馆')
  assert.deepEqual(place.parts, [])
  assert.deepEqual(place.facts, [])
  assert.equal(place.parent, null)
  assert.equal(place.refCount, 0)
})

test('地点：别名去重且不含自己', () => {
  const place = normalizePlace({ name: '老街茶馆', aliases: ['茶馆', '老街茶馆', '茶馆', '那家茶馆'] })
  assert.deepEqual(place.aliases, ['茶馆', '那家茶馆'])
})

test('地点：按名字和别名都能找到', () => {
  const place = normalizePlace({ name: '老街茶馆', aliases: ['茶馆'] })
  assert.equal(findPlace([place], '茶馆')?.name, '老街茶馆')
  assert.equal(findPlace([place], '不存在的'), null)
})

test('地点：合并时别名取并集、结构按名字去重、细节追加', () => {
  const base = normalizePlace({
    name: '何昊燃家',
    parts: [{ name: '书房', detail: '朝北' }],
    facts: [{ text: '门口有鞋柜' }],
    refCount: 2,
  })
  const merged = mergePlace(base, {
    aliases: ['我家'],
    parts: [{ name: '书房' }, { name: '客厅' }],
    facts: [{ text: '门口有鞋柜' }, { text: '客厅有台旧风扇' }],
    bumpCount: true,
  })
  assert.deepEqual(merged.aliases, ['我家'])
  assert.deepEqual(merged.parts.map((part) => part.name), ['书房', '客厅'])
  assert.equal(merged.parts[0].detail, '朝北')
  assert.deepEqual(merged.facts.map((fact) => fact.text), ['门口有鞋柜', '客厅有台旧风扇'])
  assert.equal(merged.refCount, 3)
})

test('地点：树形父子与链条', () => {
  const mall = normalizePlace({ name: '星海商场' })
  const shop = normalizePlace({ name: '张记面馆', parent: mall.id })
  const chain = placeChain([mall, shop], shop)
  assert.deepEqual(chain.map((item) => item.name), ['星海商场', '张记面馆'])
  assert.equal(collectPlaces([{ kind: 'place' }, { kind: 'fact' }]).length, 1)
  assert.ok(placeId('星海商场').startsWith('place_'))
})

test('匹配：优先用场景里记着的地点', () => {
  const mall = normalizePlace({ name: '星海商场' })
  const hit = matchPlace({ text: '随便说点', scene: { place: '星海商场' }, places: [mall] })
  assert.equal(hit?.place.name, '星海商场')
  assert.equal(hit?.via, 'scene')
})

test('匹配：对话里点到时取最长的那个名字', () => {
  const mall = normalizePlace({ name: '星海商场' })
  const shop = normalizePlace({ name: '星海商场三楼面馆' })
  const hit = matchPlace({ text: '星海商场三楼面馆开门了吗', scene: null, places: [mall, shop] })
  assert.equal(hit?.place.name, '星海商场三楼面馆')
})

test('匹配：没提到就不带', () => {
  const mall = normalizePlace({ name: '星海商场' })
  assert.equal(matchPlace({ text: '今天好累', scene: null, places: [mall] }), null)
})

test('渲染：先给目录再给细节', () => {
  const mall = normalizePlace({
    name: '星海商场',
    parts: [{ name: '三楼' }],
    facts: [{ text: '中庭有个喷泉' }],
  })
  const shop = normalizePlace({ name: '张记面馆', parent: mall.id })
  const block = renderPlaceBlock({ place: mall, detail: '三楼', places: [mall, shop] })
  assert.match(block, /\[这个地方\]/)
  assert.match(block, /- 你在：星海商场（三楼）/)
  assert.match(block, /- 这里有：三楼、张记面馆/)
  assert.match(block, /中庭有个喷泉/)
})

test('渲染：超预算就裁剪，但保留前两行', () => {
  const place = normalizePlace({
    name: '很大的地方',
    facts: Array.from({ length: 6 }, (_, index) => ({ text: `细节${index}${'很长'.repeat(20)}` })),
  })
  const block = renderPlaceBlock({ place, limits: { maxChars: 80 } })
  assert.ok(block.length <= 80 * 2)
  assert.match(block, /- 你在：很大的地方/)
})

test('匹配：提到商场里的店时，用更具体的那条', () => {
  const mall = normalizePlace({ name: '星海商场' })
  const shop = normalizePlace({ name: '张记面馆', parent: mall.id })
  const hit = matchPlace({ text: '张记面馆开门了吗', scene: { place: '星海商场' }, places: [mall, shop] })
  assert.equal(hit?.place.name, '张记面馆')
  assert.equal(hit?.via, 'text')
})

test('渲染：店铺条目带出父地点层级', () => {
  const mall = normalizePlace({ name: '星海商场', facts: [{ text: '中庭有个喷泉' }] })
  const shop = normalizePlace({ name: '张记面馆', parent: mall.id, facts: [{ text: '老板瘦' }] })
  const block = renderPlaceBlock({ place: shop, places: [mall, shop] })
  assert.match(block, /- 你在：星海商场（张记面馆）/)
  assert.match(block, /老板瘦/)
})

test('渲染：子地名已含父地名时不重复', () => {
  const mall = normalizePlace({ name: '星海商场' })
  const floor = normalizePlace({ name: '星海商场四楼', parent: mall.id })
  const block = renderPlaceBlock({ place: floor, places: [mall, floor] })
  assert.match(block, /- 你在：星海商场四楼/)
  assert.doesNotMatch(block, /星海商场（星海商场四楼）/)
})

test('渲染：空地点不输出', () => {
  assert.equal(renderPlaceBlock({ place: null }), '')
})

test('决策：同一句话不重复收', () => {
  const place = normalizePlace({ name: '茶馆', facts: [{ text: '二楼靠窗有桌子' }] })
  assert.equal(decidePlaceFact({ place, fact: { text: '二楼靠窗有桌子' } }).action, 'skip')
})

test('决策：她编的可以改，确认过的等确认', () => {
  const imagine = normalizePlace({ name: '茶馆', facts: [{ text: '旧的' }] })
  assert.equal(decidePlaceFact({ place: imagine, fact: { text: '新的' } }).action, 'write')

  const confirmed = normalizePlace({ name: '茶馆', origin: 'confirmed', facts: [{ text: '旧的' }] })
  assert.equal(decidePlaceFact({ place: confirmed, fact: { text: '新的' } }).action, 'pending')
})

test('决策：方位词不建条目', () => {
  assert.equal(shouldCreatePlace('外面'), false)
  assert.equal(shouldCreatePlace('路上'), false)
  assert.equal(shouldCreatePlace('星海商场'), true)
})

test('模块：按场景注入，只提过一次的不主动带', () => {
  const mod = createPlaceModule()
  const weak = normalizePlace({ name: '老街茶馆', refCount: 1 })
  assert.equal(mod.onTurnBefore({ text: '想起老街茶馆', scene: null, places: [weak], config: {} }), null)

  const strong = normalizePlace({ name: '老街茶馆', refCount: 3 })
  const out = mod.onTurnBefore({ text: '想起老街茶馆', scene: null, places: [strong], config: {} })
  assert.match(out.block, /老街茶馆/)
})

test('模块：move 的新地点建条目，已有的累加次数', () => {
  const mod = createPlaceModule()
  const existing = normalizePlace({ name: '星海商场', refCount: 2 })
  const out = mod.onSceneChanged({
    changes: [{ type: 'move', to: '星海商场' }, { type: 'move', to: '老街茶馆' }, { type: 'move', to: '外面' }],
    places: [existing],
    config: {},
  })
  assert.equal(out.writes.length, 2)
  const update = out.writes.find((write) => write.type === 'update')
  assert.equal(update.place.refCount, 3)
  const append = out.writes.find((write) => write.type === 'append')
  assert.equal(append.place.name, '老街茶馆')
})

test('模块：只提过一次、但挂在父地点下的子地点仍然带出来', () => {
  const mod = createPlaceModule()
  const mall = normalizePlace({ name: '星海商场', refCount: 5 })
  const shop = normalizePlace({ name: '张记面馆', parent: mall.id, refCount: 1 })
  const out = mod.onTurnBefore({ text: '张记面馆开门了吗', scene: { place: '星海商场' }, places: [mall, shop], config: {} })
  assert.match(out.block, /张记面馆/)
})

test('模块：子地点自动挂父级', () => {
  const mod = createPlaceModule()
  const mall = normalizePlace({ name: '星海商场', refCount: 3 })
  const out = mod.onSceneChanged({
    changes: [{ type: 'move', to: '星海商场四楼' }],
    places: [mall],
    scene: { place: '星海商场' },
    config: {},
  })
  assert.equal(out.writes.length, 1)
  assert.equal(out.writes[0].place.parent, mall.id)
})

test('模块：说了去哪个房间，房间记成结构', () => {
  const mod = createPlaceModule()
  const home = normalizePlace({ name: '何昊燃家', refCount: 3 })
  const out = mod.onSceneChanged({
    changes: [{ type: 'detail', text: '书房' }],
    places: [home],
    scene: { place: '何昊燃家' },
    config: {},
  })
  assert.equal(out.writes[0].place.parts[0].name, '书房')
})

test('模块：canon 文本不再写进地点细节', () => {
  const mod = createPlaceModule()
  const place = normalizePlace({ name: '旧书店', origin: 'confirmed' })
  const out = mod.onCanonClaim({ claim: { text: '旧书店二楼在卖旧唱片' }, places: [place], config: {} })
  assert.equal(out, null)
})

test('模块：move 带 parent 时挂到指定地点下', () => {
  const mod = createPlaceModule()
  const home = normalizePlace({ name: '何昊燃家', refCount: 5 })
  const out = mod.onSceneChanged({
    changes: [{ type: 'move', to: '客厅', parent: '何昊燃家' }],
    places: [home],
    scene: { place: '书房' },
    config: {},
  })
  assert.equal(out.writes[0].place.parent, home.id)
})

test('模块：parent 名字不在库里就退回空', () => {
  const mod = createPlaceModule()
  const out = mod.onSceneChanged({
    changes: [{ type: 'move', to: '花园', parent: '不存在的地方' }],
    places: [],
    scene: { place: '书房' },
    config: {},
  })
  assert.equal(out.writes[0].place.parent, null)
})

test('模块：想象的空间细节挂到当前地点', () => {
  const mod = createPlaceModule()
  const study = normalizePlace({ name: '书房', refCount: 3 })
  const out = mod.onPlaceDetails({
    details: ['窗台上有一杯茶', '窗台上有一杯茶'],
    scene: { place: '书房' },
    places: [study],
    config: {},
  })
  assert.equal(out.writes.length, 1)
  assert.deepEqual(out.writes[0].place.facts.map((fact) => fact.text), ['窗台上有一杯茶'])
})

test('模块：当前地点不在库里就不收细节', () => {
  const mod = createPlaceModule()
  const out = mod.onPlaceDetails({ details: ['有个书架'], scene: { place: '不存在的房间' }, places: [], config: {} })
  assert.equal(out, null)
})

test('模块：设定里的地点结构建子条目', () => {
  const mod = createPlaceModule()
  const mall = normalizePlace({ name: '星海商场', refCount: 5 })
  const out = mod.onCanonClaim({
    claim: { placeEntry: { name: '张记面馆', parent: '星海商场', part: '三楼' } },
    places: [mall],
    config: {},
  })
  assert.equal(out.decision, 'write')
  const created = out.writes[0].place
  assert.equal(created.name, '张记面馆')
  assert.equal(created.parent, mall.id)
})

test('模块：parent 不在已知地点里就丢弃', () => {
  const mod = createPlaceModule()
  const mall = normalizePlace({ name: '星海商场' })
  const out = mod.onCanonClaim({
    claim: { placeEntry: { name: '某某店', parent: '不存在的商场' } },
    places: [mall],
    config: {},
  })
  assert.equal(out.decision, 'skip')
  assert.equal(out.reason, 'unknown-parent')
})

test('模块：自己不能当自己的父级', () => {
  const mod = createPlaceModule()
  const mall = normalizePlace({ name: '星海商场' })
  const out = mod.onCanonClaim({
    claim: { placeEntry: { name: '星海商场', parent: '星海商场' } },
    places: [mall],
    config: {},
  })
  assert.equal(out.decision, 'skip')
  assert.equal(out.reason, 'self-parent')
})

test('模块：设定句子不会污染地点细节', () => {
  const mod = createPlaceModule()
  const place = normalizePlace({ name: '老街茶馆', refCount: 2 })
  const out = mod.onCanonClaim({ claim: { text: '老街茶馆二楼靠窗有张桌子' }, places: [place], config: {} })
  assert.equal(out, null)
  assert.equal(place.facts.length, 0)
})



test('解析：名字唯一时换成 id', () => {
  const home = normalizePlace({ name: '千问家' })
  const out = resolvePlaceRef('千问家', { places: [home] })
  assert.equal(out.id, home.id)
})

test('解析：已经是 id 就原样返回', () => {
  const home = normalizePlace({ name: '千问家' })
  const out = resolvePlaceRef(home.id, { places: [home] })
  assert.equal(out.id, home.id)
})

test('解析：同名两条时，用上下文（哪个家）消歧', () => {
  const herHome = normalizePlace({ name: '千问家' })
  const hisHome = normalizePlace({ name: '何昊燃家' })
  const herRoom = normalizePlace({ id: 'place_千问家的卧室', name: '卧室', parent: herHome.id })
  const hisRoom = normalizePlace({ id: 'place_卧室', name: '卧室', parent: hisHome.id })
  const places = [herHome, hisHome, herRoom, hisRoom]

  const inHer = resolvePlaceRef('卧室', { places, context: herHome.id })
  assert.equal(inHer.id, herRoom.id)
  const inHis = resolvePlaceRef('卧室', { places, context: hisHome.id })
  assert.equal(inHis.id, hisRoom.id)
})

test('解析：没有上下文时不猜，返回歧义候选', () => {
  const a = normalizePlace({ id: 'place_a', name: '卧室' })
  const b = normalizePlace({ id: 'place_b', name: '卧室' })
  const out = resolvePlaceRef('卧室', { places: [a, b] })
  assert.equal(out.id, undefined)
  assert.equal(out.ambiguous.length, 2)
})

test('解析：找不到就报 missing', () => {
  assert.equal(resolvePlaceRef('不存在的地方', { places: [] }).missing, true)
})

test('解析：整段场景里的地名批量换成 id', () => {
  const home = normalizePlace({ name: '千问家' })
  const scene = { entities: { 千问: { place: '千问家' }, 何昊燃: { place: null } } }
  const out = resolveSceneRefs(scene, [home])
  assert.equal(out.entities.千问.place, home.id)
  assert.equal(out.unresolved.length, 0)
})

test('模块：move 目标是 id 时按 id 命中并加引用次数', () => {
  const mod = createPlaceModule()
  const home = normalizePlace({ name: '千问家', refCount: 1 })
  const out = mod.onSceneChanged({
    changes: [{ type: 'move', to: home.id }],
    places: [home],
    scene: { place: home.id },
    config: {},
  })
  assert.equal(out.writes[0].type, 'update')
  assert.equal(out.writes[0].place.id, home.id)
  assert.equal(out.writes[0].place.refCount, 2)
})

test('模块：同名房间 id 冲突时自动带上归属', () => {
  const mod = createPlaceModule()
  const hisHome = normalizePlace({ name: '何昊燃家' })
  const hisRoom = normalizePlace({ id: 'place_卧室', name: '卧室', parent: hisHome.id })
  const out = mod.onSceneChanged({
    changes: [{ type: 'move', to: '卧室', parent: '何昊燃家' }],
    places: [hisHome, hisRoom],
    scene: { place: hisHome.id },
    config: {},
  })
  // 已经有同名的，按名字命中，不新建
  assert.equal(out.writes[0].type, 'update')
})
