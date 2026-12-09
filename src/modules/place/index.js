/**
 * 地点模块：世界里的「哪儿」。
 *
 * 契约（见 core/modules.js）：
 *   onTurnBefore   → 命中某个地点就返回 [这个地方] 块
 *   onSceneChanged → 场景里出现了新地点，返回建/更新意图
 *   onCanonClaim   → 抽到的设定提到了已知地点，收成这个地点的细节
 *
 * 模块自己不写盘：写入以 writes 形式返回，由 runtime 统一落地。
 */
import { PLACE_KIND, findPlace, mergePlace, normalizePlace, placeId } from './model.js'
import { matchPlace } from './match.js'
import { renderPlaceBlock } from './render.js'
import { decidePlaceFact, shouldCreatePlace } from './decide.js'

export const meta = {
  id: 'place',
  version: 1,
  inject: { id: 'place', order: 250 },
  configKey: 'place',
}

export function createPlaceModule() {
  return {
    meta,

    /** 回复前：这一轮要不要把某个地点的信息带出来 */
    onTurnBefore({ text = '', scene = null, places = [], config = {}, nowMs = Date.now() } = {}) {
      if (config?.enabled === false) return null
      const hit = matchPlace({ text, scene, places })
      if (!hit) return null
      // 只提过一次、又没有任何结构可讲的地点不主动带出来（避免一次性名词刷屏）
      const hasChildren = places.some((place) => place.parent === hit.place.id)
      const weak = (hit.place.refCount ?? 0) <= 1
        && hit.via === 'text'
        && (hit.place.facts?.length ?? 0) === 0
        && (hit.place.parts?.length ?? 0) === 0
        && !hit.place.parent
        && !hasChildren
      if (weak && config?.includeWeak !== true) return null
      const block = renderPlaceBlock({
        place: hit.place,
        detail: hit.detail,
        places,
        limits: {
          maxChars: config?.maxChars ?? 120,
          maxParts: config?.maxParts ?? 6,
          maxFacts: config?.maxFacts ?? 3,
        },
      })
      return block ? { block, placeId: hit.place.id, via: hit.via } : null
    },

    /** 她描述/想象的空间细节：挂到当前所在地点 */
    onPlaceDetails({ details = [], scene = null, places = [], nowMs = Date.now(), config = {} } = {}) {
      if (config?.enabled === false) return null
      const list = (Array.isArray(details) ? details : []).map((item) => String(item ?? '').trim()).filter(Boolean)
      if (list.length === 0) return null
      const currentName = String(scene?.place ?? scene?.herPlace ?? '').trim()
      if (!currentName) return null
      const current = findPlace(places, currentName)
      if (!current) return null

      const accepted = []
      for (const text of list) {
        const decision = decidePlaceFact({ place: current, fact: { text, origin: 'imagination' } })
        if (decision.action !== 'write') continue
        accepted.push({ text, origin: 'imagination', at: nowMs })
      }
      if (accepted.length === 0) return null
      return {
        writes: [{
          type: 'update',
          id: current.id,
          place: mergePlace(current, { facts: accepted }, nowMs),
        }],
      }
    },

    /** 场景变了：move / intent 里出现的地点，落成条目 */
    onSceneChanged({ changes = [], places = [], scene = null, nowMs = Date.now(), config = {} } = {}) {
      if (config?.enabled === false) return null
      const writes = []
      const seen = new Set()
      const currentName = String(scene?.place ?? scene?.herPlace ?? '').trim()
      const current = currentName ? findPlace(places, currentName) : null
      for (const change of Array.isArray(changes) ? changes : []) {
        if (change?.type === 'detail') {
          // 「去书房」这种：把房间记成当前地点的一处结构
          const part = String(change?.text ?? '').trim()
          if (!part || !current) continue
          if (current.parts?.some((item) => item.name === part)) continue
          writes.push({
            type: 'update',
            id: current.id,
            place: mergePlace(current, { parts: [{ name: part }] }, nowMs),
          })
          continue
        }
        if (change?.type !== 'move') continue
        const target = String(change?.to ?? '').trim()
        if (!target) continue
        if (seen.has(target)) continue

        // runtime 已经把名字解析成 id 的，直接按 id 命中
        const byId = places.find((place) => place.id === target)
        if (byId) {
          seen.add(target)
          writes.push({
            type: 'update',
            id: byId.id,
            place: mergePlace(byId, { lastSeenAt: nowMs, bumpCount: true }, nowMs),
          })
          continue
        }

        if (!shouldCreatePlace(target)) continue
        seen.add(target)
        const existing = findPlace(places, target)
        if (existing) {
          writes.push({
            type: 'update',
            id: existing.id,
            place: mergePlace(existing, { lastSeenAt: nowMs, bumpCount: true }, nowMs),
          })
          continue
        }
        // 父级：优先用 analyzer 给的 parent（它知道「客厅在某人家」），
        // 其次才按名字包含关系推断（「星海商场四楼」属于「星海商场」）
        const parentName = String(change?.parent ?? '').trim()
        const explicitParent = parentName ? findPlace(places, parentName) : null
        const parent = explicitParent?.id
          ?? (current && target !== current.name && target.startsWith(current.name) ? current.id : null)
        // 同名地点可能分属不同的家：id 被占了就带上归属
        let id = placeId(target)
        if (places.some((place) => place.id === id)) {
          const parentLabel = parent ? places.find((place) => place.id === parent)?.name : ''
          id = placeId(parentLabel ? `${parentLabel}的${target}` : `${target}_${nowMs}`)
        }
        writes.push({
          type: 'append',
          place: normalizePlace({
            id,
            name: target,
            parent,
            origin: 'imagination',
            lastSeenAt: nowMs,
            refCount: 1,
          }, nowMs),
        })
      }
      return writes.length ? { writes } : null
    },

    /** 设定里提到已知地点 → 收成这个地点的细节；或是「某处里面有某处」的结构 */
    onCanonClaim({ claim = null, places = [], nowMs = Date.now(), config = {} } = {}) {
      if (config?.enabled === false) return null

      // 结构：canon 抽出来的 { name, parent, part }
      const entry = claim?.placeEntry
      if (entry) {
        const name = String(entry.name ?? '').trim()
        const parentName = String(entry.parent ?? '').trim()
        if (!shouldCreatePlace(name)) return { decision: 'skip', reason: 'vague-name' }
        if (!shouldCreatePlace(parentName)) return { decision: 'skip', reason: 'vague-parent' }
        const parent = findPlace(places, parentName)
        // parent 必须在已知地点里，否则宁可不要——不然会长出一堆孤立条目
        if (!parent) return { decision: 'skip', reason: 'unknown-parent' }
        // 自己不能是自己的父级
        if (parent.name === name) return { decision: 'skip', reason: 'self-parent' }
        const part = String(entry.part ?? '').trim()
        const parts = part ? [{ name: part }] : []
        const existing = findPlace(places, name)
        if (existing) {
          return {
            decision: 'write',
            reason: 'linked',
            writes: [{ type: 'update', id: existing.id, place: mergePlace(existing, { parent: parent.id, parts }, nowMs) }],
          }
        }
        return {
          decision: 'write',
          reason: 'new-child',
          writes: [{
            type: 'append',
            place: normalizePlace({ name, parent: parent.id, refCount: 1, origin: 'imagination', lastSeenAt: nowMs }, nowMs),
          }],
        }
      }

      // 普通设定不再写进地点细节：
      // 细节只从 analyzer 的 placeDetails 来（她描述空间时），
      // 结构只从 canon 的 places 字段来。设定句子混进来会污染地点库。
      return null
    },
  }
}

export { PLACE_KIND, placeId }
