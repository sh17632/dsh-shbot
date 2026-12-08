import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { apply } from '../src/dsh/index.js'

/** 最小 ctx 桩：只实现插件用到的能力。 */
function makeCtx() {
  const handlers = new Map()
  const contexts = []
  const ctx = {
    logger: { warn: () => {}, info: () => {} },
    systemPrompt: {
      context(definition) {
        contexts.push(definition)
        return () => {}
      },
      section() {
        return () => {}
      },
    },
    effect(fn) {
      return fn()
    },
    get() {
      return undefined
    },
    on(name, handler) {
      handlers.set(name, handler)
      return () => {}
    },
  }
  return { ctx, handlers, contexts }
}

const message = (text) => ({ content: [{ type: 'text', text }] })

test('DSH 接线：pre-step 注入状态，assistant 事件后写入记忆', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'companion-wire-'))
  try {
    const { ctx, handlers, contexts } = makeCtx()
    const { manager } = apply(ctx, { character: { id: 'wire' }, store: { root } })

    const next = async () => ({ ok: true })
    const preStep = handlers.get('agent/pre-step')
    assert.ok(preStep, 'pre-step listener registered')

    await preStep({ messages: [message('我叫小明，我特别喜欢吉他，周六一起去听音乐会')], agent: { id: 's1' }, turn: 1 }, next)

    const definition = contexts.find((item) => item.name === 'companion/state')
    assert.ok(definition, 'context provider registered')
    assert.equal(definition.required, true)
    assert.match(definition.text({ agent: { id: 's1' } }), /\[角色状态\]/)

    handlers.get('session/event')({ id: 's1' }, {
      type: 'assistant/message',
      data: { message: message('好呀，我记住啦') },
    })
    await manager.for('s1').chain

    await preStep({ messages: [message('你还记得我说过吉他吗')], agent: { id: 's1' }, turn: 2 }, next)
    assert.match(definition.text({ agent: { id: 's1' } }), /吉他/)

    const stored = await fs.readFile(path.join(root, 'sessions', 's1', 'memories.jsonl'), 'utf8')
    assert.match(stored, /吉他/)
  } finally {
    await new Promise((r) => setTimeout(r, 30))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})
