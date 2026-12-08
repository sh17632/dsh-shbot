/**
 * 她的设定（canon）：模型即兴编出来、并需要长期保持一致的“她自己世界”的内容。
 *
 * 与记忆的边界：
 * - canon 只描述她自己的世界（家庭、朋友、经历、物件），不涉及用户事实；
 * - 涉及用户的内容一律拒绝，用户事实只能来自真实对话；
 * - 与已有 canon 冲突时进入待确认，不直接写入。
 */
import { jaccard } from './tokenize.js'

const USER_PRONOUNS = ['你', '您', '你们', '你俩']

/**
 * 设定抽取提示词：一次同时抽「她自己的世界」和「用户本人的稳定信息」。
 * who 用来分槽：her 进 [她的设定]，user 进 [关于你]。
 */
export function canonPrompt(userText, assistantText, {
  places = [],
  schedule = [],
  scheduleTomorrow = [],
  today = '',
  tomorrow = '',
} = {}) {
  const known = (Array.isArray(places) ? places : []).map((place) => String(place?.name ?? '').trim()).filter(Boolean).slice(0, 12)
  const todayItems = (Array.isArray(schedule) ? schedule : [])
    .map((item) => String(item?.what ?? '').trim())
    .filter(Boolean)
    .slice(0, 6)
  const tomorrowItems = (Array.isArray(scheduleTomorrow) ? scheduleTomorrow : [])
    .map((item) => String(item?.what ?? '').trim())
    .filter(Boolean)
    .slice(0, 6)
  return [
    '判断下面这段对话里有没有值得长期记住的设定，分两类：',
    '1) who="her"：角色自己的世界（家庭、朋友、工作、经历、物件、喜好）；',
    '2) who="user"：用户本人的稳定信息（有什么东西、做什么工作、住哪、养什么宠物、口味、习惯）。',
    '规则：',
    '- 不要提取临时状态（今天累了、现在饿了）；',
    '- 不要提取天气、光线、当下布置这类临时环境；但「某处里面有某个场所/房间/店铺」属于结构，见 places；',
    '- 不要提取“似乎”“可能”“好像”这类没把握的推测，只写确定的；',
    '- 不要提取已经在对话里发生过的具体事件；',
    '- 每条给一个 topic（2-6 字）和一句 text（不超过 60 字），用第三人称写清楚是谁；',
    '- 用户改口是正常的，同 topic 写最新的那条即可；',
    '- 没有就给空数组。',
    '3) places：对话里明确说到「某个地方里面有某个场所 / 店铺 / 房间」时记一条：',
    known.length ? `   parent 只能从这些已知地点里选：${known.join('、')}` : '   没有已知地点时不要输出 places',
    '   {"name":"张记面馆","parent":"星海商场","part":"三楼"}',
    '   - 归属说不清、只是路过提到、或者 parent 不在已知列表里 → 不要输出',
    '   - 「外面」「路上」这类方位词不算地点',
    '4) scheduleEdits：对话里明确改变了安排时，最多 3 条：',
    todayItems.length > 0 ? `   今天（${today || '今天'}）的安排：${todayItems.join('、')}` : '   今天还没有安排',
    tomorrowItems.length > 0 ? `   明天（${tomorrow || '明天'}）的安排：${tomorrowItems.join('、')}` : '',
    '   {"op":"cancel|postpone|move|add","date":"今天|明天|YYYY-MM-DD","target":"要改的那条","to":"新的时段","what":"新安排","window":["时段"],"evidence":"对话里的原话片段"}',
    '   - 角色主动说自己打算做什么、或改了主意，也算（用 add 记下来）',
    '   - 说到别的日期就用 date 写清楚；没写默认今天',
    '   - 每条必须带 evidence（对话原话片段），没有原话就不要输出',
    '5) followUps：他提到、但没展开的事，最多 2 条（这是角色之后会想知道的）：',
    '   {"about":"上海","question":"你去上海上什么课","salience":0.6}',
    '   - about 写 2~6 个字的话题词，用来判断什么时候问；',
    '   - 只收他主动提到、但没说清的事；不要编造他没说过的话题；',
    '   - 已经问过、或者已经说清楚的，不要输出；',
    '只输出 JSON：{"claims":[{"who":"her","topic":"家庭","text":"角色家里的情况"},{"who":"user","topic":"设备","text":"用户拥有的东西"}],"places":[{"name":"张记面馆","parent":"星海商场","part":"三楼"}],"scheduleEdits":[],"followUps":[]}',
    '',
    '用户：' + String(userText ?? ''),
    '角色：' + String(assistantText ?? ''),
  ].join('\n')
}

export function parseClaims(raw) {
  const text = String(raw ?? '')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return []
  try {
    const data = JSON.parse(text.slice(start, end + 1))
    if (!Array.isArray(data?.claims)) return []
    return data.claims
      .map((item) => ({
        who: String(item?.who ?? '').trim() === 'user' ? 'user' : 'her',
        topic: String(item?.topic ?? '').trim().slice(0, 20),
        text: String(item?.text ?? '').trim().slice(0, 120),
      }))
      .filter((item) => item.topic && item.text)
  } catch {
    return []
  }
}

/** 只取 places 那一段（结构：某处里面有什么）。 */
export function parsePlaces(raw) {
  const text = String(raw ?? '')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return []
  try {
    const data = JSON.parse(text.slice(start, end + 1))
    if (!Array.isArray(data?.places)) return []
    return data.places
      .map((item) => ({
        name: String(item?.name ?? '').trim().slice(0, 30),
        parent: String(item?.parent ?? '').trim().slice(0, 30),
        part: String(item?.part ?? '').trim().slice(0, 20),
      }))
      .filter((item) => item.name && item.parent)
  } catch {
    return []
  }
}

/** 他提到但没展开的事：她之后会想知道 */
export function parseFollowUps(raw) {
  const text = String(raw ?? '')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return []
  try {
    const data = JSON.parse(text.slice(start, end + 1))
    if (!Array.isArray(data?.followUps)) return []
    return data.followUps
      .map((item) => ({
        about: String(item?.about ?? '').trim().slice(0, 20),
        question: String(item?.question ?? '').trim().slice(0, 40),
        salience: Number(item?.salience),
      }))
      .filter((item) => item.about && item.question)
      .slice(0, 2)
  } catch {
    return []
  }
}

/** 任何以“你”开头的、或明显在描述用户的，都不是 canon。 */
export function isAboutUser(text) {
  const value = String(text ?? '').trim()
  if (!value) return true
  if (/^(你|您)/.test(value)) return true
  return /你(?:答应|说过|喜欢|叫|是|在)/.test(value) && !/她/.test(value)
}

/** 无向量时的近重复判断：字面重合度高就跳过。 */
export function isDuplicateText(a, b, threshold = 0.75) {
  return jaccard(a, b) >= threshold
}

/** 同主题、且内容差异明显 → 冲突。 */
export function conflictsWith(existing, incoming) {
  if (!existing || !incoming) return false
  const similarity = jaccard(existing.text, incoming.text)
  return similarity < 0.45
}

/** 从已有 canon 记录里找到同主题的一条。 */
export function findSameTopic(records, topic) {
  return (records ?? []).find((record) =>
    record.kind === 'canon'
    && !record.validTo
    && record.topic
    && record.topic === topic,
  )
}

/**
 * 决定一条 canon claim 该怎么落地。纯函数，写盘交给调用方。
 *
 * 关键约束：**只有同 topic 的记录才允许合并**。
 * 之前按「全局最相似」合并，会让「馆里光线暗」覆盖掉「她喜欢全画幅」。
 *
 * @param {{
 *   claim: { topic?: string, text?: string },
 *   active: object[],
 *   similarityOf: (record: object) => number,
 *   thresholds: { dedupe: number, merge: number },
 * }} input
 * @returns {{ action: string, existing?: object }}
 */
export function decideCanonClaim({ claim, active = [], similarityOf, thresholds }) {
  const text = String(claim?.text ?? '').trim()
  const topic = String(claim?.topic ?? '').trim()
  if (!text) return { action: 'skipped-empty' }
  if (isAboutUser(text)) return { action: 'skipped-user' }

  const measure = typeof similarityOf === 'function' ? similarityOf : (record) => jaccard(record?.text, text)
  const dedupe = Number(thresholds?.dedupe ?? 0.75)
  const merge = Number(thresholds?.merge ?? 0.45)

  // 跟任何一条几乎一样 → 跳过（跨 topic 也一样，避免重复入库）
  const closest = (active ?? [])
    .map((record) => ({ record, similarity: measure(record) }))
    .sort((a, b) => b.similarity - a.similarity)[0]
  if (closest && closest.similarity >= dedupe) {
    return { action: 'skipped-similar', existing: closest.record }
  }

  // 同 topic 才谈合并或冲突
  const existing = findSameTopic(active, topic)
  if (!existing) return { action: 'written' }

  if (measure(existing) >= merge) return { action: 'merged', existing }
  if (conflictsWith(existing, claim)) return { action: 'pending-conflict', existing }
  return { action: 'skipped-duplicate', existing }
}
