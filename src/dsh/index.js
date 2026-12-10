/**
 * DSH 宿主插件入口：
 *   - systemPrompt.context：每步注入记忆与情绪（required，不会被 includeRuntimeContext:false 抑制）
 *   - agent/pre-step：检索并组装本轮注入文本
 *   - session/event(assistant/message)：异步抽取、写记忆、更新情绪
 *
 * 这个文件只做接线，业务逻辑都在 core/ 与 adapters/，便于单测和替换。
 */
import os from 'node:os'
import fs from 'node:fs/promises'
import { readFileSync, writeFileSync } from 'node:fs'
import zlib from 'node:zlib'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'

import { resolveConfig } from '../core/config.js'
import { canonPrompt, decideCanonClaim, isAboutUser, parseClaims, parsePlaces } from '../core/canon.js'
import { emotionHint, planFor, postureOf, renderPlan } from '../core/posture.js'
import { pickAnchors, renderAnchors } from '../core/associate.js'
import {
  LENGTH_CAPS,
  buildJudgePrompt,
  normalizeDecision,
  parseJudge,
  renderDecision,
  withAskGuard,
} from '../core/judge.js'
import { applySceneChanges, detectScene, migrateScene, nextTexts, renderScene, sceneHint, sceneSnapshot, sceneTogether } from '../core/scene.js'
import { buildAnalyzerPrompt, describeChange, parseAnalysis, validateChanges } from '../core/analyzer.js'
import { RECONCILE_SYSTEM, buildGapPrompt, decideReconcile, formatGap, parseGapResult, renderGapBlock, trustUserOverScene } from '../core/reconcile.js'
import { collectDiagnostics } from './diagnostics.js'
import { createRegistry } from '../core/modules.js'
import { createPlaceModule } from '../modules/place/index.js'
import { normalizePlace, resolvePlaceRef, resolveSceneRefs } from '../modules/place/model.js'
import { createScheduleModule } from '../modules/schedule/index.js'
import { DEFAULT_WINDOWS, normalizeItem, normalizeSchedule } from '../modules/schedule/model.js'
import { renderScheduleBlock } from '../modules/schedule/render.js'
import { SCHEDULE_SYSTEM, buildSchedulePrompt, parseSchedule } from '../modules/schedule/generate.js'
import { applyScheduleEdits, parseScheduleEdits } from '../modules/schedule/edit.js'
import {
  CONFLICT_SYSTEM,
  applyConflict,
  buildConflictPrompt,
  fallbackConflict,
  parseConflict,
} from '../modules/schedule/conflict.js'
import { createReconcileModule } from '../modules/reconcile/index.js'

// 插件仓库根目录（src/dsh/index.js -> ../..），用于读版本号
const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
import { appendTurns, repeatedPhrases, trimTurns } from '../core/history.js'
import {
  acceptOutgoing,
  buildFollowUpPrompt,
  buildProactivePrompt,
  gapFor,
  normalizeFollowUpConfig,
  normalizeProactiveConfig,
  parseFollowUpReply,
  pickTopic,
  shouldAttemptFollowUp,
  shouldProactive,
} from '../core/multimsg.js'
import { jaccard } from '../core/tokenize.js'
import { checkRate, inboundBody, inboundText, needsReply, parseInbound, peersFromSessions, recordSend, resolvePeer } from '../core/bus.js'
import { createHeuristicExtractor } from '../core/extract.js'
import { createLlmExtractor } from '../adapters/llm-extractor.js'
import { createWriter, makeId, normalizeText } from '../core/memory-writer.js'
import { retrieve } from '../core/retrieval.js'
import { compose } from '../core/compose.js'
import {
  createInitialState,
  decayState,
  labelFor,
  expressionFor,
  moodTag,
  step as emotionStep,
} from '../core/emotion.js'
import { parseTimeWindow } from '../core/time.js'
import { createFileStore, appendJsonl, readJson, writeJson } from '../adapters/file-store.js'
import { createEmbeddingClient, createNullEmbedder } from '../adapters/embedding.js'
import { createLlmAppraiser } from '../adapters/llm-appraiser.js'
import {
  applyFactChange,
  defaultProfile,
  detectPending,
  initialsOf,
  matchFacts,
  normalizeProfile,
  renderPersona,
} from '../core/persona.js'

export const name = 'companion'
export const inject = ['systemPrompt', 'connection', 'llm', 'tools']

function textOf(message) {
  if (!message) return ''
  const content = message.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => {
      if (typeof block === 'string') return block
      if (block?.type === 'text') return block.text ?? ''
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

function resolveRoot(config) {
  if (config.store.root) return path.resolve(config.store.root)
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'storages', 'companion')
}

const MEMORY_KINDS = new Set(['fact', 'episode', 'commitment', 'reflection', 'canon'])
const EMOTION_FIELDS = ['affection', 'trust', 'valence', 'arousal', 'dominance']

/** 过滤掉 embedding 等内部字段，给界面用的公开视图。 */
function currentValuesFrom(records, profile = null) {
  const herNames = [profile?.name].filter(Boolean)
  const userNames = [profile?.playerName].filter(Boolean)
  const map = new Map()
  for (const record of records) {
    if (record.kind !== 'fact' || record.validTo || !record.predicate) continue
    if (record.predicate === 'relation') continue
    const key = String(record.predicate) + '|' + (record.entities ?? []).join(',')
    const previous = map.get(key)
    if (!previous || Date.parse(record.validFrom) > Date.parse(previous.validFrom)) map.set(key, record)
  }
  return [...map.values()]
    .sort((a, b) => Date.parse(b.validFrom) - Date.parse(a.validFrom))
    .slice(0, 6)
    .map((record) => {
      const text = String(record.text)
      // 锚点前缀里没有「谁」，主语只能从正文或写入时记下的 subject 判断
      const body = text.replace(/^\[[^\]]*\]\s*/, '')
      const derived = /^(用户|你)/.test(body) ? 'user'
        : /^(我|她|本人)/.test(body) ? 'her'
          : herNames.some((name) => body.startsWith(name)) ? 'her'
            : userNames.some((name) => body.startsWith(name)) ? 'user'
              : null
      const subject = record.subject ?? derived
      const hasColon = /[：:]/.test(body)
      const labels = { name: '名字', like: '喜欢', dislike: '讨厌', birthday: '生日', habit: '习惯', appointment: '约定' }
      const label = hasColon ? body.split(/[：:]/)[0] : (labels[record.predicate] ?? '备注')
      const value = hasColon ? body.split(/[：:]/).slice(1).join('：') : (record.value || body)
      return { label: subject ? `${label}（${subject === 'her' ? '她' : '你'}）` : label, value }
    })
}

function publicRecord(record) {
  return {
    id: record.id,
    kind: record.kind,
    text: record.text,
    importance: record.importance ?? 0.5,
    mood: record.mood ?? null,
    predicate: record.predicate ?? null,
    entities: record.entities ?? [],
    createdAt: record.createdAt,
    validFrom: record.validFrom,
    validTo: record.validTo ?? null,
    useCount: record.useCount ?? 0,
    lastUsedAt: record.lastUsedAt ?? null,
    source: record.source ?? null,
    pinned: record.pinned === true,
    dueAt: record.dueAt ?? null,
    initials: initialsOf(record.text),
  }
}

function rpcOk(value) {
  return { ok: true, value }
}

function rpcFail(code, message) {
  return { ok: false, error: { code, message } }
}

class Runtime {
  constructor(ctx, config) {
    this.ctx = ctx
    this.config = config
    this.logger = ctx.logger ?? console
    this.root = resolveRoot(config)
    // 同步预读人设：systemPrompt.section 是同步求值，异步 load 可能还没跑完
    try {
      const profileFile = path.join(this.root, config.character.id, 'character.json')
      const raw = JSON.parse(readFileSync(profileFile, 'utf8').replace(/^\uFEFF/, ''))
      this.profile = normalizeProfile(raw, config.character.name || '香雪')
      this.personaText = renderPersona(this.profile, {})
    } catch {
      this.profile = null
      this.personaText = ''
    }
    this.store = null
    // 模块注册表：目前只有地点，后续新功能按同样契约挂进来
    this.modules = createRegistry([createReconcileModule(), createPlaceModule(), createScheduleModule()])
    this.state = null
    this.stateFile = null
    this.embedder = null
    this.extractor = null
    this.writer = null
    this.text = ''
    // 待配对的本轮记录：连发时不能互相覆盖（单槽会让 A 的回复用 B 的输入去抽记忆）
    this.pendingTurns = []
    this.typing = new Map()
    this.chain = Promise.resolve()
  }

  async load() {
    if (this.state) return
    const characterId = this.config.character.id
    this.store = await createFileStore({
      root: this.root,
      characterId,
      fileName: this.config.store.memoriesFile,
      logger: this.logger,
    })
    this.stateFile = path.join(this.root, characterId, this.config.store.stateFile)
    const now = Date.now()
    const stored = await readJson(this.stateFile)
    this.state = stored?.affection !== undefined
      ? decayState(stored, this.config, now)
      : createInitialState(this.config, now)
    this.settingsPath = path.join(this.root, characterId, this.config.store.settingsFile)
    this.turnsPath = path.join(this.root, characterId, 'recent-turns.json')
    const overrides = await readJson(this.settingsPath)
    if (overrides?.messaging) Object.assign(this.config.messaging, overrides.messaging)
    if (overrides?.rhythm) Object.assign(this.config.rhythm, overrides.rhythm)
    const globalSettings = await readJson(path.join(this.root, 'global-settings.json'))
    if (globalSettings?.embedding) Object.assign(this.config.embedding, globalSettings.embedding)
    if (overrides?.embedding) Object.assign(this.config.embedding, overrides.embedding)
    if (overrides?.memory) Object.assign(this.config.memory, overrides.memory)
    if (overrides?.tools) Object.assign(this.config.tools, overrides.tools)
    if (overrides?.replyPlan) Object.assign(this.config.replyPlan, overrides.replyPlan)
    if (overrides?.emotion?.elastic) Object.assign(this.config.emotion.elastic, overrides.emotion.elastic)
    if (overrides?.adult) Object.assign(this.config.adult, overrides.adult)
    if (overrides?.bus) Object.assign(this.config.bus, overrides.bus)
    const savedTurns = await readJson(this.turnsPath).catch(() => null)
    if (Array.isArray(savedTurns)) this.history = trimTurns(savedTurns, this.config.replyPlan?.historyTurns ?? 3)
    this.scheduleDir = path.join(this.root, characterId, 'schedules')
    this.scheduleFile = this.schedulePathFor(this.scheduleDayKey())
    const savedSchedule = await readJson(this.scheduleFile).catch(() => null)
      ?? await readJson(path.join(this.root, characterId, 'schedule.json')).catch(() => null)
    this.schedule = savedSchedule ? normalizeSchedule(savedSchedule) : null
    if (overrides?.extraction?.strategy) this.config.extraction.strategy = overrides.extraction.strategy
    // 多条消息与主动开口
    this.multimsgPath = path.join(this.root, characterId, 'multimsg.json')
    const savedMulti = await readJson(this.multimsgPath).catch(() => null)
    this.multimsg = {
      date: String(savedMulti?.date ?? ''),
      proactiveCount: Number(savedMulti?.proactiveCount ?? 0),
      lastProactiveAt: Number(savedMulti?.lastProactiveAt ?? 0) || null,
      log: Array.isArray(savedMulti?.log) ? savedMulti.log.slice(-10) : [],
    }
    this.followTimers = this.followTimers ?? new Set()
    this.lastAppendedTurn = Number(savedMulti?.lastAppendedTurn ?? 0) || 0
    this.complete = this.createComplete()
    this.extractor = this.createExtractor()
    this.embedder = this.config.embedding.mode === 'external'
      ? createEmbeddingClient(this.config, { logger: this.logger })
      : createNullEmbedder()
    this.writer = createWriter({
      config: this.config,
      store: this.store,
      embedder: this.embedder?.enabled ? this.embedder : null,
    })
    this.appraisalStore = await createFileStore({
      root: this.root,
      characterId,
      fileName: this.config.store.appraisalsFile,
      logger: this.logger,
    })
    await this.archiveOldRecords()

    this.profilePath = path.join(this.root, characterId, 'character.json')
    this.pendingPath = path.join(this.root, characterId, 'pending.json')
    this.profile = normalizeProfile(await readJson(this.profilePath), this.config.character.name || '香雪')
    this.pending = (await readJson(this.pendingPath)) ?? []
    this.personaText = renderPersona(this.profile, {})
    this.appraiser = createLlmAppraiser({
      complete: this.complete,
      config: this.config,
      logger: this.logger,
    })
  }

  /** 消息规则与节奏参数：保存到 settings.json，并立即影响注入。 */
  async updateSettings(patch) {
    await this.load()
    const clampInt = (value, lo, hi, fallback) => {
      if (value === '' || value === null || value === undefined) return fallback
      const n = Math.round(Number(value))
      return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback
    }
    const clampNum = (value, lo, hi, fallback) => {
      if (value === '' || value === null || value === undefined) return fallback
      const n = Number(value)
      return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback
    }

    const messaging = { ...this.config.messaging, ...(patch?.messaging ?? {}) }
    messaging.maxPartChars = clampInt(messaging.maxPartChars, 5, 50, 20)
    messaging.maxParts = clampInt(messaging.maxParts, 1, 8, 4)
    messaging.emojiEnabled = messaging.emojiEnabled !== false
    messaging.emojiChance = clampNum(messaging.emojiChance, 0, 1, 0.35)
    messaging.noStageDirections = Boolean(messaging.noStageDirections)
    if (Array.isArray(messaging.reluctantWords)) {
      messaging.reluctantWords = messaging.reluctantWords.map(String).filter(Boolean).slice(0, 30)
    }

    const rhythm = { ...this.config.rhythm, ...(patch?.rhythm ?? {}) }
    rhythm.enabled = Boolean(rhythm.enabled)
    rhythm.readMinMs = clampInt(rhythm.readMinMs, 0, 30000, 2700)
    rhythm.readCharMs = clampInt(rhythm.readCharMs, 0, 2000, 400)
    rhythm.readAccelMs = clampInt(rhythm.readAccelMs, 0, 1000, 110)
    rhythm.typingCharMs = clampInt(rhythm.typingCharMs, 20, 3000, 280)
    rhythm.typingAccelMs = clampInt(rhythm.typingAccelMs, 0, 1000, 20)
    rhythm.jitterMs = clampInt(rhythm.jitterMs, 0, 30000, 3800)
    rhythm.earlySendMs = clampInt(rhythm.earlySendMs, 0, 300000, 30000)
    rhythm.mergeMs = clampInt(rhythm.mergeMs, 0, 10000, 1800)
    rhythm.preReplyDelay = Boolean(rhythm.preReplyDelay)
    rhythm.maxDelayMs = clampInt(rhythm.maxDelayMs, 0, 60000, 12000)

    messaging.followUp = normalizeFollowUpConfig({ ...(this.config.messaging.followUp ?? {}), ...(patch?.messaging?.followUp ?? {}) })
    const proactive = normalizeProactiveConfig({ ...(this.config.proactive ?? {}), ...(patch?.proactive ?? {}) })
    this.config.messaging = messaging
    this.config.proactive = proactive
    this.config.rhythm = rhythm
    const embedding = { ...this.config.embedding, ...(patch?.embedding ?? {}) }
    if (typeof embedding.url === 'string') embedding.url = embedding.url.trim().slice(0, 300)
    if (typeof embedding.model === 'string') embedding.model = embedding.model.trim().slice(0, 120)
    embedding.mode = embedding.mode === 'external' ? 'external' : 'off'
    embedding.dimensions = clampInt(embedding.dimensions, 8, 8192, 1024)

    const memory = { ...this.config.memory, ...(patch?.memory ?? {}) }
    memory.retentionEnabled = Boolean(memory.retentionEnabled)
    memory.consolidateEnabled = Boolean(memory.consolidateEnabled)
    memory.retentionDays = clampInt(memory.retentionDays, 1, 3650, 365)
    memory.consolidateDays = clampInt(memory.consolidateDays, 1, 365, 7)
    memory.minImportance = clampNum(memory.minImportance, 0, 1, 0.45)

    const elastic = { ...this.config.emotion.elastic, ...(patch?.emotion?.elastic ?? {}) }
    elastic.enabled = elastic.enabled !== false
    elastic.clamp = clampNum(elastic.clamp, 0.05, 1, 0.5)
    elastic.k = clampNum(elastic.k, 0, 2, 0.6)
    elastic.minStep = clampNum(elastic.minStep, 0, 0.1, 0.01)
    elastic.affectionRetain = clampNum(elastic.affectionRetain, 0, 0.5, 0.15)
    elastic.trustRetain = clampNum(elastic.trustRetain, 0, 0.2, 0.02)
    elastic.labelHysteresis = clampNum(elastic.labelHysteresis, 0, 0.2, 0.05)
    elastic.idleHalfLifeHours = clampNum(elastic.idleHalfLifeHours, 0.5, 48, 4)

    const tools = { ...this.config.tools, ...(patch?.tools ?? {}) }
    tools.memory = Boolean(tools.memory)

    const strategy = ['heuristic', 'llm', 'hybrid'].includes(patch?.extraction?.strategy)
      ? patch.extraction.strategy
      : this.config.extraction.strategy

    this.config.messaging = messaging
    this.config.rhythm = rhythm
    this.config.embedding = embedding
    this.config.memory = memory
    this.config.extraction.strategy = strategy
    this.config.tools = tools
    this.config.emotion.elastic = elastic
    const replyPlan = { ...this.config.replyPlan, ...(patch?.replyPlan ?? {}) }
    replyPlan.historyTurns = clampInt(replyPlan.historyTurns, 1, 6, 3)
    replyPlan.enabled = replyPlan.enabled !== false
    replyPlan.useJudge = replyPlan.useJudge !== false
    this.config.replyPlan = replyPlan
    const adult = { ...this.config.adult, ...(patch?.adult ?? {}) }
    adult.enabled = Boolean(adult.enabled)
    adult.ageConfirmed = Boolean(adult.ageConfirmed)
    this.config.adult = adult
    const bus = { ...this.config.bus, ...(patch?.bus ?? {}) }
    bus.enabled = bus.enabled !== false
    bus.ratePerMinute = clampInt(bus.ratePerMinute, 0, 20, 2)
    bus.wake = bus.wake === 'steer' ? 'steer' : 'followup'
    bus.aliases = bus.aliases && typeof bus.aliases === 'object' ? bus.aliases : {}
    this.config.bus = bus

    this.embedder = embedding.mode === 'external'
      ? createEmbeddingClient(this.config, { logger: this.logger })
      : createNullEmbedder()
    this.writer = createWriter({
      config: this.config,
      store: this.store,
      embedder: this.embedder?.enabled ? this.embedder : null,
    })
    this.extractor = this.createExtractor()

    await writeJson(this.settingsPath, {
      messaging,
      rhythm,
      embedding,
      memory,
      extraction: { strategy },
      tools,
      emotion: { elastic },
      replyPlan,
      adult,
    })
    return { messaging, rhythm, embedding, memory, extraction: { strategy }, tools, emotion: { elastic }, replyPlan, adult }

  }

  async saveProfile() {
    await writeJson(this.profilePath, this.profile)
    this.personaText = renderPersona(this.profile, {})
  }

  publicProfile() {
    return {
      ...this.profile,
      facts: (this.profile.facts ?? []).map((fact) => ({
        ...fact,
        initials: initialsOf(`${fact.text} ${(fact.keys ?? []).join(' ')}`),
      })),
    }
  }

  async personaGet() {
    await this.load()
    return {
      profile: this.publicProfile(),
      pending: this.pending,
      preview: renderPersona(this.profile, {}),
    }
  }

  async personaUpdate(patch) {
    await this.load()
    const next = { ...this.profile }
    for (const field of ['name', 'playerName', 'persona', 'brief']) {
      if (typeof patch?.[field] === 'string') next[field] = patch[field].slice(0, 4000)
    }
    if (['female', 'male', 'neutral'].includes(patch?.gender)) next.gender = patch.gender
    if (patch?.voice && typeof patch.voice === 'object') {
      next.voice = normalizeProfile({ voice: patch.voice }, next.name).voice
    }
    this.profile = next
    await this.saveProfile()
    return this.personaGet()
  }

  async factsAdd(input) {
    await this.load()
    const text = String(input?.text ?? '').trim()
    if (!text) throw new Error('empty fact')
    this.profile = {
      ...this.profile,
      facts: [...this.profile.facts, {
        id: makeId('f'),
        text: text.slice(0, 300),
        keys: Array.isArray(input.keys) ? input.keys.map(String).filter(Boolean).slice(0, 12) : [],
        who: input.who === 'you' ? 'you' : 'her',
        enabled: true,
        createdAt: new Date().toISOString(),
      }],
    }
    await this.saveProfile()
    return this.personaGet()
  }

  async factsUpdate(input) {
    await this.load()
    this.profile = {
      ...this.profile,
      facts: this.profile.facts.map((fact) => (fact.id !== input?.id ? fact : {
        ...fact,
        text: typeof input.text === 'string' && input.text.trim() ? input.text.trim().slice(0, 300) : fact.text,
        keys: Array.isArray(input.keys) ? input.keys.map(String).filter(Boolean).slice(0, 12) : fact.keys,
        who: input.who === 'you' ? 'you' : input.who === 'her' ? 'her' : fact.who,
        enabled: typeof input.enabled === 'boolean' ? input.enabled : fact.enabled,
      })),
    }
    await this.saveProfile()
    return this.personaGet()
  }

  async factsRemove(input) {
    await this.load()
    this.profile = { ...this.profile, facts: this.profile.facts.filter((fact) => fact.id !== input?.id) }
    await this.saveProfile()
    return this.personaGet()
  }

  async personaPreview(input) {
    await this.load()
    const text = String(input?.text ?? '').trim()
    const matched = text ? matchFacts(this.profile, text) : undefined
    return {
      text: renderPersona(this.profile, matched ? { matched } : {}),
      matched: (matched ?? []).map((fact) => fact.id),
    }
  }

  async personaMatch(input) {
    await this.load()
    const text = String(input?.text ?? '').trim()
    return {
      facts: matchFacts(this.profile, text).map((fact) => ({ ...fact, initials: initialsOf(fact.text) })),
    }
  }

  async pendingAccept(input) {
    await this.load()
    const item = this.pending.find((pending) => pending.id === input?.id)
    if (!item) throw new Error('pending not found')
    if (item.type === 'canon') {
      if (item.replaces) await this.store.update(item.replaces, { validTo: new Date().toISOString() })
      // 用户确认过的设定才算 confirmed
      await this.writer.write([{ kind: 'canon', who: 'her', text: item.text, topic: item.topic, importance: 0.6, source: { origin: 'confirmed', topic: item.topic } }])
      this.pending = this.pending.filter((pending) => pending.id !== item.id)
      await writeJson(this.pendingPath, this.pending)
      return this.personaGet()
    }
    if (item.type === 'relation') {
      if (item.replaces) await this.store.update(item.replaces, { validTo: new Date().toISOString() })
      await this.writer.write([{
        kind: 'fact',
        predicate: 'relation',
        value: item.value,
        text: item.text,
        entities: item.entities ?? [],
        importance: 0.8,
        source: { origin: 'confirmed' },
      }])
      this.pending = this.pending.filter((pending) => pending.id !== item.id)
      await writeJson(this.pendingPath, this.pending)
      return this.personaGet()
    }
    this.profile = applyFactChange(this.profile, {
      text: item.text,
      keys: item.keys,
      who: item.who,
      replaces: item.replaces,
    })
    this.pending = this.pending.filter((pending) => pending.id !== input.id)
    await this.saveProfile()
    await writeJson(this.pendingPath, this.pending)
    return this.personaGet()
  }

  async pendingReject(input) {
    await this.load()
    this.pending = this.pending.filter((pending) => pending.id !== input?.id)
    await writeJson(this.pendingPath, this.pending)
    return this.personaGet()
  }

  async personaSuggest() {
    await this.load()
    if (!this.complete) throw new Error('llm unavailable')
    const prompt = [
      '人设原文：' + (this.profile.persona || '（空）'),
      '人设基调：' + (this.profile.brief || '（空）'),
      '',
      '请补全，只输出 JSON：',
      '{"brief":"性格与说话方式，2-3 句","facts":[{"text":"一条关于角色的小设定","keys":["关键词"]}]}',
    ].join('\n')
    const raw = await this.complete({
      system: '你是人设编辑助手，只输出 JSON。',
      user: prompt,
      maxTokens: 400,
      timeoutMs: 15000,
    })
    const start = raw.indexOf('{')
    const end = raw.lastIndexOf('}')
    let data = {}
    try {
      data = start >= 0 && end > start ? JSON.parse(raw.slice(start, end + 1)) : {}
    } catch {
      data = {}
    }
    return {
      brief: typeof data.brief === 'string' ? data.brief : '',
      facts: Array.isArray(data.facts)
        ? data.facts
            .slice(0, 5)
            .map((fact) => ({ text: String(fact?.text ?? ''), keys: Array.isArray(fact?.keys) ? fact.keys.map(String) : [] }))
            .filter((fact) => fact.text)
        : [],
    }
  }

  /** 用宿主 llm 做一次一次性补全；不可用时返回 null。 */
  createExtractor() {
    const strategy = this.config.extraction.strategy
    const diag = (branch) => { try { writeFileSync(path.join(this.root, this.config.character.id, 'extractor-diag.json'), JSON.stringify({ at: new Date().toISOString(), strategy, hasPrompt: Boolean(this.config.extraction.llm?.prompt), hasComplete: Boolean(this.complete), branch })) } catch {} }
    if (strategy === 'heuristic') { diag('heuristic-strategy'); return createHeuristicExtractor(this.config) }
    const prompt = this.config.extraction.llm?.prompt
    if (!prompt || !this.complete) {
      this.logger?.warn?.('[companion] llm extraction unavailable, falling back to heuristic')
      diag('fallback-no-prompt-or-complete')
      return createHeuristicExtractor(this.config)
    }
    const heuristic = createHeuristicExtractor(this.config)
    const llm = createLlmExtractor({
      chat: async (messages) => {
        const system = messages.find((message) => message.role === 'system')?.content
        const user = messages.filter((message) => message.role !== 'system').map((message) => message.content).join('\n\n')
        return this.complete({ system, user, maxTokens: 400, timeoutMs: 15000 })
      },
      config: this.config,
      logger: this.logger,
    })
    diag('llm-or-hybrid')
    if (strategy === 'llm') {
      return { extract: (input) => llm.extract(input).catch(() => heuristic.extract(input)) }
    }
    const extraction = this.config.extraction
    return {
      async extract(input) {
        const fallback = heuristic.extract(input)
        try {
          const result = await llm.extract(input)
          return {
            facts: (result.facts ?? []).slice(0, extraction.maxFacts),
            commitments: (result.commitments ?? []).slice(0, extraction.maxCommitments),
            episodes: result.episodes ?? [],
            appraisal: result.appraisal ?? fallback.appraisal,
            scene: result.scene ?? null,
            // 透传模型原始输出：不然 last-extract 里 raw 永远是 null，没法判断
            // 是模型没给，还是给了被这里丢弃
            raw: result.raw ?? null,
            failed: result.failed === true,
          }
        } catch (error) {
          this.logger?.warn?.('[companion] hybrid extraction failed: ' + (error?.message ?? error))
          return { ...fallback, extractError: String(error?.message ?? error) }
        }
      },
    }
  }

  async archiveOldRecords() {
    const cfg = this.config.memory
    if (!cfg?.retentionEnabled) return
    const cutoff = Date.now() - cfg.retentionDays * 86_400_000
    let changed = 0
    for (const record of this.store.all()) {
      if (record.validTo || record.pinned || record.kind === 'commitment') continue
      if (Date.parse(record.createdAt) >= cutoff) continue
      if ((record.importance ?? 0.5) >= cfg.minImportance) continue
      await this.store.update(record.id, { validTo: new Date().toISOString() })
      changed += 1
    }
    if (changed > 0) this.logger?.info?.(`[companion] archived ${changed} old memories`)
  }


  async embeddingDiscover() {
    const hosts = [
      'http://127.0.0.1:1235',
      'http://127.0.0.1:11434',
      'http://127.0.0.1:1234',
      'http://127.0.0.1:8080',
      'http://127.0.0.1:8000',
    ]
    const results = await Promise.all(hosts.map(async (url) => {
      try {
        const response = await fetch(url + '/v1/models', { signal: AbortSignal.timeout(900) })
        if (!response.ok) return []
        const body = await response.json()
        const models = (body?.data ?? []).map((item) => item?.id).filter(Boolean).slice(0, 3)
        const found = []
        for (const model of models) {
          try {
            const result = await fetch(url + '/v1/embeddings', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ model, input: ['测试'] }),
              signal: AbortSignal.timeout(1800),
            })
            if (!result.ok) continue
            const payload = await result.json()
            const dim = payload?.data?.[0]?.embedding?.length
            if (Number.isInteger(dim) && dim > 0) {
              found.push({ url, model, dim })
              break
            }
          } catch {
            // 尝试下一个模型
          }
        }
        return found
      } catch {
        return []
      }
    }))
    return { found: results.flat() }
  }


  async setGlobalEmbedding(input) {
    await this.load()
    const embedding = { ...this.config.embedding, ...(input ?? {}) }
    await writeJson(path.join(this.root, 'global-settings.json'), { embedding })
    return { embedding }
  }

  async embeddingProbe(input) {
    await this.load()
    const merged = { ...this.config.embedding, ...(input ?? {}), mode: 'external' }
    if (!merged.url) return { ok: false, reason: '缺少地址' }
    const client = createEmbeddingClient({ embedding: merged }, { logger: this.logger })
    return client.probe()
  }

  async embeddingBackfill({ limit = 200 } = {}) {
    await this.load()
    await this.store.sync?.()
    if (!this.embedder?.enabled) return { ok: false, reason: 'embedding off', embedded: 0 }
    const pending = this.store.all().filter((record) => !Array.isArray(record.embedding)).slice(0, limit)
    let done = 0
    for (const record of pending) {
      try {
        const [vector] = await this.embedder.embed([record.text])
        await this.store.update(record.id, { embedding: vector })
        done += 1
      } catch (error) {
        return { ok: false, reason: error?.message ?? String(error), embedded: done }
      }
    }
    const remaining = this.store.all().filter((record) => !Array.isArray(record.embedding)).length
    return { ok: true, embedded: done, remaining }
  }


  async embeddingReembed({ limit = 500 } = {}) {
    await this.load()
    await this.store.sync?.()
    if (!this.embedder?.enabled) return { ok: false, reason: 'embedding off', embedded: 0 }
    const records = this.store.all().slice(0, limit)
    let done = 0
    for (const record of records) {
      try {
        const [vector] = await this.embedder.embed([record.text])
        await this.store.update(record.id, { embedding: vector })
        done += 1
      } catch (error) {
        return { ok: false, reason: error?.message ?? String(error), embedded: done }
      }
    }
    return { ok: true, embedded: done, total: records.length }
  }

  async memoryConsolidate(input) {
    await this.load()
    const span = Number(input?.days) > 0 ? Number(input.days) : this.config.memory.consolidateDays
    const cutoff = Date.now() - span * 86_400_000
    const episodes = this.store.all()
      .filter((record) => record.kind === 'episode' && !record.validTo && Date.parse(record.createdAt) >= cutoff)
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
    if (episodes.length === 0) return { ok: false, reason: '这段时间没有事件' }
    let text = ''
    if (this.complete) {
      try {
        text = await this.complete({
          system: '你是记忆整理器。把事件归纳成一段第三人称回忆，80 字以内，不要列表。',
          user: episodes.map((record) => `- ${record.text}`).join('\n'),
          maxTokens: 200,
          timeoutMs: 15000,
        })
      } catch {
        text = ''
      }
    }
    if (!text.trim()) text = `这段时间：${episodes.slice(-5).map((record) => record.text).join('；')}`
    const value = text.trim().slice(0, 200)
    await this.writer.write([{ kind: 'reflection', text: value, importance: 0.8, source: { consolidated: episodes.length } }])
    return { ok: true, text: value, from: episodes.length }
  }

  async syncIdentity(extracted) {
    if (!this.config.identity?.syncPlayerName) return
    const name = (extracted.facts ?? []).find((fact) => fact.predicate === 'name')
    const value = String(name?.value ?? '').trim()
    if (!value || value === this.profile.playerName) return
    this.profile = { ...this.profile, playerName: value }
    await this.saveProfile()
  }

  createComplete() {
    const llm = this.ctx.get?.('llm')
    if (!llm?.stream) return null
    const cfg = this.config.appraisal
    return async ({ system, user, maxTokens, timeoutMs }) => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs ?? 8000)
      let text = ''
      try {
        for await (const chunk of llm.stream({
          provider: cfg.provider,
          model: cfg.model,
          system,
          messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
          maxTokens,
          signal: controller.signal,
        })) {
          if (chunk?.type === 'text-delta') text += chunk.text ?? ''
        }
      } finally {
        clearTimeout(timer)
      }
      return text
    }
  }

  async beforeStep(payload) {
    await this.load()
    const messages = payload?.messages ?? []
    const userText = textOf(messages[messages.length - 1])
    if (!userText) return
    this.activeSessionId = String(payload?.agent?.session?.id ?? payload?.agent?.sessionId ?? this.activeSessionId ?? '')
    this.lastUserAt = Date.now()
    this.clearFollowTimers()
    this.ensureProactiveTimer()
    void writeJson(path.join(this.root, this.config.character.id, 'last-user.json'), {
      at: new Date().toISOString(),
      text: userText,
    }).catch(() => {})

    // 磁盘可能被离线脚本改过，先对齐再检索
    await this.store.sync?.()

    const now = Date.now()
    this.state = decayState(this.state, this.config, now)

    // 回复前停顿：模拟她读完你这句话的时间（DSH 会显示正在运行/停止生成）
    if (this.config.rhythm?.preReplyDelay) {
      const cfg = this.config.rhythm
      const readMs = Math.max(cfg.readMinMs, userText.length * Math.max(0, cfg.readCharMs - cfg.readAccelMs))
      const delay = Math.min(cfg.maxDelayMs, readMs + Math.floor(Math.random() * cfg.jitterMs))
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
    }

    const matched = matchFacts(this.profile, userText)
    this.personaText = renderPersona(this.profile, matched.length > 0 ? { matched } : {})

    let queryVector = null
    if (this.embedder?.enabled) {
      try {
        const [vector] = await this.embedder.embed([userText])
        queryVector = vector ?? null
      } catch (error) {
        this.logger?.warn?.(`[companion] embedding unavailable: ${error.message}`)
      }
    }

    const window = parseTimeWindow(userText, now)
    const result = retrieve({
      query: userText,
      records: this.store.all(),
      config: this.config,
      nowMs: now,
      queryVector,
      window,
      state: this.state,
    })
    const dayFacts = window
      ? this.store.all()
          .filter((record) => !record.validTo)
          .filter((record) => {
            const at = Date.parse(record.createdAt)
            return Number.isFinite(at) && at >= window.from && at < window.to
          })
          .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
          .slice(0, 6)
          .map((record) => ({
            date: new Date(record.createdAt).toLocaleDateString('zh-CN'),
            text: record.text,
          }))
      : []

    this.turnCount = (this.turnCount ?? 0) + 1
    const planIntent = /(安排|计划|约定|约|明天|后天|周末|见面|行程|什么时候|几点)/.test(userText)
    const posture = postureOf(this.state, { warmAffection: 45 })
    this.commitmentSeen = this.commitmentSeen ?? new Map()
    const seen = this.commitmentSeen
    const memoriesForCompose = result.selected.filter((item) => {
      if (item.record.kind !== 'commitment') return true
      const due = item.record.dueAt ? Date.parse(item.record.dueAt) : null
      if (due && due < now - 3_600_000) return false
      const last = seen.get(item.record.text)
      if (!planIntent && last && this.turnCount - last < 3) return false
      seen.set(item.record.text, this.turnCount)
      return true
    })
    this.lastCommitments = new Set(
      memoriesForCompose.filter((item) => item.record.kind === 'commitment').map((item) => item.record.text),
    )
    const canonItems = this.canonFor(userText)
    const baseAnchors = pickAnchors({
      items: memoriesForCompose,
      canon: canonItems,
      recent: this.recentAnchors ?? [],
      userText,
    })

    const historyTurns = Math.min(6, Math.max(1, Number(this.config.replyPlan?.historyTurns ?? 3)))
    const history = (this.history ?? []).slice(-historyTurns * 2)
    const lastHer = [...history].reverse().find((item) => item.role === 'her')
    const lastAt = history[history.length - 1]?.at
    const gapMs = lastAt ? Math.max(0, now - lastAt) : null
    const gapText = gapMs === null ? '刚聊过' : gapMs < 60_000 ? '刚刚' : gapMs < 3_600_000 ? `${Math.round(gapMs / 60_000)} 分钟前` : gapMs < 86_400_000 ? `${Math.round(gapMs / 3_600_000)} 小时前` : `${Math.round(gapMs / 86_400_000)} 天前`
    const signals = { lastWasQuestion: lastHer ? /[？?]|吗|呢|吧$/.test(lastHer.text) : false, gapText }

    const plan = planFor(posture, { recent: this.recentPlans ?? [] })
    let decision = null
    const sceneFile = path.join(this.root, this.config.character.id, 'scene.json')
    // 地点库：渲染时补归属，把场景里的名字解析成 id
    let knownPlaces = this.store.all().filter((record) => record.kind === 'place')
    let scene = this.normalizeSceneRefs(
      migrateScene((await readJson(sceneFile).catch(() => null)) ?? null, this.sceneNames()),
      knownPlaces,
    )

    // 模块注入：时间 / 地点等
    // 失败一律退化成「不加块」，绝不影响正常回复。
    const moduleReports = {}
    let moduleBlocks = []
    try {
      const turnLog = (this.chatLog?.length
        ? this.chatLog
        : (await readJson(path.join(this.root, this.config.character.id, 'chat-log.json')).catch(() => null))) ?? []
      const lastTwo = turnLog.slice(-2).map((turn) => Date.parse(turn?.at ?? '')).filter((ms) => Number.isFinite(ms))
      const previousGapMs = lastTwo.length === 2 ? Math.max(0, lastTwo[1] - lastTwo[0]) : null
      const chatTail = turnLog.slice(-(this.config.reconcile?.chatTurns ?? 6)).map((turn) => `用户：${turn.user}\n角色：${turn.her}`)
      const snap = sceneSnapshot(scene, knownPlaces)

      // 首次启动把当前所在地补成一条，不然地点库没有起点
      let places = this.store.all().filter((record) => record.kind === 'place')
      if (snap.herPlace && !places.some((place) => place.name === snap.herPlace)) {
        const created = normalizePlace({
          name: snap.herPlace,
          origin: 'imagination',
          refCount: 1,
          lastSeenAt: now,
        }, now)
        if (created.name) {
          await this.store.append(created)
          if (this.store.flush) await this.store.flush()
          places = [...places, created]
        }
      }

      // 当天没有日程就先备一份（每天一次；失败退化为空，不影响本轮）
      await this.ensureSchedule(now).catch(() => {})
      // 隔得久说明用户离开过，这时过期条目算「她自己做了」而不是「被她带走」
      const userPresent = gapMs !== null && gapMs < 20 * 60_000
      // 今天有没有聊过：有的话过期约定不算失约
      const todayKey = this.scheduleDayKey(now)
      const userActiveToday = turnLog.some((turn) => String(turn?.at ?? '').slice(0, 10) === todayKey)

      const injected = await this.modules.turnBefore({
        text: userText,
        scene: { ...snap, place: snap.herPlace, detail: '' },
        places,
        gapMs,
        previousGapMs,
        isSessionStart: !this.lastAssistantAt,
        chatTail,
        mode: this.config.time?.mode === 'narrative' ? 'narrative' : 'real',
        nowMs: now,
        schedule: this.schedule,
        userPresent,
        userActiveToday,
        userText,
        emotion: this.state,
        memories: this.store.all()
          .filter((record) => record.kind === 'episode' || record.kind === 'commitment')
          .slice(-4)
          .map((record) => String(record.text ?? '').slice(0, 30)),
        config: {
          place: this.config.place ?? {},
          reconcile: this.config.reconcile ?? {},
          schedule: this.config.schedule ?? {},
        },
        complete: this.complete ? (args) => this.completeWithRetry(args) : null,
        completeWithRetry: this.complete ? (args) => this.completeWithRetry(args) : null,
        report: (id, data) => { moduleReports[id] = data },
      })
      moduleBlocks = injected.blocks
      // 模块的写入意图：日程文件 / 她按计划换地方 / 失约记账
      if (injected.writes.length > 0 || injected.events.length > 0) {
        scene = await this.applyScheduleIntents(injected, { scene, sceneFile, now })
      }
    } catch {
      moduleBlocks = []
    }

    // 在不在同一空间：优先用 analyzer 上一轮的判断，其次才回落到关键词
    const guessedScene = sceneTogether(scene) ? 'together' : 'remote'
    let judgePrompt = ''
    let judgeRaw = ''
    if (this.config.replyPlan?.useJudge !== false && this.complete) {
      try {
        judgePrompt = buildJudgePrompt({
          userText,
          posture,
          recentReplies: (this.recentPlans ?? []).slice(-2).map((item) => item.chars),
          candidates: baseAnchors,
          history,
          signals,
          peers: await this.busPeers(),
          inbound: parseInbound(userText),
          sceneText: renderScene(scene, now, knownPlaces),
        })
        const raw = await this.complete({
          system: '你是回复判断器，只输出 JSON。',
          user: judgePrompt,
          maxTokens: this.config.replyPlan?.maxTokens ?? 220,
          timeoutMs: this.config.replyPlan?.timeoutMs ?? 10000,
        })
        judgeRaw = String(raw ?? '').slice(0, 300)
        decision = normalizeDecision(parseJudge(raw))
        if (decision) {
          // 场景以运行时状态为准：analyzer 维护的 together 是权威的，
          // 判断器只在场景没有定论时才自己猜
          const hasSceneVerdict = typeof scene.togetherOverride === 'boolean'
          if (hasSceneVerdict || !decision.scene || decision.scene === 'unknown') decision.scene = guessedScene
            if (parseInbound(userText) && !needsReply(userText)) decision.replyTo = ''
              // 隔得久了，[现在] 只是过期估计：强制以用户说的为准，不许拿它顶嘴。
          // 提示词里也写了这条，但模型不一定听，这里兜死。
          if (trustUserOverScene({ gapMs, staleAfterMs: (this.config.reconcile?.gapMinutes ?? 20) * 60_000 })) {
            decision.conflict = false
          }
        }
      } catch (error) {
        decision = null
        this.logger?.warn?.(`[companion] judge failed: ${error?.message ?? error}`)
      }
      if (!decision && judgeRaw) {
        this.logger?.warn?.(`[companion] judge unparsed: ${judgeRaw.slice(0, 120)}`)
      }
    }
    if (decision) {
      plan.length = decision.length
      plan.lines = decision.lines
      plan.chars = LENGTH_CAPS[decision.length] ?? 90
    }
    const chosen = decision && decision.anchor >= 0 ? baseAnchors[decision.anchor] : null
    const anchors = chosen
      ? [chosen, ...baseAnchors.filter((item) => item !== chosen)]
      : baseAnchors
    const finalAnchors = anchors.slice(0, 2)
    this.recentAnchors = [...(this.recentAnchors ?? []), ...finalAnchors.map((item) => item.text)].slice(-6)
    const anchorsText = renderAnchors(finalAnchors)
    const planWithPoint = { ...plan, emotionHint: emotionHint(this.state, posture) }
    this.lastDecision = decision
    this.lastSceneText = sceneSnapshot(scene, knownPlaces).herPlace
    const inbound = parseInbound(userText)
    const suppressAsk = Boolean(inbound) || (this.questionStreak ?? 0) >= 2
    if ((scene.updatedAt ?? 0) < (this.lastAssistantAt ?? 0) && this.chain) {
      await Promise.race([this.chain, new Promise((resolve) => setTimeout(resolve, 1500))])
      scene = this.normalizeSceneRefs(
        migrateScene((await readJson(sceneFile).catch(() => null)) ?? scene, this.sceneNames()),
        knownPlaces,
      )
    }
    let planText = this.config.replyPlan?.enabled === false
      ? ''
      : decision
        ? renderDecision(decision, planWithPoint)
        : withAskGuard(renderPlan(planWithPoint), suppressAsk)
    if (planText && !decision) {
      const hint = sceneHint(guessedScene)
      if (hint) planText += '\n' + hint
    }
    if (planText) {
      const repeat = repeatedPhrases(this.history, { turns: 3 })
      if (repeat.length > 0) planText += '\n- 最近说过：' + repeat.map((phrase) => '「' + phrase + '」').join('、') + '；不要原句重复。'
      const sceneText = renderScene(scene, now, knownPlaces)
      if (sceneText) planText += '\n[现在]\n' + sceneText
    }
    if (planText && inbound) {
      planText += '\n- 这条消息是发给你的：涉及你的问题直接回答；不要转问对方。'
    }
    this.lastPlan = planWithPoint
    void writeJson(path.join(this.root, this.config.character.id, 'last-plan.json'), {
      at: new Date().toISOString(),
      posture: planWithPoint.posture,
      plan: { length: plan.length, lines: plan.lines, chars: plan.chars, tone: plan.tone },
      decision,
      judge: {
        historyCount: history.length,
        lastWasQuestion: signals.lastWasQuestion,
        gapText: signals.gapText,
        promptChars: judgePrompt.length,
        raw: judgeRaw,
      },
      emotionHint: planWithPoint.emotionHint,
    }).catch(() => {})

    const displayRecords = memoriesForCompose.map((item) => {
      if (item.record.kind === 'commitment' && item.record.dueAt) {
        return { ...item, record: { ...item.record, displayDate: item.record.dueAt } }
      }
      return item
    })
    const composed = compose({
      state: this.state,
      identity: {
        her: this.sceneNames().her,
        him: this.sceneNames().him,
        others: Object.entries(scene?.entities ?? {})
          .filter(([name, value]) => name !== this.sceneNames().her && name !== this.sceneNames().him && value?.place)
          .map(([name]) => name),
      },
      memories: displayRecords,
      currentValues: currentValuesFrom(this.store.all(), this.profile),
      dayFacts,
      canon: canonItems,
      profile: this.profileFor(userText),
      gapText,
      relations: this.store.all().filter((record) => record.predicate === 'relation' && !record.validTo).slice(0, 4),
      anchorsText,
      planText,
      config: this.config,
      nowMs: now,
    })

    // 按 position 插入：before-now 在 [现在] 前，after-now 在后，end 追加末尾
    let injectionText = composed.text
    const collapse = (list) => list.map((block) => block.text).filter(Boolean).join('\n')
    const before = collapse(moduleBlocks.filter((block) => block.position === 'before-now'))
    const after = collapse(moduleBlocks.filter((block) => !block.position || block.position === 'after-now'))
    const tail = collapse(moduleBlocks.filter((block) => block.position === 'end'))

    if (before) {
      injectionText = /^\[现在\]/m.test(injectionText)
        ? injectionText.replace(/^\[现在\]/m, `${before}\n[现在]`)
        : `${injectionText}\n${before}`
    }
    if (after) {
      // [现在] 块的行都以「- 」开头，插在这段之后
      injectionText = /^\[现在\]\n(?:- .*\n)*/m.test(injectionText)
        ? injectionText.replace(/^(\[现在\]\n(?:- .*\n)*)/m, `$1${after}\n`)
        : `${injectionText}\n\n${after}`
    }
    if (tail) injectionText = `${injectionText}\n\n${tail}`

    // 模块诊断：只在真跑了模型时落盘，短空档那种不写
    const reconcileReport = moduleReports.reconcile
    if (reconcileReport && reconcileReport.strategy === 'reconcile') {
      void writeJson(path.join(this.root, this.config.character.id, 'last-reconcile.json'), {
        at: new Date(now).toISOString(),
        gapMs,
        gapText,
        ...reconcileReport,
      }).catch(() => {})
    }

    this.text = injectionText
    this.typing.set(String(payload?.agent?.id ?? 'unknown'), Date.now())
    for (const [key, at] of this.typing) {
      if (Date.now() - at > 60000) this.typing.delete(key)
    }
    this.pendingTurns.push({
      userText,
      sessionId: payload?.agent?.id ?? null,
      turn: payload?.turn ?? null,
      at: now,
      gapText,
    })
    if (this.pendingTurns.length > 20) this.pendingTurns.shift()
    // 最近一次注入落盘，便于核对规则是否真的进了提示词
    void writeJson(path.join(this.root, this.config.character.id, 'last-injection.json'), {
      at: new Date(now).toISOString(),
      tokens: composed.tokens,
      text: injectionText,
    }).catch(() => {})

    // 使用计数用于后续排序；失败不影响本轮
    const usedIds = result.selected.map((candidate) => candidate.record?.id).filter(Boolean)
    if (usedIds.length > 0 && this.store) {
      this.enqueue(async () => {
        for (const id of usedIds) {
          const record = this.store.get(id)
          if (!record) continue
          await this.store.update(id, {
            useCount: (record.useCount ?? 0) + 1,
            lastUsedAt: new Date(now).toISOString(),
          })
        }
      })
    }
  }


  canonFor(query) {
    const limit = this.config.memory?.canon?.injectLimit ?? 3
    const records = this.store.all()
      .filter((record) => record.kind === 'canon' && !record.validTo && record.who !== 'user')
    if (records.length === 0) return []
    const q = String(query ?? '')
    const scored = records.map((record) => {
      let score = (record.importance ?? 0.5) * 0.4
      if (record.topic && q.includes(record.topic)) score += 0.5
      const ageDays = (Date.now() - Date.parse(record.createdAt)) / 86_400_000
      score += Math.max(0, 1 - ageDays / 180) * 0.1
      return { record, score }
    })
    return scored.sort((a, b) => b.score - a.score).slice(0, limit).map((item) => ({
      topic: item.record.topic,
      text: item.record.text,
      // 只有被确认过的设定才「必须沿用」；她自己编的只是「提过一次」
      origin: item.record.source?.origin === 'confirmed' ? 'confirmed' : 'imagination',
    }))
  }

  /** 用户本人的稳定信息，单独一块注入，不跟她的设定混在一起。 */
  profileFor(query) {
    const limit = this.config.memory?.canon?.profileInjectLimit ?? 4
    const records = this.store.all()
      .filter((record) => record.kind === 'canon' && !record.validTo && record.who === 'user')
    if (records.length === 0) return []
    const q = String(query ?? '')
    return records
      .map((record) => ({
        record,
        score: (record.topic && q.includes(record.topic) ? 0.5 : 0) + (record.importance ?? 0.7) * 0.4,
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((item) => ({ topic: item.record.topic, text: item.record.text }))
  }

  async loadBusState() {
    if (this.busState) return
    this.busState = (await readJson(path.join(this.root, 'bus-state.json')).catch(() => null)) ?? { aliases: {}, sent: [], inbox: [] }
    if (!this.busState.aliases) this.busState.aliases = {}
    if (!Array.isArray(this.busState.sent)) this.busState.sent = []
  }

  async busPeers() {
    await this.load()
    await this.loadBusState()
    const agents = this.ctx.get?.('agents')
    const peers = peersFromSessions(this.root, this.busState.aliases)
    void writeJson(path.join(this.root, 'bus-diag.json'), { at: new Date().toISOString(), root: this.root, peers: peers.length }).catch(() => {})
    return peers.map((peer) => ({
      ...peer,
      live: Boolean(agents?.get?.(peer.id)),
    }))
  }

  async busSend({ to, text, fromId }) {
    await this.load()
    await this.loadBusState()
    const peers = await this.busPeers()
    const resolved = resolvePeer(peers, to)
    if (!resolved.peer) {
      return { ok: false, code: resolved.error, candidates: resolved.candidates ?? [], detail: '没有找到这个角色' }
    }
    const target = resolved.peer
    if (target.id === fromId) return { ok: false, code: 'self', detail: '不能发给自己' }
    const pair = String(fromId ?? 'unknown') + '->' + target.id
    const now = Date.now()
    const rate = checkRate(this.busState, pair, now, this.config.bus?.ratePerMinute ?? 2)
    if (!rate.ok) {
      return { ok: false, code: 'rate_limited', retryAt: rate.retryAt, limit: rate.limit, detail: '发得太快，这一分钟先别发了' }
    }
    const agents = this.ctx.get?.('agents')
    let agent = agents?.get?.(target.id)
    if (!agent) {
      const controller = this.ctx.get?.('sessionController')
      let found
      try {
        found = controller?.agents?.resolveAgent ? await controller.agents.resolveAgent(target.id) : undefined
      } catch {
        found = undefined
      }
      agent = found?.agent
    }
    if (!agent) return { ok: false, code: 'offline', detail: '对方会话不在线，消息没有发出去' }
    const sender = peers.find((peer) => peer.id === fromId)
    const fromLabel = sender?.label ?? '另一个会话'
    agent.followup({
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text: inboundText(fromLabel, text) }],
      source: { kind: 'user' },
    })
    this.busState = recordSend(this.busState, pair, now)
    await writeJson(path.join(this.root, 'bus-state.json'), this.busState).catch(() => {})
    return { ok: true, delivered: true, to: target.label }
  }

  /**
   * 影子分析：读这一轮对话，产出情绪增量 / 场景变化 / 路由信号。
   * 只返回判断结果，不写任何状态；失败一律返回 { ok:false }。
   */
  /** 场景 v2 按名字分人，角色名从人设里取，不硬编码。 */
  sceneNames() {
    return {
      her: String(this.profile?.name ?? this.config.character?.name ?? '她').trim() || '她',
      him: String(this.profile?.playerName ?? this.config.character?.playerName ?? '他').trim() || '他',
    }
  }

  async analyzeTurn({ userText, assistantText, scene, gapText = '' }) {
    const cfg = this.config.analyzer
    if (!cfg?.enabled || !this.complete) return null
    const emotion = {
      affection: this.state?.affection,
      trust: this.state?.trust,
      valence: this.state?.valence,
      arousal: this.state?.arousal,
      dominance: this.state?.dominance,
    }
    // 场景 v2 要按名字分人，这里统一给角色名
    const names = this.sceneNames()
    const prompt = buildAnalyzerPrompt({
      template: cfg.prompt,
      userText,
      assistantText,
      emotion,
      gapText,
      scene: {
        roles: { her: names.her, him: names.him },
        entities: scene?.entities ?? {},
        next: nextTexts(scene?.next ?? []),
        together: sceneTogether(scene ?? {}),
        // 已知地点名：让模型能写对 move 的 parent
        places: this.store.all()
          .filter((record) => record.kind === 'place')
          .map((record) => record.name)
          .filter(Boolean)
          .slice(0, 20),
      },
    })
    const started = Date.now()
    try {
      const raw = await this.complete({
        system: cfg.system,
        user: prompt,
        maxTokens: cfg.maxTokens,
        timeoutMs: cfg.timeoutMs,
      })
      const text = String(raw ?? '').trim()
      const parsed = parseAnalysis(text, {
        maxChanges: cfg.maxChanges,
        maxChars: cfg.maxChars,
        intentsMaxChars: cfg.intentMaxChars ?? 80,
        activityMaxChars: cfg.activityMaxChars ?? 12,
      })
      return {
        at: new Date().toISOString(),
        ok: Boolean(parsed),
        parsed,
        // 空输出通常是 reasoning 吃光了 maxTokens 预算
        error: !text ? 'empty-output' : (parsed ? null : 'unparsed'),
        raw: text.slice(0, 600),
        promptChars: prompt.length,
        ms: Date.now() - started,
      }
    } catch (error) {
      return {
        at: new Date().toISOString(),
        ok: false,
        parsed: null,
        error: String(error?.message ?? error).slice(0, 300),
        promptChars: prompt.length,
        ms: Date.now() - started,
      }
    }
  }

  /**
   * 把一次影子判断和实际 canon 结果写成一行 JSONL，供 30 轮后统计。
   * 影子模式绝不应用 emotion / scene。
   */
  async recordAnalyzer({ analysis, scene, canonClaims }) {
    const cfg = this.config.analyzer
    if (!cfg?.enabled || !analysis) return
    const parsed = analysis.parsed
    const check = parsed ? validateChanges(scene ?? {}, parsed.changes) : { applied: [], dropped: [] }
    const line = {
      at: analysis.at,
      shadow: cfg.shadow === true,
      ok: analysis.ok,
      error: analysis.error ?? null,
      together: parsed?.together ?? null,
      // null = 模型没给；true/false = 它的路由判断
      canon: parsed?.canon ?? null,
      canonClaims,
      emotionDelta: parsed?.emotion?.delta ?? null,
      changes: (parsed?.changes ?? []).map(describeChange),
      valid: check.applied.map(describeChange),
      dropped: check.dropped.map((item) => ({ reason: item.reason, change: item.change })),
      parseDropped: (parsed?.dropped ?? []).map((item) => ({ reason: item.reason, change: item.change })),
      ms: analysis.ms,
      promptChars: analysis.promptChars,
    }
    if (!analysis.ok) line.raw = analysis.raw ?? null
    await appendJsonl(path.join(this.root, this.config.character.id, 'analyzer-log.jsonl'), line)
  }

  async extractCanon(userText, assistantText) {
    if (!this.complete) return { raw: 'no-llm', claims: [], places: [], edits: [] }
    if (this.config.memory?.canon?.enabled === false) return { raw: 'disabled', claims: [], places: [], edits: [] }
    try {
      const knownPlaces = this.store.all().filter((record) => record.kind === 'place')
      const today = this.scheduleDayKey()
      const tomorrow = this.scheduleDayKey(Date.now() + 86_400_000)
      const todaySchedule = this.schedule?.date === today ? this.schedule : await this.readScheduleFor(today)
      const tomorrowSchedule = await this.readScheduleFor(tomorrow)
      const raw = await this.complete({
        system: '你只输出 JSON，不解释。',
        user: canonPrompt(userText, assistantText, {
          places: knownPlaces,
          schedule: todaySchedule?.items ?? [],
          scheduleTomorrow: tomorrowSchedule?.items ?? [],
          today,
          tomorrow,
        }),
        // 推理模型的 reasoning 也算在 maxTokens 里，800 时出现过空正文
        maxTokens: 1500,
        timeoutMs: 15000,
      })
      return {
        raw: String(raw ?? '').slice(0, 2000),
        claims: parseClaims(raw).slice(0, this.config.memory?.canon?.maxPerTurn ?? 2),
        places: parsePlaces(raw).slice(0, 3),
        edits: this.config.schedule?.enabled === false ? [] : parseScheduleEdits(raw),
      }
    } catch (error) {
      this.logger?.warn?.(`[companion] canon extraction failed: ${error?.message ?? error}`)
      return { raw: 'error: ' + String(error?.message ?? error).slice(0, 200), claims: [], places: [], edits: [] }
    }
  }

  async writeCanon(claims) {
    const decisions = []
    const active = this.store.all().filter((record) => record.kind === 'canon' && !record.validTo)
    const canonCfg = this.config.memory?.canon ?? {}
    // 地点模块：设定里提到已知地点时，收成那个地点的细节
    const places = this.store.all().filter((record) => record.kind === 'place')
    const placeWrites = []
    for (const claim of claims) {
      try {
        const out = await this.modules.canonClaim({
          claim,
          places,
          config: this.config.place ?? {},
          nowMs: Date.now(),
        })
        for (const decision of Array.isArray(out) ? out : []) {
          if (Array.isArray(decision.writes)) placeWrites.push(...decision.writes)
        }
      } catch {
        // 地点收不下就算了，不影响设定写入
      }
    }
    for (const write of placeWrites) {
      if (write?.type === 'update' && write.id) await this.store.update(write.id, write.place)
      else if (write?.type === 'append' && write.place?.name) await this.store.append(write.place)
    }
    if (placeWrites.length && this.store.flush) await this.store.flush()
    for (const claim of claims) {
      // 用户的设定单独分槽：人会改口，同 topic 直接覆盖，不需要待确认
      if (claim.who === 'user') {
        const prior = active.find((record) =>
          record.kind === 'canon' && record.who === 'user' && record.topic === claim.topic)
        if (prior && normalizeText(prior.text) === normalizeText(claim.text)) {
          decisions.push({ claim, action: 'skipped-similar', existing: prior.text })
          continue
        }
        if (prior) await this.store.update(prior.id, { validTo: new Date().toISOString() })
        await this.writer.write([{
          kind: 'canon',
          who: 'user',
          topic: claim.topic,
          text: claim.text,
          importance: 0.7,
          source: { origin: 'user-claim', topic: claim.topic },
        }])
        active.push({ kind: 'canon', who: 'user', text: claim.text, topic: claim.topic })
        decisions.push({ claim, action: 'profile-written', existing: prior?.text })
        continue
      }
      if (isAboutUser(claim.text)) {
        decisions.push({ claim, action: 'skipped-user' })
        continue
      }
      let claimVector = null
      if (this.embedder?.enabled) {
        try {
          const [vector] = await this.embedder.embed([claim.text])
          claimVector = vector ?? null
        } catch {
          claimVector = null
        }
      }
      const similarityOf = (record) => {
        if (claimVector && Array.isArray(record.embedding)) {
          let dot = 0
          let na = 0
          let nb = 0
          for (let index = 0; index < claimVector.length && index < record.embedding.length; index += 1) {
            dot += claimVector[index] * record.embedding[index]
            na += claimVector[index] * claimVector[index]
            nb += record.embedding[index] * record.embedding[index]
          }
          return na && nb ? dot / Math.sqrt(na * nb) : 0
        }
        return jaccard(record.text, claim.text)
      }
      const useVector = Boolean(claimVector && active.some((record) => Array.isArray(record.embedding)))
      const thresholds = {
        dedupe: useVector ? (canonCfg.dedupeCosine ?? 0.85) : (canonCfg.dedupeJaccard ?? 0.75),
        merge: useVector ? (canonCfg.mergeCosine ?? 0.6) : (canonCfg.mergeJaccard ?? 0.45),
      }
      const decision = decideCanonClaim({
        claim,
        active: active.filter((record) => record.who !== 'user'),
        similarityOf,
        thresholds,
      })
      if (decision.action === 'skipped-empty' || decision.action === 'skipped-user') {
        decisions.push({ claim, action: decision.action })
        continue
      }
      if (decision.action === 'skipped-similar' || decision.action === 'skipped-duplicate') {
        decisions.push({ claim, action: decision.action, existing: decision.existing?.text })
        continue
      }
      if (decision.action === 'pending-conflict') {
        const item = {
          id: makeId('pend'),
          type: 'canon',
          text: claim.text,
          topic: claim.topic,
          keys: [claim.topic],
          who: 'her',
          replaces: decision.existing.id,
          reason: `与已有设定「${decision.existing.text}」冲突`,
          at: new Date().toISOString(),
        }
        this.pending = [...this.pending, item].slice(-50)
        await writeJson(this.pendingPath, this.pending)
        decisions.push({ claim, action: 'pending-conflict', existing: decision.existing.text })
        continue
      }
      // merged：先让旧的失效，再写新的
      if (decision.action === 'merged') {
        await this.store.update(decision.existing.id, { validTo: new Date().toISOString() })
      }
      // 同一个 topic 说第二遍 = 不是随口编的，升级为确认设定
      const origin = decision.action === 'merged' ? 'confirmed' : 'imagination'
      await this.writer.write([{
        kind: 'canon',
        who: 'her',
        text: claim.text,
        topic: claim.topic,
        importance: 0.6,
        source: { origin, topic: claim.topic },
      }])
      // 批内同步：同一轮后面的 claim 必须能看见这一条
      active.push({ kind: 'canon', text: claim.text, topic: claim.topic })
      decisions.push({ claim, action: decision.action, existing: decision.existing?.text })
    }
    return decisions
  }

  afterAssistant(event) {
    const assistantText = textOf(event?.data?.message)
    // 按先来先配：连发时 A 的回复仍然拿到 A 的输入
    const turn = this.pendingTurns?.shift() ?? null
    if (turn?.sessionId) this.typing.delete(String(turn.sessionId))
    if (!turn || !assistantText) return
    const shapeLines = assistantText.split(/\n+/).filter((line) => line.trim()).length || 1
    this.recentPlans = [...(this.recentPlans ?? []), { length: this.lastPlan?.length ?? 'normal', lines: shapeLines, chars: assistantText.length }].slice(-5)
    this.questionStreak = /[？?]\s*$/.test(assistantText.trim()) ? (this.questionStreak ?? 0) + 1 : 0
    this.lastAssistantAt = Date.now()
    this.history = appendTurns(this.history ?? [], turn.userText, assistantText, this.config.replyPlan?.historyTurns ?? 3, turn.at ?? Date.now())
    void writeJson(this.turnsPath, this.history).catch(() => {})
    // 完整聊天记录（最近 50 轮）：recent-turns 只留 3 轮给判断器用，这个给诊断/issue 用
    const chatLimit = this.config.diagnostics?.chatLogTurns ?? 50
    this.chatLog = [...(this.chatLog ?? []), {
      at: new Date(turn.at ?? Date.now()).toISOString(),
      sessionId: turn.sessionId ?? null,
      user: String(turn.userText ?? ''),
      her: String(assistantText ?? ''),
    }].slice(-chatLimit)
    void writeJson(path.join(this.root, this.config.character.id, 'chat-log.json'), this.chatLog).catch(() => {})
    this.lastAssistantText = assistantText
    if (turn?.sessionId || this.activeSessionId) {
      const followSession = String(turn?.sessionId ?? this.activeSessionId ?? '')
      const followUser = String(turn?.userText ?? '')
      void (async () => {
        try {
          await this.load()
          this.activeSessionId = followSession || this.activeSessionId
          await this.scheduleFollowUps({ sessionId: this.activeSessionId, lastLine: assistantText, userText: followUser })
        } catch { /* 补话失败不影响本轮 */ }
      })()
    }

    this.enqueue(async () => {
      const dbg = (stage) => void writeJson(path.join(this.root, this.config.character.id, 'last-post.json'), { at: new Date().toISOString(), stage }).catch(() => {})
      dbg('start')
      await this.load()
      dbg('loaded')
      const now = Date.now()
      const sceneFile = path.join(this.root, this.config.character.id, 'scene.json')
      const placesNow = this.store.all().filter((record) => record.kind === 'place')
      const previousScene = this.normalizeSceneRefs(
        migrateScene((await readJson(sceneFile).catch(() => null)) ?? null, this.sceneNames()),
        placesNow,
      )
      // analyzer 负责理解这一轮发生了什么；场景由它维护，不再走抽取器
      const analysis = await this.analyzeTurn({
        userText: turn.userText,
        assistantText,
        scene: previousScene,
        gapText: turn.gapText ?? '',
      })
      dbg('analyzed')
      const sceneContext = previousScene?.place || previousScene?.activity
        ? assistantText + '\n\n[当前场景]\n在场：' + (previousScene.present ?? []).join('、') + '\n地点：' + (previousScene.place ?? '') + '\n正在：' + (previousScene.activity ?? '')
        : assistantText
      let extracted
      try {
        extracted = await this.extractor.extract({
          userText: turn.userText,
          assistantText,
          context: sceneContext,
        })
      } catch (error) {
        dbg('extract-error: ' + String(error?.stack ?? error?.message ?? error).slice(0, 400))
        throw error
      }
      dbg('extracted')

      // 日程 + 好奇：回复之后落库（做完的事、真问出口的问题）
      try {
        const after = await this.modules.turnAfter({
          schedule: this.schedule,
          nowMs: now,
          userText: turn.userText,
          assistantText,
          config: {
            schedule: this.config.schedule ?? {},
          },
        })
        for (const write of after.writes) {
          if (write?.type === 'schedule' && write.schedule) {
            await this.saveScheduleFor(write.schedule)
          } else if (write?.type === 'episode' && write.text) {
            void this.store.append({
              kind: 'episode',
              text: write.text,
              topic: write.topic ?? '日程',
              at: write.at ?? now,
            }).then(() => this.store.flush?.()).catch(() => {})
          }
        }
      } catch {
        // 收尾失败不影响本轮
      }

      // 冲突判定放在回复之后：不挡回复速度，一天只问一次
      try {
        await this.resolveScheduleConflict({ userText: turn.userText, now })
      } catch {
        // 冲突判定失败不影响本轮
      }

      await this.syncIdentity(extracted)
      await writeJson(path.join(this.root, this.config.character.id, 'last-extract.json'), {
        at: new Date().toISOString(),
        strategy: this.config.extraction.strategy,
        hasPrompt: Boolean(this.config.extraction.llm?.prompt),
        scene: extracted.scene ?? null,
        raw: extracted.raw ?? null,
        failed: extracted.failed === true,
        extractError: extracted.extractError ?? null,
        facts: (extracted.facts ?? []).length,
        episodes: (extracted.episodes ?? []).length,
      }).catch(() => {})

      // 场景只由 analyzer 的变化事件驱动；空 changes 表示场景没变，这是正确行为
      const applyScene = this.config.analyzer?.applyScene !== false
      if (applyScene && analysis?.parsed) {
        // 先把 move 的目标解析成 place id（用她当前所在的家消歧）
        const resolvedChanges = this.resolveMoveTargets(analysis.parsed.changes, {
          places: placesNow,
          scene: previousScene,
        })
        const next = applySceneChanges(previousScene, resolvedChanges, now, {
          protect: [this.profile?.name],
          names: this.sceneNames(),
        })
        const merged = { ...next.scene }
        // 判断器说「在一起」时，把两人的位置对齐——否则会出现
        // 「她在书房、他在家」却被判定在一起的自相矛盾
        if (analysis.parsed.together === true) {
          const roles = merged.roles ?? {}
          const her = merged.entities?.[roles.her]
          const him = merged.entities?.[roles.him]
          if (her?.place && him && him.place !== her.place) {
            merged.entities = { ...merged.entities, [roles.him]: { ...him, place: her.place } }
          } else if (him?.place && her && !her.place) {
            merged.entities = { ...merged.entities, [roles.her]: { ...her, place: him.place } }
          }
        }
        // 判断器对「在不在一起」没有定论时，保留原有结论
        if (analysis.parsed.together === true || analysis.parsed.together === false) {
          merged.togetherOverride = analysis.parsed.together
        } else if (typeof previousScene?.togetherOverride === 'boolean') {
          merged.togetherOverride = previousScene.togetherOverride
        }
        await writeJson(sceneFile, merged).catch(() => {})
        analysis.sceneApplied = next.applied
        analysis.sceneDropped = [...(analysis.parsed.dropped ?? []), ...next.dropped]

        // 地点模块：move 里出现的新地点，落成条目（模块只给意图，这里统一写盘）
        try {
          const places = this.store.all().filter((record) => record.kind === 'place')
          const snapAfter = sceneSnapshot(next.scene, places)
          const writes = await this.modules.sceneChanged({
            changes: next.applied,
            places,
            scene: { place: snapAfter.herPlaceId, detail: '' },
            config: this.config.place ?? {},
            nowMs: now,
          })
          for (const write of Array.isArray(writes) ? writes : []) {
            if (write?.type === 'append' && write.place?.name) await this.store.append(write.place)
            else if (write?.type === 'update' && write.id) await this.store.update(write.id, write.place)
          }
          if (writes?.length && this.store.flush) await this.store.flush()
        } catch {
          // 地点写失败不影响本轮
        }

        // 地点模块：她这一轮想象的空间细节，挂到当前所在地点
        try {
          const details = analysis.parsed.placeDetails ?? []
          if (details.length > 0) {
            const places = this.store.all().filter((record) => record.kind === 'place')
            const writes = await this.modules.placeDetails({
              details,
              scene: { place: sceneSnapshot(next.scene, places).herPlaceId },
              places,
              config: this.config.place ?? {},
              nowMs: now,
            })
            for (const write of Array.isArray(writes) ? writes : []) {
              if (write?.type === 'update' && write.id) await this.store.update(write.id, write.place)
            }
            if (writes?.length && this.store.flush) await this.store.flush()
          }
        } catch {
          // 细节写失败不影响本轮
        }
      }

      // 待确认的设定更新（保守规则：同关键词 + 换新措辞）
      const candidatesPending = detectPending(this.profile, turn.userText)
      if (candidatesPending.length > 0) {
        const items = candidatesPending.map((item) => ({
          ...item,
          id: makeId('pend'),
          at: new Date(now).toISOString(),
        }))
        this.pending = [...this.pending, ...items].slice(-50)
        await writeJson(this.pendingPath, this.pending)
      }

      // 评价：LLM 优先，失败或没给出增量时回落到规则
      let appraisal = extracted.appraisal
      // analyzer 已经算了这一轮的情绪增量，就不再单独请评价器：一次调用干两件事
      const analyzedEmotion = analysis?.parsed?.emotion
      if (analyzedEmotion?.delta && Object.keys(analyzedEmotion.delta).length > 0) {
        appraisal = { id: 'analyzer', delta: analyzedEmotion.delta, reason: analyzedEmotion.reason ?? '' }
      } else if (this.appraiser) {
        try {
          const llmAppraisal = await this.appraiser.appraise({
            userText: turn.userText,
            assistantText,
            state: this.state,
          })
          if (llmAppraisal) appraisal = llmAppraisal
        } catch (error) {
          this.logger?.warn?.(`[companion] llm appraisal failed: ${error?.message ?? error}`)
        }
      }

      // 敷衍（随便/行吧/都行）是硬规则：即使 LLM 评价成功也要叠加
      if (extracted.appraisal?.id === 'reluctant') {
        const base = appraisal ?? { id: 'reluctant', delta: {}, reason: '敷衍' }
        const delta = { ...(base.delta ?? {}) }
        for (const [field, value] of Object.entries(extracted.appraisal.delta ?? {})) {
          delta[field] = (delta[field] ?? 0) + value
        }
        appraisal = { ...base, delta, reason: '敷衍（她说随便/行吧）' }
      }

      const mood = moodTag(this.state)
      // 稳定属性归设定层：记忆层只接收关系，避免同一件事被写两遍、who 还打架
      let candidates = [
        ...(extracted.facts ?? []).filter((candidate) => candidate.predicate === 'relation'),
        ...(extracted.commitments ?? []),
        ...(extracted.episodes ?? []),
      ].map((candidate) => {
        const topic = candidate.value || candidate.predicate || String(candidate.text ?? '').slice(0, 12)
        const names = [this.profile?.name, this.profile?.playerName].filter(Boolean).join(', ') || '她'
        const anchor = this.config.memory.anchorTags !== false && candidate.kind !== 'reflection'
          ? `[${names} — ${topic}] `
          : ''
        const rawText = String(candidate.text ?? '')
        const body = rawText.replace(/^\[[^\]]*\]\s*/, '')
        // 主语在写入时定一次，避免渲染阶段再猜
        const subject = /^(用户|你)/.test(body) ? 'user' : (/^(我|她|本人)/.test(body) ? 'her' : null)
        return {
          ...candidate,
          text: anchor + candidate.text,
          subject,
          mood,
          source: {
            session: turn.sessionId,
            turn: turn.turn,
            // 来源分层：事件是发生过的，事实/约定是用户说的
            origin: candidate.kind === 'episode' ? 'observed' : 'user-claim',
          },
        }
      })

      let canonClaims = 0
      if (this.config.memory?.canon?.enabled !== false) {
        const result = await this.extractCanon(turn.userText, assistantText)
        const decisions = result.claims.length > 0 ? await this.writeCanon(result.claims) : []
      // 地点结构（某处里面有什么）：和设定分开收，走地点模块
      if ((result.places ?? []).length > 0) {
        try {
          const placesNow = this.store.all().filter((record) => record.kind === 'place')
          for (const entry of result.places) {
            const out = await this.modules.canonClaim({
              claim: { placeEntry: entry },
              places: placesNow,
              config: this.config.place ?? {},
              nowMs: Date.now(),
            })
            for (const item of Array.isArray(out) ? out : []) {
              for (const write of Array.isArray(item.writes) ? item.writes : []) {
                if (write?.type === 'append' && write.place?.name) {
                  await this.store.append(write.place)
                  placesNow.push(write.place)
                } else if (write?.type === 'update' && write.id) {
                  await this.store.update(write.id, write.place)
                  const index = placesNow.findIndex((place) => place.id === write.id)
                  if (index >= 0) placesNow[index] = write.place
                }
              }
            }
          }
          if (this.store.flush) await this.store.flush()
        } catch {
          // 地点结构收不下不影响设定
        }
      }
        // 日程修正：她说「明天下午去馆里」这种也算，按日期分组落到对应那天
        if ((result.edits ?? []).length > 0) {
          try {
            const groups = new Map()
            for (const edit of result.edits) {
              const day = this.scheduleEditDate(edit.date, now)
              if (!groups.has(day)) groups.set(day, [])
              groups.get(day).push(edit)
            }
            const appliedAll = []
            const skippedAll = []
            for (const [day, edits] of groups) {
              let base = day === this.scheduleDayKey(now) && this.schedule?.date === day
                ? this.schedule
                : await this.readScheduleFor(day)
              if (!base) {
                if (!edits.some((edit) => edit.op === 'add')) {
                  for (const edit of edits) skippedAll.push({ edit, reason: 'no-schedule' })
                  continue
                }
                base = normalizeSchedule({ date: day, items: [] })
              }
              const applied = applyScheduleEdits(base, edits, {
                maxEditsPerDay: this.config.schedule?.maxEditsPerDay ?? 5,
              })
              if (applied.applied.length > 0) await this.saveScheduleFor(applied.schedule)
              appliedAll.push(...applied.applied)
              skippedAll.push(...applied.skipped)
            }
            void writeJson(path.join(this.root, this.config.character.id, 'last-schedule-edit.json'), {
              at: new Date().toISOString(),
              edits: result.edits,
              applied: appliedAll.length,
              skipped: skippedAll,
            }).catch(() => {})
          } catch {
            // 修正失败不影响设定
          }
        }

        await writeJson(path.join(this.root, this.config.character.id, 'last-canon.json'), {
          at: new Date().toISOString(),
          raw: result.raw,
          claims: result.claims,
          decisions,
        }).catch(() => {})
        canonClaims = result.claims.length
      }
      // 影子对比：把「路由判断」和「实际抽到的 claim 数」写在一起
      await this.recordAnalyzer({ analysis, scene: previousScene, canonClaims }).catch(() => {})

      if (this.config.memory?.consolidateEnabled) {
        const stampFile = path.join(this.root, this.config.character.id, 'consolidated.json')
        const last = (await readJson(stampFile))?.at ?? 0
        const span = (this.config.memory.consolidateDays ?? 7) * 86_400_000
        if (Date.now() - last > span) {
          await writeJson(stampFile, { at: Date.now() })
          try {
            await this.memoryConsolidate({ days: this.config.memory.consolidateDays })
          } catch (error) {
            this.logger?.warn?.(`[companion] consolidation failed: ${error?.message ?? error}`)
          }
        }
      }

      const relationCandidates = candidates.filter((candidate) => candidate.predicate === 'relation')
      if (relationCandidates.length > 0) {
        const herName = String(this.profile?.name ?? '').trim()
        // entities 统一为「对方是谁」：去掉她自己，也不接受代称
        const partiesOf = (record) => (Array.isArray(record?.entities) ? record.entities : [])
          .map((name) => String(name ?? '').trim())
          .filter((name) => name && name !== herName && name !== '她' && name !== '我' && name !== '自己')
        const activeRelations = this.store.all()
          .filter((record) => record.predicate === 'relation' && !record.validTo)
        const keep = []
        for (const candidate of relationCandidates) {
          const parties = partiesOf(candidate)
          candidate.entities = parties
          // 看不出是跟谁的关系：进待确认，不再猜成「你」
          if (parties.length === 0) {
            this.pending = [...this.pending, {
              id: makeId('pend'),
              type: 'relation',
              text: candidate.text,
              value: candidate.value ?? '',
              entities: [],
              keys: [String(candidate.value ?? '关系')],
              who: 'her',
              reason: '看不出这条关系是跟谁的',
              at: new Date().toISOString(),
            }].slice(-50)
            await writeJson(this.pendingPath, this.pending)
            continue
          }
          // 只跟「同一个人」的那条比较：一个人可以同时有恋人和朋友
          const existing = activeRelations.find((record) =>
            partiesOf(record).some((name) => parties.includes(name)))
          if (!existing) { keep.push(candidate); continue }
          if (String(existing.value ?? '') === String(candidate.value ?? '')) continue
          if (candidate.explicit === true) {
            await this.store.update(existing.id, { validTo: new Date().toISOString() })
            keep.push(candidate)
            continue
          }
          this.pending = [...this.pending, {
            id: makeId('pend'),
            type: 'relation',
            text: candidate.text,
            value: candidate.value ?? '',
            entities: parties,
            keys: [String(candidate.value ?? '关系')],
            who: 'her',
            replaces: existing.id,
            reason: `与「${parties.join('、')}」的关系从「${existing.value ?? existing.text}」变成「${candidate.value ?? candidate.text}」`,
            at: new Date().toISOString(),
          }].slice(-50)
          await writeJson(this.pendingPath, this.pending)
        }
        candidates = [...candidates.filter((candidate) => candidate.predicate !== 'relation'), ...keep]
      }

      if (candidates.length > 0) {
        const stats = await this.writer.write(candidates)
        if (this.config.debug) {
          this.logger?.info?.(
            `[companion] memories +${stats.added.length} merged ${stats.merged.length} superseded ${stats.superseded.length}`,
          )
        }
      }

      if (appraisal?.delta) {
        this.state = emotionStep(this.state, appraisal.delta, this.config, now)
      this.state.labelId = labelFor(this.state, this.config).id
        await writeJson(this.stateFile, this.state)

        if (this.appraisalStore) {
          await this.appraisalStore.append({
            id: makeId('apr'),
            at: new Date(now).toISOString(),
            source: appraisal.id ?? 'unknown',
            reason: appraisal.reason ?? '',
            delta: appraisal.delta,
            state: {
              affection: this.state.affection,
              trust: this.state.trust,
              valence: this.state.valence,
              arousal: this.state.arousal,
              dominance: this.state.dominance,
            },
            session: turn.sessionId ?? null,
          })
        }
      }
    })
  }


  async characterList() {
    await this.load()
    let ids = []
    try {
      const entries = await fs.readdir(this.root, { withFileTypes: true })
      ids = entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.')).map((entry) => entry.name)
    } catch {
      ids = []
    }
    return { current: this.config.character.id, list: ids }
  }

  async characterSwitch(input) {
    const id = String(input?.id ?? '').trim()
    if (!id) throw new Error('character id required')
    if (id === this.config.character.id) return this.characterList()
    this.config.character.id = id
    this.state = null
    this.store = null
    this.profile = null
    this.pending = []
    this.text = ''
    await this.load()
    return this.characterList()
  }


  /**
   * 空白时间对齐器（归纳器 B 部分）的预览。**不改任何状态**。
   *
   * 现在只通过 RPC / 设置页手动调用，不在 agent/pre-step 里跑；
   * 等这里跑稳了再接主线。
   *
   * @param {{ gapMinutes?: number, now?: number }} payload
   */
  /**
   * 调模型；空正文时重试一次。
   * 推理模型偶尔把 maxTokens 全花在 reasoning 上，正文为空——
   * 重试时把预算放宽一倍，成功率高一些。
   */
  async completeWithRetry({ system, user, maxTokens, timeoutMs, retry = true } = {}) {
    const first = await this.complete({ system, user, maxTokens, timeoutMs })
    if (!retry) return { raw: first, attempts: 1, firstEmpty: false }
    if (String(first ?? '').trim()) return { raw: first, attempts: 1, firstEmpty: false }
    const second = await this.complete({
      system,
      user,
      maxTokens: Math.min(8192, Math.round((Number(maxTokens) || 2000) * 2)),
      timeoutMs: Math.min(45000, Math.round((Number(timeoutMs) || 20000) * 1.5)),
    })
    return { raw: second, attempts: 2, firstEmpty: true }
  }

  /** 读出来的场景：地名能对上就换成 id，对不上保留原名（兼容老数据） */
  normalizeSceneRefs(scene, places) {
    if (!scene || !Array.isArray(places) || places.length === 0) return scene
    const { entities } = resolveSceneRefs(scene, places)
    return { ...scene, entities }
  }

  /** 写场景之前：move 的目标从名字解析成 id（用她当前所在地点的「家」消歧） */
  resolveMoveTargets(changes, { places = [], scene = null } = {}) {
    const list = Array.isArray(changes) ? changes : []
    if (list.length === 0 || places.length === 0) return list
    const context = sceneSnapshot(scene, places).herPlaceId
    return list.map((change) => {
      if (change?.type !== 'move' || !change.to) return change
      const out = resolvePlaceRef(change.to, { places, context })
      if (out.ambiguous) return { ...change, ambiguousPlaces: out.ambiguous.map((place) => place.name) }
      return out.id ? { ...change, to: out.id, toName: change.to } : change
    })
  }

  scheduleDayKey(nowMs = Date.now()) {
    const date = new Date(nowMs)
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  }

  /** 日程按天存：schedules/<YYYY-MM-DD>.json */
  schedulePathFor(day) {
    return path.join(this.scheduleDir, `${day}.json`)
  }

  async readScheduleFor(day) {
    const saved = await readJson(this.schedulePathFor(day)).catch(() => null)
    return saved ? normalizeSchedule(saved) : null
  }

  async saveScheduleFor(schedule) {
    const normalized = normalizeSchedule(schedule)
    await writeJson(this.schedulePathFor(normalized.date), normalized).catch(() => {})
    if (normalized.date === this.scheduleDayKey()) {
      this.schedule = normalized
      this.scheduleFile = this.schedulePathFor(normalized.date)
    }
    return normalized
  }

  /**
   * 当天还没有日程就生成一份（每天一次；失败也记日期，避免反复重试）。
   * 角色自己的生活轨迹：素材只来自 canon / 约定 / 已知地点。
   */
  async ensureSchedule(nowMs = Date.now()) {
    const cfg = this.config.schedule ?? {}
    if (cfg.enabled === false) return this.schedule ?? null
    const day = this.scheduleDayKey(nowMs)
    const current = this.schedule
    if (current && current.date === day && (current.generatedAt || (current.items?.length ?? 0) > 0)) return current
    // 之前手动排过的当天日程：直接用，不要覆盖
    const planned = await this.readScheduleFor(day)
    if (planned) {
      this.schedule = planned
      this.scheduleFile = this.schedulePathFor(day)
      return planned
    }
    if (!this.complete) return current ?? null

    try {
      const records = this.store.all()
      const canonLines = records
        .filter((record) => record.kind === 'canon' && record.text)
        .slice(-8)
        .map((record) => String(record.text).slice(0, 40))
      const commitments = records
        .filter((record) => record.kind === 'commitment' && !record.doneAt && record.text)
        .slice(-4)
        .map((record) => String(record.text).slice(0, 40))
      const knownPlaces = records
        .filter((record) => record.kind === 'place')
        .map((record) => record.name)
        .filter(Boolean)
      const prompt = buildSchedulePrompt({
        date: day,
        weekday: '',
        canonLines,
        commitments,
        knownPlaces,
        maxItems: cfg.maxItems ?? 4,
      })
      const { raw } = await this.completeWithRetry({
        system: SCHEDULE_SYSTEM,
        user: prompt,
        maxTokens: cfg.generateMaxTokens ?? 1500,
        timeoutMs: cfg.generateTimeoutMs ?? 20000,
        retry: true,
      })
      const items = parseSchedule(raw, { maxItems: cfg.maxItems ?? 4 })
      const schedule = normalizeSchedule({ date: day, items, generatedAt: new Date(nowMs).toISOString() })
      await this.saveScheduleFor(schedule)
      void writeJson(path.join(this.root, this.config.character.id, 'last-schedule.json'), {
        at: new Date(nowMs).toISOString(),
        day,
        raw: String(raw ?? '').slice(0, 4000),
        items,
      }).catch(() => {})
      return schedule
    } catch (error) {
      // 失败也记下日期，今天不再反复生成
      const empty = normalizeSchedule({ date: day, items: [], generatedAt: new Date(nowMs).toISOString() })
      await this.saveScheduleFor(empty)
      this.logger?.warn?.(`[companion] schedule generation failed: ${error?.message ?? error}`)
      return empty
    }
  }

  /** 把日程模块给的意图落地：日程文件 / 场景移动 / 失约的情绪与记忆 */
  async applyScheduleIntents(intents, { scene = null, sceneFile = null, now = Date.now() } = {}) {
    const writes = Array.isArray(intents?.writes) ? intents.writes : []
    for (const write of writes) {
      if (write?.type !== 'schedule' || !write.schedule) continue
      await this.saveScheduleFor(write.schedule)
    }

    const events = Array.isArray(intents?.events) ? intents.events : []
    const moves = events
      .filter((event) => event?.type === 'move' && event.to)
      .map((event) => ({ type: 'move', who: event.who ?? 'her', to: event.to }))
    let nextScene = scene
    if (moves.length > 0 && scene) {
      const applied = applySceneChanges(scene, moves, now, { names: this.sceneNames() })
      nextScene = applied.scene
      if (sceneFile) await writeJson(sceneFile, nextScene).catch(() => {})
    }

    for (const event of events) {
      if (event?.type !== 'schedule-missed') continue
      const item = event.item ?? {}
      const delta = event.missedBy === 'him'
        ? { trust: -0.1, valence: -0.1 }
        : { valence: -0.05 }
      try {
        this.state = emotionStep(this.state, delta, this.config, now)
        this.state.labelId = labelFor(this.state, this.config).id
        await writeJson(this.stateFile, this.state)
      } catch {
        // 情绪写失败不影响本轮
      }
      void this.store.append({
        kind: 'episode',
        text: event.missedBy === 'him'
          ? `约定「${String(item.what ?? '').slice(0, 20)}」他没有来`
          : `约定「${String(item.what ?? '').slice(0, 20)}」她没能赴约`,
        topic: '失约',
        at: now,
      }).then(() => this.store.flush?.()).catch(() => {})
    }

    return nextScene
  }

  /** 实验（受控）：用完整字段拼一条 assistant 消息，验证投影是否接受 */
  async appendProbe({ sessionId = null, text: body = '', withStream = true, withReplay = true, turnOffset = 1, step = 0 } = {}) {
    await this.load()
    const id = String(sessionId ?? '').trim()
    if (!id) return { ok: false, reason: 'missing-session' }
    const agents = this.ctx.get?.('agents')
    let agent = null
    try { agent = agents?.get?.(id) } catch { agent = null }
    if (!agent) {
      const controller = this.ctx.get?.('sessionController')
      try {
        const found = controller?.agents?.resolveAgent ? await controller.agents.resolveAgent(id) : undefined
        agent = found?.agent ?? null
      } catch (error) {
        return { ok: false, reason: 'resolve-failed', error: String(error?.message ?? error) }
      }
    }
    if (!agent) return { ok: false, reason: 'no-agent' }
    const session = agent.session
    if (!session || typeof session.append !== 'function') return { ok: false, reason: 'no-session-append' }
    const { randomUUID } = await import('node:crypto')
    const message = {
      id: randomUUID(),
      role: 'assistant',
      content: [{ type: 'text', text: String(body ?? '') }],
      source: { kind: 'model', provider: 'plugin', model: 'proactive' },
    }
    if (withReplay) {
      message.source.replayState = { blocks: [{ type: 'text' }] }
    }
    const baseTurn = Number(agent?.phase?.lastTurn?.turn ?? agent?.phase?.lastTurn ?? 0) || 0
    const turn = baseTurn + Number(turnOffset || 0)
    const payload = {
      turn,
      step: Number(step) || 0,
      message,
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheReadTokens: 0 },
    }
    if (withStream) payload.stream = []
    try {
      const result = session.append('assistant/message', payload, { surfaceOp: 'append' })
      return { ok: true, seq: result?.seq ?? result ?? null, turn, messageId: message.id }
    } catch (error) {
      return { ok: false, reason: 'append-failed', error: String(error?.message ?? error) }
    }
  }

  /* ---------------- 多条消息与主动开口 ---------------- */

  async resolveAgentFor(sessionId) {
    const id = String(sessionId ?? '').trim()
    if (!id) return null
    const agents = this.ctx.get?.('agents')
    try {
      const direct = agents?.get?.(id)
      if (direct) return direct
    } catch { /* ignore */ }
    const controller = this.ctx.get?.('sessionController')
    try {
      const found = controller?.agents?.resolveAgent ? await controller.agents.resolveAgent(id) : undefined
      return found?.agent ?? null
    } catch {
      return null
    }
  }

  /** 用完整字段追加一条 assistant 消息（缺字段会打崩会话投影） */
  async appendAssistantRaw({ sessionId, text: body }) {
    const agent = await this.resolveAgentFor(sessionId)
    if (!agent) return { ok: false, reason: 'no-agent' }
    if (agent.status && agent.status !== 'idle') return { ok: false, reason: 'agent-busy' }
    const session = agent.session
    if (!session || typeof session.append !== 'function') return { ok: false, reason: 'no-session-append' }
    const { randomUUID } = await import('node:crypto')
    const phaseTurn = Number(agent?.phase?.turn ?? 0) || 0
    // 新解析出来的 agent，phase.turn 可能是 0，必须再从会话事件里取最大轮次
    let snapshotTurn = 0
    try {
      const snap = typeof session.eventsSnapshot === 'function' ? session.eventsSnapshot() : session.eventsSnapshot
      for (const event of snap ?? []) {
        const value = Number(event?.data?.turn ?? 0)
        if (Number.isFinite(value)) snapshotTurn = Math.max(snapshotTurn, value)
      }
    } catch { snapshotTurn = 0 }
    const turn = Math.max(phaseTurn, snapshotTurn, Number(this.lastAppendedTurn) || 0) + 1
    const step = 1
    const message = {
      id: randomUUID(),
      role: 'assistant',
      content: [{ type: 'text', text: String(body ?? '') }],
      source: {
        kind: 'model',
        provider: 'plugin',
        model: 'multimsg',
        replayState: { blocks: [{ type: 'text' }] },
      },
    }
    try {
      // 补齐一轮的完整生命周期，否则 UI 会卡在没有 turn/end 的残轮上
      session.append('turn/start', { turn })
      session.append('step/start', { turn, step })
      const result = session.append('assistant/message', {
        turn,
        step,
        message,
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheReadTokens: 0 },
        stream: [],
      }, { surfaceOp: 'append' })
      session.append('step/end', { turn, step })
      session.append('turn/end', { turn, reason: { kind: 'completed' } })
      // 把 agent 的计数器推到我们用的号，下一轮真实对话才不会重号
      let phaseSynced = false
      try {
        if (agent.phase) {
          agent.phase.turn = turn
          agent.phase.step = 0
          phaseSynced = true
        }
      } catch { phaseSynced = false }
      this.lastAppendedTurn = turn
      await this.saveMultimsg()
      return { ok: true, seq: result?.seq ?? result ?? null, turn, phaseTurn, phaseSynced }
    } catch (error) {
      return { ok: false, reason: 'append-failed', error: String(error?.message ?? error) }
    }
  }

  async saveMultimsg() {
    if (!this.multimsgPath) return
    await writeJson(this.multimsgPath, {
      date: this.multimsg?.date ?? '',
      proactiveCount: this.multimsg?.proactiveCount ?? 0,
      lastProactiveAt: this.multimsg?.lastProactiveAt ?? null,
      lastAppendedTurn: this.lastAppendedTurn ?? 0,
      log: (this.multimsg?.log ?? []).slice(-10),
    }).catch(() => {})
  }

  logMultimsg(entry) {
    if (!this.multimsg) this.multimsg = { date: '', proactiveCount: 0, lastProactiveAt: null, log: [] }
    this.multimsg.log = [...(this.multimsg.log ?? []), { at: Date.now(), ...entry }].slice(-10)
  }

  /** 生成一句短话 */
  async generateShortLine({ system = '', user = '', maxTokens = 80, timeoutMs = 15000 } = {}) {
    if (!this.complete) return ''
    try {
      const request = {
        system: system || '只输出这一句话，不要解释。',
        user,
        maxTokens: Math.max(400, Number(maxTokens) || 0),
        timeoutMs,
      }
      const out = this.completeWithRetry ? await this.completeWithRetry(request) : { raw: await this.complete(request) }
      return String(out?.raw ?? '').trim()
    } catch {
      return ''
    }
  }

  /** 回复之后：按概率补一两条 */
  async scheduleFollowUps({ sessionId, lastLine = '', userText = '' } = {}) {
    const cfg = normalizeFollowUpConfig(this.config.messaging?.followUp ?? {})
    const gate = shouldAttemptFollowUp({ decision: this.lastDecision ?? null, emotion: this.state ?? null, config: cfg })
    if (!gate.ok) {
      this.logMultimsg({ type: 'followup', reason: 'skip:' + gate.reason })
      await this.saveMultimsg()
      return
    }
    const prompt = buildFollowUpPrompt({
      replyText: lastLine,
      userText,
      scene: this.lastSceneText ?? '',
      maxChars: cfg.maxChars,
      maxLines: cfg.max,
    })
    // 判定和生成同一次调用；失败就当"不补"
    const raw = await this.generateShortLine({ user: prompt, maxTokens: 500, timeoutMs: 20000 })
    const parsed = parseFollowUpReply(raw, { maxLines: cfg.max, maxChars: cfg.maxChars })
    if (!parsed.say) {
      this.logMultimsg({ type: 'followup', reason: raw ? 'skip:model-no' : 'skip:call-failed' })
      await this.saveMultimsg()
      return
    }
    const queue = [...parsed.lines]
    const sentTexts = []
    const sendOne = async () => {
      const next = queue.shift()
      if (!next) return
      const accepted = acceptOutgoing(next, { previous: [lastLine, ...sentTexts], maxChars: cfg.maxChars })
      if (!accepted.ok) {
        this.logMultimsg({ type: 'followup', reason: 'skip:' + accepted.reason })
        await this.saveMultimsg()
        return
      }
      const appended = await this.appendAssistantRaw({ sessionId, text: accepted.text })
      if (!appended.ok) {
        this.logMultimsg({ type: 'followup', reason: 'append-failed:' + appended.reason })
        await this.saveMultimsg()
        return
      }
      sentTexts.push(accepted.text)
      this.logMultimsg({ type: 'followup', text: accepted.text, reason: 'sent' })
      await this.saveMultimsg()
      if (queue.length > 0) this.armFollowTimer(sendOne, gapFor(cfg))
    }
    this.armFollowTimer(sendOne, gapFor(cfg))
  }

  armFollowTimer(fn, delayMs) {
    const timer = setTimeout(() => {
      this.followTimers?.delete(timer)
      void fn().catch(() => {})
    }, Math.max(200, Number(delayMs) || 1000))
    this.followTimers?.add(timer)
    return timer
  }

  clearFollowTimers() {
    for (const timer of this.followTimers ?? []) clearTimeout(timer)
    this.followTimers?.clear()
  }

  /** 主动开口：只在打开开关时启动，每分钟看一次 */
  ensureProactiveTimer() {
    if (this.proactiveTimer) return
    const cfg = normalizeProactiveConfig(this.config.proactive ?? {})
    if (!cfg.enabled) return
    this.proactiveTimer = setInterval(() => {
      void this.tickProactive().catch(() => {})
    }, 60_000)
    // 别拖住进程退出
    this.proactiveTimer.unref?.()
  }

  async tickProactive() {
    const cfg = normalizeProactiveConfig(this.config.proactive ?? {})
    if (!cfg.enabled) return
    const sessionId = this.activeSessionId
    if (!sessionId) return
    const today = this.scheduleDayKey()
    if (!this.multimsg || this.multimsg.date !== today) {
      this.multimsg = { ...(this.multimsg ?? {}), date: today, proactiveCount: 0 }
    }
    const verdict = shouldProactive({
      now: Date.now(),
      lastUserAt: this.lastUserAt ?? null,
      lastProactiveAt: this.multimsg?.lastProactiveAt ?? null,
      todayCount: this.multimsg?.proactiveCount ?? 0,
      schedule: this.schedule ?? null,
      emotion: this.state ?? null,
      config: cfg,
    })
    if (!verdict.send) {
      if (verdict.reason !== 'too-soon') this.logMultimsg({ type: 'proactive', reason: 'skip:' + verdict.reason })
      return
    }
    const topic = pickTopic({
      schedule: this.schedule ?? null,
      scene: { place: this.lastSceneText ?? '' },
      memories: this.store?.all?.() ?? [],
      now: Date.now(),
    })
    if (!topic) {
      this.logMultimsg({ type: 'proactive', reason: 'skip:no-topic' })
      return
    }
    const prompt = buildProactivePrompt({
      topic,
      scene: this.lastSceneText ?? '',
      timeText: new Date().toLocaleString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
      maxChars: cfg.maxChars,
    })
    const raw = await this.generateShortLine({ user: prompt, maxTokens: 90 })
    const accepted = acceptOutgoing(raw, { maxChars: cfg.maxChars })
    if (!accepted.ok) {
      this.logMultimsg({ type: 'proactive', reason: 'skip:' + accepted.reason })
      await this.saveMultimsg()
      return
    }
    const appended = await this.appendAssistantRaw({ sessionId, text: accepted.text })
    if (!appended.ok) {
      this.logMultimsg({ type: 'proactive', reason: 'append-failed:' + appended.reason })
      await this.saveMultimsg()
      return
    }
    this.multimsg = {
      ...(this.multimsg ?? {}),
      proactiveCount: Number(this.multimsg?.proactiveCount ?? 0) + 1,
      lastProactiveAt: Date.now(),
      date: today,
    }
    this.logMultimsg({ type: 'proactive', text: accepted.text, reason: 'sent' })
    await this.saveMultimsg()
  }

  async multimsgPreview({ kind = 'followup' } = {}) {
    await this.load()
    const followCfg = normalizeFollowUpConfig(this.config.messaging?.followUp ?? {})
    const proCfg = normalizeProactiveConfig(this.config.proactive ?? {})
    const topic = pickTopic({
      schedule: this.schedule ?? null,
      scene: { place: this.lastSceneText ?? '' },
      memories: this.store?.all?.() ?? [],
    })
    if (kind === 'proactive') {
      const raw = await this.generateShortLine({
        user: buildProactivePrompt({ topic, scene: this.lastSceneText ?? '', maxChars: proCfg.maxChars }),
        maxTokens: 90,
      })
      return { say: Boolean(raw), text: acceptOutgoing(raw, { maxChars: proCfg.maxChars }).text ?? raw }
    }
    let lastLine = String(this.lastAssistantText ?? '').trim()
    let lastUser = ''
    try {
      const rows = this.chatLog?.length
        ? this.chatLog
        : (await readJson(path.join(this.root, this.config.character.id, 'chat-log.json')).catch(() => null)) ?? []
      const last = [...rows].reverse().find((turn) => String(turn?.her ?? '').trim())
      if (!lastLine) lastLine = String(last?.her ?? '').trim().slice(0, 80)
      lastUser = String(last?.you ?? '').trim().slice(0, 80)
    } catch { /* 忽略 */ }
    const raw = await this.generateShortLine({
      user: buildFollowUpPrompt({ replyText: lastLine, userText: lastUser, scene: this.lastSceneText ?? '', maxChars: followCfg.maxChars, maxLines: followCfg.max }),
      maxTokens: 500,
      timeoutMs: 20000,
    })
    const parsed = parseFollowUpReply(raw, { maxLines: followCfg.max, maxChars: followCfg.maxChars })
    return { say: parsed.say, text: parsed.lines.join(' / ') }
  }

  /** 探针：看看插件能不能摸到当前会话对象（只读，不改任何东西） */
  async appendTurnProbe({ sessionId = null, text: body = '' } = {}) {
    this.lastAppendedTurn = 0
    const result = await this.appendAssistantRaw({ sessionId, text: body || '（补话轮次结构测试）' })
    const agent = await this.resolveAgentFor(sessionId)
    return { ...result, phaseAfter: Number(agent?.phase?.turn ?? 0) || 0 }
  }

  async probeAgent({ sessionId = null } = {}) {
    await this.load()
    const id = String(sessionId ?? '').trim()
    const agents = this.ctx.get?.('agents')
    const report = {
      hasAgentsService: Boolean(agents),
      hasGet: typeof agents?.get === 'function',
      hasResolve: typeof agents?.resolveAgent === 'function',
      sessionId: id,
    }
    let agent = null
    if (id && typeof agents?.get === 'function') {
      try { agent = agents.get(id) } catch (error) { report.getError = String(error?.message ?? error) }
    }
    if (!agent && id) {
      const controller = this.ctx.get?.('sessionController')
      try {
        const found = controller?.agents?.resolveAgent ? await controller.agents.resolveAgent(id) : undefined
        agent = found?.agent ?? null
        report.resolvedVia = found ? 'controller' : 'none'
      } catch (error) {
        report.resolveError = String(error?.message ?? error)
      }
    }
    report.hasAgent = Boolean(agent)
    if (agent) {
      try { report.agentKeys = Object.keys(agent) } catch { report.agentKeys = null }
      let session = null
      try { session = agent.session ?? null } catch { session = null }
      report.hasSessionProp = Boolean(session)
      if (session) {
        try { report.sessionKeys = Object.keys(session) } catch { report.sessionKeys = null }
        report.hasSessionAppend = typeof session.append === 'function'
        report.sessionCtor = session?.constructor?.name ?? null
      }
    }
    return report
  }

  /** 读某一天的行程（默认今天）；过去的日期只读也能看 */
  /** 「今天 / 明天 / 后天 / 2026-12-09」→ 具体日期 */
  scheduleEditDate(value, nowMs = Date.now()) {
    const text = String(value ?? '').trim()
    const shift = (days) => {
      const date = new Date(nowMs)
      date.setDate(date.getDate() + days)
      return this.scheduleDayKey(date.getTime())
    }
    if (!text || text === '今天' || text === '今日') return shift(0)
    if (text === '明天' || text === '明日') return shift(1)
    if (text === '后天') return shift(2)
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text
    return shift(0)
  }

  /**
   * 交互冲突判定：放在回复之后跑，不挡回复速度。
   * 同一条日程一天只问一次（conflictAsked），避免每轮都调模型。
   */
  async resolveScheduleConflict({ userText = '', now = Date.now() } = {}) {
    if (!this.schedule || this.config.schedule?.conflict === false) return null
    const doing = (this.schedule.items ?? []).filter((item) => item.status === 'doing' && !item.conflictAsked)
    if (doing.length === 0) return null
    const item = doing.find((entry) => entry.kind !== 'routine') ?? doing[0]

    let decision = null
    if (this.complete) {
      try {
        const prompt = buildConflictPrompt({
          item,
          userText,
          emotion: this.state ?? {},
          memories: this.store.all()
            .filter((record) => record.kind === 'episode' || record.kind === 'commitment')
            .slice(-4)
            .map((record) => String(record.text ?? '').slice(0, 30)),
        })
        const { raw } = await this.completeWithRetry({
          system: CONFLICT_SYSTEM,
          user: prompt,
          maxTokens: 600,
          timeoutMs: 10000,
          retry: false,
        })
        decision = parseConflict(raw)
      } catch {
        decision = null
      }
    }
    if (!decision) decision = fallbackConflict(item)

    const updated = applyConflict(item, decision)
    this.schedule = normalizeSchedule({
      ...this.schedule,
      items: this.schedule.items.map((entry) => (entry.id === item.id
        ? { ...updated, conflictAsked: true }
        : entry)),
      updatedAt: now,
    })
    await writeJson(this.schedulePathFor(this.schedule.date), this.schedule).catch(() => {})
    void writeJson(path.join(this.root, this.config.character.id, 'last-conflict.json'), {
      at: new Date(now).toISOString(),
      item: item.what,
      decision,
    }).catch(() => {})
    return decision
  }

  async scheduleGet({ date = null } = {}) {
    await this.load()
    const day = String(date ?? '').trim() || this.scheduleDayKey()
    const schedule = day === this.scheduleDayKey() && this.schedule?.date === day
      ? this.schedule
      : await this.readScheduleFor(day)
    const isToday = day === this.scheduleDayKey()
    return {
      day,
      isToday,
      schedule,
      windows: DEFAULT_WINDOWS,
      block: schedule?.items?.length && isToday
        ? renderScheduleBlock(schedule, { nowMs: Date.now(), maxChars: this.config.schedule?.maxChars ?? 80 })
        : '',
    }
  }

  /** 保存某一天的行程：按 id 合并，保留原有状态 */
  async scheduleSave({ date = null, items = [] } = {}) {
    await this.load()
    const day = String(date ?? '').trim() || this.scheduleDayKey()
    const current = day === this.scheduleDayKey() && this.schedule?.date === day
      ? this.schedule
      : await this.readScheduleFor(day)
    const existing = new Map((current?.items ?? []).map((item) => [item.id, item]))
    const next = []
    for (const raw of Array.isArray(items) ? items : []) {
      const id = String(raw?.id ?? '').trim()
      const base = id ? existing.get(id) : null
      const item = normalizeItem({ ...(base ?? {}), ...raw, id: base?.id ?? (id || undefined) }, next.length)
      if (item) next.push(item)
    }
    const saved = await this.saveScheduleFor(normalizeSchedule({
      date: day,
      items: next,
      generatedAt: current?.generatedAt ?? null,
      editsToday: current?.editsToday ?? 0,
    }))
    const isToday = day === this.scheduleDayKey()
    return {
      day,
      isToday,
      schedule: saved,
      block: saved.items.length && isToday
        ? renderScheduleBlock(saved, { nowMs: Date.now(), maxChars: this.config.schedule?.maxChars ?? 80 })
        : '',
    }
  }

  async schedulePreview({ force = false, now = null } = {}) {
    await this.load()
    const nowMs = Number(now) || Date.now()
    if (force) this.schedule = null
    let error = null
    let schedule = null
    try {
      schedule = await this.ensureSchedule(nowMs)
    } catch (err) {
      error = String(err?.message ?? err).slice(0, 300)
    }
    const rendered = this.modules
      ? await this.modules.turnBefore({
        text: '',
        schedule,
        nowMs,
        userPresent: false,
        config: { schedule: this.config.schedule ?? {} },
      })
      : { blocks: [] }
    return {
      at: new Date(nowMs).toISOString(),
      day: this.scheduleDayKey(nowMs),
      schedule,
      block: rendered.blocks?.[0]?.text ?? '',
      path: this.scheduleFile,
      debug: {
        error,
        enabled: this.config.schedule?.enabled !== false,
        hasComplete: Boolean(this.complete),
        hasStore: Boolean(this.store),
        hasFile: Boolean(this.scheduleFile),
        items: schedule?.items?.length ?? 0,
      },
    }
  }

  async reconcilePreview({ gapMinutes = null, now = null } = {}) {
    await this.load()
    const cfg = this.config.reconcile ?? {}
    const dir = path.join(this.root, this.config.character.id)
    const nowMs = Number(now) || Date.now()
    const scene = migrateScene((await readJson(path.join(dir, 'scene.json')).catch(() => null)) ?? null, this.sceneNames())

    // 允许用 gapMinutes 伪造空档，测试时不用真等
    const lastTurnAtMs = Number(gapMinutes) > 0
      ? nowMs - Number(gapMinutes) * 60_000
      : (this.lastAssistantAt ?? null)
    const gapMs = lastTurnAtMs ? Math.max(0, nowMs - lastTurnAtMs) : null

    const chatTail = (this.chatLog ?? [])
      .slice(-(cfg.chatTurns ?? 6))
      .map((turn) => `用户：${turn.user}\n角色：${turn.her}`)

    const prompt = buildGapPrompt({
      nowMs,
      lastTurnAtMs,
      scene,
      chatTail,
      mode: this.config.time?.mode === 'narrative' ? 'narrative' : 'real',
    })

    if (!this.complete) {
      return { ok: false, reason: 'no-complete', gapMs, prompt }
    }

    const startedAt = Date.now()
    let raw = ''
    let error = null
    let attempts = 1
    try {
      const out = await this.completeWithRetry({
        system: RECONCILE_SYSTEM,
        user: prompt,
        maxTokens: cfg.maxTokens ?? 3000,
        timeoutMs: cfg.timeoutMs ?? 20000,
        retry: cfg.retryOnEmpty !== false,
      })
      raw = out.raw
      attempts = out.attempts
    } catch (err) {
      error = err?.message ?? String(err)
    }
    const ms = Date.now() - startedAt
    const parsed = error ? null : parseGapResult(raw)
    const decision = decideReconcile({ parsed })
    const block = parsed ? renderGapBlock({ gapMs, scene, parsed, decision }) : ''

    const report = {
      at: new Date(nowMs).toISOString(),
      gapMs,
      attempts,
      gapText: formatGap(gapMs),
      promptChars: prompt.length,
      ms,
      error,
      raw: String(raw ?? '').slice(0, 4000),
      parsed,
      decision,
      block,
    }
    await writeJson(path.join(dir, 'last-reconcile.json'), report).catch(() => {})
    return { ok: !error && Boolean(parsed), ...report, prompt }
  }

  async memoryExport() {
    await this.load()
    const records = this.store.all()
    const body = records.map((record) => JSON.stringify(record)).join('\n')
    return { count: records.length, jsonl: records.length > 0 ? body + '\n' : '' }
  }

  async memoryImport(input) {
    await this.load()
    const jsonl = String(input?.jsonl ?? '')
    const mode = input?.mode === 'replace' ? 'replace' : 'merge'
    const lines = jsonl.split(/\r?\n/).filter(Boolean)
    if (lines.length === 0) throw new Error('empty import')
    if (lines.length > 5000) throw new Error('too many records (max 5000)')

    const rows = []
    for (const line of lines) {
      let raw
      try {
        raw = JSON.parse(line)
      } catch {
        continue
      }
      const text = String(raw?.text ?? '').trim()
      if (!text) continue
      rows.push({
        ...raw,
        kind: MEMORY_KINDS.has(raw?.kind) ? raw.kind : 'fact',
        text: text.slice(0, 300),
        characterId: this.config.character.id,
      })
    }

    if (mode === 'replace') {
      for (const record of [...this.store.all()]) await this.store.remove(record.id)
    }

    const existing = new Set(this.store.all().filter((record) => !record.validTo).map((record) => record.text))
    let added = 0
    let skipped = 0
    for (const row of rows) {
      if (existing.has(row.text)) {
        skipped += 1
        continue
      }
      await this.store.append({
        ...row,
        id: makeId('mem'),
        createdAt: row.createdAt ?? new Date().toISOString(),
        validFrom: row.validFrom ?? row.createdAt ?? new Date().toISOString(),
        validTo: row.validTo ?? null,
        useCount: row.useCount ?? 0,
        pinned: row.pinned === true,
      })
      existing.add(row.text)
      added += 1
    }
    return { added, skipped, total: this.store.all().length, mode }
  }

  async snapshot() {
    await this.load()
    const memories = this.store.all().map(publicRecord)
    const counts = {}
    for (const record of memories) counts[record.kind] = (counts[record.kind] ?? 0) + 1
    const appraisals = this.appraisalStore
      ? [...this.appraisalStore.all()].slice(-50).reverse()
      : []
    return {
      characterId: this.config.character.id,
      root: this.root,
      state: this.state,
      memories,
      counts,
      appraisals,
      typing: [...this.typing.keys()],
      settings: {
        messaging: this.config.messaging,
      proactive: this.config.proactive,
        rhythm: this.config.rhythm,
        embedding: this.config.embedding,
        memory: this.config.memory,
        extraction: { strategy: this.config.extraction.strategy },
        tools: this.config.tools,
        emotion: { elastic: this.config.emotion.elastic },
        adult: this.config.adult,
        bus: this.config.bus,
        replyPlan: this.config.replyPlan,
      },
      label: labelFor(this.state, this.config).label,
      expression: expressionFor(this.state, this.config),
      peers: await this.busPeers().catch(() => []),
    }
  }

  async addMemory(input) {
    await this.load()
    const kind = MEMORY_KINDS.has(input?.kind) ? input.kind : 'fact'
    const text = String(input?.text ?? '').trim()
    if (!text) throw new Error('empty memory text')
    const importance = Number(input?.importance)
    const stats = await this.writer.write([{
      kind,
      text,
      entities: [],
      predicate: null,
      value: null,
      importance: Number.isFinite(importance) ? importance : 0.6,
      source: { manual: true },
    }])
    return { added: stats.added.map(publicRecord), merged: stats.merged }
  }

  async updateMemory(input) {
    await this.load()
    const record = this.store.get(String(input?.id ?? ''))
    if (!record) throw new Error('memory not found')

    const patch = {}
    if (typeof input.text === 'string') {
      const text = normalizeText(input.text)
      if (text) patch.text = text.slice(0, 200)
    }
    if (Number.isFinite(Number(input.importance))) {
      patch.importance = Math.min(1, Math.max(0, Number(input.importance)))
    }
    if (MEMORY_KINDS.has(input.kind)) patch.kind = input.kind
    if (input.enabled === false) patch.validTo = new Date().toISOString()
    if (input.enabled === true) patch.validTo = null
    if (typeof input.pinned === 'boolean') patch.pinned = input.pinned
    if (typeof input.dueAt === 'string' && input.dueAt) patch.dueAt = input.dueAt
    if (input.dueAt === null) patch.dueAt = null

    await this.store.update(record.id, patch)
    return publicRecord(this.store.get(record.id))
  }

  async removeMemory(input) {
    await this.load()
    const removed = await this.store.remove(String(input?.id ?? ''))
    if (!removed) throw new Error('memory not found')
    return { removed: input.id }
  }

  async setEmotion(input) {
    await this.load()
    const ranges = this.config.emotion.ranges
    const next = { ...this.state }
    for (const field of EMOTION_FIELDS) {
      const value = Number(input?.[field])
      if (!Number.isFinite(value)) continue
      next[field] = Math.min(ranges[field][1], Math.max(ranges[field][0], value))
    }
    next.updatedAt = new Date().toISOString()
    this.state = next
    await writeJson(this.stateFile, next)
    return next
  }

  async resetEmotion() {
    await this.load()
    this.state = createInitialState(this.config, Date.now())
    await writeJson(this.stateFile, this.state)
    return this.state
  }

  enqueue(task) {
    this.chain = this.chain
      .then(task)
      .catch((error) => this.logger?.warn?.(`[companion] background task failed: ${error?.message ?? error}`))
  }
}

function createRpcHandler(runtime) {
  return async (endpoint, payload) => {
    try {
      switch (endpoint) {
        case 'snapshot':
          return rpcOk(await runtime.snapshot())
        case 'memory.add':
          return rpcOk(await runtime.addMemory(payload ?? {}))
        case 'memory.update':
          return rpcOk(await runtime.updateMemory(payload ?? {}))
        case 'memory.remove':
          return rpcOk(await runtime.removeMemory(payload ?? {}))
        case 'emotion.set':
          return rpcOk(await runtime.setEmotion(payload ?? {}))
        case 'emotion.reset':
          return rpcOk(await runtime.resetEmotion())
        case 'character.list':
          return rpcOk(await runtime.characterList())
        case 'character.switch':
          return rpcOk(await runtime.characterSwitch(payload ?? {}))
        case 'embedding.discover':
          return rpcOk(await runtime.embeddingDiscover())
        case 'embedding.globalSet':
          return rpcOk(await runtime.setGlobalEmbedding(payload ?? {}))
        case 'embedding.probe':
          return rpcOk(await runtime.embeddingProbe(payload ?? {}))
        case 'embedding.reembed':
          return rpcOk(await runtime.embeddingReembed(payload ?? {}))
        case 'embedding.backfill':
          return rpcOk(await runtime.embeddingBackfill(payload ?? {}))
        case 'memory.export':
          return rpcOk(await runtime.memoryExport())
        case 'diagnostics.export':
          // 设置页「导出诊断包」：聊天记录 + 判断器 + 场景 + 日志打成一个 JSON
          return rpcOk(collectDiagnostics({
            sessionDir: path.join(runtime.root, runtime.config.character.id),
            root: runtime.root,
            pluginRoot: PLUGIN_ROOT,
            chatLimit: Number(payload?.chatLimit) || 50,
            logLimit: Number(payload?.logLimit) || 50,
          }))
        case 'debug.appendProbe':
        return rpcOk(await runtime.appendProbe(payload ?? {}))
      case 'multimsg.preview':
        return rpcOk(await runtime.multimsgPreview(payload ?? {}))
      case 'multimsg.log':
        await runtime.load()
        return rpcOk({ log: runtime.multimsg?.log ?? [], config: { followUp: runtime.config.messaging?.followUp ?? null, proactive: runtime.config.proactive ?? null } })
      case 'debug.appendTurn':
        return rpcOk(await runtime.appendTurnProbe(payload ?? {}))
      case 'debug.probe':
        return rpcOk(await runtime.probeAgent(payload ?? {}))
      case 'schedule.get':
        // 设置页：读今天的行程（可编辑）
        return rpcOk(await runtime.scheduleGet(payload ?? {}))
      case 'schedule.save':
        // 设置页：保存今天的行程
        return rpcOk(await runtime.scheduleSave(payload ?? {}))
      case 'schedule.preview':
        // 日程预览：强制生成/推进一次，返回日程与注入块，方便离线排查
        return rpcOk(await runtime.schedulePreview(payload ?? {}))
      case 'reconcile.preview':
          // 空白时间对齐器预览：只算不改，用来在接主线之前观察稳定性
          return rpcOk(await runtime.reconcilePreview(payload ?? {}))
        case 'memory.import':
          return rpcOk(await runtime.memoryImport(payload ?? {}))
        case 'memory.consolidate':
          return rpcOk(await runtime.memoryConsolidate(payload ?? {}))
        case 'typing.get':
          return rpcOk({
            typing: [...runtime.typing.entries()]
              .filter(([, at]) => Date.now() - at < 15000)
              .map(([id]) => id),
          })
        case 'settings.get':
          return rpcOk({
            messaging: runtime.config.messaging,
            rhythm: runtime.config.rhythm,
            embedding: runtime.config.embedding,
            memory: runtime.config.memory,
            extraction: { strategy: runtime.config.extraction.strategy },
            tools: runtime.config.tools,
            emotion: { elastic: runtime.config.emotion.elastic },
            adult: runtime.config.adult,
            bus: runtime.config.bus,
            replyPlan: runtime.config.replyPlan,
          })
        case 'bus.list':
          return rpcOk(await runtime.busPeers())
        case 'settings.update':
          return rpcOk(await runtime.updateSettings(payload ?? {}))
        case 'persona.get':
          return rpcOk(await runtime.personaGet())
        case 'persona.update':
          return rpcOk(await runtime.personaUpdate(payload ?? {}))
        case 'persona.preview':
          return rpcOk(await runtime.personaPreview(payload ?? {}))
        case 'persona.match':
          return rpcOk(await runtime.personaMatch(payload ?? {}))
        case 'persona.suggest':
          return rpcOk(await runtime.personaSuggest())
        case 'facts.add':
          return rpcOk(await runtime.factsAdd(payload ?? {}))
        case 'facts.update':
          return rpcOk(await runtime.factsUpdate(payload ?? {}))
        case 'facts.remove':
          return rpcOk(await runtime.factsRemove(payload ?? {}))
        case 'pending.accept':
          return rpcOk(await runtime.pendingAccept(payload ?? {}))
        case 'pending.reject':
          return rpcOk(await runtime.pendingReject(payload ?? {}))
        default:
          return rpcFail('not-found', `unknown endpoint: ${endpoint}`)
      }
    } catch (error) {
      return rpcFail(error?.code ?? 'internal', error?.message ?? String(error))
    }
  }
}

const SHARED_RUNTIME = Symbol.for('dsh.companion.runtime')

const HTTP_PATH = '/api/companion'

/**
 * 通过 connection.fetch 注册一条精确路由。
 * 这里刻意不用 connection.rpc.handle：当前版本的 rpc 注册会直接访问
 * owner.webServer，而 provider fiber 没有该依赖，必然抛错。
 */
/**
 * 会话管理器：每个 DSH 会话一份独立运行时（记忆/情绪/人设/设置）。
 * legacy 的 default 目录只作为模板，不参与新会话。
 */
function createManager(ctx, config) {
  const baseRoot = resolveRoot(config)
  const sessionsRoot = path.join(baseRoot, 'sessions')
  const runtimes = new Map()

  function forSession(sessionId) {
    const id = String(sessionId || 'default')
    let runtime = runtimes.get(id)
    if (!runtime) {
      const scoped = id === 'default'
        ? config
        : {
            ...config,
            character: { ...config.character, id },
            store: { ...config.store, root: sessionsRoot },
          }
      runtime = new Runtime(ctx, scoped)
      runtimes.set(id, runtime)
    }
    return runtime
  }

  function typingAll() {
    const list = []
    for (const runtime of runtimes.values()) {
      for (const id of runtime.typing.keys()) list.push(id)
    }
    return list
  }

  async function memoryCount(sessionId) {
    try {
      const file = path.join(sessionsRoot, sessionId, config.store.memoriesFile)
      const raw = await fs.readFile(file, 'utf8')
      return raw.split(/\r?\n/).filter(Boolean).length
    } catch {
      return 0
    }
  }

  async function listSessions() {
    const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
    const root = path.join(home, 'sessions')
    const results = []
    let dirs = []
    try {
      dirs = await fs.readdir(root, { withFileTypes: true })
    } catch {
      return { sessions: [] }
    }
    for (const entry of dirs) {
      if (!entry.isDirectory()) continue
      const workspaceDir = path.join(root, entry.name)
      let files = []
      try {
        files = (await fs.readdir(workspaceDir, { withFileTypes: true }))
          .filter((item) => item.isDirectory() && item.name.startsWith('session-'))
          .map((item) => item.name)
      } catch {
        continue
      }
      for (const id of files) {
        const file = path.join(workspaceDir, id, 'session.v4.jsonl.zstd')
        let stat
        try {
          stat = await fs.stat(file)
        } catch {
          continue
        }
        let head = ''
        try {
          const handle = await fs.open(file, 'r')
          const buffer = Buffer.alloc(Math.min(stat.size, 512 * 1024))
          await handle.read(buffer, 0, buffer.length, 0)
          await handle.close()
          const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
          const starts = []
          for (let index = 0; index < buffer.length - 3; index += 1) {
            if (buffer[index] === 0x28 && buffer[index + 1] === 0xb5 && buffer[index + 2] === 0x2f && buffer[index + 3] === 0xfd) starts.push(index)
          }
          for (let index = 0; index < starts.length; index += 1) {
            try {
              head += zlib.zstdDecompressSync(buffer.subarray(starts[index], starts[index + 1] ?? buffer.length)).toString('utf8')
            } catch {
              // 帧不完整就跳过
            }
          }
        } catch {
          continue
        }
        if (!head.includes('"agentPreset":"companion"') && !head.includes('"agentPreset": "companion"')) continue
        const titles = [...head.matchAll(/"title"\s*:\s*"([^"]{0,80})"/g)].map((match) => match[1])
        const title = titles.length > 0 ? titles[titles.length - 1] : id.slice(0, 18)
        results.push({
          id,
          title,
          lastActive: stat.mtime.toISOString(),
          memories: await memoryCount(id),
          hasData: (await memoryCount(id)) > 0,
        })
      }
    }
    const labelById = new Map(peersFromSessions(root, {}).map((peer) => [peer.id, peer.label]))
    for (const item of results) item.label = labelById.get(item.id) ?? item.title
    results.sort((a, b) => (a.lastActive < b.lastActive ? 1 : -1))
    return { sessions: results.slice(0, 50) }
  }

  async function deleteSession(sessionId) {
    const id = String(sessionId || '')
    if (!id) throw new Error('sessionId required')
    runtimes.delete(id)
    await fs.rm(path.join(sessionsRoot, id), { recursive: true, force: true })
    const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
    const sessionsHome = path.join(home, 'sessions')
    let removed = 0
    try {
      for (const entry of await fs.readdir(sessionsHome, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const dir = path.join(sessionsHome, entry.name, id)
        try {
          await fs.access(dir)
          await fs.rm(dir, { recursive: true, force: true })
          removed += 1
        } catch {
          // 没有这个会话就跳过
        }
      }
    } catch {
      // sessions 目录不存在
    }
    return { id, removed }
  }

  async function exportBackup(sessionId) {
    const id = String(sessionId || 'default')
    const dir = path.join(sessionsRoot, id)
    const files = {}
    for (const name of ['memories.jsonl', 'state.json', 'settings.json', 'character.json', 'pending.json', 'appraisals.jsonl']) {
      try {
        files[name] = await fs.readFile(path.join(dir, name), 'utf8')
      } catch {
        // 缺文件就跳过
      }
    }
    if (Object.keys(files).length === 0) throw new Error('这个会话还没有数据')
    return { sessionId: id, at: new Date().toISOString(), files }
  }

  async function importBackup(input) {
    const id = String(input?.sessionId || '')
    if (!id) throw new Error('sessionId required')
    const files = input?.files ?? {}
    const dir = path.join(sessionsRoot, id)
    await fs.mkdir(dir, { recursive: true })
    let written = 0
    for (const [name, content] of Object.entries(files)) {
      if (!['memories.jsonl', 'state.json', 'settings.json', 'character.json', 'pending.json', 'appraisals.jsonl'].includes(name)) continue
      await fs.writeFile(path.join(dir, name), String(content ?? ''), 'utf8')
      written += 1
    }
    runtimes.delete(id)
    return { sessionId: id, written }
  }

  async function migrate(sessionId) {
    const id = String(sessionId || '')
    if (!id || id === 'default') throw new Error('sessionId required')
    const from = path.join(baseRoot, config.character.id)
    const to = path.join(sessionsRoot, id)
    await fs.mkdir(to, { recursive: true })
    let copied = 0
    for (const name of ['memories.jsonl', 'state.json', 'settings.json', 'character.json', 'pending.json', 'appraisals.jsonl']) {
      try {
        await fs.copyFile(path.join(from, name), path.join(to, name))
        copied += 1
      } catch (error) {
        if (error?.code !== 'ENOENT') console.warn('[companion] migrate copy failed', name, error?.message)
      }
    }
    if (copied === 0) throw new Error('模板为空：default 目录没有可复制的文件')
    runtimes.delete(id)
    return { copied, target: to }
  }

  async function reset(sessionId) {
    const id = String(sessionId || '')
    if (!id || id === 'default') throw new Error('sessionId required')
    const dir = path.join(sessionsRoot, id)
    const files = ['memories.jsonl', 'state.json', 'settings.json', 'character.json', 'pending.json', 'appraisals.jsonl']
    for (const name of files) {
      try {
        await fs.rm(path.join(dir, name), { force: true })
      } catch {
        // 忽略
      }
    }
    runtimes.delete(id)
    return { cleared: id }
  }

  return {
    for: forSession,
    root: baseRoot,
    config,
    typingAll,
    listSessions,
    migrate,
    reset,
    deleteSession,
    exportBackup,
    importBackup,
  }
}



const textOutput = (schema) => ({
  schema,
  render: (args, value) => [{ type: 'text', text: String(value?.result ?? '') }],
})

const tool = (name, description, parameters, handler) => ({
  name,
  description,
  parameters,
  output: textOutput({
    type: 'object',
    properties: { result: { type: 'string' } },
    required: ['result'],
    additionalProperties: false,
  }),
  execute: handler,
})

function buildBusTools(manager) {
  const sessionOf = (exec) => exec?.agent?.session?.id ?? exec?.agent?.sessionId ?? exec?.agent?.id ?? 'default'
  return [
    tool('agents_list', '列出可以互通消息的角色（label 与是否在线）。', {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    }, async (_args, exec) => {
      const runtime = manager.for(sessionOf(exec))
      await runtime.load()
      if (runtime.config.bus?.enabled === false) return { result: '互通未启用' }
      const peers = await runtime.busPeers()
      return {
        result: peers.length === 0
          ? '没有可联系的角色'
          : peers.map((peer) => peer.label + '（' + (peer.live ? '在线' : '离线') + '）').join('\n'),
      }
    }),
    tool('agents_send', '给另一个角色发一条消息。发送成功后对方会处理；本调用不返回对方回复。', {
      type: 'object',
      properties: {
        to: { type: 'string', description: '目标角色的 label 或 id' },
        message: { type: 'string', description: '要发给对方的内容' },
      },
      required: ['to', 'message'],
      additionalProperties: false,
    }, async (args, exec) => {
      const runtime = manager.for(sessionOf(exec))
      await runtime.load()
      if (runtime.config.bus?.enabled === false) return { result: '互通未启用' }
      const outcome = await runtime.busSend({ to: args.to, text: args.message, fromId: sessionOf(exec) })
      if (outcome.ok) return { result: '已发送给 ' + outcome.to }
      if (outcome.code === 'ambiguous-target') {
        return { result: '有多个同名角色：' + (outcome.candidates ?? []).join('、') + '；请用 label 指定' }
      }
      if (outcome.code === 'rate_limited') return { result: '这一分钟发得太多了，先停一下' }
      if (outcome.code === 'offline') return { result: '对方不在线，消息没有发出去' }
      return { result: '发送失败：' + (outcome.detail ?? outcome.code ?? '未知原因') }
    }),
  ]
}

function buildMemoryTools(manager) {
  const sessionOf = (exec) => exec?.agent?.session?.id ?? exec?.agent?.sessionId ?? exec?.agent?.id ?? 'default'
  const enabledFor = async (exec) => {
    const runtime = manager.for(sessionOf(exec))
    await runtime.load()
    return Boolean(runtime.config.tools?.memory)
  }
  const disabled = { result: '记忆工具未启用（设置 → 记忆 → 管理 → 记忆维护 → 允许模型读写记忆）' }
  const defs = [
    tool('memory_search', '搜索长期记忆。用户提到“你还记得…”或需要过去的事实时使用。', {
      type: 'object',
      properties: { query: { type: 'string' }, limit: { type: 'number' } },
      required: ['query'],
      additionalProperties: false,
    }, async (args, exec) => {
      if (!(await enabledFor(exec))) return disabled
      const runtime = manager.for(sessionOf(exec))
      await runtime.load()
      const records = runtime.store.all().filter((record) => !record.validTo)
      const query = String(args.query ?? '').trim()
      let queryVector = null
      if (runtime.embedder?.enabled) {
        try {
          queryVector = runtime.embedder.embedQuery ? await runtime.embedder.embedQuery(query) : null
        } catch {
          queryVector = null
        }
      }
      const result = retrieve({
        query,
        records: runtime.store.all(),
        config: runtime.config,
        nowMs: Date.now(),
        queryVector,
        state: runtime.state,
      })
      const limit = Math.min(20, Number(args.limit) || 5)
      let hits = result.selected.slice(0, limit).map((item) => item.record)
      if (hits.length === 0) {
        const terms = query.toLowerCase().split(/[\s,，、;；]+/).filter(Boolean)
        hits = runtime.store.all()
          .filter((record) => !record.validTo && terms.some((term) => record.text.toLowerCase().includes(term)))
          .slice(0, limit)
      }
      return { result: hits.length > 0 ? hits.map((record) => `${record.id} | ${record.kind} | ${record.text}`).join('\n') : '没有找到相关记忆' }
    }),
    tool('memory_add', '把用户明确要求记住的信息写入长期记忆。kind 可选 fact/episode/commitment：行程、约会、答应的事用 commitment；发生过的具体事件用 episode；其他用 fact。', {
      type: 'object',
      properties: { text: { type: 'string' }, kind: { type: 'string' }, topic: { type: 'string' } },
      required: ['text'],
      additionalProperties: false,
    }, async (args, exec) => {
      if (!(await enabledFor(exec))) return disabled
      const runtime = manager.for(sessionOf(exec))
      await runtime.load()
      const kind = MEMORY_KINDS.has(args.kind) ? args.kind : 'fact'
      if (kind === 'canon') return { result: '设定由系统维护，不能手动写' }
      let text = String(args.text ?? '').trim()
      if (!text) return { result: '内容为空' }
      if (kind === 'fact' && /(下周|明天|后天|周末|出差|见面|约好|约定)/.test(text)) kind = 'commitment'
      const names = [runtime.profile?.name, runtime.profile?.playerName].filter(Boolean).join(', ') || '她'
      const defaultTopic = kind === 'commitment' ? '约定' : kind === 'episode' ? '事件' : kind === 'reflection' ? '想法' : '信息'
      const topic = String(args.topic ?? '').trim() || defaultTopic
      const anchor = runtime.config.memory?.anchorTags !== false && kind !== 'reflection' ? `[${names} — ${topic}] ` : ''
      const stats = await runtime.writer.write([{
        kind,
        text: anchor + text,
        importance: 0.7,
        mood: moodTag(runtime.state),
        source: { origin: 'tool' },
      }])
      if (stats.added.length > 0) return { result: '已记住' }
      if (stats.merged.length > 0) return { result: '已有相似记忆，已合并（没有新增条目）' }
      return { result: '没有写入（可能太短或重复）' }
    }),
    tool('memory_update', '修改一条已有记忆（需要先 memory_search 拿到 id）。', {
      type: 'object',
      properties: { id: { type: 'string' }, text: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    }, async (args, exec) => {
      if (!(await enabledFor(exec))) return disabled
      const runtime = manager.for(sessionOf(exec))
      await runtime.load()
      const record = runtime.store.get(String(args.id ?? ''))
      if (!record) return { result: '没有这条记忆' }
      if (record.kind === 'canon') return { result: '设定不能在工具里改，请到记忆管理页编辑' }
      const patch = { reinforcedAt: new Date().toISOString() }
      if (typeof args.text === 'string' && args.text.trim()) patch.text = args.text.trim().slice(0, 300)
      await runtime.store.update(record.id, patch)
      return { result: '已更新' }
    }),
  ]
  defs.push({ ...defs[1], name: 'memory_store', description: '写入一条长期记忆（memory_add 的别名）。' })
  return defs
}

function registerHttp(ctx, manager) {
  const runtime = manager.for ? manager.for('default') : manager
  if (runtime.__http) return
  const connection = ctx.get('connection')
  if (!connection?.fetch?.register) {
    runtime.__httpError = 'connection.fetch unavailable'
    return
  }
  const handler = async (endpoint, payload) => {
    try {
      return await dispatchRpc(endpoint, payload)
    } catch (error) {
      return rpcFail('error', error?.message ?? String(error))
    }
  }

  const dispatchRpc = async (endpoint, payload) => {
    if (manager.for) {
      if (endpoint === 'sessions.list') return rpcOk(await manager.listSessions())
      if (endpoint === 'sessions.migrate') return rpcOk(await manager.migrate(payload?.sessionId))
      if (endpoint === 'sessions.delete') return rpcOk(await manager.deleteSession(payload?.sessionId))
      if (endpoint === 'sessions.reset') return rpcOk(await manager.reset(payload?.sessionId))
      if (endpoint === 'sessions.export') return rpcOk(await manager.exportBackup(payload?.sessionId))
      if (endpoint === 'sessions.importBackup') return rpcOk(await manager.importBackup(payload ?? {}))
      if (endpoint === 'typing.get') return rpcOk({ typing: manager.typingAll() })
      return createRpcHandler(manager.for(payload?.sessionId))(endpoint, payload)
    }
    return createRpcHandler(manager)(endpoint, payload)
  }
  try {
    ctx.effect(() => connection.fetch.register({
      path: HTTP_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        let body = {}
        try {
          body = await request.json()
        } catch {
          body = {}
        }
        const result = await handler(String(body?.endpoint ?? ''), body?.payload ?? {})
        return new Response(JSON.stringify(result), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      },
    }), 'companion: http route')
    runtime.__http = true
    void writeJson(path.join(runtime.root, 'http-ready.json'), {
      at: new Date().toISOString(),
      path: HTTP_PATH,
    }).catch(() => {})
  } catch (error) {
    runtime.__httpError = String(error?.message ?? error)
    void writeJson(path.join(runtime.root, 'http-error.json'), {
      at: new Date().toISOString(),
      message: runtime.__httpError,
      stack: String(error?.stack ?? '').slice(0, 1200),
    }).catch(() => {})
    ctx.logger?.warn?.(`[companion] http route failed: ${runtime.__httpError}`)
  }
}

export function apply(ctx, rawConfig = {}) {
  const config = resolveConfig(rawConfig)

  // 宿主实例：拥有会话管理器与 HTTP 路由，不注入任何对话上下文
  if (config.mode === 'host') {
    const manager = createManager(ctx, config)
    globalThis[SHARED_RUNTIME] = manager
    void writeJson(path.join(manager.root, 'host-loaded.json'), {
      at: new Date().toISOString(),
      pid: process.pid,
    }).catch(() => {})
    registerHttp(ctx, manager)
    return { runtime: manager.for('default'), manager, mode: 'host' }
  }

  // preset 实例：复用宿主的会话管理器，按会话注入
  const diagPath = path.join(resolveRoot(config), 'preset-diag.json')
  const diag = (stage, extra = {}) => {
    void writeJson(diagPath, { at: new Date().toISOString(), pid: process.pid, stage, ...extra }).catch(() => {})
  }
  diag('apply-start')

  const shared = globalThis[SHARED_RUNTIME]
  const manager = shared ?? createManager(ctx, config)
  if (!shared) {
    globalThis[SHARED_RUNTIME] = manager
    registerHttp(ctx, manager)
  }

  const sessionIdOf = (context) => {
    const agent = context?.agent
    return String(agent?.session?.id ?? agent?.sessionId ?? context?.session?.id ?? context?.sessionId ?? agent?.id ?? 'default')
  }

  diag('manager-ready')
  try {
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'companion/persona',
    order: 0,
    complete: true, // 插件接管人设：preset 里不再挂 dsh-persona
    text: (context) => {
      const runtime = manager.for(sessionIdOf(context))
      return runtime.personaText
        || renderPersona(runtime.profile ?? defaultProfile(config.character.name || '香雪'), {})
    },
  }), 'companion: persona')
  diag('section-ok')
  } catch (error) { diag('section-failed', { message: String(error?.message ?? error) }); throw error }

  ctx.effect(
    () =>
      ctx.systemPrompt.context({
        name: 'companion/state',
        order: config.injection.order,
        required: true, // 角色扮演 preset 可能关闭可选上下文，记忆必须保留
        text: (context) => manager.for(sessionIdOf(context)).text,
      }),
    'companion: state context',
  )
  diag('context-ok')

  let toolsService = null
  try { toolsService = ctx.tools ?? ctx.get?.('tools') ?? null } catch { toolsService = null }
  void writeJson(path.join(resolveRoot(config), 'tool-registry.json'), {
    at: new Date().toISOString(),
    hasService: Boolean(toolsService?.register),
    memory: config.tools?.memory === true,
  }).catch(() => {})
  if (toolsService?.register) ctx.effect(() => {
    let disposers = []
    try {
      const definitions = [...buildMemoryTools(manager), ...buildBusTools(manager)]
      disposers = definitions.map((definition) => toolsService.register(definition))
      void writeJson(path.join(resolveRoot(config), 'tool-registry.json'), {
        at: new Date().toISOString(),
        hasService: true,
        registered: definitions.map((definition) => definition.name),
      }).catch(() => {})
    } catch (error) {
      ctx.logger?.warn?.(`[companion] memory tools unavailable: ${error?.message ?? error}`)
      void writeJson(path.join(resolveRoot(config), 'tool-registry-error.json'), {
        at: new Date().toISOString(),
        message: String(error?.message ?? error),
        stack: String(error?.stack ?? '').slice(0, 1200),
      }).catch(() => {})
      disposers = []
    }
    return () => disposers.forEach((dispose) => dispose())
  }, 'companion: memory tools')
  diag('tools-ok')

  ctx.on('agent/pre-step', async (payload, next) => {
    try {
      const sessionId = String(payload?.agent?.session?.id ?? payload?.agent?.sessionId ?? payload?.session?.id ?? payload?.agent?.id ?? 'default')
      await manager.for(sessionId).beforeStep(payload)
    } catch (error) {
      ctx.logger?.warn?.(`[companion] pre-step failed: ${error?.message ?? error}`)
    }
    return next()
  })

  ctx.on('session/event', (session, event) => {
    const sessionId = String(session?.id ?? session?.sessionId ?? 'default')
    if (event?.type === 'user/message') {
      void manager.for(sessionId).load().then((runtime) => runtime.noteUserMessage()).catch(() => {})
      return
    }
    if (event?.type !== 'assistant/message') return
    void Promise.resolve()
      .then(() => manager.for(sessionId).afterAssistant(event))
      .catch((error) => ctx.logger?.warn?.(`[companion] post-turn failed: ${error?.message ?? error}`))
  })

  diag('apply-done')
  return { runtime: manager.for('default'), manager }
}
