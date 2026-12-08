/**
 * 注入文本组装：按配置的分区渲染，保留时序，并强制 token 预算。
 * 模板占位符：{text} {age} {mood} {stage} {affection} {style}
 */
import { estimateTokens } from './tokenize.js'
import { formatAge, toMs } from './time.js'
import { labelFor, expressionFor } from './emotion.js'

export function renderTemplate(template, vars) {
  return String(template ?? '').replace(/\{(\w+)\}/g, (match, key) => {
    const value = vars[key]
    return value === undefined || value === null ? '' : String(value)
  })
}

/** 把候选或记录统一成记录数组。 */
export function toRecords(memories) {
  return (memories ?? []).map((item) => item?.record ?? item)
}

function orderItems(records, order) {
  if (order === 'time') {
    return [...records].sort((a, b) => toMs(a.createdAt) - toMs(b.createdAt))
  }
  if (order === 'due') {
    return [...records].sort((a, b) => {
      const left = a.dueAt ? toMs(a.dueAt) : Number.POSITIVE_INFINITY
      const right = b.dueAt ? toMs(b.dueAt) : Number.POSITIVE_INFINITY
      return left - right
    })
  }
  return records
}

/**
 * @param {{
 *   state: object,
 *   memories: Array<object>,
 *   config: object,
 *   nowMs?: number,
 * }} input
 */
export function compose({ state, memories, config, nowMs = Date.now(), currentValues = [], dayFacts = [], canon = [], relations = [], profile = [], gapText = '', lengthMode = 'normal', planText = '', anchorsText = '', identity = null }) {
  const injection = config.injection
  const records = toRecords(memories)

  const mood = labelFor(state, config).label
  const date = new Date(nowMs)
  const week = ['日', '一', '二', '三', '四', '五', '六'][date.getDay()]
  const pad = (value) => String(value).padStart(2, '0')
  const time = `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 周${week} ${pad(date.getHours())}:${pad(date.getMinutes())}`
  const vars = {
    time,
    mood,
    affection: Math.round(state.affection),
    style: expressionFor(state, config),
  }
  // 距上一条隔了多久：让模型知道真实时间在走，避免一直停在同一个动作上
  if (gapText && gapText !== '刚刚' && gapText !== '刚聊过') vars.gap = `（距上一条 ${gapText}）`

  const stateLines = []
  if (injection.stateTitle) stateLines.push(injection.stateTitle)
  if (injection.stateTemplate) stateLines.push(renderTemplate(injection.stateTemplate, vars))

  const messagingLines = []
  if (injection.messagingTitle) messagingLines.push(injection.messagingTitle)
  if (injection.emojiTemplate || injection.emojiOffTemplate) {
    // 表情开关关闭时明确禁止；开启时才给上限规则
  }
  if (injection.messagingTemplate) {
    const mode = lengthMode
    const lengthTemplate = injection.lengthTemplates?.[mode] ?? injection.lengthTemplates?.normal
    const lengthLine = lengthTemplate
      ? renderTemplate(lengthTemplate, { maxPartChars: config.messaging?.maxPartChars ?? 20 })
      : ''
    messagingLines.push(renderTemplate(injection.messagingTemplate, {
      maxPartChars: config.messaging?.maxPartChars ?? 20,
      maxParts: config.messaging?.maxParts ?? 4,
    }))
    // 想象/来源规则：这条以前是死配置，从没进过提示词
    if (injection.imaginationRule) messagingLines.push(injection.imaginationRule)
    if (!planText) {
      if (lengthLine) messagingLines.push(lengthLine)
      if (injection.lengthVariation) messagingLines.push(injection.lengthVariation)
    }
  }

  if (config.tools?.memory === true) {
    messagingLines.push('- 用户说「记住/记一下/帮我记」时，必须调用 memory_store 或 memory_add 真正写入；只口头答应不算。')
  }
  if (config.messaging?.emojiEnabled === false && injection.emojiOffTemplate) {
    messagingLines.push(injection.emojiOffTemplate)
  } else if (injection.emojiTemplate) {
    const chance = Number(config.messaging?.emojiChance ?? 0.35)
    const line = chance <= 0.05
      ? '- 尽量不用 emoji；必要时整轮最多一个，直接写字符，不要写「[表情]」'
      : chance < 0.3
        ? '- 偶尔用一次 emoji，整轮最多一个，直接写字符'
        : '- 可以用 emoji，整轮最多一个（不是每条一个），直接写字符，不要写「[表情]」'
    messagingLines.push(line)
  }

  const guidance = injection.guidance ?? ''
  const fixedTokens = estimateTokens([...stateLines, ...messagingLines, guidance].join('\n'))
  let remaining = Math.max(0, injection.maxTokens - fixedTokens)

  const relationshipPattern = new RegExp(injection.relationshipPattern ?? '男朋友|女朋友|情侣|恋人')
  const isRelationship = (record) => record.kind === 'fact'
    && (record.predicate === 'relation' || (!record.predicate && relationshipPattern.test(record.text)))
  const relationshipFacts = (Array.isArray(relations) && relations.length > 0
    ? relations
    : records.filter(isRelationship)).slice(0, 4)
  const mainRecords = records.filter((record) => !isRelationship(record))
  // [你是谁] 已经在最前面拼过了，这里不再重复
  const blocks = []
  for (const section of injection.sections) {
    const source = section.kinds.includes('fact') ? mainRecords : records
    const matched = orderItems(
      source.filter((record) => section.kinds.includes(record.kind)),
      section.order ?? 'score',
    ).slice(0, section.limit ?? 6)

    const items = []
    let started = false
    for (const record of matched) {
      const age = record.createdAt && injection.ageTemplate
        ? renderTemplate(injection.ageTemplate, { age: formatAge(toMs(record.createdAt), nowMs) })
        : ''
      const created = new Date(toMs(record.displayDate ?? record.createdAt))
      const date = Number.isFinite(created.getTime())
        ? `${created.getFullYear()}-${String(created.getMonth() + 1).padStart(2, '0')}-${String(created.getDate()).padStart(2, '0')}`
        : '日期未知'
      const line = renderTemplate(injection.itemTemplate, { text: record.text, age, date })
      const titleCost = started ? 0 : estimateTokens(section.title ?? '') + 1
      const cost = estimateTokens(line) + 1 + titleCost
      if (cost > remaining) break
      items.push(line)
      remaining -= cost
      started = true
    }

    if (items.length > 0) {
      blocks.push({ title: section.title ?? '', items })
    }
  }

  const lines = []
  // 身份放最前面：场景按人分状态后，模型必须知道「你是千问，对面是何昊燃」
  if (identity && identity.her) {
    const identityLines = [`- 你叫 ${identity.her}`]
    if (identity.him) identityLines.push(`- 正在跟你说话的是 ${identity.him}`)
    const others = (Array.isArray(identity.others) ? identity.others : []).filter(Boolean)
    if (others.length > 0) identityLines.push(`- 在场还有：${others.join('、')}`)
    lines.push('[你是谁]')
    lines.push(...identityLines)
    lines.push('')
  }
  if (config.adult?.enabled && injection.adultTemplate) {
    lines.push('')
    lines.push('[本会话]')
    lines.push(injection.adultTemplate)
  }
  if (planText) {
    lines.push(planText)
    lines.push('')
  }
  if (anchorsText) {
    lines.push(anchorsText)
    lines.push('')
  }
  if (relationshipFacts.length > 0) {
    lines.push(injection.relationshipTitle ?? '[关系]')
    for (const record of relationshipFacts) {
      const parties = (Array.isArray(record.entities) ? record.entities : []).map(String).filter(Boolean)
      // 写成「谁 → 什么关系」：平铺句子会让模型把「朋友」当成她和用户的关系
      lines.push(parties.length > 0 && record.value ? `- ${parties.join('、')} → ${record.value}` : `- ${record.text}`)
    }
    lines.push('')
  }
  if (canon.length > 0) {
    lines.push(injection.canonTitle ?? '[角色设定]')
    for (const item of canon) {
      // 未确认的设定加标记，让她知道这句可以改口，而不是不可推翻的人设
      const mark = item.origin === 'confirmed' ? '' : (injection.canonProvisionalMark ?? '（角色提过一次，可以改口）')
      lines.push(`- ${item.topic ? `${item.topic}：` : ''}${item.text}${mark}`)
    }
    lines.push('')
  }
  if (profile.length > 0) {
    lines.push(injection.profileTitle ?? '[关于你]')
    for (const item of profile) lines.push(`- ${item.topic ? `${item.topic}：` : ''}${item.text}`)
    lines.push('')
  }
  if (currentValues.length > 0) {
    lines.push(injection.currentTitle ?? '[当前]')
    for (const item of currentValues) lines.push(`- ${item.label}：${item.value}`)
    lines.push('')
  }
  if (dayFacts.length > 0) {
    lines.push(injection.dayTitle ?? '[那天]')
    for (const item of dayFacts) lines.push(`- ${item.date} ${item.text}`)
    lines.push('')
  }
  for (const block of blocks) {
    if (block.title) lines.push(block.title)
    lines.push(...block.items)
  }
  if (stateLines.length) {
    if (lines.length) lines.push('')
    lines.push(...stateLines)
  }
  if (messagingLines.length) {
    if (lines.length) lines.push('')
    lines.push(...messagingLines)
  }
  if (guidance) {
    if (lines.length) lines.push('')
    lines.push(guidance)
  }

  const text = lines.join('\n').trim()
  return {
    text,
    tokens: estimateTokens(text),
    used: records.length,
    sections: blocks.map((block) => ({ title: block.title, count: block.items.length })),
  }
}
