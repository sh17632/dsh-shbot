/**
 * 场景判断：用于区分“在一起”和“远程”。
 *
 * 只做兜底：判断器给出 scene 时以判断器为准；
 * 判断器失败或拿不准时，用最近几轮的字面线索补一下。
 */
import { jaccard } from './tokenize.js'

// 「接下来」最多留几条；超了按先后顺序截断
const MAX_NEXT = 3

const TOGETHER = /(摸|抱|亲|旁边|身边|过来|躺|靠|这儿|这里|面前|怀里|拉着|牵手|贴)/

export function detectScene(text) {
  const value = String(text ?? '')
  if (!value.trim()) return 'unknown'
  return TOGETHER.test(value) ? 'together' : 'unknown'
}

export function sceneHint(scene) {
  if (scene === 'together') return '- 场景：你们现在在一起。不要用“到、迟到、见面、过来”这类异地措辞。'
  if (scene === 'remote') return '- 场景：你们不在一起。可以用“见面、到、路上”这类说法。'
  return ''
}

/** 把情景槽位格式化成注入文本：在等锅底（从 11:32 起，约 7 分钟）。 */
export function cleanSituation(value) {
  return String(value ?? "")
    .replace(/（从[^）]*）\s*$/g, "")
    .replace(/（约[^）]*）\s*$/g, "")
    .trim()
    .slice(0, 40)
}

export function formatSituation(scene, nowMs = Date.now()) {
  const situation = cleanSituation(scene?.situation)
  if (!situation) return ""
  const since = Number(scene?.since ?? 0)
  if (!since) return situation
  const start = new Date(since)
  const hh = String(start.getHours()).padStart(2, "0")
  const mm = String(start.getMinutes()).padStart(2, "0")
  const minutes = Math.max(0, Math.round((nowMs - since) / 60000))
  return minutes >= 60
    ? situation + "（从 " + hh + ":" + mm + " 起，约 " + Math.floor(minutes / 60) + " 小时）"
    : situation + "（从 " + hh + ":" + mm + " 起，约 " + minutes + " 分钟）"
}

/** 合并归并 LLM 给出的场景：situation 变了才重置 since，空值不覆盖。 */
export function mergeScene(previous, next, nowMs = Date.now()) {
  const prev = previous && typeof previous === 'object' ? previous : {}
  const incoming = next && typeof next === 'object' ? next : {}
  const present = Array.isArray(incoming.present)
    ? [...new Set(incoming.present.map((item) => String(item ?? '').trim()).filter(Boolean))].slice(0, 6)
    : (Array.isArray(prev.present) ? prev.present : [])
  const situation = cleanSituation(incoming.situation) || String(prev.situation ?? '')
  const changed = situation !== String(prev.situation ?? '') && situation !== ''
  return {
    present,
    situation,
    since: changed ? nowMs : (prev.since ?? (situation ? nowMs : null)),
    updatedAt: nowMs,
  }
}

/** next 统一成字符串数组：计划可以有多条，短期的不会把长期的挤掉。 */
export function normalizeNext(next) {
  if (Array.isArray(next)) {
    return next.map((item) => String(item ?? '').trim()).filter(Boolean).slice(-3)
  }
  const text = String(next ?? '').trim()
  return text ? [text] : []
}

/** 两条计划说的是不是同一件事：包含关系或词面高度重合。 */
function samePlan(a, b) {
  const left = String(a ?? '').trim()
  const right = String(b ?? '').trim()
  if (!left || !right) return false
  if (left === right) return true
  if (left.includes(right) || right.includes(left)) return true
  return jaccard(left, right) >= 0.4
}

/**
 * 合并计划：新的优先，旧的只要没被提到就保留。
 *
 * 保守原则——宁可留一条可能过期的，也不要再丢一条长线的
 * （「回家」被「看电影」冲掉过）。过期项靠后续事件或对齐器清理。
 */
export function mergeNext(previous, incoming) {
  const merged = []
  for (const item of Array.isArray(incoming) ? incoming : []) {
    const text = String(item ?? '').trim()
    if (!text) continue
    if (merged.some((existing) => samePlan(existing, text))) continue
    merged.push(text)
  }
  for (const item of normalizeNext(previous)) {
    if (merged.length >= MAX_NEXT) break
    if (merged.some((existing) => samePlan(existing, item))) continue
    merged.push(item)
  }
  return merged.slice(0, MAX_NEXT)
}

/** 把旧格式（situation 字符串 / next 字符串）迁移成新格式。 */
export function migrateScene(raw) {
  const scene = raw && typeof raw === 'object' ? raw : {}
  const out = { ...scene }
  if (scene.place === undefined && scene.activity === undefined) {
    out.place = cleanSituation(scene.situation)
    out.activity = ''
  }
  out.next = normalizeNext(scene.next)
  return out
}

function timeSuffix(since, nowMs) {
  const start = Number(since ?? 0)
  if (!start) return ''
  const at = new Date(start)
  const hh = String(at.getHours()).padStart(2, '0')
  const mm = String(at.getMinutes()).padStart(2, '0')
  const minutes = Math.max(0, Math.round((nowMs - start) / 60000))
  return minutes >= 60
    ? `（从 ${hh}:${mm} 起，约 ${Math.floor(minutes / 60)} 小时）`
    : `（从 ${hh}:${mm} 起，约 ${minutes} 分钟）`
}

/**
 * 应用场景变化事件。纯函数，不改入参。
 *
 * - join / leave 不动 since：人进出不等于情境换了
 * - move / activity 重置 since，但**不再清空「接下来」**：换个地方不等于计划作废
 * - intent 是**完整路线**（用「；」分隔）；新的优先，旧的没被提到就保留，最多 3 条；
 *   空字符串表示清空
 */
export function applySceneChanges(previous, changes, nowMs = Date.now(), { protect = [] } = {}) {
  const before = migrateScene(previous)
  const set = new Set(Array.isArray(before.present) ? before.present.filter(Boolean) : [])
  // 她永远在自己的场景里：离开事件对她是无效的
  const locked = new Set((Array.isArray(protect) ? protect : [protect]).map((name) => String(name ?? '').trim()).filter(Boolean))
  let place = String(before.place ?? '')
  let activity = String(before.activity ?? '')
  let next = normalizeNext(before.next)
  let since = before.since ?? (place || activity ? nowMs : null)
  const applied = []
  const dropped = []

  for (const change of Array.isArray(changes) ? changes : []) {
    switch (change?.type) {
      case 'join': {
        const fresh = (change.who ?? []).filter((name) => !set.has(name))
        if (fresh.length === 0) { dropped.push({ change, reason: 'already-present' }); break }
        for (const name of fresh) set.add(name)
        applied.push(change)
        break
      }
      case 'leave': {
        const targets = change.who ?? []
        const self = targets.filter((name) => locked.has(name))
        const gone = targets.filter((name) => set.has(name) && !locked.has(name))
        if (gone.length === 0) {
          dropped.push({ change, reason: self.length > 0 ? 'self' : 'not-present' })
          break
        }
        for (const name of gone) set.delete(name)
        applied.push({ ...change, who: gone })
        break
      }
      case 'move': {
        if (!change.to) { dropped.push({ change, reason: 'no-target' }); break }
        place = change.to
        since = nowMs
        applied.push(change)
        break
      }
      case 'activity': {
        if (!change.text) { dropped.push({ change, reason: 'no-text' }); break }
        activity = change.text
        since = nowMs
        applied.push(change)
        break
      }
      case 'intent': {
        // 新计划（可能整条路线，用「；」分隔）+ 旧计划里没被提到、也没被替换的项一起保留。
        // 之前是整体替换，长线计划会被短线挤掉（「回家」被「看电影」冲掉过）。
        // 空字符串表示全部清空。
        const text = String(change.text ?? '').trim()
        if (!text) {
          next = []
        } else {
          const incoming = text.split(/[；;]/).map((item) => item.trim()).filter(Boolean)
          next = mergeNext(next, incoming)
        }
        applied.push(change)
        break
      }
      default: {
        dropped.push({ change, reason: 'unknown-type' })
      }
    }
  }

  return {
    scene: { place, present: [...set], activity, next, since, updatedAt: nowMs },
    applied,
    dropped,
  }
}

/** 渲染 [现在] 区块；没有内容时返回空字符串。 */
export function renderScene(scene, nowMs = Date.now()) {
  const current = migrateScene(scene)
  const present = Array.isArray(current.present) ? current.present.filter(Boolean) : []
  const place = String(current.place ?? '').trim()
  const activity = String(current.activity ?? '').trim()
  const nextList = normalizeNext(current.next)
  if (present.length === 0 && !place && !activity && nextList.length === 0) return ''
  const lines = []
  if (present.length > 0) lines.push('- 在场：' + present.join('、'))
  if (place) lines.push('- 地点：' + place)
  if (activity) lines.push('- 正在：' + activity + timeSuffix(current.since, nowMs))
  else if (place && current.since) lines.push('- 待了：' + timeSuffix(current.since, nowMs).replace(/^（|）$/g, ''))
  if (nextList.length > 0) lines.push('- 接下来：' + nextList.join('；'))
  return lines.join('\n')
}
