/**
 * 角色日程：数据结构与纯判定。
 *
 * 日程不是时刻表，是「意图 + 时段」。所有函数只吃数据、吐数据，不碰运行时。
 */

export const SCHEDULE_VERSION = 1

export const DEFAULT_WINDOWS = ['上午', '中午', '下午', '傍晚', '晚上', '深夜']

/** 每个时段在一天里的起止小时（左闭右开，深夜跨到次日） */
export const WINDOW_HOURS = {
  上午: [5, 11],
  中午: [11, 13],
  下午: [13, 17],
  傍晚: [17, 19],
  晚上: [19, 23],
  深夜: [23, 29],
}

export function windowIndex(list, windows = DEFAULT_WINDOWS) {
  const arr = Array.isArray(list) ? list : [list]
  const hits = arr
    .map((item) => windows.indexOf(String(item ?? '').trim()))
    .filter((index) => index >= 0)
  return hits.length > 0 ? Math.min(...hits) : null
}

export function windowEndIndex(list, windows = DEFAULT_WINDOWS) {
  const arr = Array.isArray(list) ? list : [list]
  const hits = arr
    .map((item) => windows.indexOf(String(item ?? '').trim()))
    .filter((index) => index >= 0)
  return hits.length > 0 ? Math.max(...hits) : null
}

/** 现在落在哪个时段（按本地时间） */
export function nowWindowIndex(nowMs = Date.now(), windows = DEFAULT_WINDOWS) {
  const hour = new Date(nowMs).getHours()
  for (const name of windows) {
    const span = WINDOW_HOURS[name]
    if (!span) continue
    if (hour >= span[0] && hour < span[1]) return windows.indexOf(name)
  }
  return windows.length - 1
}

/** 某个时段在今天（或跨日）的起止毫秒 */
export function windowBoundsMs(list, refMs = Date.now(), windows = DEFAULT_WINDOWS) {
  const name = Array.isArray(list) ? list[0] : list
  const span = WINDOW_HOURS[String(name ?? '').trim()]
  if (!span) return null
  const base = new Date(refMs)
  const start = new Date(base)
  start.setHours(span[0], 0, 0, 0)
  const end = new Date(base)
  end.setHours(0, 0, 0, 0)
  end.setHours(span[1], 0, 0, 0)
  return { startMs: start.getTime(), endMs: end.getTime() }
}

const TERMINAL = new Set(['done', 'cancelled', 'missed'])

export function isTerminal(item) {
  return TERMINAL.has(String(item?.status ?? ''))
}

export function normalizeItem(raw, index = 0) {
  const what = String(raw?.what ?? '').trim().slice(0, 40)
  if (!what) return null
  const windowList = (Array.isArray(raw?.window) ? raw.window : [raw?.window])
    .map((item) => String(item ?? '').trim())
    .filter((item) => DEFAULT_WINDOWS.includes(item))
  const kind = ['commitment', 'own', 'routine'].includes(raw?.kind) ? raw.kind : 'own'
  const owner = ['her', 'him', 'both'].includes(raw?.owner) ? raw.owner : null
  const withList = (Array.isArray(raw?.with) ? raw.with : [])
    .map((item) => String(item ?? '').trim())
    .filter((item) => ['her', 'him', 'both'].includes(item))
  const weight = Number(raw?.weight)
  const status = ['planned', 'doing', 'done', 'expired', 'cancelled', 'missed'].includes(raw?.status)
    ? raw.status
    : 'planned'
  return {
    id: String(raw?.id ?? `s_${index + 1}`),
    what,
    place: String(raw?.place ?? '').trim().slice(0, 30) || null,
    window: windowList.length > 0
      ? [windowList[0], windowList.at(-1)]
      : [DEFAULT_WINDOWS[nowWindowIndex(Date.now(), DEFAULT_WINDOWS)], DEFAULT_WINDOWS[nowWindowIndex(Date.now(), DEFAULT_WINDOWS)]],
    with: withList,
    kind,
    owner: kind === 'commitment' ? (owner ?? 'both') : null,
    weight: Number.isFinite(weight) ? Math.min(1, Math.max(0, weight)) : (kind === 'commitment' ? 0.8 : 0.5),
    status,
    missedBy: ['her', 'him'].includes(raw?.missedBy) ? raw.missedBy : null,
    reason: String(raw?.reason ?? '').slice(0, 60),
    logged: Boolean(raw?.logged),
    // 这一条今天已经问过「要不要放下」了，避免每轮都调模型
    conflictAsked: Boolean(raw?.conflictAsked),
  }
}

export function normalizeSchedule(raw) {
  const date = String(raw?.date ?? '').trim() || new Date().toISOString().slice(0, 10)
  const items = (Array.isArray(raw?.items) ? raw.items : [])
    .map((item, index) => normalizeItem(item, index))
    .filter(Boolean)
    .slice(0, 8)
  return {
    version: SCHEDULE_VERSION,
    date,
    items,
    editsToday: Number(raw?.editsToday ?? 0),
    generatedAt: raw?.generatedAt ?? null,
    updatedAt: Number(raw?.updatedAt ?? Date.now()),
  }
}

/** 这条现在应该是什么状态（终态返回 null，表示不用动） */
export function statusOf(item, nowIndex) {
  if (isTerminal(item)) return null
  const start = windowIndex(item.window)
  const end = windowEndIndex(item.window)
  if (start === null || end === null) return null
  if (nowIndex < start) return 'planned'
  if (nowIndex > end) return 'expired'
  return 'doing'
}

/**
 * 用户来打断时的确定性取舍（模型判不出来时的兜底）。
 * @returns {'interrupt'|'postpone'|'invite'|'keep'}
 */
export function resolveByWeight(item, { urgent = false } = {}) {
  if (!item) return 'interrupt'
  if (item.kind === 'commitment') return 'keep'
  if (urgent) return 'interrupt'
  if (item.kind === 'routine') return 'interrupt'
  const weight = Number(item.weight ?? 0.5)
  if (weight >= 0.75) return 'keep'
  if (weight >= 0.5) return 'invite'
  return 'postpone'
}
