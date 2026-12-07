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
      // 只提过一次的地点，除非是当前所在的，否则不主动带出来
      const weak = (hit.place.refCount ?? 0) <= 1 && hit.via === 'text'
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

    /** 场景变了：move / intent 里出现的地点，落成条目 */
    onSceneChanged({ changes = [], places = [], nowMs = Date.now(), config = {} } = {}) {
      if (config?.enabled === false) return null
      const writes = []
      const seen = new Set()
      for (const change of Array.isArray(changes) ? changes : []) {
        if (change?.type !== 'move') continue
        const name = String(change?.to ?? '').trim()
        if (!shouldCreatePlace(name)) continue
        if (seen.has(name)) continue
        seen.add(name)

        const existing = findPlace(places, name)
        if (existing) {
          writes.push({
            type: 'update',
            id: existing.id,
            place: mergePlace(existing, { lastSeenAt: nowMs, bumpCount: true }, nowMs),
          })
          continue
        }
        writes.push({
          type: 'append',
          place: normalizePlace({ name, origin: 'imagination', lastSeenAt: nowMs, refCount: 1 }, nowMs),
        })
      }
      return writes.length ? { writes } : null
    },

    /** 设定里提到已知地点 → 收成这个地点的细节 */
    onCanonClaim({ claim = null, places = [], nowMs = Date.now(), config = {} } = {}) {
      if (config?.enabled === false) return null
      const text = String(claim?.text ?? '').trim()
      if (!text) return null
      const hit = matchPlace({ text, scene: null, places })
      if (!hit) return null
      const decision = decidePlaceFact({ place: hit.place, fact: { text, origin: 'imagination' } })
      if (decision.action === 'skip') return { decision: 'skip', reason: decision.reason }
      return {
        decision: decision.action === 'pending' ? 'pending' : 'write',
        reason: decision.reason,
        writes: [{
          type: 'update',
          id: hit.place.id,
          place: mergePlace(hit.place, { facts: [{ text, origin: 'imagination', at: nowMs }] }, nowMs),
        }],
      }
    },
  }
}

export { PLACE_KIND, placeId }
