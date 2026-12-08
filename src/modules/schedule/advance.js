/**
 * 日程推进：按当前时段把条目从 planned 推到 doing / done / cancelled / missed。
 *
 * 纯函数。产出的是「意图」：要改的日程 + 给场景/记忆的事件，runtime 负责落地。
 */
import {
  DEFAULT_WINDOWS,
  isTerminal,
  nowWindowIndex,
  statusOf,
  windowBoundsMs,
  windowEndIndex,
  windowIndex,
} from './model.js'

/**
 * @returns {{ schedule: object, events: Array<object>, changed: boolean }}
 */
export function advanceSchedule(schedule, {
  nowMs = Date.now(),
  nowIndex = null,
  userPresent = false,
  userActiveToday = false,
  graceMinutes = 30,
  windows = DEFAULT_WINDOWS,
} = {}) {
  const current = schedule && Array.isArray(schedule.items) ? schedule : { items: [] }
  const now = nowIndex === null ? nowWindowIndex(nowMs, windows) : nowIndex
  const events = []
  let changed = false

  const items = current.items.map((item) => {
    if (isTerminal(item)) return item
    const status = statusOf(item, now)

    // 时段进行中：进入 doing，并把位置告诉场景
    if (status === 'doing') {
      if (item.status === 'doing') return item
      changed = true
      if (item.place) events.push({ type: 'move', who: 'her', to: item.place, reason: 'schedule' })
      return { ...item, status: 'doing' }
    }

    if (status === 'planned') {
      if (item.status === 'planned') return item
      changed = true
      return { ...item, status: 'planned' }
    }

    // status === 'expired'：时段已经过去
    const endIndex = windowEndIndex(item.window, windows)
    const past = endIndex === null || now > endIndex
    const bounds = windowBoundsMs(item.window, nowMs, windows)
    const graceOver = !bounds || (nowMs - bounds.endMs) >= graceMinutes * 60_000

    // 时间还没走够（同段内），先不判
    if (!past) return item

    changed = true

    if (item.kind === 'commitment') {
      // 当天他来过（有过对话）就不算失约：她不会把「没在窗口里聊天」当成放鸽子
      if (userPresent || userActiveToday) {
        events.push({ type: 'schedule-kept', item })
        return { ...item, status: 'done' }
      }
      if (!graceOver) return { ...item, status: 'expired' }
      events.push({ type: 'schedule-missed', item, missedBy: item.owner === 'her' ? 'her' : 'him' })
      return {
        ...item,
        status: 'missed',
        missedBy: item.owner === 'her' ? 'her' : 'him',
        reason: item.owner === 'her' ? '她自己没来' : '用户没来',
      }
    }

    if (userPresent) {
      return { ...item, status: 'cancelled', reason: '被用户带走' }
    }
    events.push({ type: 'schedule-done', item })
    return { ...item, status: 'done' }
  })

  return {
    schedule: changed ? { ...current, items, updatedAt: nowMs } : current,
    events,
    changed,
  }
}

/** 旧方法名保留，避免调用点到处改 */
export function windowOf(item, windows = DEFAULT_WINDOWS) {
  return windowIndex(item?.window, windows)
}
