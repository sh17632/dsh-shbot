/**
 * 地点写入决策：新细节收不收。
 *
 * 和 canon 同一套原则：
 *   - 她编的（imagination）可以改口
 *   - 确认过的（confirmed）要等用户点头
 *   - 完全重复的直接跳过
 */

function normalize(text) {
  return String(text ?? '').trim()
}

/**
 * @param {{ place?: object, fact?: { text: string, origin?: string } }} input
 * @returns {{ action: 'write'|'pending'|'skip', reason: string }}
 */
export function decidePlaceFact({ place = null, fact = null } = {}) {
  const text = normalize(fact?.text)
  if (!text) return { action: 'skip', reason: 'empty' }
  if (!place) return { action: 'write', reason: 'new-place' }

  const existing = (Array.isArray(place.facts) ? place.facts : []).filter((item) => item?.text)
  if (existing.some((item) => item.text === text)) {
    return { action: 'skip', reason: 'duplicate' }
  }
  // 已有同一处、只是措辞不同：她编的可以直接改，确认过的要问
  const origin = fact?.origin === 'confirmed' ? 'confirmed' : 'imagination'
  if (origin === 'confirmed' || place.origin === 'confirmed') {
    return { action: 'pending', reason: 'confirmed-place' }
  }
  return { action: 'write', reason: 'imagination' }
}

/**
 * 该不该为这个名字建地点条目。
 *
 * 只有「真的去了 / 真的提到了具体场所」才建：
 *   - 场景 move 的目标：建
 *   - 对话里点到的名字：建，但 refCount 从 1 起，注入时降权
 *   - 纯方位词（外面、路上、某处）：不建
 */
const VAGUE = new Set(['外面', '路上', '某处', '这里', '那里', '远处', '附近', '门口', '楼下', '楼上'])

export function shouldCreatePlace(name) {
  const body = normalize(name)
  if (!body) return false
  // 「家」「学校」这种单字地名是合法的，只挡纯方位词
  if (VAGUE.has(body)) return false
  return true
}
