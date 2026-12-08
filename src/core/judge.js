/**
 * 回复判断（planner v2）：只判断“怎么回”，不写台词。
 *
 * 输出：
 * - mode：answer / react / ask / share / deflect
 * - length / lines：结构
 * - search：要不要先联网
 * - share 时给 topic（要分享的事），过渡交给正文
 *
 * 角色差异仍然来自人设、示例、记忆，这里只做通用判断。
 */

const MODES = ['answer', 'react', 'ask', 'share', 'deflect']
const LENGTHS = ['tiny', 'short', 'normal', 'long']
const DEMANDS = ['high', 'some', 'none']
const ASK_LEVELS = ['none', 'one', 'ok']
const SCENES = ['together', 'remote', 'unknown']
const WILLINGNESS = ['high', 'normal', 'low']

export function buildJudgePrompt({ userText, posture, recentReplies = [], candidates = [], history = [], signals = {}, peers = [], inbound = null, situation = '', sceneText = '' }) {
  const lines = [
    '判断这一轮该怎么回。只输出 JSON，不要写台词。',
    '',
    '规则：',
    '- 用户在问实时信息（价格、新闻、天气、赛事、股价），或你不确定的具体事实 → search: true',
    '- 用户只是表达情绪、开玩笑、发得很短 → mode: react',
    '- 用户在问事实 → mode: answer',
    '- 上一轮已经追问过 → 不要连续 ask',
    '- 如果用户这句话和最近对话里角色说过的事实矛盾，或明显在纠正一个正确信息 → conflict: true，并在 conflictWith 写一句冲突点',
    '- 用户说的地点、在场的人、正在做的事，如果和 [现在] 明显不一致 → conflict: true，conflictWith 写清分歧（例如“他说在博物馆，实际在奶茶店”）',
    '- 但如果 [信号] 里「距上一条」超过 20 分钟，[现在] 只是上次的估计、早就可能变了：用户说什么就以用户为准，不要拿 [现在] 反驳',
    '- 不要因为用户语气强硬就默认接受；拿不准时 conflict: false',
    '- 用户让你去问/联系另一个角色 → contact: {to, message}；否则 contact: null',
    '- contact.message 用你自己的身份写给对方；不要替用户自称，用户说“我…”时转成“他让我告诉你…”',
    '- 这条消息来自另一个角色 → replyTo: 发件人 label；如果对方只是附和、确认或道别，不填 replyTo',
    '- 判断 scene：最近几轮在同一空间（摸/抱/在身边）→ together；明确异地/电话/发消息 → remote；拿不准 → unknown',
    '- 判断 ask（本轮能不能提问）：用户只是附和、上一轮已问过、在收尾 → none；需要澄清关键信息 → one；正常 → ok',
    '- 例：用户让你转告「我很想你」→ message 写「用户说很想你」，不要写成「我很想你」',
    '- 双方在道别、收尾，或连续两轮只是「嗯/好」→ closing: true',
    '- 判断 demand（把这件事回答清楚需要多少信息）：',
    '  一个事实、数值、选择 → some；需要原因、步骤、对比、取舍 → high；只是附和、表情 → none',
    '  如果上一轮角色回得很短，而用户又在追问同一件事 → high（这是对话修复，不是看用词）',
    '- 判断 willingness（角色此刻想不想多说）：',
    '  看姿态：话多/兴奋 → high；平静 → normal；低落/没力气 → low',
    '- mode 为 share 时，topic 写要分享的事（≤20 字）；',
    '  过渡交给正文，不要用「对了」「话说」「说起来」这类万能过渡直接换话题。',
    '- mode 不是 share 时，topic 留空。',
    '',
    `当前姿态：energy=${posture?.energy ?? 'mid'}，warmth=${posture?.warmth ?? 'neutral'}，talk=${posture?.talk ?? 'normal'}`,
    recentReplies.length ? `上一轮角色回复：${recentReplies[recentReplies.length - 1]} 字` : '',
    history.length ? `[最近对话]\n${history.map((item) => `${item.role === 'her' ? '角色' : '用户'}：${item.text}`).join('\n')}` : '',
    signals.lastWasQuestion !== undefined ? `[信号]\n上一轮角色提问：${signals.lastWasQuestion ? '是' : '否'}\n距上一条：${signals.gapText ?? '刚聊过'}` : '',
    sceneText ? `[现在]\n${sceneText}` : '',
    candidates.length ? `可选素材（用编号）：\n${candidates.map((item, index) => `${index}. ${item.text}`).join('\n')}` : '',
    inbound ? `这条消息来自「${inbound.fromLabel}」` : '',
    peers.length ? `可联系的角色：${peers.map((peer) => peer.label).join('、')}` : '',
    `用户：${userText}`,
    '',
    '输出格式（必须包含 demand 和 willingness，不要输出 length）：',
    '{"mode":"answer","demand":"some","willingness":"normal","search":false,"closing":false,"conflict":false,"conflictWith":"","ask":"one","scene":"unknown","contact":null,"replyTo":"","topic":"","anchor":-1,"reason":"≤10字"}',
  ]
  return lines.filter(Boolean).join('\n')
}

export function parseJudge(raw) {
  const text = String(raw ?? '')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let data
  try {
    data = JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
  if (!data || typeof data !== 'object') return null
  const mode = MODES.includes(data.mode) ? data.mode : 'answer'
  const legacy = !DEMANDS.includes(data.demand) && LENGTHS.includes(data.length) ? data.length : null
  const legacyDemand = { long: 'high', normal: 'some', short: 'some', tiny: 'none' }[legacy] ?? 'some'
  const legacyWillingness = { long: 'high', normal: 'high', short: 'normal', tiny: 'normal' }[legacy] ?? 'normal'
  const demand = DEMANDS.includes(data.demand) ? data.demand : legacyDemand
  const willingness = WILLINGNESS.includes(data.willingness) ? data.willingness : legacyWillingness
  const length = lengthFor(demand, willingness)
  const lines = Math.min(3, Math.max(1, Number(data.lines) || 1))
  const topic = String(data.topic ?? '').trim().slice(0, 50)
  const anchor = Number.isInteger(data.anchor) ? data.anchor : -1
  return {
    mode,
    demand,
    willingness,
    length,
    lines,
    search: data.search === true,
    closing: data.closing === true,
    conflict: data.conflict === true,
    conflictWith: String(data.conflictWith ?? '').trim().slice(0, 60),
    contact: data.contact && typeof data.contact === 'object' && String(data.contact.to ?? '').trim()
      ? { to: String(data.contact.to).trim().slice(0, 120), message: String(data.contact.message ?? '').trim().slice(0, 300) }
      : null,
    replyTo: String(data.replyTo ?? '').trim().slice(0, 120),
    ask: ASK_LEVELS.includes(data.ask) ? data.ask : 'one',
    scene: SCENES.includes(data.scene) ? data.scene : 'unknown',
    topic,
    anchor,
    reason: String(data.reason ?? '').trim().slice(0, 30),
  }
}

/** share 必须有 topic；否则降级为 react，避免硬转。 */
export function lengthFor(demand, willingness) {
  if (demand === 'high' && willingness === 'high') return 'long'
  if (demand === 'high') return 'normal'
  if (demand === 'some' && willingness === 'high') return 'normal'
  if (demand === 'some') return 'short'
  return 'tiny'
}

export function normalizeDecision(decision) {
  if (!decision) return null
  const next = { ...decision }
  next.length = lengthFor(next.demand ?? 'some', next.willingness ?? 'normal')
  next.lines = next.length === 'long' ? 2 : next.length === 'normal' ? 2 : 1
  if (next.mode === 'share' && !next.topic) {
    next.mode = 'react'
    next.length = next.length === 'long' ? 'short' : next.length
    next.lines = 1
    next.topic = ''
  }
  if (next.closing) {
    if (next.length === 'long') next.length = 'normal'
    if (next.length === 'normal') next.length = 'short'
    next.lines = 1
  }
  if (next.closing) next.ask = 'none'
  if (next.mode === 'react') {
    if (next.length === 'long') next.length = 'normal'
    if (next.length === 'normal') next.length = 'short'
    next.lines = 1
  }
  return next
}

const LENGTH_CAPS = {
  tiny: 10,
  short: 30,
  normal: 90,
  long: 220,
}

export function renderDecision(decision, plan, { curiosity = '' } = {}) {
  if (!decision) return ''
  const lines = ['[本轮判断]']
  lines.push(`- 模式：${decision.mode}`)
  lines.push(`- 长度：分成最多 ${decision.lines} 条消息（这是消息条数，不是段落数或行数），总字数不超过 ${LENGTH_CAPS[decision.length] ?? 90}`)
  if (decision.search) lines.push('- 先调用 web_search 查实时信息，再回答；不要用记忆里的旧数据当现价。')
  if (decision.closing) {
    lines.push('- 这是收尾：可以只回一个词、一个动作，或「嗯。」；不要追问、不要换话题。')
  }
  if (decision.replyTo) {
    lines.push(`- 这条来自「${decision.replyTo}」：用 agents_send 回角色，再回复用户。`)
  }
  if (decision.contact) {
    lines.push(`- 用 agents_send 给「${decision.contact.to}」发：${decision.contact.message || '（一句话）'}；发完再回用户，发送成功才能说“发了”。`)
  }
  if (decision.scene === 'together') lines.push('- 场景：你们现在在一起。不要用“到、迟到、见面、过来”这类异地措辞。')
  if (decision.scene === 'remote') lines.push('- 场景：你们不在一起。可以用“见面、到、路上”这类说法。')
  if (decision.ask === 'none') lines.push('- 本轮不要提问；用陈述或反应代替。')
  if (decision.ask === 'one') {
    lines.push('- 本轮最多问一个问题，可以占一条消息；问具体的，不要问「然后呢」。')
    if (curiosity) lines.push(`- 可以问的：${curiosity}`)
  }
  if (decision.ask === 'ok') lines.push('- 可以正常提问。')
  if (decision.ask === 'ok' && curiosity) lines.push(`- 可以问的：${curiosity}`)
  if (decision.conflict) {
    lines.push(`- 他这句和之前的信息不一致${decision.conflictWith ? `（${decision.conflictWith}）` : ''}：先指出来，不要顺着改口。`)
  }
  if (decision.mode === 'share') {
    lines.push(`- 这轮可以主动分享「${decision.topic}」，但先接住他上一句；不要用「对了」「话说」直接换话题。`)
  }
  if (plan?.tone) lines.push(`- 语气：${plan.tone}`)
  if (plan?.emotionHint) lines.push(`- 情绪表现：${plan.emotionHint}`)
  lines.push('- 不要解释设定，不要每轮都追问；同一个梗不要连续两轮重复。')
  return lines.join('\n')
}

export { MODES, LENGTHS, DEMANDS, WILLINGNESS, LENGTH_CAPS }

/**
 * 用户这句是不是"给了新信息"，而不是单纯附和。
 * 判断器容易把「我可能不会经过那里」这种判成 react/none，好奇心就被压掉了。
 */
export function hasNewInfo(text) {
  const value = String(text ?? '').trim()
  if (value.length < 6) return false
  if (/^(嗯+|哦+|好+|行+|可以|知道了|睡吧|晚安|拜拜|算了|没事)[。！!…]*$/.test(value)) return false
  return true
}

/** 有新信息、又不是收尾时，至少允许问一个 */
export function upgradeAsk(decision, userText) {
  if (!decision || decision.closing) return decision
  if (decision.ask !== 'none') return decision
  if (!hasNewInfo(userText)) return decision
  const next = { ...decision, ask: 'one' }
  if (next.length === 'tiny') {
    next.length = 'short'
    next.lines = Math.max(2, next.lines ?? 1)
  }
  return next
}

/**
 * 可好奇的点：从他的设定里挑一条还没展开的事。
 * 只给素材，不说「你必须问」。
 */
export function buildCuriosityHint({ userFacts = [], recentText = '', limit = 1 } = {}) {
  const list = (Array.isArray(userFacts) ? userFacts : [])
    .map((item) => String(item?.text ?? item ?? '').trim())
    .filter((text) => text.length >= 4)
    .filter((text) => !recentText.includes(text.slice(0, 6)))
  return list.slice(0, limit).join('、')
}

/** 兜底：判断器失败时，仍能在互通/连续追问场景压住提问。 */
export function withAskGuard(text, suppress) {
  const base = String(text ?? "")
  if (!suppress || !base) return base
  if (base.includes("不要提问")) return base
  return base + "\n- 本轮不要提问；用陈述或反应代替。"
}
