/**
 * 空白时间对齐器（模块壳）。
 *
 * 纯函数都在 core/reconcile.js；这里只负责：
 *   1. 按空档选策略（不管 / 加一行 / 调模型）
 *   2. 需要时调 ctx.complete
 *   3. 返回要注入的块 + 一份诊断报告
 *
 * 模块不写盘、不碰 Date.now 之外的运行时状态；报告交给 runtime 落盘。
 */
import {
  RECONCILE_SYSTEM,
  buildGapPrompt,
  decideReconcile,
  parseGapResult,
  pickGapStrategy,
  renderGapBlock,
  renderShortGapNote,
} from '../../core/reconcile.js'

export const meta = {
  id: 'reconcile',
  version: 1,
  inject: { id: 'reconcile', order: 100, position: 'before-now' },
  configKey: 'reconcile',
}

export function createReconcileModule() {
  return {
    meta,

    /**
     * @param {{
     *   gapMs?: number|null, previousGapMs?: number|null, isSessionStart?: boolean,
     *   scene?: object, chatTail?: string[], config?: object,
     *   complete?: Function, mode?: string, nowMs?: number,
     * }} ctx
     */
    async onTurnBefore({
      gapMs = null,
      previousGapMs = null,
      isSessionStart = false,
      scene = null,
      chatTail = [],
      places = [],
      config = {},
      complete = null,
      mode = 'real',
      nowMs = Date.now(),
    } = {}) {
      if (config?.enabled === false) return null

      const strategy = pickGapStrategy({ gapMs, previousGapMs, isSessionStart })
      if (strategy === 'none') return null

      if (strategy === 'short') {
        return {
          block: renderShortGapNote({ gapMs }),
          report: { strategy, gapMs, ms: 0, attempts: 0 },
        }
      }

      if (!complete) return { report: { strategy, gapMs, skipped: 'no-complete' } }

      const prompt = buildGapPrompt({
        nowMs,
        lastTurnAtMs: gapMs === null ? null : nowMs - gapMs,
        scene,
        chatTail,
        mode,
      })
      const startedAt = Date.now()
      let raw = ''
      let attempts = 0
      let firstEmpty = false
      let error = null
      try {
        const out = await complete({
          system: RECONCILE_SYSTEM,
          user: prompt,
          maxTokens: config.maxTokens ?? 3000,
          timeoutMs: config.timeoutMs ?? 20000,
          retry: config.retryOnEmpty !== false,
        })
        raw = typeof out === 'string' ? out : (out?.raw ?? '')
        attempts = typeof out === 'string' ? 1 : (out?.attempts ?? 1)
        firstEmpty = typeof out === 'object' && out?.firstEmpty === true
      } catch (err) {
        error = err?.message ?? String(err)
      }

      const parsed = error ? null : parseGapResult(raw)
      const decision = decideReconcile({ parsed })
      // 解析失败 / 空返回：什么都不注入（半截块比不加更糟）
      const block = parsed ? renderGapBlock({ gapMs, scene, parsed, decision, places }) : ''

      return {
        block,
        report: {
          strategy,
          gapMs,
          ms: Date.now() - startedAt,
          attempts,
          firstEmpty,
          error,
          raw: String(raw ?? '').slice(0, 4000),
          parsed,
          decision,
          block,
        },
      }
    },
  }
}
