/**
 * 地点模块离线仿真：不接宿主、不调模型，用一串"回合"喂进去看它怎么长。
 *
 * 用法：node scripts/place-sim.mjs [场景名]
 * 不带参数跑全部场景。
 */
import { createPlaceModule } from '../src/modules/place/index.js'
import { normalizePlace } from '../src/modules/place/model.js'

const CONFIG = { enabled: true, maxChars: 120, maxParts: 6, maxFacts: 3, includeWeak: false }

function makeWorld() {
  const module = createPlaceModule()
  let places = []
  let scene = { place: null, detail: '' }

  const apply = async (writes) => {
    for (const write of Array.isArray(writes) ? writes : []) {
      if (write.type === 'append' && write.place?.name) {
        if (!places.some((place) => place.name === write.place.name)) places.push(write.place)
      } else if (write.type === 'update' && write.id) {
        const index = places.findIndex((place) => place.id === write.id)
        if (index >= 0) places[index] = write.place
      }
    }
  }

  return {
    get places() { return places },
    get scene() { return scene },
    /** 一轮：用户说话 + （可选的）analyzer 场景事件 */
    async turn({ text = '', changes = [], claim = null, scenePatch = null } = {}) {
      if (scenePatch) scene = { ...scene, ...scenePatch }
      const block = module.onTurnBefore({ text, scene, places, config: CONFIG })?.block ?? ''
      const sceneOut = module.onSceneChanged({ changes, places, scene, config: CONFIG })
      await apply(sceneOut?.writes)
      // 场景同步：move 生效后，当前位置跟着变
      for (const change of changes) {
        if (change.type === 'move' && change.to) scene = { ...scene, place: change.to, detail: '' }
        if (change.type === 'detail') scene = { ...scene, detail: change.text }
      }
      if (claim) {
        const out = module.onCanonClaim({ claim, places, config: CONFIG })
        await apply(out?.writes)
      }
      return { block, writes: sceneOut?.writes ?? [], places: [...places] }
    },
  }
}

function show(round, result) {
  console.log(`  回合 ${round}`)
  if (result.block) {
    console.log('    注入:')
    for (const line of result.block.split('\n')) console.log('      ' + line)
  } else {
    console.log('    注入: （无）')
  }
  if (result.writes.length > 0) {
    console.log('    写入: ' + result.writes.map((write) => `${write.type}:${write.place?.name ?? write.id}`).join(', '))
  }
}

const scenes = {
  async 商场() {
    const world = makeWorld()
    const steps = [
      { text: '我们去星海商场吧', changes: [{ type: 'move', to: '星海商场' }] },
      { text: '这商场真大', changes: [] },
      { text: '三楼有家面馆', changes: [], claim: { placeEntry: { name: '张记面馆', parent: '星海商场', part: '三楼' } } },
      { text: '张记面馆开门了吗', changes: [] },
      { text: '面偏咸，老板挺瘦', changes: [], claim: { text: '张记面馆老板瘦，面偏咸' } },
      { text: '走吧，去四楼看电影', changes: [{ type: 'move', to: '星海商场四楼' }] },
    ]
    for (let i = 0; i < steps.length; i += 1) show(i + 1, await world.turn(steps[i]))
    console.log('  最终地点数:', world.places.length)
    for (const place of world.places) {
      console.log(`    ${place.name}${place.parent ? `（父：${place.parent}）` : ''} parts=${place.parts.length} facts=${place.facts.length} ref=${place.refCount}`)
    }
  },

  async 家() {
    const world = makeWorld()
    const steps = [
      { text: '我到家了', changes: [{ type: 'move', to: '何昊燃家' }] },
      { text: '你家书房在哪', changes: [] },
      { text: '书房朝北，有张旧木桌', changes: [], claim: { text: '何昊燃家书房朝北，有张旧木桌' } },
      { text: '去书房吧', changes: [{ type: 'detail', text: '书房' }] },
      { text: '桌子有点晃', changes: [], claim: { text: '何昊燃家书房桌子有点晃' } },
    ]
    for (let i = 0; i < steps.length; i += 1) show(i + 1, await world.turn(steps[i]))
    console.log('  最终地点数:', world.places.length)
    for (const place of world.places) {
      console.log(`    ${place.name} parts=${JSON.stringify(place.parts)} facts=${place.facts.length}`)
    }
  },

  async 命名漂移() {
    const world = makeWorld()
    const steps = [
      { text: '去老街茶馆', changes: [{ type: 'move', to: '老街茶馆' }] },
      { text: '那家茶馆不错', changes: [], claim: { text: '那家茶馆二楼靠窗有张桌子' } },
      { text: '再去茶馆坐坐', changes: [{ type: 'move', to: '老街茶馆' }] },
      { text: '茶馆老板认识你', changes: [], claim: { text: '老街茶馆老板认识角色' } },
    ]
    for (let i = 0; i < steps.length; i += 1) show(i + 1, await world.turn(steps[i]))
    console.log('  最终地点数:', world.places.length, '（应为 1）')
    for (const place of world.places) console.log(`    ${place.name} facts=${place.facts.length} ref=${place.refCount}`)
  },

  async 预算() {
    const world = makeWorld()
    const mall = normalizePlace({ name: '巨城', parts: Array.from({ length: 10 }, (_, i) => ({ name: `楼层${i + 1}` })), refCount: 9 })
    world.places.push(mall)
    world.turnSyncPlace?.('巨城')
    for (let i = 0; i < 20; i += 1) {
      mall.facts.push({ text: `细节${i}：这是一段刻意写长用来挤爆预算的描述文字`, origin: 'imagination', at: i })
    }
    const out = await world.turn({ text: '巨城在哪', scenePatch: { place: '巨城' } })
    show(1, out)
    console.log('  注入字数:', out.block.length)
  },

  async 确认来源() {
    const world = makeWorld()
    world.places.push(normalizePlace({ name: '旧书店', origin: 'confirmed', facts: [{ text: '老板是个老头' }], refCount: 3 }))
    const out1 = await world.turn({ text: '旧书店怎么样', claim: { text: '旧书店二楼在卖旧唱片' } })
    show(1, out1)
    const out2 = await world.turn({ text: '旧书店还开着吗', scenePatch: { place: '旧书店' } })
    show(2, out2)
    console.log('  旧书店 facts:', world.places[0].facts.map((fact) => fact.text))
  },
  async 长跑() {
    const world = makeWorld()
    const steps = [
      { text: '去老街茶馆', changes: [{ type: 'move', to: '老街茶馆' }] },
      { text: '茶馆二楼靠窗有桌子吗', changes: [], claim: { text: '老街茶馆二楼靠窗有张桌子' } },
      { text: '老板人多吗', changes: [] },
      { text: '走吧去星海商场', changes: [{ type: 'move', to: '星海商场' }] },
      { text: '三楼那家面馆开着没', changes: [], claim: { text: '星海商场三楼有张记面馆' } },
      { text: '去四楼', changes: [{ type: 'move', to: '星海商场四楼' }] },
      { text: '四楼有啥', changes: [] },
      { text: '回茶馆吧', changes: [{ type: 'move', to: '老街茶馆' }] },
      { text: '上次那张桌子还在吗', changes: [] },
      { text: '外面下雨了', changes: [{ type: 'move', to: '外面' }] },
    ]
    let maxLen = 0
    for (let i = 0; i < steps.length; i += 1) {
      const result = await world.turn(steps[i])
      maxLen = Math.max(maxLen, result.block.length)
      show(i + 1, result)
    }
    console.log('  地点数:', world.places.length, '（「外面」不该建条目）')
    console.log('  最长注入:', maxLen, '字')
    for (const place of world.places) {
      console.log(`    ${place.name}${place.parent ? `（父：${place.parent}）` : ''} parts=${place.parts.length} facts=${place.facts.length} ref=${place.refCount}`)
    }
  },
}

const only = process.argv[2]
for (const [name, run] of Object.entries(scenes)) {
  if (only && name !== only) continue
  console.log(`\n===== 场景：${name} =====`)
  await run()
}
