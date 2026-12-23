import assert from 'node:assert/strict'
import test from 'node:test'
import { createInsertFormulaCommand } from '../js/editor/formula.js'
import * as nativeExport from '../js/editor/native-export.js'
import { createDefaultDoc, createNode, visibleNodeIds } from '../js/editor/model.js'
import { documentToSvg } from '../js/io/export.js'
import { importForeignFile } from '../js/io/formats/index.js'
import { zip } from './b3-zip.mjs'

const xmind = (sheets, files = {}) => zip({ 'content.json': JSON.stringify(sheets), ...files })

test('3 XMind 概要的備註、子主題、關聯線都要帶進來', async () => {
  const doc = await importForeignFile('.xmind', xmind([{
    rootTopic: {
      id: 'r', title: '中心', summaries: [{ range: '(0,1)', topicId: 's' }],
      children: {
        attached: [{ id: 'a', title: '甲' }, { id: 'b', title: '乙' }],
        summary: [{ id: 's', title: '小結', notes: { plain: { content: '概要備註' } }, children: { attached: [{ id: 'k', title: '概要子題' }] } }]
      }
    },
    relationships: [{ end1Id: 'a', end2Id: 'k', title: '指向' }]
  }]), 'a.xmind')
  const holder = doc.root.children.find(node => node.text === '小結' && node.children.length)
  assert.ok(holder, '要有放子主題的節點')
  assert.equal(holder.notes, '概要備註')
  assert.equal(holder.children[0].text, '概要子題')
  assert.equal(doc.relations[0]?.toId, holder.children[0].id)
  assert.equal(doc.summaries[0].text, '小結')
})

test('3 短備註併在概要文字後面，不多長節點', async () => {
  const doc = await importForeignFile('.xmind', xmind([{
    rootTopic: { id: 'r', title: '中心', summaries: [{ range: '(0,0)', topicId: 's' }], children: { attached: [{ id: 'a', title: '甲' }], summary: [{ id: 's', title: '小結', notes: { plain: { content: '短註' } } }] } }
  }]), 'a.xmind')
  assert.equal(doc.summaries[0].text, '小結（短註）')
  assert.equal(doc.root.children.length, 1)
})

test('4 缺圖、清掉的連結、不支援的元素都列進清單', async () => {
  const doc = await importForeignFile('.xmind', xmind([{
    rootTopic: { id: 'r', title: '中心', children: { attached: [{ id: 'a', title: '甲', href: 'file:///c:/x.txt', image: { src: 'xap:resources/gone.png' }, markers: [{ markerId: 'star' }], labels: ['急'] }] } }
  }]), 'a.xmind')
  const list = (doc.dropped || []).join('\n')
  for (const word of ['圖片', '連結', '標記', '標籤']) assert.match(list, new RegExp(word), list)
})

test('8 節點超過上限時，一張圖都不解', async t => {
  let decoded = 0
  globalThis.createImageBitmap = async () => { decoded += 1; return { width: 8, height: 8, close() {} } }
  t.after(() => delete globalThis.createImageBitmap)
  const many = Array.from({ length: 5000 }, (_, index) => ({ id: `n${index}`, title: 'x', ...(index < 3 ? { image: { src: 'xap:resources/a.png' } } : {}) }))
  await assert.rejects(importForeignFile('.xmind', xmind([{ rootTopic: { id: 'r', title: 'r', children: { attached: many } } }], { 'resources/a.png': 'png' }), 'a'), /超過 5000/u)
  assert.equal(decoded, 0)
})

test('9 中心主題收合時，獨立心智圖照樣看得到', () => {
  const root = createNode('中心', { id: 'root', collapsed: true, children: [createNode('主圖子題', { id: 'm' }), createNode('第二張', { id: 'f', icons: ['__floating__:500,-500'], children: [createNode('子', { id: 'g' })] })] })
  assert.deepEqual(visibleNodeIds(root), ['root', 'f', 'g'])
})

test('10 獨立心智圖匯出的分支顏色跟畫面同一套', () => {
  const branch = id => createNode(id, { id })
  const doc = createDefaultDoc({ root: createNode('中心', { id: 'root', children: [branch('a'), createNode('二', { id: 'f', icons: ['__floating__:600,-600'], children: [branch('b'), branch('c')] })] }) })
  const svg = documentToSvg(doc)
  const strokes = Array.from(svg.matchAll(/<path d="[^"]+" fill="none" stroke="(#[0-9a-fA-F]+)"/gu), match => match[1])
  assert.equal(strokes.length, 3)
  // 順序是主圖的 a、第二張的 b、c
  assert.notEqual(strokes[1], strokes[2], `第二張的兩條分支要不同色：${strokes}`)
  assert.equal(strokes[1], strokes[0], '第二張從色盤頭開始配')
})

test('11 長圖分頁，每頁都夠清楚；整張一頁改用多張拼', () => {
  const { planPdf } = nativeExport
  for (const mode of ['a4', 'fit']) {
    const plan = planPdf(577, 42027, mode)
    const tiles = plan.pages.flatMap(page => page.tiles)
    assert.ok(plan.scale >= 2, 'CSS px 至少 2 個像素')
    for (const tile of tiles) assert.ok(tile.sw * tile.sh * plan.scale ** 2 <= 16_000_000, '一次一張，每張不超過畫布上限')
    assert.ok(Math.abs(tiles.reduce((sum, tile) => sum + tile.sh, 0) - 42027) < 1, '整張都有蓋到')
    assert.equal(mode === 'a4' ? plan.pages.length > 20 : plan.pages.length === 1 && tiles.length > 1, true, `${mode} ${plan.pages.length} 頁`)
  }
  const small = planPdf(800, 500, 'a4')
  assert.equal(small.pages.length, 1)
  assert.equal(small.pages[0].tiles.length, 1)
})

test('11 分頁不切在節點中間', () => {
  const boxes = Array.from({ length: 200 }, (_, index) => [index * 50 + 5, index * 50 + 45])
  const cuts = nativeExport.planPdf(500, 10000, 'a4', { boxes }).pages.slice(1).map(page => page.tiles[0].sy)
  for (const y of cuts) assert.ok(boxes.every(([top, bottom]) => y <= top || y >= bottom), `切在 ${y}`)
})

test('12 插入公式保留原本的格式', () => {
  const doc = createDefaultDoc({ root: createNode('中心', { id: 'root', text: '粗字', richText: '<b>粗</b>字' }) })
  const command = createInsertFormulaCommand(doc, 'root', 'x')
  command.do()
  assert.equal(doc.root.richText, '<b>粗</b>字 ⟦formula:x⟧')
  command.undo()
  assert.equal(doc.root.richText, '<b>粗</b>字')
})

test('11 最後只剩邊距時不多出一張白頁', () => {
  const boxes = [[80, 2000]]
  const pages = height => nativeExport.planPdf(500, height, 'a4', { boxes }).pages
  const last = pages(2150).at(-1).tiles[0]
  assert.ok(last.sy < 2000, `最後一頁從 ${last.sy} 開始，上面沒有任何節點`)
})
