/**
 * 极简模块注册表。
 *
 * 只做三件事：按顺序问每个模块「这轮要注入什么 / 要写什么 / 这条设定收不收」，
 * 把结果收集起来交给 runtime。模块自己不写盘、不调模型，全部通过返回值表达。
 *
 * 故意不引入事件总线：现在只有一个宿主，先把契约定稳，等第二个模块要进来再谈订阅。
 */

/**
 * @param {Array<{meta?: object, onTurnBefore?: Function, onSceneChanged?: Function, onCanonClaim?: Function}>} modules
 */
export function createRegistry(modules = []) {
  const list = (Array.isArray(modules) ? modules : []).filter(Boolean)

  const safe = async (fn, ctx, fallback) => {
    try {
      return await fn(ctx)
    } catch {
      return fallback
    }
  }

  return {
    list: () => list.map((module) => module.meta?.id ?? 'unknown'),

    /**
     * 回复前：收集注入块（按 order 排序）+ 模块想表达的写入/事件意图。
     * 模块只给意图，真正落盘和改场景由 runtime 统一做。
     */
    async turnBefore(ctx) {
      const blocks = []
      const events = []
      const writes = []
      for (const module of list) {
        if (typeof module.onTurnBefore !== 'function') continue
        // 每个模块只拿到自己那一段配置
        const scoped = {
          ...ctx,
          config: ctx?.config?.[module.meta?.configKey] ?? ctx?.config ?? {},
        }
        const out = await safe(module.onTurnBefore.bind(module), scoped, null)
        if (out?.report && typeof ctx?.report === 'function') ctx.report(module.meta?.id ?? 'unknown', out.report)
        if (Array.isArray(out?.events)) events.push(...out.events)
        if (Array.isArray(out?.writes)) writes.push(...out.writes)
        const text = typeof out?.block === 'string' ? out.block.trim() : ''
        if (!text) continue
        blocks.push({
          id: module.meta?.inject?.id ?? module.meta?.id ?? 'block',
          order: Number(module.meta?.inject?.order ?? 500),
          position: module.meta?.inject?.position ?? 'after-now',
          text,
        })
      }
      return { blocks: blocks.sort((a, b) => a.order - b.order), events, writes }
    },

    /** 回复之后：完成/落库类意图（比如日程项做完要写一条事件） */
    async turnAfter(ctx) {
      const events = []
      const writes = []
      for (const module of list) {
        if (typeof module.onTurnAfter !== 'function') continue
        const scoped = {
          ...ctx,
          config: ctx?.config?.[module.meta?.configKey] ?? ctx?.config ?? {},
        }
        const out = await safe(module.onTurnAfter.bind(module), scoped, null)
        if (out?.report && typeof ctx?.report === 'function') ctx.report(module.meta?.id ?? 'unknown', out.report)
        if (Array.isArray(out?.events)) events.push(...out.events)
        if (Array.isArray(out?.writes)) writes.push(...out.writes)
      }
      return { events, writes }
    },

    /** 场景变了：收集写入意图 */
    async sceneChanged(ctx) {
      const writes = []
      for (const module of list) {
        if (typeof module.onSceneChanged !== 'function') continue
        const out = await safe(module.onSceneChanged.bind(module), ctx, null)
        if (Array.isArray(out?.writes)) writes.push(...out.writes)
      }
      return writes
    },

    /** 空间细节：收集写入意图 */
    async placeDetails(ctx) {
      const writes = []
      for (const module of list) {
        if (typeof module.onPlaceDetails !== 'function') continue
        const out = await safe(module.onPlaceDetails.bind(module), ctx, null)
        if (Array.isArray(out?.writes)) writes.push(...out.writes)
      }
      return writes
    },

    /** 设定抽出来了：收集「收不收」的决定 */
    async canonClaim(ctx) {
      const decisions = []
      for (const module of list) {
        if (typeof module.onCanonClaim !== 'function') continue
        const out = await safe(module.onCanonClaim.bind(module), ctx, null)
        if (out) decisions.push({ module: module.meta?.id ?? 'unknown', ...out })
      }
      return decisions
    },
  }
}

/** 把收集到的块拼成一段文本，块之间空一行。 */
export function renderBlocks(blocks) {
  return (Array.isArray(blocks) ? blocks : [])
    .map((block) => String(block?.text ?? '').trim())
    .filter(Boolean)
    .join('\n\n')
}
