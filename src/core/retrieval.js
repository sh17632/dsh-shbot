/**
 * 记忆检索：固定层 + 词法 + 向量 + 时间窗口 + 最近，RRF 融合后打分，
 * 再按 MMR 去冗余并截断到 token 预算。
 *
 * 纯函数：不读时钟、不发请求，向量由调用方传入。
 */
import { buildBm25 } from './bm25.js'
import { estimateTokens, jaccard } from './tokenize.js'
import { decayWeight, toMs } from './time.js'
import { cosine } from './vector.js'

function activeRecords(records, nowMs) {
  return records.filter((record) => {
    // 地点是独立模块管的，不参与记忆检索，否则会挤占 [她记得]
    if (record.kind === 'place') return false
    if (!record.validTo) return true
    const end = toMs(record.validTo)
    return Number.isFinite(end) && end > nowMs
  })
}

function sortByCreatedDesc(records) {
  return [...records].sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt))
}

/**
 * @param {{
 *   query: string,
 *   records: object[],
 *   config: object,
 *   nowMs?: number,
 *   queryVector?: number[] | null,
 *   window?: { from: number, to: number } | null,
 *   state?: object | null,
 * }} input
 * @returns {{ selected: object[], dropped: number, candidates: number }}
 */
export function retrieve({ query, records, config, nowMs = Date.now(), queryVector = null, window = null, state = null }) {
  const retrieval = config.retrieval
  const active = activeRecords(records, nowMs)
  if (active.length === 0) return { selected: [], dropped: 0, candidates: 0 }

  const byId = new Map(active.map((record) => [record.id, record]))
  const lists = []

  // 固定层：重要度达到阈值的永远参与竞争
  const pinned = [...active]
    .filter((record) => record.pinned === true || (record.importance ?? 0) >= retrieval.pinnedImportance)
    .sort((a, b) => (b.importance ?? 0) - (a.importance ?? 0))
    .slice(0, retrieval.pinnedLimit)
  if (pinned.length) lists.push(pinned.map((record) => record.id))

  // 词法
  const bm25 = buildBm25(active.map((record) => ({ id: record.id, text: `${record.text} ${(record.entities ?? []).join(' ')}` })))
  const lexical = bm25.search(query, { limit: retrieval.candidateLimit })
  const lexicalScores = new Map(lexical.map((hit) => [hit.id, hit.score]))
  if (lexical.length) lists.push(lexical.map((hit) => hit.id))

  // 向量
  const vectorScores = new Map()
  if (queryVector) {
    for (const record of active) {
      if (Array.isArray(record.embedding)) vectorScores.set(record.id, cosine(queryVector, record.embedding))
    }
    const top = [...vectorScores.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, retrieval.candidateLimit)
    if (top.length) lists.push(top.map(([id]) => id))
  }

  // 语义分做 min-max 归一化：原始余弦差异太小，会被时间/重要度淹没
  const semanticNorm = new Map()
  if (vectorScores.size > 0) {
    const values = [...vectorScores.values()]
    const min = Math.min(...values)
    const max = Math.max(...values)
    for (const [id, value] of vectorScores) {
      semanticNorm.set(id, max > min ? (value - min) / (max - min) : 0)
    }
  }

  // 时间窗口：查询里出现"上周/上个月"等
  if (window) {
    const inWindow = active
      .filter((record) => {
        const created = toMs(record.createdAt)
        return Number.isFinite(created) && created >= window.from && created < window.to
      })
      .sort((a, b) => toMs(a.createdAt) - toMs(b.createdAt)) // 窗口内按时间正序
      .slice(0, retrieval.candidateLimit)
    if (inWindow.length) lists.push(inWindow.map((record) => record.id))
  }

  // 最近
  const recent = sortByCreatedDesc(active).slice(0, retrieval.candidateLimit)
  if (recent.length) lists.push(recent.map((record) => record.id))

  // RRF 融合
  const rrf = new Map()
  lists.forEach((list) => {
    list.forEach((id, rank) => {
      rrf.set(id, (rrf.get(id) ?? 0) + 1 / (retrieval.rrfK + rank + 1))
    })
  })
  const maxRrf = Math.max(0, ...rrf.values()) || 1
  const maxLexical = Math.max(0, ...lexical.map((hit) => hit.score)) || 1

  const weights = retrieval.weights
  const moodSign = state
    ? (state.valence >= 0.25 ? 'positive' : state.valence <= -0.2 ? 'negative' : 'neutral')
    : 'neutral'
  const scored = [...rrf.keys()]
    .map((id) => byId.get(id))
    .filter(Boolean)
    .map((record) => {
      const semantic = semanticNorm.get(record.id) ?? 0
      const lexicalNorm = (lexicalScores.get(record.id) ?? 0) / maxLexical
      const ageDays = (nowMs - toMs(record.createdAt)) / 86_400_000
      const recency = decayWeight(ageDays, retrieval.recencyTauDays)
      const importance = record.importance ?? 0.5
      const rrfNorm = (rrf.get(record.id) ?? 0) / maxRrf
      const moodMatch = moodSign !== 'neutral' && record.mood === moodSign ? 1 : 0
      let dueBoost = 0
      if (record.kind === 'commitment' && record.dueAt) {
        const days = (Date.parse(record.dueAt) - nowMs) / 86_400_000
        if (Number.isFinite(days) && days >= 0 && days <= 7) dueBoost = 0.08
        else if (Number.isFinite(days) && days < 0 && days > -7) dueBoost = 0.04
      }
      const score =
        weights.semantic * semantic +
        weights.lexical * lexicalNorm +
        weights.recency * recency +
        weights.importance * importance +
        weights.rrf * rrfNorm +
        (weights.mood ?? 0) * moodMatch +
        dueBoost
      return {
        record,
        score,
        pinned: record.pinned === true || (record.importance ?? 0) >= retrieval.pinnedImportance,
        parts: { semantic, lexical: lexicalNorm, recency, importance, rrf: rrfNorm, mood: moodMatch },
      }
    })
    .sort((a, b) => b.score - a.score)

  // 选择：固定层先入，其余按 MMR 去冗余
  const selected = []
  let usedTokens = 0
  const budget = Math.min(retrieval.budgetTokens, config.injection.maxTokens)

  const take = (candidate) => {
    const cost = estimateTokens(candidate.record.text) + 6
    if (selected.length >= retrieval.topK) return false
    if (usedTokens + cost > budget) return false
    selected.push(candidate)
    usedTokens += cost
    return true
  }

  const pinnedSorted = scored.filter((candidate) => candidate.pinned)
  for (const candidate of pinnedSorted) take(candidate)

  const pool = scored.filter((candidate) => !candidate.pinned)
  while (pool.length > 0 && selected.length < retrieval.topK) {
    let bestIndex = -1
    let bestValue = -Infinity
    pool.forEach((candidate, index) => {
      const similarity = selected.length
        ? Math.max(...selected.map((picked) => jaccard(picked.record.text, candidate.record.text)))
        : 0
      const value = retrieval.mmrLambda * candidate.score - (1 - retrieval.mmrLambda) * similarity
      if (value > bestValue) {
        bestValue = value
        bestIndex = index
      }
    })
    if (bestIndex < 0) break
    const candidate = pool.splice(bestIndex, 1)[0]
    if (!take(candidate)) break
  }

  return { selected, dropped: Math.max(0, scored.length - selected.length), candidates: scored.length }
}
