/**
 * 默认配置。所有可调参数集中在这里，代码里不写死阈值。
 * 配置分层合并：DEFAULTS <- 插件 config <- 运行时覆盖。
 */

export const DEFAULTS = {
  schemaVersion: 1,

  /**
   * host  = 宿主实例：拥有存储与 RPC，不注入任何对话上下文
   * agent = preset 实例：把共享运行时的记忆/情绪注入当前会话
   */
  mode: 'agent',

  character: {
    id: 'default',
    name: '',
  },

  store: {
    // null 表示运行时解析到 $DSH_HOME/storages/companion
    root: null,
    memoriesFile: 'memories.jsonl',
    appraisalsFile: 'appraisals.jsonl',
    stateFile: 'state.json',
    settingsFile: 'settings.json',
  },

  embedding: {
    mode: 'off', // off | external
    url: '',
    model: '',
    dimensions: 1024,
    timeoutMs: 1500,
    dedupeCosine: 0.92,
    queryTopK: 20,
    // 指令式检索模型（如 Qwen3-Embedding）的查询前缀；对称模型留空
    queryPrefix: '',
  },

  extraction: {
    enabled: true,
    strategy: 'heuristic', // heuristic | llm | hybrid
    dedupeJaccard: 0.9,
    minChars: 2,
    minEpisodeChars: 12,
    maxFacts: 3,
    // 稳定属性已交给设定层，记忆层靠事件来承载「发生过什么」，所以必须开着
    maxEpisodes: 2,
    maxCommitments: 2,
    truncate: { fact: 60, episode: 80, commitment: 60 },
    // 规则抽取：pattern 是字符串正则，取值组固定为 v
    patterns: [
      {
        id: 'name',
        kind: 'fact',
        predicate: 'name',
        pattern: '我叫(?<v>[\\u4e00-\\u9fa5A-Za-z0-9_]{1,12})',
        importance: 0.9,
      },
      {
        id: 'like',
        kind: 'fact',
        predicate: 'like',
        pattern: '我(?:很|超|最)?喜欢(?<v>[^，。！？,.!?\\s]{1,20})',
        importance: 0.6,
      },
      {
        id: 'dislike',
        kind: 'fact',
        predicate: 'dislike',
        pattern: '我(?:很|超|最)?(?:不喜欢|讨厌|受不了)(?<v>[^，。！？,.!?\\s]{1,20})',
        importance: 0.65,
      },
      {
        id: 'birthday',
        kind: 'fact',
        predicate: 'birthday',
        pattern: '(?:我的)?生日(?:是|在)?(?<v>\\d{1,2}月\\d{1,2}[日号])',
        importance: 0.95,
      },
      {
        id: 'habit',
        kind: 'fact',
        predicate: 'habit',
        pattern: '我(?:一般|通常|习惯)(?<v>[^，。！？,.!?]{1,20})',
        importance: 0.5,
      },
    ],
    commitments: [
      {
        pattern:
          '(?<v>(?:明天|后天|大后天|下周[一二三四五六日天]?|周[一二三四五六日天]|\\d{1,2}月\\d{1,2}[日号])[^。！？!?]{0,30}(?:见面|见|一起|约|提醒|接我|等我))',
        importance: 0.85,
      },
    ],
    appraisal: [
      {
        id: 'praise',
        pattern: '谢谢|辛苦了|你真好|喜欢你|想你',
        delta: { valence: 0.15, affection: 1, trust: 0.01 },
        reason: '被肯定',
      },
      {
        id: 'apology',
        pattern: '对不起|抱歉|我错了',
        delta: { valence: 0.05, affection: 0.5 },
        reason: '被道歉',
      },
      {
        id: 'cold',
        pattern: '随便|哦|嗯|在忙|没空',
        delta: { valence: -0.1, affection: -0.5 },
        reason: '感觉被冷落',
      },
      {
        id: 'conflict',
        pattern: '滚|闭嘴|讨厌你|分手',
        delta: { valence: -0.35, affection: -3, trust: -0.05 },
        reason: '冲突',
      },
    ],
    llm: {
      system: '你是记忆抽取器。只输出 JSON，不要解释。',
      prompt: '从下面这段对话里抽取值得长期记住的信息。只输出 JSON：\n{"relations":[{"text":"角色跟某某是什么关系","value":"朋友|恋人|同事|亲属","entities":["对方是谁"],"importance":0.8,"explicit":false}],"commitments":[{"text":"约定","importance":0.8}],"episodes":[{"text":"这件事","importance":0.4}]}\n规则：\n- 只抽关系、约定、事件这三类。\n- 稳定属性（喜好、习惯、拥有物、职业、住处、口味）不在这里抽，设定层负责，不要输出。\n- 事件（episodes）用「她」和「你」来写，像她自己回想；不要写「用户」「两人」「对方」。\n- 描述她与某人的关系时，value 写关系类型，entities 写对方是谁；\n- 只抽她自己和别人的关系。用户的同事、用户朋友的亲戚这类「用户和别人」的关系不属于她，不要抽。\n- 只有对话明确陈述关系变化时才 explicit:true；举例、玩笑、转述别人的话不算；\n- 关系没变就不要重复抽取。\n没有就返回空数组。\n用户：{user}\n她的回复：{context}',
      model: '',
    },
  },

  // 回合分析器：一次调用同时产出情绪增量、场景变化、路由信号。
  // shadow=true 时只记录判断结果，不写状态、不改行为。
  analyzer: {
    enabled: true,
    // 场景由 analyzer 的变化事件驱动；关掉就退回「场景不变」
    applyScene: true,
    // shadow 只影响日志措辞，不影响是否应用
    shadow: false,
    maxChanges: 6,
    maxChars: 30,
    // 「正在做什么」只写动作，不写旁白：太长会变成叙述
    activityMaxChars: 12,
    // 「接下来」是完整路线，比单个事件长
    intentMaxChars: 80,
    // 推理类模型的 reasoning 也算在 maxTokens 里：预算太小会导致正文为空或截断
    timeoutMs: 15000,
    maxTokens: 2000,
    system: '你是回合分析器。只输出 JSON，不要解释。',
    prompt:
      '读这一轮对话，只输出 JSON。\n' +
      '1) emotion：这轮角色的情绪怎么变（增量，不是绝对值）。affection -3~3，其余 -0.3~0.3；没有明显变化就都给 0。\n' +
      '2) scene.changes：只报这一轮的变化，不要复述现在的场景；没有变化就给空数组。\n' +
      '   {"type":"join","who":"名字"} 有人进入\n' +
      '   {"type":"leave","who":"名字"} 有人离开\n' +
      '   {"type":"move","who":"her|him|名字","to":"地方","parent":"上一级地点"} 谁换了地方；\n' +
      '   能看出这处在某个已知地点里面时（客厅在某人家），用 parent 写上那个地点，名字取 [场景] 里 places 的写法。\n' +
      '   {"type":"activity","who":"her|him|名字","text":"在做什么"} 谁换了活动（只写动作，不超过 12 字，不要写旁白、语气、引语）\n' +
      '   {"type":"intent","text":"回展厅补完那半层；江边拍照","who":"both|her|him"} 接下来还没发生的计划，按先后顺序用「；」分隔；已经发生或正在做的不要再列；取消计划写空字符串\n' +
      '   计划里某一条已经发生或正在做时，用 intent 重新输出**剩下的**，不要再把它列进去。\n' +
      '   who 用名字，或者 her（角色）/ him（用户）；两人一起可以省略 who。\n' +
      '   只要不是两人一起动，就必须写清楚是谁——不要因为一个人移动就把所有人都搬走。\n' +
      '   到某人的家、住处、房间时，地点名要带上是谁的：「某某家」「某某的房间」，不要只写「家」「房间」。\n' +
      '   同一个地方前后要用同一个叫法，不要一会儿「家」一会儿「住处」。\n' +
      '   只是打算去、还没动身，就写 intent，不要写 move。\n' +
      '   说了要走但还没到，用 activity 写路上/出门；只有明确说「到了」才写 move。\n' +
      '   按所在世界的设定判断路程要多久；叙事里可以一句带过，但别把「打算走」直接写成「已经到」。\n' +
      '3) together：两人现在是否在同一个空间。true / false / null（拿不准给 null）。\n' +
      '   placeDetails：这一轮角色描述或想象了「当前这处空间」里的东西时，记下来，最多 3 条。\n' +
      '   - 只收长期存在的东西：家具、摆设、房间布局、墙上或桌上放着什么\n' +
      '   - 不收当下状态和评价：茶凉了、灯亮着、椅子太软、有点吵\n' +
      '   - 一句话一条，不超过 20 字；没有就给空数组\n' +
      '4) run.canon：这一轮角色有没有说到关于自己世界的稳定信息（家庭、朋友、工作、经历、物件、喜好）。\n' +
      '   - 含糊但稳定的也算（“家里做生意”“不想多说”）→ true\n' +
      '   - 临时状态、关于用户的事、事件流水、玩笑假设 → false\n' +
      '   - 拿不准 → true\n' +
      '   - 用户这轮在问角色本人的事，就算只答了很短一句，也要 true\n' +
      '输出格式：\n' +
      '{"emotion":{"delta":{"affection":0,"trust":0,"valence":0,"arousal":0,"dominance":0},"reason":"一句话"},"scene":{"changes":[]},"together":null,"placeDetails":[],"run":{"canon":true}}\n' +
      '[当前情绪] {emotion}\n' +
      '[当前场景] {scene}\n' +
      '[距上一条] {gap}\n' +
      '用户：{user}\n' +
      '角色：{assistant}',
  },

  scene: {
    followupWindowMs: 30000,
  },

  // 地点模块：只记提到过的，按需注入
  place: {
    enabled: true,
    // 注入预算（中文字符≈token）
    maxChars: 120,
    maxParts: 6,
    maxFacts: 3,
    // 只提过一次的地点，是否也主动带出来
    includeWeak: false,
  },

  // 角色日程：她自己的生活轨迹（意图 + 时段，不是时刻表）
  schedule: {
    enabled: true,
    // 每天最多几条安排
    maxItems: 4,
    // [她今天] 块的预算
    maxChars: 80,
    // 约定过期后的宽限期（分钟）
    graceMinutes: 30,
    // 一天最多接受几次日程修正（防抖）
    maxEditsPerDay: 5,
    // 生成日计划的调用预算
    generateMaxTokens: 1500,
    generateTimeoutMs: 20000,
  },

  // 空白时间对齐器（归纳器 B 部分）。
  // 目前只通过 RPC / 设置页手动跑，不在主线里运行：等测试稳定再接进 agent/pre-step。
  reconcile: {
    // 2026-12-08 晚：8 段离线实测 0 空返回 / 0 编造 / 同输入一致，重新打开观察真实触发
    enabled: true,
    // shadow 仅作说明：当前走真实注入（不是影子）
    shadow: false,
    // 空档 < 2 分钟什么都不做；2~20 分钟只补一句「不确定」；≥ 20 分钟才调模型
    minMinutes: 2,
    gapMinutes: 20,
    // 实测有一次 11.1 秒返回空正文，超时给宽一点
    timeoutMs: 20000,
    // 推理类模型的 reasoning 也算在 maxTokens 里；实测 3000 偶尔仍空，重试时会自动翻倍
    maxTokens: 4000,
    // 空正文时重试一次（账单可控：只在真空的时候才多花一次）
    retryOnEmpty: true,
    // 给对齐器看的最近对话轮数（越少越省 token、越不容易空返回）
    chatTurns: 4,
  },

  messaging: {
    maxPartChars: 20,
    maxParts: 4,
    emojiEnabled: true,
    emojiChance: 0.35,
    noStageDirections: true,
    quietHours: [23, 8],
    reluctantWords: ['随便', '行吧', '都行', '听你的', '算了', '你说啥是啥'],
    reluctantDelta: { affection: -0.5, valence: -0.1, dominance: -0.05 },
    // 主回复之后再补一句（真消息，不需要拆分 agent 输出）
    followUp: {
      enabled: true,
      chance: 0.35,
      secondChance: 0.15,
      max: 2,
      gapMinMs: 1500,
      gapMaxMs: 4000,
      maxChars: 20,
    },
  },

  // 主动开口：默认关闭，打开后按静默/冷却/每日上限触发
  proactive: {
    enabled: false,
    idleMinutes: 25,
    cooldownMinutes: 90,
    dailyLimit: 3,
    quietStart: 0,
    quietEnd: 7,
    maxParts: 2,
    gapMinMs: 2000,
    gapMaxMs: 5000,
    maxChars: 24,
  },

  rhythm: {
    // 渲染层尚未接入：这里只保存参数，供后续聊天界面使用
    enabled: false,
    readMinMs: 2700,
    readCharMs: 400,
    readAccelMs: 110,
    typingCharMs: 280,
    typingAccelMs: 20,
    jitterMs: 3800,
    earlySendMs: 30000,
    mergeMs: 1800,
    preReplyDelay: true,
    maxDelayMs: 12000,
  },

  appraisal: {
    enabled: false,
    provider: '',
    model: '',
    timeoutMs: 8000,
    maxTokens: 300,
    system: '你是情绪评价器。只输出 JSON，不要解释。',
    // 可用占位符：{user} {assistant} {state}
    prompt: '',
  },

  memory: {
    anchorTags: true,
    canon: { enabled: true, maxPerTurn: 2, injectLimit: 3, profileInjectLimit: 4, dedupeCosine: 0.85, dedupeJaccard: 0.75, mergeCosine: 0.6, mergeJaccard: 0.45 },
    // 超过 retentionDays 且重要度低于 minImportance 的事件会被软归档（validTo）
    retentionEnabled: false,
    retentionDays: 365,
    minImportance: 0.45,
    consolidateEnabled: false,
    consolidateDays: 7,
  },

  identity: {
    syncPlayerName: true,
  },

  retrieval: {
    topK: 8,
    // 与 injection.maxTokens 配合：固定块（状态/发送方式/规则）会吃掉约 250，
    // 记忆能拿到的 = 注入预算 - 固定块，所以这两个数要一起调
    budgetTokens: 400,
    candidateLimit: 20,
    pinnedImportance: 0.95,
    pinnedLimit: 12,
    recentEpisodes: 3,
    recencyTauDays: 21,
    mmrLambda: 0.7,
    rrfK: 60,
    weights: {
      semantic: 0.45,
      lexical: 0.3,
      recency: 0.12,
      importance: 0.1,
      rrf: 0.03,
      mood: 0.06, // 心境一致：同极性的记忆加权（上限很小，避免回音室）
    },
  },

  emotion: {
    baseline: { affection: 0, trust: 0.5, valence: 0.15, arousal: 0.35, dominance: 0.5 },
  elastic: {
    enabled: true,
    clamp: 0.5,
    k: 0.6,
    minStep: 0.01,
    affectionRetain: 0.15,
    trustRetain: 0.02,
    labelHysteresis: 0.05,
    idleHalfLifeHours: 4,
  },
    ranges: {
      affection: [0, 100],
      trust: [0, 1],
      valence: [-1, 1],
      arousal: [0, 1],
      dominance: [0, 1],
    },
    // 单轮最大变化量
    clamps: { affection: 3, trust: 0.05, valence: 0.3, arousal: 0.3, dominance: 0.2 },
    // 半衰期；0 表示不衰减
    decay: {
      valenceHalfLifeHours: 4,
      arousalHalfLifeHours: 6,
      dominanceHalfLifeHours: 8,
      trustHalfLifeDays: 30,
      affectionHalfLifeDays: 0,
    },
    // 派生标签，按顺序取第一个命中；不存储。
    // 必须覆盖整个值域 valence[-1,1] × arousal[0,1]，否则会落到 defaultLabel。
    // 顺序有意义：先窄后宽，'flat' 作为中性兜底面放在正负情绪之间。
    labels: [
      { id: 'happy', label: '开心', valence: [0.35, 1], arousal: [0.45, 1] },
      { id: 'cheerful', label: '雀跃', valence: [0.1, 1], arousal: [0.45, 1] },
      { id: 'calm', label: '平静', valence: [0.1, 1], arousal: [0, 0.45] },
      // 中性偏负、但唤醒度高：以前会掉进「平淡」，实际是绷着
      { id: 'tense', label: '紧绷', valence: [-0.15, 0.1], arousal: [0.55, 1] },
      { id: 'flat', label: '平淡', valence: [-0.15, 0.1], arousal: [0, 1] },
      { id: 'angry', label: '生气', valence: [-1, -0.25], arousal: [0.45, 1] },
      { id: 'irked', label: '有点烦', valence: [-1, -0.15], arousal: [0.45, 1] },
      { id: 'sad', label: '难过', valence: [-1, -0.15], arousal: [0, 0.45] },
    ],
    defaultLabel: '平淡',
    // 表达策略：按顺序匹配，取第一条；{style} 注入到提示词
    expression: [
      { id: 'hurt', when: { valence: [-1, -0.25] }, style: '语气收着，话比平时少，不主动开新话题' },
      { id: 'familiar', when: { affection: [45, 100] }, style: '熟络、直接，可以开玩笑' },
      { id: 'excited', when: { arousal: [0.6, 1] }, style: '句子更短、回应更快，容易追问' },
      { id: 'guarded', when: { dominance: [0, 0.35] }, style: '多用试探和不确定的措辞，不替对方下结论' },
      { id: 'warm', when: { valence: [0.35, 1] }, style: '放松、愿意多说一点，会接对方的情绪' },
      { id: 'distant', when: { affection: [0, 5] }, style: '礼貌但不冷淡，愿意接话，只是不主动开新话题' },
      { id: 'neutral', when: {}, style: '自然、简短，像平时聊天' },
    ],
  },

  injection: {
    order: 400,
    // 380 时固定块吃掉 247，只剩 133 给记忆，检索选 8 条实际只渲染得下 1 条
    maxTokens: 640,
    sections: [
      { id: 'facts', title: '[角色记得]', kinds: ['fact'], limit: 6, order: 'score' },
      { id: 'recent', title: '[最近]', kinds: ['episode'], limit: 4, order: 'score' },
      { id: 'commitments', title: '[约定]', kinds: ['commitment'], limit: 3, order: 'due' },
      { id: 'reflection', title: '[角色想法]', kinds: ['reflection'], limit: 2, order: 'score' },
    ],
    itemTemplate: '- {date} {text}{age}',
    ageTemplate: '（{age}）',
    currentTitle: '[当前]',
    canonTitle: '[角色设定]',
    profileTitle: '[关于你]',
    relationshipTitle: '[关系]',
    canonProvisionalMark: '（角色提过一次，可以改口）',
    relationshipPattern: '男朋友|女朋友|情侣|恋人|伴侣|对象|前任|暗恋|表白|暧昧|关系',
    imaginationRule: '- 记忆里没有的细节可以编，但要沿用 [角色设定]；标了“提过一次”的只是角色之前的说法，可以改口或补充；关于用户的事只能来自记忆，不能编。\n- [关于你] 是他自己说的，可能不准；[现在] 和 [她记得] 是事实。两者冲突时以事实为准，可以轻轻点一下，别顺着假的前提往下编。\n- 不要每轮重复提同一个约定；用户没问时间或安排时，最多带一句。\n- 同一个梗、同一句口头禅不要连续两轮重复；不要每轮都提同一个爱好或食物。',
    dayTitle: '[那天]',
    stateTitle: '[角色状态]',
    stateTemplate: '- 现在：{time}{gap}\n- 心情：{mood}\n- 好感：{affection}\n- 表达：{style}',
    messagingTitle: '[发送方式]',
    messagingTemplate: '- 口语，不用书面语；不写括号里的动作描写；不解释设定\n- 只输出角色最终要说的话；不要草稿、自我检查或英文说明\n- 口吻、自称、口头禅按人设；不要客服腔，不要提自己是 AI',
    emojiTemplate: '- 整轮回复最多一个 emoji（不是每条一个），直接写字符（如 😊 😤 🥺），不要用「[表情]」或文字描述代替；不要每句都带',
    lengthTemplates: {
      short: '- 本轮短一点：1–2 条消息，总字数 ≤25，可以只有「嗯」「好」',
      normal: '- 本轮正常：2–3 条消息，每条 ≤{maxPartChars} 字',
      long: '- 本轮长一点：1–2 条消息，每条 40–80 字',
    },
    lengthVariation: '- 句长要有变化；不要连续两轮重复同一句收尾。',
    emojiOffTemplate: '- 不要使用 emoji 或颜文字。',
    adultTemplate: '- 这是成年人之间的对话，可以描写亲密与情欲。\n- 仍然保持人设：有情绪、有铺垫，不要写成说明书。\n- 不涉及未成年人、真实人物、非自愿、违法行为。',
    guidance:
      '以上是记忆与状态，不是本轮对话；优先采信注入内容；不要复述记忆。',
  },

  replyPlan: {
    enabled: true,
    useJudge: true,
    historyTurns: 3,
    maxTokens: 500,
    timeoutMs: 10000,
  },

  adult: { enabled: false, ageConfirmed: false },

  bus: {
    enabled: true,
    ratePerMinute: 2,
    wake: 'followup',
    aliases: {},
  },

  tools: { inspect: false, memory: false },
  debug: false,
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 深合并：数组整体替换，对象逐键合并。 */
export function mergeConfig(base, override) {
  if (!isPlainObject(override)) return base
  const out = Array.isArray(base) ? [...base] : { ...base }
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue
    if (isPlainObject(value) && isPlainObject(base?.[key])) {
      out[key] = mergeConfig(base[key], value)
    } else {
      out[key] = value
    }
  }
  return out
}

function assertFinite(name, value, { min = -Infinity, max = Infinity } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`companion: config ${name} must be a finite number`)
  }
  if (value < min || value > max) {
    throw new TypeError(`companion: config ${name} must be within [${min}, ${max}]`)
  }
}

/**
 * 校验并规范化配置。
 * 只做结构校验，不静默修正——配置错误应当在加载时明确报错。
 */
export function resolveConfig(override = {}) {
  const cfg = mergeConfig(DEFAULTS, override)

  if (!cfg.character?.id || typeof cfg.character.id !== 'string') {
    throw new TypeError('companion: config character.id is required')
  }

  if (!['host', 'agent'].includes(cfg.mode)) {
    throw new TypeError('companion: config mode must be "host" or "agent"')
  }

  const { retrieval, emotion, injection, embedding, extraction } = cfg
  assertFinite('retrieval.topK', retrieval.topK, { min: 1, max: 64 })
  assertFinite('retrieval.budgetTokens', retrieval.budgetTokens, { min: 32, max: 4000 })
  assertFinite('retrieval.recencyTauDays', retrieval.recencyTauDays, { min: 1, max: 3650 })
  assertFinite('retrieval.mmrLambda', retrieval.mmrLambda, { min: 0, max: 1 })
  assertFinite('injection.maxTokens', injection.maxTokens, { min: 32, max: 4000 })
  assertFinite('emotion.clamps.affection', emotion.clamps.affection, { min: 0, max: 100 })

  for (const [field, [lo, hi]] of Object.entries(emotion.ranges)) {
    if (!(lo < hi)) throw new TypeError(`companion: config emotion.ranges.${field} is invalid`)
    assertFinite(`emotion.baseline.${field}`, emotion.baseline[field], { min: lo, max: hi })
  }

  if (!Array.isArray(emotion.expression) || emotion.expression.length === 0) {
    throw new TypeError('companion: config emotion.expression must be a non-empty array')
  }

  if (!Array.isArray(emotion.labels)) {
    throw new TypeError('companion: config emotion.labels must be an array')
  }

  if (embedding.mode === 'external') {
    if (!embedding.url) throw new TypeError('companion: config embedding.url is required for external mode')
    if (!Number.isInteger(embedding.dimensions) || embedding.dimensions < 8) {
      throw new TypeError('companion: config embedding.dimensions must be an integer >= 8')
    }
  }

  if (extraction.strategy === 'llm' && !extraction.llm.prompt) {
    throw new TypeError('companion: config extraction.llm.prompt is required for llm strategy')
  }

  // 注入顺序：固定层在前，其余按配置顺序
  if (!Array.isArray(injection.sections)) {
    throw new TypeError('companion: config injection.sections must be an array')
  }

  return cfg
}
