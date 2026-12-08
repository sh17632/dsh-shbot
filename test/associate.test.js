import test from 'node:test'
import assert from 'node:assert/strict'
import { pickAnchors, renderAnchors } from '../src/core/associate.js'

const items = [
  { record: { kind: 'episode', text: '她说扇子拿反了', importance: 0.6 } },
  { record: { kind: 'fact', text: '她喜欢全糖奶茶', importance: 0.8 } },
  { record: { kind: 'commitment', text: '明天下午三点见面', importance: 0.9 } },
]

test('素材：约定不作为联想素材', () => {
  const anchors = pickAnchors({ items, userText: '见面', limit: 5 })
  assert.ok(!anchors.some((item) => item.text.includes('见面')))
})

test('素材：与当前话题相关的排在前面', () => {
  const anchors = pickAnchors({ items, userText: '扇子是不是拿反了', limit: 2 })
  assert.equal(anchors[0].text, '她说扇子拿反了')
})

test('素材：最近用过的会被降权', () => {
  const fresh = pickAnchors({ items, userText: '奶茶', limit: 1 })
  const repeated = pickAnchors({ items, userText: '奶茶', recent: ['她喜欢全糖奶茶'], limit: 1 })
  assert.equal(fresh[0].text, '她喜欢全糖奶茶')
  assert.notEqual(repeated[0].text, '她喜欢全糖奶茶')
})

test('素材：包含角色设定，且去重', () => {
  const anchors = pickAnchors({ items, canon: [{ text: '她家做衣食住行的生意' }, { text: '她家做衣食住行的生意' }], userText: '你家做什么', limit: 3 })
  assert.equal(anchors.filter((item) => item.text.includes('衣食住行')).length, 1)
})

test('素材：渲染段落带提示', () => {
  const text = renderAnchors([{ text: '她说扇子拿反了' }])
  assert.match(text, /\[可以联想\]/)
  assert.match(text, /扇子拿反了/)
  assert.match(text, /用不用都行/)
  assert.equal(renderAnchors([]), '')
})
