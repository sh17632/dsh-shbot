/**
 * 地点模型：纯函数，不碰磁盘、不碰模型。
 *
 * 设计要点：
 * 1. 稀疏——只记提到过的；没提到的字段就是空，不要为了「完整」去补
 * 2. 别名——同一个地方不同叫法要能认出是同一条
 * 3. 树形——商场下挂店铺用 parent，不嵌套，避免单条无限膨胀
 * 4. 来源——imagination 可以改口，confirmed 要等确认
 */

export const PLACE_KIND = 'place'
export const MAX_PARTS = 12
export const MAX_FACTS = 20

function asText(value, max = 40) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function slug(name) {
  return String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^\p{Script=Han}a-z0-9-]/gu, '')
    .slice(0, 40)
}

export function placeId(name) {
  const key = slug(name)
  return key ? `place_${key}` : ''
}

export function isPlaceRecord(record) {
  return record?.kind === PLACE_KIND
}

/** 一条地点记录的标准形状。 */
export function normalizePlace(input = {}, nowMs = Date.now()) {
  const name = asText(input.name, 30)
  const id = asText(input.id, 60) || placeId(name)
  const aliases = [...new Set(
    (Array.isArray(input.aliases) ? input.aliases : [])
      .map((item) => asText(item, 30))
      .filter((item) => item && item !== name),
  )].slice(0, 6)
  const parts = (Array.isArray(input.parts) ? input.parts : [])
    .map((part) => {
      if (typeof part === 'string') return { name: asText(part, 20), detail: '' }
      return { name: asText(part?.name, 20), detail: asText(part?.detail, 60) }
    })
    .filter((part) => part.name)
    .slice(0, MAX_PARTS)
  const facts = (Array.isArray(input.facts) ? input.facts : [])
    .map((fact) => {
      if (typeof fact === 'string') return { text: asText(fact, 80), origin: 'imagination', at: null }
      return {
        text: asText(fact?.text, 80),
        origin: fact?.origin === 'confirmed' ? 'confirmed' : 'imagination',
        at: Number.isFinite(Number(fact?.at)) ? Number(fact.at) : null,
      }
    })
    .filter((fact) => fact.text)
    .slice(-MAX_FACTS)
  return {
    kind: PLACE_KIND,
    id,
    name,
    aliases,
    parent: asText(input.parent, 60) || null,
    parts,
    facts,
    origin: input.origin === 'confirmed' ? 'confirmed' : 'imagination',
    refCount: Math.max(0, Math.round(Number(input.refCount) || 0)),
    lastSeenAt: Number.isFinite(Number(input.lastSeenAt)) ? Number(input.lastSeenAt) : null,
    createdAt: Number.isFinite(Number(input.createdAt)) ? Number(input.createdAt) : nowMs,
    updatedAt: nowMs,
  }
}

/** 名字 + 所有别名。 */
export function placeNames(place) {
  if (!place) return []
  return [place.name, ...(Array.isArray(place.aliases) ? place.aliases : [])].filter(Boolean)
}

/** 按名字或别名找地点（不做模糊匹配，模糊交给 match.js）。 */
export function findPlace(places, name) {
  const target = asText(name, 30)
  if (!target) return null
  return (Array.isArray(places) ? places : []).find((place) => placeNames(place).includes(target)) ?? null
}

/**
 * 合并同一条地点的更新：别名取并集、结构按名字去重、细节追加。
 * 不做「补全」——没提到的不动。
 */
export function mergePlace(existing, patch = {}, nowMs = Date.now()) {
  const base = normalizePlace(existing, nowMs)
  const next = normalizePlace({
    ...base,
    ...patch,
    // 别名和结构要并起来，而不是覆盖
    aliases: [...new Set([...base.aliases, ...(Array.isArray(patch.aliases) ? patch.aliases : [])])],
    parts: [
      ...base.parts,
      ...(Array.isArray(patch.parts) ? patch.parts : []),
    ],
    facts: [...base.facts, ...(Array.isArray(patch.facts) ? patch.facts : [])],
    refCount: Math.max(base.refCount + (patch.bumpCount ? 1 : 0), Number(patch.refCount) || 0),
    createdAt: base.createdAt,
  }, nowMs)

  // 结构按名字去重；同名的合并 detail
  const parts = []
  for (const part of next.parts) {
    const hit = parts.find((item) => item.name === part.name)
    if (hit) {
      if (!hit.detail && part.detail) hit.detail = part.detail
      continue
    }
    parts.push({ ...part })
  }

  // 细节去重（按正文）
  const facts = []
  for (const fact of next.facts) {
    if (facts.some((item) => item.text === fact.text)) continue
    facts.push(fact)
  }

  return {
    ...next,
    parts,
    facts: facts.slice(-MAX_FACTS),
    refCount: Math.max(base.refCount, next.refCount),
  }
}

/** 从记录里挑出地点。 */
/** 沿 parent 往上找到顶层地点 */
export function ancestorRoot(place, places = []) {
  if (!place) return null
  const byId = new Map((Array.isArray(places) ? places : []).map((item) => [item.id, item]))
  let cursor = place
  const seen = new Set()
  while (cursor?.parent && byId.has(cursor.parent) && !seen.has(cursor.parent)) {
    seen.add(cursor.parent)
    cursor = byId.get(cursor.parent)
  }
  return cursor ?? place
}

/**
 * 把「名字或 id」解析成地点 id。
 *
 *   { id, place }        唯一命中
 *   { ambiguous: [...] } 同名多条，列候选，不猜
 *   { missing: true }    找不到
 */
export function resolvePlaceRef(ref, { places = [], context = null } = {}) {
  const value = String(ref ?? '').trim()
  const list = Array.isArray(places) ? places : []
  if (!value) return { missing: true }
  if (list.length === 0) return { missing: true, name: value }

  const byId = list.find((place) => place.id === value)
  if (byId) return { id: byId.id, place: byId }

  const byName = list.filter((place) => placeNames(place).includes(value))
  if (byName.length === 0) return { missing: true, name: value }
  if (byName.length === 1) return { id: byName[0].id, place: byName[0] }

  // 同名多条：用上下文（当前所在地点）所在的「家」缩小范围
  const ctx = context ? list.find((place) => place.id === context || place.name === context) : null
  if (ctx) {
    const root = ancestorRoot(ctx, list)
    const scoped = byName.filter((place) => ancestorRoot(place, list)?.id === root?.id)
    if (scoped.length === 1) return { id: scoped[0].id, place: scoped[0] }
    if (scoped.length > 1) return { ambiguous: scoped }
  }
  return { ambiguous: byName }
}

/** 把场景里的地点引用批量解析成 id（认不出的保留原名） */
export function resolveSceneRefs(scene, places = []) {
  const entities = scene?.entities && typeof scene.entities === 'object' ? scene.entities : {}
  const resolved = {}
  const unresolved = []
  for (const [name, value] of Object.entries(entities)) {
    const ref = String(value?.place ?? '').trim()
    if (!ref) {
      resolved[name] = value
      continue
    }
    const out = resolvePlaceRef(ref, { places })
    if (out.id) {
      resolved[name] = { ...value, place: out.id }
    } else {
      resolved[name] = value
      unresolved.push({
        who: name,
        ref,
        ambiguous: out.ambiguous?.map((place) => place.name) ?? null,
      })
    }
  }
  return { entities: resolved, unresolved }
}

export function collectPlaces(records) {
  return (Array.isArray(records) ? records : []).filter(isPlaceRecord)
}

/** 按 id 找父地点链上的所有祖先（用于渲染世界层级）。 */
export function placeChain(places, place) {
  const chain = []
  const byId = new Map((Array.isArray(places) ? places : []).map((item) => [item.id, item]))
  let current = place
  const seen = new Set()
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    chain.unshift(current)
    current = current.parent ? byId.get(current.parent) : null
  }
  return chain
}
