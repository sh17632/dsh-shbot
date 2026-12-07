/**
 * 渲染 [这个地方]：先给目录，再给当前这一处，细节按相关度挑几条。
 *
 * 预算优先保目录——她得知道这层有什么、能往哪走；
 * 细节宁可少给，也不要一次塞满。
 */

/** 粗略估算：中文按字算，一个 token ≈ 一个字。 */
function cost(text) {
  return String(text ?? '').length
}

/**
 * @param {{
 *   place: object, detail?: string, places?: object[],
 *   limits?: { maxChars?: number, maxParts?: number, maxFacts?: number },
 * }} input
 */
export function renderPlaceBlock({ place = null, detail = '', places = [], limits = {} } = {}) {
  if (!place?.name) return ''
  const maxChars = Number(limits.maxChars ?? 120)
  const maxParts = Number(limits.maxParts ?? 6)
  const maxFacts = Number(limits.maxFacts ?? 3)

  // 地点可能是商场里的一家店：把祖先链一起渲染成「星海商场（张记面馆）」
  const byId = new Map((Array.isArray(places) ? places : []).map((item) => [item.id, item]))
  const chain = []
  const seen = new Set()
  let cursor = place
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id)
    chain.unshift(cursor)
    cursor = cursor.parent ? byId.get(cursor.parent) : null
  }

  const lines = ['[这个地方]']
  // 子地名里已经含父地名时不再重复（「星海商场四楼」不要写成「星海商场（星海商场四楼）」）
  const names = chain.map((item) => item.name)
  const nested = names.reduce((acc, name) => {
    const last = acc[acc.length - 1]
    if (last && name.startsWith(last)) acc[acc.length - 1] = name
    else acc.push(name)
    return acc
  }, [])
  const whereParts = detail && !nested[nested.length - 1]?.includes(detail) ? [...nested, detail] : nested
  const where = whereParts.length > 1 ? `${whereParts[0]}（${whereParts.slice(1).join('，')}）` : (whereParts[0] ?? '')
  lines.push(`- 你在：${where}`)

  // 目录：祖先的结构 + 当前这一处的子地点
  const children = [...byId.values()]
    .filter((item) => item.parent === place.id)
    .map((item) => item.name)
    .filter(Boolean)
  const partNames = [
    ...chain.flatMap((item) => (Array.isArray(item.parts) ? item.parts.map((part) => part.name) : [])),
    ...children,
  ].filter(Boolean)
  const uniqueParts = [...new Set(partNames)]
  if (uniqueParts.length > 0) {
    const shown = uniqueParts.slice(0, maxParts)
    const rest = uniqueParts.length - shown.length
    lines.push(`- 这里有：${shown.join('、')}${rest > 0 ? ` 等 ${uniqueParts.length} 处` : ''}`)
  }

  // 当前这一处自己的描述
  if (detail) {
    const own = chain
      .flatMap((item) => (Array.isArray(item.parts) ? item.parts : []))
      .find((part) => part.name === detail)
    if (own?.detail) lines.push(`- ${own.name}：${own.detail}`)
  }

  // 细节：当前这一处优先，其次祖先
  const facts = [
    ...(Array.isArray(place.facts) ? place.facts : []),
    ...chain.slice(0, -1).flatMap((item) => (Array.isArray(item.facts) ? item.facts : [])),
  ].filter((fact) => fact?.text)
  for (const fact of facts.slice(-maxFacts)) {
    if (cost(lines.join('\n')) >= maxChars) break
    const line = `- ${fact.text}`
    if (cost(lines.join('\n')) + cost(line) > maxChars) break
    lines.push(line)
  }

  const text = lines.join('\n')
  return cost(text) > maxChars ? lines.slice(0, 2).join('\n') : text
}
