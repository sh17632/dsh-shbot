/**
 * 对话逻辑体检：只读，不写任何状态。
 *
 * 检查的都是「结构性」问题，能用程序判定的：
 *   - [当前] 渲染时丢主语（「我一般不喜欢…」被渲染成「- 习惯：不喜欢…」）
 *   - 情绪标签落空（labelFor 没命中任何标签，用 defaultLabel 兜底）
 *   - 场景比最后一轮对话还旧（可能已过期）
 *   - 关系记录没有 entities（关系冲突时会被 fallback 成「你」）
 *   - 约定长期没有 dueAt（永远算未到期，每轮注入）
 *   - canon 与 fact 疑似相反（共享词 + 一侧多出否定）
 *
 * 「疑似相反」只做提示，不下定论：它靠共享 2-gram + 否定词位置判断，
 * 会有误报，所以标成 suspect。
 */
import { labelFor } from './emotion.js'
import { DEFAULTS } from './config.js'

const NEGATION = /[不没别未]/
const PUNCT = /[\s，。、；：？！,.;:?!「」『』“”"'（）()【】…—]/g

/** 常见「同一话题」的用词分组，用于在诊断里发现互相打架的两条记录。 */
const DEFAULT_TOPIC_GROUPS = [
  ['甜', '糖'],
  ['辣'],
  ['咸'],
  ['酸'],
  ['苦'],
  ['冰', '凉'],
  ['热', '烫'],
  ['咖啡'],
  ['酒'],
]

const NEGATED_PREFERENCE = /(不喜欢|不爱|不要|不喝|不吃|不点|讨厌|反感|拒绝)/
const POSITIVE_PREFERENCE = /(喜欢|爱喝|爱吃|爱点|要|喝|吃|点|买)/

function subjectOf(text) {
  return /^(用户|我|她|他|你)/.test(String(text ?? '').trim())
}

/** 记录渲染进 [当前] 时真正显示的文本。 */
function renderValue(record) {
  return String(record?.value || record?.text || '').trim()
}


function normalize(text) {
  return String(text ?? '').replace(PUNCT, '')
}

function bigrams(text) {
  const out = new Set()
  for (let index = 0; index < text.length - 1; index += 1) out.add(text.slice(index, index + 2))
  return out
}

/** 共享 2-gram 中，恰好一侧带否定的那个 —— 说明两边对同一件事表达相反。 */
function negatedSharedGram(a, b) {
  const common = [...bigrams(a)].filter((gram) => b.includes(gram))
  const hits = []
  for (const gram of common) {
    const atA = a.indexOf(gram)
    const atB = b.indexOf(gram)
    const negA = NEGATION.test(a[atA - 1] ?? '')
    const negB = NEGATION.test(b[atB - 1] ?? '')
    if (negA !== negB) hits.push({ gram, negA, negB })
  }
  return hits
}

/** 共享 2-gram 的个数，用于剔除只沾一个字面的误报。 */
function sharedCount(a, b) {
  let count = 0
  for (const gram of bigrams(a)) if (b.includes(gram)) count += 1
  return count
}

function ageDays(iso, now) {
  const at = Date.parse(iso ?? '')
  if (!Number.isFinite(at)) return null
  return Math.round((now - at) / 86_400_000)
}

/**
 * @param {{
 *   memories: object[],
 *   state?: object,
 *   scene?: object,
 *   recentTurns?: object[],
 *   config?: object,
 *   now?: number,
 *   staleCommitmentDays?: number,
 *   maxPairs?: number,
 * }} input
 */
import { sceneSnapshot } from './scene.js'

export function auditSession({
  memories = [],
  state = null,
  scene = null,
  recentTurns = [],
  character = null,
  config = DEFAULTS,
  now = Date.now(),
  staleCommitmentDays = 14,
  maxPairs = 20,
  topicGroups = DEFAULT_TOPIC_GROUPS,
} = {}) {
  const findings = []
  const active = memories.filter((record) => record && !record.validTo)

  // 1) 有主语的事实可能被渲染成无主语：主语完全判断不出来时才算问题
  const herNames = [character?.name].filter(Boolean)
  const userNames = [character?.playerName].filter(Boolean)
  for (const record of active) {
    if (record.kind !== 'fact' || !record.predicate || record.predicate === 'relation') continue
    if (record.subject === 'her' || record.subject === 'user') continue
    const body = String(record.text ?? '').replace(/^\[[^\]]*\]\s*/, '')
    const derived = /^(用户|你)/.test(body) ? 'user'
      : /^(我|她|本人)/.test(body) ? 'her'
        : herNames.some((name) => body.startsWith(name)) ? 'her'
          : userNames.some((name) => body.startsWith(name)) ? 'user'
            : null
    if (!derived) {
      findings.push({
        level: 'warn',
        code: 'current-no-subject',
        title: '事实没有主语，注入「当前」时看不出说的是谁',
        detail: `原文「${record.text}」→ 注入成「- ${record.predicate}：${renderValue(record)}」`,
      })
    }
  }

  // 2) 情绪标签落空：labelFor 没命中任何区间，落到 defaultLabel
  if (state && config?.emotion?.labels) {
    const label = labelFor(state, config)
    const isFallback = !label || label.id === 'neutral' || label.id === 'default'
    if (isFallback) {
      findings.push({
        level: 'warn',
        code: 'emotion-label-gap',
        title: '情绪标签落空，注入的「心情」是兜底值',
        detail:
          `valence=${Number(state.valence).toFixed(3)} arousal=${Number(state.arousal).toFixed(3)}` +
          ` → 没有任何标签区间覆盖，注入「${label?.label ?? config.emotion.defaultLabel}」`,
      })
    }
  }

  // 3) 场景比最后一轮对话还旧
  const lastTurnAt = Array.isArray(recentTurns) && recentTurns.length > 0
    ? Math.max(...recentTurns.map((turn) => Number(turn?.at) || 0))
    : 0
  if (scene?.updatedAt && lastTurnAt && lastTurnAt - Number(scene.updatedAt) >= 60_000) {
    const minutes = Math.round((lastTurnAt - Number(scene.updatedAt)) / 60000)
    const snapshot = sceneSnapshot(scene)
    findings.push({
      level: 'warn',
      code: 'scene-stale',
      title: '场景比最后一轮对话还旧，可能已经过期',
      detail: `scene 停在「${snapshot?.herPlace || snapshot?.herActivity || '（空）'}」，比最后一轮对话早 ${minutes} 分钟`,
    })
  }

  // 4) 关系记录没有 entities
  for (const record of active) {
    if (record.predicate !== 'relation') continue
    if (!Array.isArray(record.entities) || record.entities.filter(Boolean).length === 0) {
      findings.push({
        level: 'warn',
        code: 'relation-no-entities',
        title: '关系记录没有 entities',
        detail: `「${record.text}」→ 关系冲突时 entities 会 fallback 成「你」，可能把对方的关系记到用户头上`,
      })
    }
  }

  // 5) 约定长期没有 dueAt
  for (const record of active) {
    if (record.kind !== 'commitment') continue
    if (record.dueAt) continue
    const days = ageDays(record.createdAt ?? record.validFrom, now)
    if (days !== null && days >= staleCommitmentDays) {
      findings.push({
        level: 'info',
        code: 'commitment-aging',
        title: '约定一直是「未到期」，会每轮注入',
        detail: `「${record.text}」已 ${days} 天没有 dueAt`,
      })
    }
  }

  // 6) canon 与 fact 疑似相反：共享词 + 一侧带否定，或同一话题一正一反
  const canon = active.filter((record) => record.kind === 'canon')
  const facts = active.filter((record) => record.kind === 'fact')
  const pairs = []
  const seen = new Set()
  for (const left of canon) {
    for (const right of facts) {
      const a = normalize(left.text)
      const b = normalize(renderValue(right) || right.text)
      if (!a || !b) continue
      const key = `${left.text}||${right.text}`
      if (seen.has(key)) continue

      const hits = negatedSharedGram(a, b)
      // 共享词至少 3 个才判：只沾「喜欢」「更喜欢」这类高频词会大量误报
      if (hits.length > 0 && sharedCount(a, b) >= 3) {
        seen.add(key)
        pairs.push({
          level: 'warn',
          code: 'text-contradiction-suspect',
          title: '设定与事实疑似相反（共享词 + 一侧带否定）',
          detail: `设定「${left.text}」 vs 事实「${right.text}」，共享「${hits.map((hit) => hit.gram).join('、')}」`,
        })
      } else {
        const group = topicGroups.find(
          (words) => words.some((word) => a.includes(word)) && words.some((word) => b.includes(word)),
        )
        if (!group) continue
        const aNeg = NEGATED_PREFERENCE.test(a)
        const bNeg = NEGATED_PREFERENCE.test(b)
        if (aNeg === bNeg) continue
        const other = aNeg ? b : a
        if (!POSITIVE_PREFERENCE.test(other) || NEGATED_PREFERENCE.test(other)) continue
        seen.add(key)
        pairs.push({
          level: 'warn',
          code: 'topic-conflict-suspect',
          title: '同一话题一正一反，疑似自相矛盾',
          detail: `设定「${left.text}」 vs 事实「${right.text}」，话题「${group.join('/')}」`,
        })
      }
      if (pairs.length >= maxPairs) break
    }
    if (pairs.length >= maxPairs) break
  }
  findings.push(...pairs)

  // 7) 好感顶到上限
  const affectionMax = config?.emotion?.ranges?.affection?.[1]
  if (state && Number.isFinite(Number(state.affection)) && Number.isFinite(Number(affectionMax))) {
    if (Number(state.affection) >= Number(affectionMax)) {
      findings.push({
        level: 'info',
        code: 'affection-saturated',
        title: '好感顶在上限，已经没有区分度',
        detail: `affection=${state.affection}（上限 ${affectionMax}）`,
      })
    }
  }

  const order = { warn: 0, info: 1 }
  findings.sort((a, b) => (order[a.level] ?? 9) - (order[b.level] ?? 9))

  return {
    counts: {
      warn: findings.filter((item) => item.level === 'warn').length,
      info: findings.filter((item) => item.level === 'info').length,
      records: memories.length,
      active: active.length,
    },
    findings,
  }
}

export { NEGATION, bigrams, negatedSharedGram }
