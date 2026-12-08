/**
 * 好奇心：她心里欠着的问题。
 *
 * 不是"能不能问"的开关，而是一份会生长、会被消耗的清单。
 */

export const MAX_QUESTIONS = 8
export const MAX_AGE_MS = 7 * 86_400_000

export function normalizeQuestion(raw) {
  const about = String(raw?.about ?? '').trim().slice(0, 20)
  const question = String(raw?.question ?? '').trim().slice(0, 40)
  if (!about || !question) return null
  const salience = Number(raw?.salience)
  return {
    id: String(raw?.id ?? `q_${about}`),
    about,
    question,
    salience: Number.isFinite(salience) ? Math.min(1, Math.max(0, salience)) : 0.5,
    askedAt: Number(raw?.askedAt) || null,
    createdAt: Number(raw?.createdAt) || Date.now(),
  }
}

export function normalizeBacklog(raw) {
  const list = (Array.isArray(raw?.questions) ? raw.questions : [])
    .map((item) => normalizeQuestion(item))
    .filter(Boolean)
  // 同一件事只留一条，保留更早创建的那条
  const seen = new Set()
  const questions = []
  for (const item of list) {
    if (seen.has(item.about)) continue
    seen.add(item.about)
    questions.push(item)
  }
  return {
    version: 1,
    questions: questions.slice(0, MAX_QUESTIONS),
    updatedAt: Number(raw?.updatedAt) || Date.now(),
  }
}

/** 加一批问题：已存在的 about 不重复添加 */
export function addQuestions(backlog, items, nowMs = Date.now()) {
  const current = normalizeBacklog(backlog)
  const seen = new Set(current.questions.map((item) => item.about))
  const added = []
  for (const item of Array.isArray(items) ? items : []) {
    const question = normalizeQuestion({ ...item, createdAt: nowMs })
    if (!question || seen.has(question.about)) continue
    seen.add(question.about)
    added.push(question)
  }
  if (added.length === 0) return { backlog: current, added: [] }
  return {
    backlog: normalizeBacklog({
      questions: [...current.questions, ...added].slice(-MAX_QUESTIONS),
      updatedAt: nowMs,
    }),
    added,
  }
}

/** 太久没问、或者已经问过很久的，丢掉 */
export function pruneQuestions(backlog, nowMs = Date.now()) {
  const current = normalizeBacklog(backlog)
  const kept = current.questions.filter((item) => {
    if (nowMs - item.createdAt > MAX_AGE_MS) return false
    return true
  })
  return { ...current, questions: kept }
}

/**
 * 挑一条现在能问的。
 * 优先和这句话相关（about 里的字出现在用户这句话里），否则挑最重要的那条。
 */
export function pickQuestion(backlog, text = '', nowMs = Date.now(), { idleTurns = 0 } = {}) {
  const current = normalizeBacklog(backlog)
  const body = String(text ?? '')
  const ready = current.questions.filter((item) => {
    // 刚问过、还没回答的不再重复问
    if (item.askedAt && nowMs - item.askedAt < 10 * 60_000) return false
    return true
  })
  if (ready.length === 0) return null

  const related = ready.filter((item) => body.includes(item.about))
  if (related.length > 0) {
    return related.sort((a, b) => b.salience - a.salience)[0]
  }
  // 话题不相关：只有闲了几轮才主动挑一条
  if (idleTurns < 2) return null
  return [...ready].sort((a, b) => b.salience - a.salience)[0]
}

/** 她说出问句之后，把对应的那条标记成"问过了" */
export function markAsked(backlog, question, nowMs = Date.now()) {
  const current = normalizeBacklog(backlog)
  if (!question) return current
  return {
    ...current,
    questions: current.questions.map((item) => (item.id === question.id
      ? { ...item, askedAt: nowMs }
      : item)),
    updatedAt: nowMs,
  }
}
