/**
 * 日程修正：把「她改主意了 / 用户新安排」应用成条目变更。
 *
 * 每条修正必须带 evidence（对话原话片段），没有证据不收。
 */
import { isTerminal, normalizeItem, windowIndex } from './model.js'

export const MAX_EDITS_PER_DAY = 5

function findTarget(items, target) {
  const text = String(target ?? '').trim()
  if (!text) return null
  const alive = items.filter((item) => !isTerminal(item))
  return alive.find((item) => item.what === text)
    ?? alive.find((item) => item.what.includes(text) || text.includes(item.what))
    ?? null
}

/** 从 canon 的输出里抠出日程修正（容错） */
export function parseScheduleEdits(raw) {
  const text = String(raw ?? '')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return []
  try {
    const data = JSON.parse(text.slice(start, end + 1))
    const list = Array.isArray(data?.scheduleEdits) ? data.scheduleEdits : []
    return list
      .map((item) => ({
        op: String(item?.op ?? '').trim(),
        date: String(item?.date ?? '').trim().slice(0, 10),
        target: String(item?.target ?? '').trim().slice(0, 30),
        what: String(item?.what ?? '').trim().slice(0, 40),
        to: String(item?.to ?? '').trim().slice(0, 10),
        window: (Array.isArray(item?.window) ? item.window : [item?.window])
          .map((value) => String(value ?? '').trim())
          .filter(Boolean),
        with: Array.isArray(item?.with) ? item.with : [],
        kind: String(item?.kind ?? '').trim(),
        evidence: String(item?.evidence ?? '').trim().slice(0, 40),
      }))
      .filter((item) => item.op && item.evidence)
      .slice(0, 3)
  } catch {
    return []
  }
}

/**
 * @returns {{ schedule: object, applied: Array, skipped: Array }}
 */
export function applyScheduleEdits(schedule, edits, {
  maxEditsPerDay = MAX_EDITS_PER_DAY,
} = {}) {
  const list = Array.isArray(edits) ? edits : []
  if (list.length === 0) return { schedule, applied: [], skipped: [] }

  const applied = []
  const skipped = []
  let items = [...(schedule?.items ?? [])]
  let editsToday = Number(schedule?.editsToday ?? 0)

  for (const edit of list) {
    const op = String(edit?.op ?? '').trim()
    const evidence = String(edit?.evidence ?? '').trim()
    if (!evidence) {
      skipped.push({ edit, reason: 'no-evidence' })
      continue
    }
    if (editsToday >= maxEditsPerDay) {
      skipped.push({ edit, reason: 'daily-limit' })
      continue
    }
    if (!['add', 'cancel', 'postpone', 'move'].includes(op)) {
      skipped.push({ edit, reason: 'bad-op' })
      continue
    }

    if (op === 'add') {
      const item = normalizeItem({ ...edit, id: `s_edit_${editsToday + 1}` }, items.length)
      if (!item) {
        skipped.push({ edit, reason: 'bad-item' })
        continue
      }
      // 同一时段已有同类安排：权重高的留
      const clash = items.find((existing) => !isTerminal(existing)
        && existing.window[0] === item.window[0]
        && existing.weight >= item.weight)
      if (clash) {
        skipped.push({ edit, reason: 'conflict' })
        continue
      }
      items = items.map((existing) => (!isTerminal(existing)
        && existing.window[0] === item.window[0]
        && existing.weight < item.weight)
        ? { ...existing, status: 'cancelled', reason: '被新安排顶掉' }
        : existing)
      items.push(item)
      editsToday += 1
      applied.push({ op, item })
      continue
    }

    const target = findTarget(items, edit.target)
    if (!target) {
      skipped.push({ edit, reason: 'no-target' })
      continue
    }

    const index = items.findIndex((item) => item.id === target.id)
    if (index < 0) {
      skipped.push({ edit, reason: 'no-target' })
      continue
    }

    if (op === 'cancel') {
      items[index] = { ...target, status: 'cancelled', reason: '改主意' }
    } else if (op === 'postpone') {
      const to = String(edit.to ?? '').trim()
      if (windowIndex(to) === null) {
        skipped.push({ edit, reason: 'bad-window' })
        continue
      }
      items[index] = { ...target, window: [to, to], status: 'planned', reason: '推迟' }
    } else if (op === 'move') {
      const to = String(edit.to ?? '').trim()
      if (windowIndex(to) === null) {
        skipped.push({ edit, reason: 'bad-window' })
        continue
      }
      items[index] = { ...target, window: [to, to], status: 'planned', reason: '换时段' }
    }
    editsToday += 1
    applied.push({ op, item: items[index] })
  }

  if (applied.length === 0) return { schedule, applied, skipped }
  return {
    schedule: { ...schedule, items, editsToday, updatedAt: Date.now() },
    applied,
    skipped,
  }
}
