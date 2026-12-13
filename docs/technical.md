# dsh-shbot 技术细节

> 适用版本：`0.0.7-alpha`（当前 `main` 分支）
> 本文描述插件**现在的实现**，包括数据格式、每轮调用链、提示词结构、配置项和已知限制。
> 面向要改代码、排查问题或做二次开发的读者。

---

## 1. 定位与边界

`dsh-shbot` 是给 **DSH 里的一个 agent** 装"长期记忆 + 情绪 + 表达判断 + 互通"的插件。

它不负责：

- 通用助手能力（问答、工具调用本身）
- 角色卡渲染（人设文本由插件拼进提示词）
- 多角色群聊（当前是一个 agent 一个角色，互通是会话之间发消息）

它负责：

- 每轮**先判断怎么回**，再让主模型回
- 回复后**抽取记忆、维护设定、更新情绪、修正日程**
- 把相关记忆/设定/地点/日程/空档按预算注入主提示词
- 提供设置页与 RPC，让用户管理记忆、人设、情绪、日程、互通

---

## 2. 代码结构

```
src/
  dsh/
    index.js       宿主插件主体（约 3700 行）：生命周期、turn、RPC、工具、preset
    client.js      DSH 设置页（前端组件）
  core/
    config.js      默认配置 + 合并 + 校验
    judge.js       判断器 prompt / 解析 / renderDecision
    compose.js     主提示词分块组装
    analyzer.js    回合分析器 prompt / 解析
    extract.js     规则抽取器
    canon.js       设定抽取 prompt / 解析
    reconcile.js   空档对齐核心
    multimsg.js    补话 / 主动开口
    retrieval.js   BM25 + 向量 + RRF
    vector.js      向量工具
    bm25.js        词法检索
    tokenize.js    token 估算 / 相似度
    emotion.js     五维状态 + 衰减 + 弹性回归
    persona.js     人设渲染 / 小目条匹配
    posture.js     姿态 / 表达计划
    associate.js   素材选择 / 渲染
    scene.js       场景状态
    time.js        时间窗口 / 衰减
    time-parse.js  相对时间解析
    bus.js         互通：peer 解析 / 入站消息 / 限流
    history.js     会话历史
    memory-writer.js 记忆写入 / 去重 / 合并
    logic-audit.js 逻辑审计辅助
  adapters/
    embedding.js      OpenAI 兼容向量接口
    llm-extractor.js  LLM 记忆抽取
    llm-appraiser.js  LLM 情绪评价
    file-store.js     JSONL 存储
  modules/
    place/            地点：模型 / 匹配 / 渲染 / 决策
    schedule/         日程：生成 / 推进 / 编辑 / 渲染
    reconcile/        对齐器模块壳
```

规模（当前）：

```
src 45 个 js 文件，约 11,200 行
test 31 个测试文件
```

---

## 3. 每轮生命周期

DSH 的 turn 钩子触发后，插件按下面的顺序执行。

### 3.1 回复前

```
1. 读取 state / profile / settings / schedule
2. 写入用户消息（由宿主负责，插件读取历史）
3. 节奏延迟（rhythm.enabled 时）
4. 小目条命中（matchFacts）→ 拼进 personaText
5. 记忆检索（retrieve）：向量 + BM25 + RRF
6. 时间窗口（parseTimeWindow）→ [那天] 的 dayFacts
7. 模块 turnBefore（reconcile → place → schedule）
   - 可能写日程、改场景、返回注入块
8. 判断器 judge
9. 组装主提示词（compose + decision + anchors + modules）
10. 流式生成主回复
```

### 3.2 回复后

```
11. analyzer：情绪增量 / 场景变化 / 地点细节
12. extractor：记忆（规则或 LLM）
13. appraiser：analyzer 没给情绪时才调
14. canon：claims / places / scheduleEdits
15. 写记忆、写 canon、进 pending、改地点、改日程
16. schedule turnAfter：把"做完的事""问出口的问题"落库
17. followup：LLM 判定要不要补话，延迟发送
18. consolidate：每 N 天一次记忆归纳
```

### 3.3 顺序为什么重要

- 检索在判断器**之前**：judge 要拿候选素材（anchor）
- 模块在 judge **之前**：日程/地点/空档要先变更场景，judge 才能看到 `[现在]`
- analyzer 在 extractor **之前**：先得到情绪与场景，抽取器可以带场景 context
- appraiser 只在 analyzer **没给增量**时调用，避免重复计费

---

## 4. LLM 调用清单

| # | 调用点 | 触发 | 主要输入 | 输出 | 预算（默认） |
|---|---|---|---|---|---|
| 1 | judge | 每轮 | 用户话、姿态、最近 3 轮、候选素材、信号、场景、peers | 15 字段 JSON | `replyPlan.maxTokens` 500 / 10s |
| 2 | 主模型 | 每轮 | compose 全量块 + 决策 + 模块块 | 流式文本 | 宿主配置 |
| 3 | analyzer | 每轮 | 用户话 + 回复 + 场景 + 空档 + 五维 | 情绪增量 / changes / together / placeDetails | 2000 / 15s |
| 4 | extractor | 每轮 | 用户话 + 回复 + context | relations / commitments / episodes | 规则默认；LLM 400 / 15s |
| 5 | appraiser | analyzer 无增量 | 这一轮 + 五维 | 五维增量 | 300 / 8s |
| 6 | canon | 每轮 | 这一轮 + 地点 + 今天/明天日程 | claims / places / scheduleEdits | 1500 / 15s |
| 7 | reconcile | 空档 ≥ 2 分钟 | 场景 + 对话尾巴 + 时间 | 短提示或结论 | 4000 / 20s |
| 8 | followup | 回复后 | 回复 + 用户话 + 场景 | say + lines | 500 / 15s |
| 9 | proactive | 定时/手动 | 由头 + 场景 | 一句话 | 400 |
| 10 | schedule 生成 | 当天首次 | 日期 + 设定 + 地点 + 约定 | 3~4 条 | 1500 / 20s |
| 11 | consolidate | 每 N 天 | 旧 episode/commitment | 反思要点 | 600 |
| 12 | personaSuggest | 手动 | 人设原文 + 基调 | brief + facts 建议 | 400 |
| 13 | multimsgPreview | 手动 | 上下文 | 补话/主动预览 | 90~200 |

失败策略：除主模型外，所有调用失败都静默降级，不影响这一轮回复。

---

## 5. 判断器（planner）

### 5.1 输入

```
当前姿态：energy / warmth / talk
上一轮角色回复：N 字
[最近对话]：最近 3 轮
[信号]：上一轮是否提问 + 距上一条多久
[现在]：场景文本
可选素材：编号列表
可联系的角色：peers
用户：…
```

### 5.2 输出

```json
{
  "mode": "answer|react|ask|share|deflect",
  "demand": "high|some|none",
  "willingness": "high|normal|low",
  "length": "tiny|short|normal|long",
  "lines": 1,
  "search": false,
  "closing": false,
  "conflict": false,
  "conflictWith": "",
  "scene": "together|remote|unknown",
  "contact": null,
  "replyTo": "",
  "topic": "",
  "anchor": -1,
  "reason": "≤10字"
}
```

### 5.3 长度推导

```
high + high → long
high + 其它 → normal
some + high → normal
some + 其它 → short
none → tiny
```

### 5.4 结果用途

- `renderDecision(decision, plan)` 生成 `[本轮判断]` 块
- `anchor` 指定素材编号，选中项排到最前，取 2 条进 `[可以联想]`
- `contact` / `replyTo` 驱动 `agents_send`
- `search` 驱动宿主 web_search（如果启用）
- `closing` 只用于"道别时不追问"

### 5.5 失败兜底

判断器失败时使用 `defaultDecision()`，相当于 `answer/short`，不阻塞回复。

---

## 6. 主提示词组装（compose）

`core/compose.js` 按配置的 `injection.sections` 生成记忆块，再拼固定块。

### 6.1 块顺序

```
[你是谁]        你叫谁 / 对方是谁 / 在场还有谁
[本会话]        成人向开关打开时
[本轮判断]      renderDecision 输出
[可以联想]      renderAnchors 输出
[关系]          predicate=relation
[角色设定]      canon（who=her），未确认的带"可以改口"标记
[关于你]        canon（who=user）
[当前]          每个 predicate 的最新事实
[那天]          时间窗口内发生的事
[角色记得]      fact
[最近]          episode
[约定]          commitment（按 dueAt）
[角色想法]      reflection
[角色状态]      时间 / 心情 / 好感 / 表达
[发送方式]      口语规则 / 字数 / emoji / 成人向
guidance          "以上是记忆与状态，不是本轮对话"
```

### 6.2 预算

```js
injection.maxTokens = 640
```

先扣固定块（状态 + 发送方式 + guidance），剩下的按 section 顺序装记忆；装不下就停。

### 6.3 模块块

模块 `turnBefore` 返回的块由 runtime 插入：

- `position: before-now` → 尝试插在 `[现在]` 前
- `after-now` / 无 position → 追加
- `end` → 末尾

> 注意：compose 本身不生成 `[现在]`，所以实际效果是模块块都追加在末尾。
> 当前模块顺序（registry）：`reconcile → place → schedule`。

### 6.4 人设注入

插件的 `personaText` 不是 compose 生成的，而是：

```js
const matched = matchFacts(profile, userText)
personaText = renderPersona(profile, matched.length ? { matched } : {})
```

它由 DSH 的 preset/system prompt 注入，包含：

```
你是……
[性格与说话方式]
[口吻]
[示例]
（命中时）小目条
```

---

## 7. 记忆系统

### 7.1 类型

```
fact        稳定事实
episode     发生过的事
commitment  约定（带 dueAt）
reflection  归纳后的反思
```

### 7.2 记录格式

```json
{
  "id": "mem_xxx",
  "kind": "fact",
  "text": "…",
  "importance": 0.7,
  "createdAt": "2026-12-12T...",
  "validFrom": "…",
  "validTo": null,
  "source": { "origin": "observed|user-claim|consolidated" },
  "predicate": "name|like|birthday|appointment|relation",
  "entities": ["表弟"],
  "value": "亲戚",
  "dueAt": "2026-12-13T...",
  "vector": [0.01, ...]
}
```

### 7.3 写入流程

```
候选 → 精确去重（文本）→ 语义去重（cosine）→ 换新检测 → 追加 JSONL
```

- Jaccard 阈值 `0.9`
- 向量余弦阈值 `0.92`
- 关系（predicate=relation）单独分槽，不参与普通事实注入
- 同主题冲突不直接覆盖，进 pending 等用户确认

### 7.4 检索

```
query
  ├─ 向量召回（embedding.queryTopK）
  ├─ BM25 词法召回
  ├─ 固定层：pinned / 高重要度 / 最近
  └─ RRF 融合 → topK=8 → 预算裁剪
```

时间窗口（`parseTimeWindow`）用于：

- `[那天]` dayFacts
- 检索时的日期上下文

### 7.5 保留与归纳

```
retentionEnabled=false
retentionDays=365
minImportance=0.45
consolidateEnabled=false
consolidateDays=7
```

- 保留期：软归档（写 `validTo`）
- 归纳：把旧 episode/commitment 交给 LLM 合并成 reflection，原记录软删
- 归纳在每轮结束后检查 `consolidated.json` 时间戳，到期才跑

---

## 8. 设定层（canon）

### 8.1 两类

```
who=her   → [角色设定]
who=user  → [关于你]
```

### 8.2 抽取

每轮回复后调用一次，输出：

```json
{
  "claims": [{ "who": "her|user", "topic": "家庭成员", "text": "…" }],
  "places": [{ "name": "张记面馆", "parent": "星海商场", "part": "三楼" }],
  "scheduleEdits": [
    {
      "op": "cancel|postpone|move|add",
      "date": "今天|明天|YYYY-MM-DD",
      "target": "要改的那条",
      "to": "新的时段",
      "what": "新安排",
      "window": ["时段"],
      "evidence": "对话原话片段"
    }
  ]
}
```

### 8.3 写入规则

- `who=user`：同 topic 直接覆盖，不进待确认
- `who=her`：同 topic 且内容冲突 → `pending.json`
- 重复文本直接跳过
- 每轮最多 `memory.canon.maxPerTurn = 2` 条 claim
- `places` 交给地点模块
- `scheduleEdits` 按日期分组，交给日程编辑模块

### 8.4 待确认

`pending.json` 存待确认条目，设置页可以"采纳/忽略"。

```json
{
  "id": 1,
  "who": "her",
  "topic": "工作",
  "text": "新说法",
  "existingText": "旧说法",
  "status": "open|adopted|ignored",
  "createdAt": 0
}
```

---

## 9. 小目条（facts / persona board）

小目条是角色的"素材池"，按关键词召回后拼进人设。

### 9.1 格式

```json
{
  "id": 4,
  "text": "手机:小米 14",
  "keys": ["手机"],
  "who": "her|you",
  "state": "on|off",
  "replacedBy": 5,
  "firstAt": 0,
  "lastAt": 0,
  "count": 0
}
```

### 9.2 规则

- 「关键词:内容」自动取冒号前 1~8 字
- `玩家:` / `她:` 前缀决定归属
- 新增同归属且关键词重叠 → 旧条停用，记 `replacedBy`
- 召回：`matchFacts(profile, text)`，最多 2 条
- 注入：拼进 `renderPersona(profile, { matched })`，不单独开块

### 9.3 基调

`character.personaBrief`（或旧字段 `brief`）是性格/口癖，单独编辑；人设原文是 `persona`。

---

## 10. 情绪系统

### 10.1 五维

```
affection  好感
trust      信任
valence    心情
arousal    唤醒
dominance  掌控
```

### 10.2 更新链路

```
analyzer 情绪增量
  ↓ 没有时
LLM appraiser
  ↓ 没有时
规则 appraisal（配置的正则表）
```

### 10.3 衰减与弹性

- 半衰期衰减（`emotion.halfLifeHours`）
- 弹性回归：偏离越大回落越快
- 回落的一部分沉淀成好感/信任
- 标签迟滞：`labelHysteresis`，避免心情标签来回跳

### 10.4 表达

`posture.js` 把五维映射成：

```
energy: high | mid | low
warmth: warm | neutral | cold
talk:   high | normal | low
```

再生成 `plan`（长度/条数/语气）与 `emotionHint`，供判断器和 `[本轮判断]` 使用。

---

## 11. 地点模块

### 11.1 数据

```json
{
  "id": "place_xxx",
  "kind": "place",
  "name": "旧货市场",
  "parent": null,
  "aliases": ["旧货市场门口"],
  "parts": [{ "name": "修表摊" }],
  "facts": [{ "text": "周末人多", "origin": "analyzer" }],
  "refCount": 3,
  "lastSeenAt": "…"
}
```

### 11.2 匹配

```
1. 场景里记着的地点（id 优先，其次名字/别名/包含关系）
2. 用户这句话里提到的地点（最长名字优先）
3. 场景更泛、话里更具体 → 用话里那条
4. 父级不能盖掉当前房间
```

### 11.3 弱地点

```
refCount ≤ 1
且 via=text
且无 facts / parts / parent / 子地点
→ 默认不注入
```

`config.place.includeWeak=true` 时也带出。

### 11.4 写入

- 场景 move → 创建/更新地点，`refCount+1`
- analyzer placeDetails → 追加 fact
- canon places → 建父子结构
- 只在运行时内存里操作，写入统一由 runtime 落盘

---

## 12. 日程模块

### 12.1 数据

```json
{
  "version": 1,
  "date": "2026-12-12",
  "items": [
    {
      "id": "s_xxx",
      "window": ["上午", "上午"],
      "what": "去旧货市场淘零件",
      "place": "旧货市场",
      "status": "planned|doing|done|missed|cancelled",
      "weight": 2
    }
  ],
  "editsToday": 0
}
```

### 12.2 生成

- 当天没有日程时生成
- 输入：人设/设定（canonLines）、已知地点、已有约定
- 输出 3~4 条，分布在不同时段
- 失败退化为空，不影响聊天

### 12.3 推进

按当前时间把条目改成：

```
planned → doing → done
过期未做 → missed
```

"用户是否在场""今天是否聊过"会影响 missed 判定。

### 12.4 修正

canon 的 `scheduleEdits`：

- `cancel` / `postpone` / `move` / `add`
- 每条必须带 `evidence`（对话原话片段）
- 按日期分组应用
- `editsToday` 有上限（默认 5）

---

## 13. 空白时间对齐（reconcile）

### 13.1 策略

```
gap < 2 分钟       什么都不做
2 ~ 20 分钟        只注入一句"拿不准"
≥ 20 分钟          调模型推算
```

### 13.2 输出

```json
{
  "confidence": "high|low|none",
  "place": "旧货市场",
  "activity": "挑零件",
  "clearNext": ["看电影"],
  "certainGone": false,
  "possible": [{ "place": "家", "activity": "睡觉", "weight": 0.5 }],
  "note": "…"
}
```

### 13.3 决策

```
high + 有 place/activity → advance（真正改场景）
high + 只有 clearNext   → 不推进
certainGone             → 不推进，只注入"肯定走了"
low                     → 注入可能性
```

---

## 14. 补话与主动开口

### 14.1 补话

```
主回复完成后
  → 门控（开关/收尾/防御/情绪）
  → LLM 一次调用：判定 + 生成
  → 延迟 1.5~4 秒
  → 逐条发送（每条 ≤20 字，最多 2 条）
```

新用户消息会让旧补话失效（epoch）。

### 14.2 主动开口

```
每 60 秒 tick：
  enabled
  静默 > idleMinutes（默认 25）
  距上次 > cooldownMinutes（默认 90）
  当天次数 < dailyLimit（默认 3）
  不在安静时段（默认 0~7）
  → pickTopic（日程/场景/记忆）
  → 生成一句话
  → acceptOutgoing（去引号、去重、限长）
  → 写入会话（meta.proactive）
```

### 14.3 节奏

`rhythm` 目前只保存参数；渲染层逐字显示未接入（字段保留）。

---

## 15. 跨会话互通（bus）

### 15.1 工具

```
agents_list  → 列出可联系的角色
agents_send  → 给目标发消息
```

### 15.2 peer 解析

- 从各会话人设取名字
- 重名加短 ID
- 支持 `bus.aliases` 手动映射

### 15.3 限流

```
每对角色每分钟最多 2 条（bus.ratePerMinute）
```

### 15.4 入站

- 消息带 `[来自 XXX]` 前缀
- `parseInbound` 解析发件人
- judge 的 `replyTo` 决定要不要回复
- `bus.wake`：`followup` 或 `steer`

### 15.5 安全

- 消息带 `id`，不直接写坏会话日志
- 只投递到目标会话，不跨角色改记忆

---

## 16. 存储

### 16.1 根目录

```
$DSH_HOME/storages/companion/
```

未设置时：

```
~/.dsh/storages/companion/
```

### 16.2 布局

```
companion/
  preset-diag.json
  tool-registry.json
  tool-registry-error.json
  bus-state.json
  bus-diag.json
  <characterId>/
    character.json        人设 + 小目条（facts）
    state.json            五维 + 场景
    settings.json         每角色设置
    pending.json          待确认
    memories.jsonl        记忆
    appraisals.jsonl      情绪评价
    schedule.json         旧版单文件日程
    schedules/YYYY-MM-DD.json
    multimsg.json         补话/主动日志
    recent-turns.json     最近轮次
    last-injection.json   最近一次注入
    last-reconcile.json   最近对齐报告
    last-schedule.json    最近日程报告
    last-schedule-edit.json
    extractor-diag.json   抽取器诊断
    consolidated.json     归纳时间戳
```

### 16.3 隔离说明

存储按 **`characterId`** 分区。DSH 的会话 id 用于：

- 补话的目标会话
- 打字状态
- 互通投递

不用于记忆/情绪分区。一个角色在多个会话里共享同一份记忆与状态。

### 16.4 写入方式

- JSONL 追加写
- JSON 全量覆盖
- 所有读取容忍 BOM
- 写入无 BOM UTF-8

---

## 17. 配置

### 17.1 配置段

```
character store embedding extraction analyzer scene place schedule
reconcile messaging proactive rhythm appraisal memory identity
retrieval emotion elastic injection replyPlan adult bus tools
```

### 17.2 关键默认值

```js
embedding.mode = 'off'          // off | external
retrieval.topK = 8
retrieval.budgetTokens = 400
injection.maxTokens = 640
replyPlan.useJudge = true
replyPlan.historyTurns = 3
replyPlan.maxTokens = 500
replyPlan.timeoutMs = 10000
memory.canon.maxPerTurn = 2
memory.canon.injectLimit = 3
memory.canon.profileInjectLimit = 4
memory.consolidateEnabled = false
memory.consolidateDays = 7
schedule.maxItems = 4
schedule.maxEditsPerDay = 5
reconcile.minMinutes = 2
reconcile.gapMinutes = 20
reconcile.maxTokens = 4000
proactive.enabled = false
proactive.idleMinutes = 25
proactive.cooldownMinutes = 90
proactive.dailyLimit = 3
messaging.followUp.enabled = false
extraction.strategy = 'heuristic'   // heuristic | llm | hybrid
adult.enabled = false
bus.enabled = true
bus.ratePerMinute = 2
```

### 17.3 合并规则

- 对象逐键深合并
- 数组整体替换
- 未知字段保留
- 数值会做范围钳制（例如 `ratePerMinute` 0~20）

---

## 18. DSH 集成

### 18.1 插件入口

```
cordis.patch.yml
  companion-host      存储 / HTTP 路由 / 工具
  preset-companion    "记忆陪伴" agent preset
```

### 18.2 生命周期

```
apply(ctx)
  → 读取配置
  → 初始化 store / profile / state
  → 注册 turn 钩子（before / after）
  → 注册工具 agents_list / agents_send
  → 注册 RPC
  → 注册 preset
```

### 18.3 RPC

设置页通过 RPC 调用，主要分组：

```
snapshot
memory.add / update / remove / export / import / consolidate
emotion.set / reset
character.list / switch
embedding.discover / probe / reembed / backfill
schedule.get / save / preview
reconcile.preview
multimsg.preview / log
persona.get / update / preview / match / suggest
facts.add / update / remove
pending.accept / reject
bus.list
settings.get / update
typing.get
diagnostics.export
debug.appendProbe / appendTurn / probe
```

### 18.4 工具

```
agents_list
agents_send
```

工具失败不影响主回复。

---

## 19. 诊断与日志

| 文件 | 内容 |
|---|---|
| `last-injection.json` | 最近一次注入的块与长度 |
| `last-reconcile.json` | 对齐策略、耗时、原始输出 |
| `last-schedule.json` | 日程生成结果 |
| `last-schedule-edit.json` | 日程修正应用结果 |
| `extractor-diag.json` | 抽取策略选择（heuristic/llm/fallback） |
| `preset-diag.json` | preset 注入诊断 |
| `tool-registry.json` | 工具注册结果 |
| `multimsg.json` | 补话/主动生成日志 |
| `recent-turns.json` | 最近轮次 |

排查顺序：

```
1. extractor-diag：抽取是不是走了 heuristic
2. last-injection：块有没有进去、长度多少
3. last-reconcile：对齐有没有跑、原始输出
4. multimsg：补话/主动为什么没发
5. tool-registry / preset-diag：DSH 集成是否正常
```

---

## 20. 测试

```
test/*.test.js   31 个文件
npm test         通过 node --test 跑
```

覆盖重点：

- compose 块顺序与预算
- judge 解析与长度推导
- canon 冲突 / pending
- 记忆去重 / 检索 / 保留
- 情绪弹性 / 标签迟滞
- 地点匹配 / 弱地点
- 日程推进 / 修正
- 补话门控 / 主动限流
- bus 限流 / 入站解析
- DSH 接线

运行：

```bash
npm test
```

---

## 21. 已知限制

1. **存储按角色，不按会话**：一个角色多会话共享记忆/情绪。
2. **互通是会话投递**，不是多角色群聊。
3. **关系槽**只支持 `predicate=relation` 的简单结构（entities/value），没有完整的关系时间线。
4. **`[关系]/[当前]` 依赖 predicate**：老记忆没有 predicate，不会出现在这两块。
5. **reconcile 可能空返回**：推理模型 maxTokens 被 reasoning 吃掉，已加重试与 4000 预算，仍可能失败。
6. **日程修正可能被拒绝**：没有 evidence、超过每日上限、时段冲突都会跳过。
7. **小目条在 character.json**：`normalizeProfile` 会裁未知字段，新增字段要同步改 normalize。
8. **节奏渲染未接入**：`rhythm.typingCharMs` 只是参数。
9. **搜索字段依赖宿主**：`search:true` 需要 DSH 的 web_search 工具，否则无效果。
10. **alpha 版本**：RPC 与数据结构可能变，升级前备份 `~/.dsh/storages/companion`。

---

## 22. 版本与提交

```
package: dsh-shbot@0.0.7-alpha
branch:  main
commit:  7b54984 fix(multimsg): 暂停补话，等安全方案；会话已修复
```

安装：

```bash
dsh plugin --profile web add "github:sh17632/dsh-shbot#v0.0.7-alpha"
```

本地开发：

```bash
dsh plugin --profile web add "link:D:/path/to/dsh-shbot"
```

---

*本文由当前源码整理；改代码后请同步更新对应章节。*
