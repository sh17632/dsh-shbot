/**
 * 好奇心模块：把「她想知道但还不知道的事」注入这一轮。
 *
 * 和 place / schedule 同构：只返回数据，不写盘、不调模型。
 */
import { markAsked, pickQuestion } from './model.js'

export const meta = {
  id: 'curiosity',
  version: 1,
  inject: { id: 'curiosity', order: 120, position: 'before-now' },
  configKey: 'curiosity',
}

export function createCuriosityModule() {
  return {
    meta,

    onTurnBefore({ text = '', backlog = null, idleTurns = 0, nowMs = Date.now(), config = {} } = {}) {
      if (config?.enabled === false) return null
      const question = pickQuestion(backlog, text, nowMs, { idleTurns })
      if (!question) return { report: { hasQuestion: false } }
      return {
        block: ['[她的好奇]', `- 你想知道：${question.question}`].join('\n'),
        report: { hasQuestion: true, about: question.about },
      }
    },

    /** 回复里真的问了，就标记这条已经问过 */
    onTurnAfter({ backlog = null, assistantText = '', nowMs = Date.now(), config = {} } = {}) {
      if (config?.enabled === false) return null
      const asked = /[？?]/.test(String(assistantText ?? ''))
      if (!asked) return null
      const question = pickQuestion(backlog, String(assistantText ?? ''), nowMs)
      if (!question) return null
      return {
        writes: [{ type: 'curiosity', backlog: markAsked(backlog, question, nowMs) }],
        report: { asked: question.about },
      }
    },
  }
}
