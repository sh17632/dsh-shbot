/**
 * 场景（v2）：每个角色一份状态，而不是一个共同地点。
 *
 * v1 的 `{ place, activity, present, together }` 表达不了「她还在老街、他已经到家」，
 * 也没法支持第三个人。v2 改成：
 *
 * ```json
 * {
 *   "version": 2,
 *   "roles": { "her": "千问", "him": "何昊燃" },
 *   "entities": {
 *     "千问":   { "place": "老街", "activity": "站着等面", "since": 1796… },
 *     "何昊燃": { "place": "家",   "activity": "刷手机",   "since": … },
 *     "大肥鱼": { "place": null,   "activity": null }
 *   },
 *   "next": [{ "text": "去那家面馆吃面", "who": "both" }],
 *   "updatedAt": 1796…
 * }
 * ```
 *
 * 三个约定：
 * 1. `together` 不再存，由「两人 place 是否相同」推导
 * 2. `since` 由运行时写（谁的状态变了就重置谁的），模型不碰
 * 3. `who` 用 `her` / `him` / `both`，也可以直接写名字，解析时归一
 */
import { jaccard } from './tokenize.js'

export const SCENE_VERSION = 2

const MAX_NEXT = 3
const TOGETHER = /(摸|抱|亲|旁边|身边|过来|躺|靠|这儿|这里|面前|怀里|拉着|牵手|贴)/

const DEFAULT_ROLES = { her: '她', him: '他' }

/* ---------------- 兼容层：旧导出继续可用 ---------------- */

export function detectScene(text) {
  const value = String(text ?? '')
  if (!value.trim()) return 'unknown'
  return TOGETHER.test(value) ? 'together' : 'unknown'
}

/** 判断器用的场景提示语：接受 'together'/'remote' 或场景对象。 */
export function sceneHint(scene) {
  const verdict = typeof scene === 'string' ? scene : (sceneTogether(scene) ? 'together' : 'remote')
  if (verdict === 'together') return '- 场景：你们现在在一起。不要用“到、迟到、见面、过来”这类异地措辞。'
  if (verdict === 'remote') return '- 场景：你们不在一起。可以用“见面、到、路上”这类说法。'
  return ''
}

export function cleanSituation(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

export function formatSituation(scene, nowMs = Date.now()) {
  const rendered = renderScene(scene, nowMs)
  return rendered.replace(/^-\s*/gm, '').replace(/\n/g, '；')
}

/* ---------------- 基础工具 ---------------- */

function asName(value) {
  return String(value ?? '').replace(/^char:/, '').trim()
}

function roleNames(scene) {
  const roles = scene?.roles ?? {}
  return {
    her: asName(roles.her) || DEFAULT_ROLES.her,
    him: asName(roles.him) || DEFAULT_ROLES.him,
  }
}

/** 把 who 归一成一组成员名字。 */
export function resolveWho(who, scene) {
  const { her, him } = roleNames(scene)
  const raw = Array.isArray(who) ? who : [who]
  const names = raw
    .map((item) => asName(item))
    .filter(Boolean)
    .flatMap((item) => {
      if (item === 'both' || item === 'all' || item === '我们' || item === '两人') return [her, him]
      if (item === 'her' || item === '她' || item === '我' || item === '自己' || item === '本小姐') return [her]
      if (item === 'him' || item === '他' || item === '你') return [him]
      return [item]
    })
  const unique = [...new Set(names)]
  return unique.length > 0 ? unique : [her, him]
}

function entityOf(scene, name) {
  const entities = scene?.entities ?? {}
  return entities[name] ?? null
}

/** 两人是否在同一地点（place 都非空且相同）；判断器给的结论优先。 */
export function sceneTogether(scene) {
  const current = migrateScene(scene)
  if (typeof current.togetherOverride === 'boolean') return current.togetherOverride
  const { her, him } = roleNames(current)
  const a = entityOf(current, her)
  const b = entityOf(current, him)
  const placeA = String(a?.place ?? '').trim()
  const placeB = String(b?.place ?? '').trim()
  if (!placeA || !placeB) return false
  return placeA === placeB
}

/** 计划统一成 [{text, who}]；兼容纯字符串。 */
export function normalizeNext(next) {
  const list = Array.isArray(next) ? next : (next ? [next] : [])
  const out = []
  for (const item of list) {
    if (typeof item === 'string') {
      const text = item.trim()
      if (text) out.push({ text, who: 'both' })
    } else if (item && typeof item === 'object') {
      const text = String(item.text ?? '').trim()
      if (text) out.push({ text, who: String(item.who ?? 'both').trim() || 'both' })
    }
    if (out.length >= MAX_NEXT) break
  }
  return out
}

/** 只取文本（渲染/断言用）。 */
export function nextTexts(next) {
  return normalizeNext(next).map((item) => item.text)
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
 * 保守原则——宁可留一条可能过期的，也不要再丢一条长线的。
 */
export function mergeNext(previous, incoming) {
  const merged = []
  const push = (text, who) => {
    if (!text) return
    if (merged.some((existing) => samePlan(existing.text, text))) return
    merged.push({ text, who: String(who ?? 'both').trim() || 'both' })
  }
  for (const item of normalizeNext(incoming)) push(item.text, item.who)
  for (const item of normalizeNext(previous)) {
    if (merged.length >= MAX_NEXT) break
    push(item.text, item.who)
  }
  return merged.slice(0, MAX_NEXT)
}

/* ---------------- 迁移 ---------------- */

/**
 * 把 v1（place/activity/present/together）或更早（situation）迁移到 v2。
 *
 * @param {object} raw
 * @param {{ her?: string, him?: string }} [names] 运行时传当前角色名；
 *        不传时沿用场景里已有的 roles，再不行就用「她/他」占位。
 */
export function migrateScene(raw, names = {}) {
  const scene = raw && typeof raw === 'object' ? raw : {}
  const roles = { ...roleNames(scene) }
  if (names.her) roles.her = asName(names.her)
  if (names.him) roles.him = asName(names.him)

  if (scene.version === SCENE_VERSION && scene.entities && typeof scene.entities === 'object') {
    const entities = {}
    for (const [name, value] of Object.entries(scene.entities)) {
      if (!value || typeof value !== 'object') continue
      entities[name] = {
        place: String(value.place ?? '').trim() || null,
        activity: String(value.activity ?? '').trim() || null,
        since: Number.isFinite(Number(value.since)) ? Number(value.since) : null,
      }
    }
    return {
      ...scene,
      version: SCENE_VERSION,
      roles,
      entities,
      next: normalizeNext(scene.next),
      togetherOverride: typeof scene.togetherOverride === 'boolean'
        ? scene.togetherOverride
        : (typeof scene.together === 'boolean' ? scene.together : null),
    }
  }

  // v1 / v0 → v2：所有人当时都在同一个地方
  const place = String(scene.place ?? '').trim() || cleanSituation(scene.situation) || null
  const activity = String(scene.activity ?? '').trim() || null
  const since = Number.isFinite(Number(scene.since)) ? Number(scene.since) : null
  const present = Array.isArray(scene.present) ? scene.present.map(asName).filter(Boolean) : []
  // 名字没传或还是占位符时，从 present 里认出「他」是哪一位
  if (present.length > 0) {
    const other = present.find((name) => name !== roles.her)
    if (other && (!names.him || roles.him === DEFAULT_ROLES.him)) roles.him = other
    if (!names.her && present.includes(roles.her) === false && roles.her === DEFAULT_ROLES.her) {
      // 保持默认，不猜她是谁
    }
  }
  const people = [...new Set([roles.her, roles.him, ...present])]
  // 旧数据说「不在一起」时，只知道她那边的位置；他的位置是未知
  const apart = scene.together === false
  const entities = {}
  for (const name of people) {
    const isHer = name === roles.her
    const isHim = name === roles.him
    entities[name] = {
      place: isHim && apart ? null : place,
      activity: isHer ? activity : null,
      since,
    }
  }

  return {
    version: SCENE_VERSION,
    roles,
    entities,
    next: normalizeNext(scene.next),
    togetherOverride: typeof scene.together === 'boolean' ? scene.together : null,
    updatedAt: Number.isFinite(Number(scene.updatedAt)) ? Number(scene.updatedAt) : null,
  }
}

/* ---------------- 事件 ---------------- */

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
 * 事件形状（`who` 可省，省略表示两人一起）：
 *   { type: 'join',     who: '大肥鱼' }
 *   { type: 'leave',    who: '大肥鱼' }
 *   { type: 'move',     who: 'him', to: '家' }
 *   { type: 'activity', who: 'her', text: '站着等面' }
 *   { type: 'intent',   text: '去面馆；回家', who: 'both' }
 *
 * - join / leave 不动 since：人进出不等于情境换了
 * - move / activity 只重置**被移动的人**的 since
 * - intent 是完整路线，新的优先、旧的没被提到就保留，最多 3 条
 */
export function applySceneChanges(previous, changes, nowMs = Date.now(), { protect = [], names = {} } = {}) {
  const before = migrateScene(previous, names)
  const { her, him } = roleNames(before)
  const entities = {}
  for (const [name, value] of Object.entries(before.entities)) entities[name] = { ...value }
  const ensure = (name) => {
    if (!entities[name]) entities[name] = { place: null, activity: null, since: null }
    return entities[name]
  }
  // 她永远在自己的场景里：离开事件对她是无效的
  const locked = new Set(
    [protect, her]
      .flat()
      .map(asName)
      .filter(Boolean),
  )

  let next = normalizeNext(before.next)
  const applied = []
  const dropped = []
  let moved = false

  for (const change of Array.isArray(changes) ? changes : []) {
    const type = change?.type
    const targets = resolveWho(change?.who, before)

    switch (type) {
      case 'join': {
        const fresh = targets.filter((name) => {
          const entity = entityOf(before, name)
          return !entity || entity.place === null
        })
        if (fresh.length === 0) { dropped.push({ change, reason: 'already-present' }); break }
        for (const name of fresh) {
          const entity = ensure(name)
          // 回来的人默认落在她所在的地方
          if (!entity.place) entity.place = entityOf(before, her)?.place ?? null
          entity.since = null
        }
        applied.push({ ...change, who: fresh })
        break
      }
      case 'leave': {
        const self = targets.filter((name) => locked.has(name))
        const gone = targets.filter((name) => !locked.has(name) && entities[name]?.place)
        if (gone.length === 0) {
          dropped.push({ change, reason: self.length > 0 ? 'self' : 'not-present' })
          break
        }
        for (const name of gone) {
          const entity = ensure(name)
          entity.place = null
          entity.activity = null
          entity.since = null
        }
        applied.push({ ...change, who: gone })
        break
      }
      case 'move': {
        const to = String(change.to ?? '').trim()
        if (!to) { dropped.push({ change, reason: 'no-target' }); break }
        let changed = false
        for (const name of targets) {
          const entity = ensure(name)
          if (entity.place === to) continue
          entity.place = to
          // 换个地方，原来的「正在做什么」就不成立了
          entity.activity = null
          entity.since = nowMs
          changed = true
        }
        if (!changed) { dropped.push({ change, reason: 'same-place' }); break }
        moved = true
        applied.push({ ...change, who: targets })
        break
      }
      case 'activity': {
        const text = String(change.text ?? '').trim()
        if (!text) { dropped.push({ change, reason: 'no-text' }); break }
        for (const name of targets) {
          const entity = ensure(name)
          entity.activity = text
          entity.since = nowMs
        }
        applied.push({ ...change, who: targets })
        break
      }
      case 'intent': {
        const text = String(change.text ?? '').trim()
        if (!text) {
          next = []
          applied.push(change)
          break
        }
        const who = change.who === undefined ? 'both' : change.who
        const incoming = text
          .split(/[；;]/)
          .map((item) => item.trim())
          .filter(Boolean)
          .map((item) => ({ text: item, who }))
        next = mergeNext(next, incoming)
        applied.push(change)
        break
      }
      default: {
        dropped.push({ change, reason: 'unknown-type' })
      }
    }
  }

  // 计划收尾：正在做/已经到的事，就别再挂在「接下来」里
  const spent = []
  for (const change of applied) {
    if (change.type === 'move' && change.to) spent.push(String(change.to).trim())
    if (change.type === 'activity' && change.text) spent.push(String(change.text).trim())
  }
  if (spent.length > 0) {
    next = next.filter((item) => !spent.some((done) => planSpent(item.text, done)))
  }

  // 人走了就不留空壳（只剩一个 since 不算「在场」）
  for (const [name, value] of Object.entries(entities)) {
    if (name === her || name === him) continue
    if (!value.place && !value.activity) delete entities[name]
  }

  return {
    scene: {
      version: SCENE_VERSION,
      roles: { her, him },
      entities,
      next,
      // 有人移动过就以位置为准，重新推导在一起与否
      togetherOverride: moved ? null : (before.togetherOverride ?? null),
      updatedAt: nowMs,
    },
    applied,
    dropped,
  }
}

/** 最长公共子串长度（字符串都很短，直接暴力）。 */
function longestCommon(a, b) {
  const left = String(a ?? '')
  const right = String(b ?? '')
  if (!left || !right) return 0
  let best = 0
  for (let i = 0; i < left.length; i += 1) {
    for (let j = 0; j < right.length; j += 1) {
      let k = 0
      while (left[i + k] && left[i + k] === right[j + k]) k += 1
      if (k > best) best = k
    }
  }
  return best
}

/** 这条计划是不是正在被做／已经做完了。 */
function planSpent(text, done) {
  const plan = String(text ?? '').trim()
  const action = String(done ?? '').trim()
  if (!plan || !action) return false
  if (plan.includes(action) || action.includes(plan)) return true
  // 「去书房」和「往书房走」共享「书房」，算同一件事
  return plan.length <= 8 && longestCommon(plan, action) >= 2
}

/* ---------------- 渲染 ---------------- */

function whoLabel(who, roles, text = '') {
  const value = String(who ?? 'both').trim()
  if (!value || value === 'both') return ''
  // 计划正文里已经点了名，就别再挂一遍「（大肥鱼）」
  if (text && text.includes(value)) return ''
  if (value === 'her' || value === roles.her) return `（${roles.her}）`
  if (value === 'him' || value === roles.him) return `（${roles.him}）`
  return `（${value}）`
}

/** 给外部模块（对齐器、体检脚本）用的扁平快照。 */
export function sceneSnapshot(scene, places = []) {
  const current = migrateScene(scene)
  const { her, him } = roleNames(current)
  const herEntity = entityOf(current, her) ?? {}
  const himEntity = entityOf(current, him) ?? {}
  const others = Object.entries(current.entities)
    .filter(([name]) => name !== her && name !== him)
    .filter(([, value]) => String(value?.place ?? '').trim())
    .map(([name]) => name)
  const herRef = String(herEntity.place ?? '').trim()
  const himRef = String(himEntity.place ?? '').trim()
  return {
    her,
    him,
    // 引用（可能是 id，也可能是旧数据里的名字）
    herPlaceId: herRef,
    himPlaceId: himRef,
    // 给提示词看的显示名
    herPlace: placeDisplayName(herRef, places),
    herActivity: String(herEntity.activity ?? '').trim(),
    himPlace: placeDisplayName(himRef, places),
    himActivity: String(himEntity.activity ?? '').trim(),
    together: sceneTogether(current),
    others,
    next: nextTexts(current.next),
    since: herEntity.since ?? null,
    updatedAt: current.updatedAt ?? null,
  }
}

/** 把地点名补上归属：卧室 → 何昊燃家（卧室）。传 id 也能认。找不到就原样返回。 */
export function placeDisplayName(name, places = []) {
  const value = String(name ?? '').trim()
  const list = Array.isArray(places) ? places : []
  if (!value || list.length === 0) return value
  const byName = new Map(list.map((place) => [place.name, place]))
  const byId = new Map(list.map((place) => [place.id, place]))
  let cursor = byId.get(value) ?? byName.get(value)
  if (!cursor) return value
  const chain = []
  const seen = new Set()
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id)
    chain.unshift(cursor.name)
    cursor = cursor.parent ? byId.get(cursor.parent) : null
  }
  // 子名已经含父名时折叠（星海商场四楼 不再写成 星海商场（星海商场四楼））
  const nested = chain.reduce((acc, item) => {
    const last = acc[acc.length - 1]
    if (last && item.startsWith(last)) acc[acc.length - 1] = item
    else acc.push(item)
    return acc
  }, [])
  if (nested.length <= 1) return nested[0] ?? value
  return `${nested[0]}（${nested.slice(1).join('，')}）`
}

/** 渲染 [现在] 区块；没有内容时返回空字符串。 */
export function renderScene(scene, nowMs = Date.now(), places = []) {
  const current = migrateScene(scene)
  const { her, him } = roleNames(current)
  const herEntity = entityOf(current, her) ?? { place: null, activity: null, since: null }
  const himEntity = entityOf(current, him) ?? { place: null, activity: null, since: null }
  const nextList = normalizeNext(current.next)

  // 显示时补上归属：卧室 → 何昊燃家（卧室）
  const placeOf = (entity) => placeDisplayName(entity?.place, places)
  const activityOf = (entity) => String(entity?.activity ?? '').trim()

  const together = sceneTogether(current)
  const samePlace = placeOf(herEntity)
  const others = Object.entries(current.entities)
    .filter(([name]) => name !== her && name !== him)
    .filter(([, value]) => String(value?.place ?? '').trim())
    .map(([name]) => name)

  if (!samePlace && !placeOf(himEntity) && nextList.length === 0 && others.length === 0) return ''

  const lines = []
  if (together) {
    if (others.length > 0) lines.push('- 在场：' + [her, him, ...others].join('、'))
    lines.push('- 地点：' + samePlace)
    const herAct = activityOf(herEntity)
    const himAct = activityOf(himEntity)
    if (herAct && himAct && herAct !== himAct) {
      lines.push(`- ${her}：${herAct}${timeSuffix(herEntity.since, nowMs)}`)
      lines.push(`- ${him}：${himAct}${timeSuffix(himEntity.since, nowMs)}`)
    } else {
      const act = herAct || himAct
      if (act) lines.push('- 正在：' + act + timeSuffix(herEntity.since ?? himEntity.since, nowMs))
      else {
        const stayed = timeSuffix(herEntity.since ?? himEntity.since, nowMs).replace(/^（|）$/g, '')
        if (stayed) lines.push('- 待了：' + stayed)
      }
    }
  } else {
    const herLine = [placeOf(herEntity) ? `在${placeOf(herEntity)}` : '', activityOf(herEntity)].filter(Boolean).join('，')
    const himLine = [placeOf(himEntity) ? `在${placeOf(himEntity)}` : '', activityOf(himEntity)].filter(Boolean).join('，')
    if (herLine) lines.push(`- ${her}：${herLine}${timeSuffix(herEntity.since, nowMs)}`)
    if (himLine) lines.push(`- ${him}：${himLine}（${him}说的）`)
    if (!himLine) lines.push(`- ${him}：不知道在哪`)
    if (others.length > 0) lines.push('- 其他在场：' + others.join('、'))
  }

  if (nextList.length > 0) {
    const grouped = nextList.map((item) => item.text + whoLabel(item.who, current.roles ?? {}, item.text)).join('；')
    lines.push('- 接下来：' + grouped)
  }
  return lines.join('\n')
}
