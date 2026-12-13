# dsh-shbot

给 **一个 agent** 装上长期记忆、情绪状态、表达判断和跨会话互通的 DSH 插件。

不是通用助手，也不是角色扮演卡：它让一个角色**记得住、有情绪、会判断怎么回**，并且能和另一个会话里的角色互相发消息。

## 它是什么

- **记忆**：事实 / 事件 / 约定 / 反思，向量 + 词法检索；
- **设定层**：她自己编的世界（家庭、经历、物件），与事实分开；
- **情绪**：好感 / 信任 / 心情 / 唤醒 / 掌控，五维 + 衰减 + 弹性回归；
- **判断器**：每轮先决定怎么说——回答/反应/追问/分享、长度、是否联网、是否纠正矛盾、是否联系另一个角色；
- **互通**：`agents_send` 给另一个会话发消息，对方真的会跑一轮；
- **按角色隔离**：每个角色独立的人设、记忆、情绪、设置；同一角色的多个会话共享这些数据，会话 id 只用于补话/打字/互通投递；
- **本地**：数据在 `~/.dsh/storages/companion`，不上传。

## 功能

### 记忆

- 自动抽取事实、事件、约定、反思；
- 精确去重、语义去重、换新检测；
- 冲突进待确认，不静默覆盖；
- 手动加、改、删、置顶、导出/导入；
- 向量回填与重算；
- 时间锚点：每条记忆带日期，支持“4 月 28 号”这类查询。

### 设定（canon）

- 模型即兴编出的“她自己世界”的内容；
- 独立于事实记忆，注入为 `[角色设定]`；
- 与已有设定冲突时进待确认；
- 用户自己的稳定信息单独存为 `who=user`，注入 `[关于你]`，同 topic 直接覆盖。

### 情绪

- 五维状态，半衰期衰减；
- LLM 评价 + 规则兜底；
- 弹性回归：偏离越大回落越快，回落的一部分沉淀成好感/信任；
- 低情绪会影响回复长度和语气；
- 标签迟滞，避免心情标签来回跳。

### 判断器（planner）

每轮一次小调用，输出：

```json
{
  "mode": "answer | react | ask | share | deflect",
  "demand": "high | some | none",
  "willingness": "high | normal | low",
  "length": "tiny | short | normal | long",
  "lines": 1,
  "search": false,
  "closing": false,
  "conflict": false,
  "conflictWith": "",
  "scene": "together | remote | unknown",
  "contact": null,
  "replyTo": "",
  "topic": "",
  "anchor": -1,
  "reason": "≤10 字"
}
```

- `demand × willingness` 决定长度；
- `anchor` 指定本轮优先使用的素材编号；
- `conflict` 检测前后矛盾，避免顺着用户改口；
- `closing` 只负责"道别时不追问"，其余提问自由交给模型；
- `contact` / `replyTo` 用于跨会话互通。

### 跨会话互通

- `agents_list`：列出可联系的角色（自动从各会话人设取名，重名加短 ID）；
- `agents_send`：给目标发消息，对方下一轮处理；
- 每对角色每分钟限流（默认 2 条，可调）；
- 消息带 `id`，不会写坏会话日志。

## 安装

从 GitHub 安装（推荐，指定 tag 便于回滚）：

```bash
dsh plugin --profile web add "github:sh17632/dsh-shbot#v0.0.7-alpha"
```

如果 `add` 之后插件没有自动启用，在 `profiles/web/package.json` 里确认：

```json
"dependencies": { "dsh-shbot": "github:sh17632/dsh-shbot#v0.0.7-alpha" },
"dsh": { "profile": { "bundles": ["dsh-shbot"] } }
```

然后重启 DSH。

本地开发时也可以用链接：

```bash
dsh plugin --profile web add "link:D:/path/to/dsh-shbot"
```

## 更新

换 tag 重新装一次即可，数据（`~/.dsh/storages/companion`）不受影响：

```bash
dsh plugin --profile web add "github:sh17632/dsh-shbot#v0.0.7-alpha"
# 重启 DSH
```

版本记录见下方「版本」，也可以用 `gh release list -R sh17632/dsh-shbot` 查看。

## 配置

`cordis.patch.yml` 会插入：

- `companion-host`：存储、HTTP 路由；
- `preset-companion`：「记忆陪伴」agent preset。

主要配置：

```yaml
appraisal:      # 情绪评价（LLM）
memory:         # 记忆保留、归纳、设定去重
emotion:
  elastic:      # 弹性回归参数
bus:            # 互通开关、限流
adult:          # 成人向开关（仅提示词）
```

## 设置页

```
设置 → 记忆与情绪
  ├─ 人设：人设原文、口吻、示例、小目条池、命中测试
  ├─ 记忆：检索、管理、设定、维护、导出/导入
  ├─ 情绪：五维、弹性回归参数、最近评价
  ├─ 消息：话术、表情、成人向、互通、节奏
  └─ 会话：每会话导出/导入/清空/删除
```

## 文档

- [技术细节：调用链、提示词、存储、配置](docs/technical.md)
- [定位：有记忆和情绪的人](docs/positioning.md)
- [计划表](docs/plan.md)
- [实测记录](docs/testing.md)

## 版本

| 版本 | 内容 |
|---|---|
| `v0.0.1-stable` | 记忆、情绪、人设、会话隔离、向量、工具 |
| `v0.0.2-stable` | 判断器 conflict/closing、弹性情绪、成人向、人设同步修复 |
| `v0.0.3-stable` | 跨会话互通、ask 守卫 |
| `v0.0.4-stable` | 更名 dsh-shbot，文档与介绍更新 |
| `v0.0.5-stable` | hybrid 闭包与静默失败修复 |
| `v0.0.6-stable` | AGPL-3.0 |
| `v0.0.7-alpha` | 地点系统（父子/别名/id）、日程系统、对齐器、去性别化提示词、压缩补进预设 |

## 已知问题

1. 互通限流是“拒绝发送”，没有真正打断目标；
2. 移动端设置页有样式溢出；
3. 判断器字段偏多，后续需要合并；
4. 种子记忆（脚本生成）模板化偏明显；
5. 长回复仍靠提示词约束，没有硬性 maxTokens 上限。

## License

AGPL-3.0-only

这个项目可以自由使用、修改、自建服务；但如果你修改后把它作为网络服务提供给别人用，
必须把修改后的源码一并公开。完整条款见 [LICENSE](LICENSE)。

如果你希望以更宽松的方式使用（例如闭源分发、或公司政策不允许 AGPL），
可以联系作者单独授权。
