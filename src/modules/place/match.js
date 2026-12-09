/**
 * 地点匹配：决定「这一轮该带出哪个地点」。
 *
 * 顺序：
 *   1. 场景里明确记着的那个（scene.place / scene.detail）
 *   2. 用户这句话里点到的名字或别名
 *   3. 都没有就不带
 *
 * 不做模糊猜：宁可少带，也不要带错一座城。
 */
import { placeNames } from './model.js'

function textOf(value) {
  return String(value ?? '').trim()
}

/** 词面匹配：名字出现在句子里，或句子里的名字包含别名。 */
function mentions(text, place) {
  const body = textOf(text)
  if (!body) return false
  return placeNames(place).some((name) => name && body.includes(name))
}

/**
 * @param {{ text?: string, scene?: object, places?: object[] }} input
 * @returns {{ place: object, detail: string, via: 'scene'|'text' } | null}
 */
export function matchPlace({ text = '', scene = null, places = [] } = {}) {
  const list = Array.isArray(places) ? places : []
  if (list.length === 0) return null

  // 场景引用：优先按 id 找（同一名字可能在两处人家都有）
  const sceneRef = textOf(scene?.herPlaceId ?? scene?.herPlace ?? scene?.place)
  const scenePlace = sceneRef
  const byId = sceneRef ? list.find((place) => place.id === sceneRef) : null
  const detail = textOf(scene?.herDetail ?? scene?.detail)

  const longestName = (place) => Math.max(0, ...placeNames(place).map((name) => name.length))

  // 1) 场景里记着的地点：有 id 就用 id，老数据才按名字匹配
  let sceneHit = null
  if (byId) {
    sceneHit = { place: byId, detail, via: 'scene' }
  } else if (scenePlace) {
    const exact = list.find((place) => placeNames(place).includes(scenePlace))
    if (exact) sceneHit = { place: exact, detail, via: 'scene' }
    if (!sceneHit) {
      // 场景记住了「星海商场」，但库里的名字叫「星海商场三楼」——取包含关系最短的那条
      const partial = list
        .filter((place) => placeNames(place).some((name) => name && (scenePlace.includes(name) || name.includes(scenePlace))))
        .sort((a, b) => a.name.length - b.name.length)[0]
      if (partial) sceneHit = { place: partial, detail, via: 'scene' }
    }
  }

  // 2) 对话里点到的地点：取最长匹配，避免「商场」压过「三楼面馆」
  const hits = list.filter((place) => mentions(text, place))
  const textHit = hits.length > 0
    ? { place: hits.sort((a, b) => longestName(b) - longestName(a))[0], detail: '', via: 'text' }
    : null

  // 场景地点比对话里点到的那条更泛（商场 vs 面馆）时，用更具体的那条；
  // 反过来，点到的是父级（说「在谁家」命中了「家」的别名）时不能盖掉当前所在的房间。
  const isDescendantOf = (child, ancestor) => {
    if (!child || !ancestor) return false
    const byId = new Map(list.map((place) => [place.id, place]))
    let cursor = child.parent ? byId.get(child.parent) : null
    const seen = new Set()
    while (cursor && !seen.has(cursor.id)) {
      if (cursor.id === ancestor.id) return true
      seen.add(cursor.id)
      cursor = cursor.parent ? byId.get(cursor.parent) : null
    }
    return false
  }
  if (sceneHit) {
    return textHit && isDescendantOf(textHit.place, sceneHit.place) ? textHit : sceneHit
  }
  return textHit
}

/** 从一个地名推断它是不是「某某的家/房间」这类私属场所。 */
export function inferOwner(name, roles = {}) {
  const body = textOf(name)
  if (!body) return null
  if (roles.her && (body.includes(roles.her) || body.startsWith('她'))) return 'her'
  if (roles.him && (body.includes(roles.him) || body.startsWith('他'))) return 'him'
  return null
}
