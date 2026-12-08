/**
 * 空白时间对齐器（归纳器的 B 部分）。
 *
 * 场景：上次聊天是 19:30，现在 22:19，中间一句话都没有。
 * 它要回答的是「这几个小时可能发生了什么」，而不是「编一段剧情」。
 *
 * 三种结论，按危险程度从低到高：
 *   none  —— 推不出来，只告诉她隔了多久
 *   low   —— 有多个可能，注入「无法确定」，让她问一句
 *   high  —— 唯一必然（店关门、电影散场、夜深了），才允许改场景
 *
 * 设计约束（为了能测）：
 *   1. 时间一律从参数进，函数内部不读 Date.now()
 *   2. 解析和决策都是纯函数，可以喂字符串单测
 *   3. 只有 confidence === 'high' 才会产出 advance
 */

import { placeDisplayName, sceneSnapshot } from './scene.js'

const MAX_TEXT = 20
const MAX_ITEMS = 3

const SYSTEM = '你是时间对齐器。只输出 JSON，不要解释。'

export const RECONCILE_SYSTEM = SYSTEM

const RULES = [
  '- 你的任务是判断：从「上次说话」到「现在」这段时间里，双方的状态可能变成了什么。',
  '- 不要说「大概」「也许」这种修饰，用 confidence 字段表达把握。',
  '- confidence=high 只用在**唯一可能**的情况：片长给定且必然散场、跨夜到第二天早上。',
  '- confidence=low 用在有 2~3 个说得通的可能时：可能还在原地，也可能已经回家。',
  '- confidence=none 用在完全没有线索时。',
  '- **没有 [已知时间锚] 时，不许说「已闭馆」「已打烊」「已关门」「已下班」**——那是编出来的事实。',
  '  只能写「大概已经结束了」「应该不会待这么久」，而且不许据此删计划。',
  '- clearNext 只填**已经确定做完**的计划（片长和开场时间都给了、或者对话里明说结束了）。',
  '- **certainGone=true**：能确定「人已经不在上次那个地方」，但不知道去了哪（比如吃面不可能持续两个半小时）。这时 place/activity 留空，用 possible 写可能去哪。',
  '- possible 写 1~3 个可能状态，每个是 {"place":"在哪","activity":"在做什么"}；只知道大概方向就只写 place。',
  '- 不要编剧情：只推「必然发生的」，不推「可能发生的选择」，比如不要推测去吃了夜宵。',
  '- 如果 [在场] 里有多个人，先想清楚这些人还在不在场：说了「送某人回家」，那人很可能已经不在。',
  '- note 里不要写具体小时数（容易算错），只说理由，比如「吃面不会持续这么久」。',
  '- 拿不准就宁可 low 或 none，不要 high。',
]

/**
 * 构建对齐器提示词。
 * @param {{
 *   nowMs: number, lastTurnAtMs: number|null,
 *   scene: object|null, chatTail?: string[], anchors?: string[],
 *   mode?: 'real'|'narrative',
 * }} input
 */
export function buildGapPrompt({ nowMs, lastTurnAtMs = null, scene = null, chatTail = [], anchors = [], mode = 'real' } = {}) {
  const gapMs = lastTurnAtMs ? Math.max(0, nowMs - lastTurnAtMs) : null
  const snap = sceneSnapshot(scene)
  const together = snap.together
  const present = [snap.her, snap.him, ...snap.others].filter(Boolean)
  const current = together
    ? (snap.herActivity ? `在${snap.herPlace || '某处'}，${snap.herActivity}` : (snap.herPlace ? `在${snap.herPlace}` : '不知道'))
    : `角色${snap.herPlace ? `在${snap.herPlace}` : '不知道在哪'}${snap.herActivity ? `，${snap.herActivity}` : ''}；他${snap.himPlace ? `在${snap.himPlace}` : '不知道在哪'}`
  const nextList = snap.next
  const anchorList = (Array.isArray(anchors) ? anchors : []).map((item) => String(item ?? '').trim()).filter(Boolean).slice(0, 4)

  const lines = [
    `[现在] ${formatClock(nowMs)}`,
    `[上次说话] ${lastTurnAtMs ? formatClock(lastTurnAtMs) : '没有记录'}（距现在 ${formatGap(gapMs)}）`,
    present.length ? `[在场] ${present.join('、')}` : '',
    // 分开时，场景记的是她这边的情况，他在哪本来就不知道
    together ? `[上次状态] ${current}` : `[上次状态] ${current}（角色这边；用户当时在哪你不知道）`,
    nextList.length ? `[未完成计划] ${nextList.join('；')}` : '[未完成计划] 无',
    // 记忆里的绝对时刻（「五点半那场，片长两小时」）——没有它就只能靠常识蒙
    anchorList.length ? `[已知时间锚]\n${anchorList.map((item) => `- ${item}`).join('\n')}` : '',
    mode === 'narrative'
      ? '[时间模式] 叙事模式：只要不是必然发生的，就不要推进，留给对话决定'
      : '[时间模式] 真实时钟：到点必然发生的事必须推出来',
    chatTail.length ? `[中间之前的对话片段]\n${chatTail.join('\n')}` : '',
    '',
    '输出 JSON：',
    '{"confidence":"high|low|none","certainGone":false,"place":"","activity":"","clearNext":[],"possible":[{"place":"","activity":""}],"note":"一句话"}',
    '',
    '规则：',
    ...RULES,
  ].filter((line) => line !== '')

  return lines.join('\n')
}

/** 数字化的时长 → 人话（和判断器里的口径保持一致）。 */
export function formatGap(gapMs) {
  if (gapMs === null || gapMs === undefined) return '刚聊过'
  const value = Math.max(0, Number(gapMs) || 0)
  if (value < 60_000) return '刚刚'
  if (value < 3_600_000) return `${Math.round(value / 60_000)} 分钟前`
  if (value < 86_400_000) return `${Math.round(value / 3_600_000)} 小时前`
  return `${Math.round(value / 86_400_000)} 天前`
}

function formatClock(ms) {
  const date = new Date(Number(ms) || 0)
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * 场景过没过期：隔得久了，[现在] 只是上次的估计，
 * 这时候用户说什么就该以他为准，不许拿场景顶嘴。
 * 抽成纯函数是为了能直接断言这条保底逻辑。
 */
export function trustUserOverScene({ gapMs = null, staleAfterMs = 20 * 60_000 } = {}) {
  if (gapMs === null || gapMs === undefined) return false
  return Math.max(0, Number(gapMs) || 0) >= staleAfterMs
}

/**
 * 按空档长短决定走哪条路：
 *   none      < 2 分钟，或这是「连续对话里的停顿」（上一轮之前也在聊）
 *   short     2~20 分钟且确实断过，只加一行提示，不调模型
 *   reconcile ≥ 20 分钟，调对齐器推演
 *
 * 为什么要看 previousGapMs：连续聊天时每句之间本来就有几分钟间隔，
 * 那种停顿不需要提示「中间没有对话」，否则每轮都在说废话。
 * 只有「上一轮之前也已经断过」才算真的空白。
 *
 * 实测 12 分钟空档被模型判成「已经进屋换鞋」——电梯上楼十几分钟完全正常，
 * 这种量级的推断不如直接承认没把握，所以短空档不调模型。
 */
export function pickGapStrategy({
  gapMs = null,
  previousGapMs = null,
  isSessionStart = false,
  shortBelowMs = 2 * 60_000,
  reconcileAfterMs = 20 * 60_000,
  // 上一轮之前的间隔小于这个值，就认为在连续对话中
  activeWindowMs = 5 * 60_000,
} = {}) {
  if (gapMs === null || gapMs === undefined) return 'none'
  const value = Math.max(0, Number(gapMs) || 0)
  if (value < shortBelowMs) return 'none'
  if (value >= reconcileAfterMs) return 'reconcile'
  // 2~20 分钟：只有「真的断过」才提示
  const wasActive = !isSessionStart
    && previousGapMs !== null && previousGapMs !== undefined
    && Number(previousGapMs) < activeWindowMs
  if (wasActive) return 'none'
  return 'short'
}

/**
 * 短空档的提示：**只加一行**，原来的场景（地点/正在/接下来）照旧保留。
 * 放在 [现在] 块的最前面，用来提醒「这中间没有对话」。
 */
export function renderShortGapNote({ gapMs = null } = {}) {
  return `- 距上一条：${formatGap(gapMs)}（中间没有对话，状态可能没变，以他说的为准）`
}

/**
 * 主动提议：隔得久了，她该往前推一格——但**不能提已经过期的计划**。
 *
 * 分两种：
 *   空档 20~60 分钟：计划还成立，提「下一步走不走」
 *   空档 >= 60 分钟：计划大概率已经做完，再问「要不要打车」就蠢了；
 *                    改成顺着「现在可能在的地方」起话题，把话往下带
 *
 * 提议只能来自计划或对齐器给出的可能状态，不能凭空想。
 * 限制：scene 是共同场景，没有「她在哪 / 你在哪」的区分，所以她只能提，不能自己先走。
 */
export function buildInitiativeHint({
  gapMs = null,
  next = [],
  clearNext = [],
  possible = [],
  alreadyProposed = [],
  together = true,
  reconcileAfterMs = 20 * 60_000,
  // 超过这个时长，原计划视为「大概率已经做过」
  expireAfterMs = 60 * 60_000,
} = {}) {
  if (gapMs === null || gapMs === undefined) return ''
  const gap = Math.max(0, Number(gapMs) || 0)
  if (gap < reconcileAfterMs) return ''

  const done = new Set(
    [...(Array.isArray(clearNext) ? clearNext : []), ...(Array.isArray(alreadyProposed) ? alreadyProposed : [])]
      .map((item) => String(item ?? '').trim())
      .filter(Boolean),
  )
  const pending = (Array.isArray(next) ? next : [])
    .map((item) => String(item ?? '').trim())
    .filter((item) => item && !done.has(item))
  const likely = describePossible(possible)

  if (gap >= expireAfterMs) {
    // 本来就没有计划，就别说「原计划大概已经做过了」
    if (!Array.isArray(next) || next.length === 0) return ''
    // 计划过期：别再问旧计划，改成顺着现状起话题
    if (together) {
      // 在一起时，可能的状态上面已经写过一次了，这里不重复
      return '- 这几个小时里，原计划大概已经做过了，别再问他这个；自然地把话往下带'
    }
    return likely
      ? `- 这几个小时里，原计划大概已经做过了，别再问他这个；他现在大概${likely}，顺着这个问一句，把话往下带`
      : '- 这几个小时里，原计划大概已经做过了，别再问他这个；顺着他的情况问一句，把话往下带'
  }

  if (pending.length === 0) return ''
  return together
    ? `- 计划里还有「${pending[0]}」没做；你可以主动提一句下一步，自然地带他去做`
    : `- 计划里还有「${pending[0]}」没做；你可以主动提一句下一步（等他一起，别自己先走）`
}

function asText(value, max = MAX_TEXT) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function asList(value, max = MAX_ITEMS) {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean)
    .slice(0, max)
}

/** 可能状态：接受 {place, activity} 对象，也接受纯文本（退化成 place）。 */
function asPossible(value, max = MAX_ITEMS) {
  if (!Array.isArray(value)) return []
  const out = []
  for (const item of value) {
    if (item && typeof item === 'object') {
      const place = asText(item.place)
      const activity = asText(item.activity)
      if (place || activity) out.push({ place, activity })
    } else if (typeof item === 'string' && item.trim()) {
      out.push({ place: item.trim().slice(0, MAX_TEXT), activity: '' })
    }
    if (out.length >= max) break
  }
  return out
}

function parseJson(raw) {
  let text = String(raw ?? '').trim()
  if (!text) return null
  // 模型常带 ```json 围栏
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced) text = fenced[1].trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
}

/**
 * 解析对齐器输出。任何字段缺失都退化成安全值（confidence 默认 none）。
 */
export function parseGapResult(raw) {
  const data = parseJson(raw)
  if (!data || typeof data !== 'object') return null
  const confidence = data.confidence === 'high' || data.confidence === 'low' || data.confidence === 'none'
    ? data.confidence
    : 'none'
  return {
    confidence,
    place: asText(data.place),
    activity: asText(data.activity),
    clearNext: asList(data.clearNext),
    // possible = 可能的状态；options 是旧字段，兼容成同一份数据
    possible: asPossible(data.possible ?? data.options),
    certainGone: data.certainGone === true,
    note: asText(data.note, 80),
  }
}

/**
 * 决策：把解析结果翻译成「要不要动场景、要不要注入可能性」。
 * 这是纯函数，也是单测的重点——模型判断得对不对另说，这里的行为必须稳定。
 */
export function decideReconcile({ parsed } = {}) {
  if (!parsed) {
    return { advance: null, inject: 'none', reason: 'parse-failed' }
  }
  if (parsed.confidence === 'high') {
    const advance = {}
    if (parsed.place) advance.place = parsed.place
    if (parsed.activity) advance.activity = parsed.activity
    if (Object.keys(advance).length === 0) {
      // 只有 clearNext、没有「人在哪」：不推进。
      // 实测「展厅已过闭馆时间 → 删掉看展」就是纯靠编出来的营业时间，
      // 删计划必须伴随「人确实到了别处」。
      return { advance: null, inject: 'gap-only', reason: parsed.clearNext.length ? 'clear-without-move' : 'high-without-patch' }
    }
    if (parsed.clearNext.length) advance.clearNext = parsed.clearNext
    return { advance, inject: null, reason: 'confident' }
  }
  // 确定不在原地，但不知道去了哪：不改场景，只说「肯定走了」+ 可能性
  if (parsed.certainGone) {
    return { advance: null, inject: 'gone', reason: 'certain-gone' }
  }
  if (parsed.confidence === 'low') {
    return {
      advance: null,
      inject: 'uncertain',
      reason: parsed.possible.length ? 'ambiguous' : 'ambiguous-no-options',
    }
  }
  return { advance: null, inject: 'gap-only', reason: 'unknown' }
}

/** 把一条可能状态拼成人话：避免「家，已到家休息」这种重复。 */
function phraseOf(item) {
  const place = String(item?.place ?? '').trim()
  const activity = String(item?.activity ?? '').trim()
  // 「家里」和「家」算同一处，别因为一个字差别就拼出「在家里已到家休息」
  const bare = place.replace(/[里中内外上下附近边]$/u, '')
  if (activity && place) {
    if (activity.includes(place) || (bare && activity.includes(bare))) return activity
    // 反过来：地点里已经包含了这件事（「送大肥鱼回家的路上」+「送大肥鱼回家」）
    if (place.includes(activity)) return /^(在|还|已|刚|正|仍)/.test(place) ? place : `在${place}`
    // 拼起来太长就别硬拼，activity 通常信息量更大
    if (place.length + activity.length >= 12) return activity
    return `在${place}${activity}`
  }
  if (activity) return activity
  if (!place) return ''
  // 「还在影院」「已经到家」这种自带方位的，不再加「在」
  return /^(在|还|已|刚|正|仍)/.test(place) ? place : `在${place}`
}

function describePossible(possible) {
  // 最多描述两条：三条会拼成一句很长的串，读起来累
  const list = (Array.isArray(possible) ? possible : []).map(phraseOf).filter(Boolean).slice(0, 2)
  if (list.length === 0) return ''
  if (list.length === 1) return list[0]
  return list.join('，也可能')
}

/**
 * 渲染注入里的 [时间] 块。advance 为 null 时只描述间隔与可能性，不写死地点。
 * @param {{ gapMs: number|null, scene: object|null, parsed: object, decision: object }} input
 */
export function renderGapBlock({ gapMs = null, scene = null, parsed = null, decision = null, places = [] } = {}) {
  const lines = [`- 距上一条：${formatGap(gapMs)}`]
  const snap = sceneSnapshot(scene)
  const placeText = placeDisplayName(snap.herPlace, places)
  const place = placeText ? `在${placeText}` : ''
  const activity = snap.herActivity
  const together = snap.together
  const sceneLabel = together ? '上次' : '上次（角色这边）'
  if (place || activity) lines.push(`- ${sceneLabel}：${[place, activity].filter(Boolean).join('，')}`)
  const nextList = snap.next
  if (nextList.length) lines.push(`- 原计划：${nextList.join('；')}`)

  const possible = describePossible(parsed?.possible)

  // 在一起时，那段时间她也在场：不能问「你在哪」，要顺着接下去
  if (together) {
    if (decision?.inject === 'gone' || decision?.inject === 'uncertain') {
      lines.push('- 你们当时是在一起的，这中间你也经历了，别问他「你在哪」「你回去了吗」')
      lines.push(possible
        ? `- 现在大概${possible}；顺着这个往下说，他说得不一样就跟着改`
        : '- 顺着最可能的发展往下说，他说得不一样就跟着改')
    } else if (decision?.inject === 'gap-only') {
      lines.push('- 中间没有对话，你们一直在一起，接着往下说就行')
    }
  } else if (decision?.inject === 'gone') {
    lines.push(`- 中间没有对话，但肯定已经不在${snap.herPlace || '原来的地方'}了`)
    if (possible) lines.push(`- 可能${possible}`)
    lines.push('- 他具体在哪你不知道，别替他编')
  } else if (decision?.inject === 'uncertain') {
    lines.push(possible ? `- 中间没有对话，无法确定现在在哪儿：可能${possible}` : '- 中间没有对话，无法确定现在在哪儿')
    lines.push('- 拿不准就问一句，不要替他决定')
  } else if (decision?.inject === 'gap-only') {
    lines.push('- 中间没有对话，只知道隔了这么久')
  }

  // 隔得久又有计划时，允许她往前推一格（计划过期就改成顺着现状起话题）
  const initiative = buildInitiativeHint({
    gapMs,
    next: nextList,
    clearNext: parsed?.clearNext,
    possible: parsed?.possible,
    together,
  })
  if (initiative) lines.push(initiative)

  return lines.join('\n')
}
