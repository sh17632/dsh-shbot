/**
 * 日程模块：契约壳。
 *
 * 模块只做三件事：
 *   1. 推进（纯函数）并告诉 runtime 要改什么
 *   2. 渲染 [她今天]
 *   3. 回复后把「做完的事」报成事件，让 runtime 落成记忆
 *
 * 不写盘、不改场景、不调模型——全部通过返回值表达。
 */
import { advanceSchedule } from './advance.js'
import { renderScheduleBlock } from './render.js'

export const meta = {
  id: 'schedule',
  version: 1,
  inject: { id: 'schedule', order: 150, position: 'after-now' },
  configKey: 'schedule',
}

export function createScheduleModule() {
  return {
    meta,

    /**
     * @param {{
     *   schedule?: object, nowMs?: number, userPresent?: boolean,
     *   config?: object, report?: Function,
     * }} ctx
     */
    async onTurnBefore({
      schedule = null,
      nowMs = Date.now(),
      userPresent = false,
      userActiveToday = false,
      config = {},
      complete = null,
      userText = '',
      emotion = null,
      memories = [],
      completeWithRetry = null,
    } = {}) {
      if (config?.enabled === false) return null
      if (!schedule || !Array.isArray(schedule.items) || schedule.items.length === 0) return null

      const result = advanceSchedule(schedule, {
        nowMs,
        userPresent,
        userActiveToday,
        graceMinutes: config.graceMinutes ?? 30,
      })
      const out = { report: { changed: result.changed, events: result.events.length } }
      if (result.changed) out.writes = [{ type: 'schedule', schedule: result.schedule }]
      if (result.events.length > 0) out.events = result.events

      const text = renderScheduleBlock(result.schedule, {
        nowMs,
        maxChars: config.maxChars ?? 80,
      })
      if (text) out.block = text
      return out
    },

    /** 做完的事 → 一条短事件；每条只报一次 */
    onTurnAfter({ schedule = null, config = {} } = {}) {
      if (config?.enabled === false) return null
      const items = Array.isArray(schedule?.items) ? schedule.items : []
      const fresh = items.filter((item) => item.status === 'done' && !item.logged)
      if (fresh.length === 0) return null

      const writes = [{
        type: 'schedule',
        schedule: {
          ...schedule,
          items: items.map((item) => (item.status === 'done' ? { ...item, logged: true } : item)),
          updatedAt: Date.now(),
        },
      }]
      for (const item of fresh) {
        writes.push({
          type: 'episode',
          text: String(item.what ?? '').slice(0, 40),
          at: Date.now(),
          topic: '日程',
        })
      }
      return { writes, report: { logged: fresh.length } }
    },
  }
}
