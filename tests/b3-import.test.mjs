import assert from 'node:assert/strict'
import test from 'node:test'
import { ImportError, buildDocument } from '../js/io/formats/common.js'
import { importForeignFile } from '../js/io/formats/index.js'
import { openZip } from '../js/io/formats/zip.js'
import { zip } from './b3-zip.mjs'

test('zip：讀得到內容；壞檔與解壓縮炸彈講得出原因', async () => {
  assert.equal(await openZip(zip({ 'a.txt': '中文內容' })).text('a.txt'), '中文內容')
  assert.throws(() => openZip(new Uint8Array([1, 2, 3])), /不是完整的壓縮檔/u)
  assert.throws(() => openZip(zip({ a: 'x' }, { declared: 300 * 1048576 })), /超過 200 MB/u)
  // 目錄謊報很小，實際解出來超過上限一樣擋
  const bomb = openZip(zip({ a: 'x'.repeat(2_000_000) }, { declared: 10 }), { maxBytes: 1_000_000 })
  await assert.rejects(bomb.read('a'), /超過 1 MB/u)
})

test('XMind 新格式：階層、備註、連結、收合、關聯線、概要、第二分頁', async () => {
  const sheet = {
    rootTopic: {
      id: 'r', title: '中心',
      summaries: [{ range: '(0,1)', topicId: 's' }],
      children: {
        attached: [{ id: 'a', title: '甲', notes: { plain: { content: '備註一' } }, href: 'https://example.com/' }, { id: 'b', title: '乙', branch: 'folded', children: { attached: [{ id: 'c', title: '丙' }] } }],
        summary: [{ id: 's', title: '小結' }]
      }
    },
    relationships: [{ end1Id: 'a', end2Id: 'b', title: '相關' }]
  }
  const doc = await importForeignFile('.xmind', zip({ 'content.json': JSON.stringify([sheet, { rootTopic: { id: 'z', title: '第二張' } }]) }), '檔.xmind')
  assert.equal(doc.title, '中心')
  const [a, b, second] = doc.root.children
  assert.equal(a.notes, '備註一')
  assert.equal(a.link, 'https://example.com/')
  assert.equal(b.collapsed, true)
  assert.equal(b.children[0].text, '丙')
  assert.ok(second.icons[0].startsWith('__floating__:'))
  assert.deepEqual([doc.relations[0].fromId, doc.relations[0].toId, doc.relations[0].label], [a.id, b.id, '相關'])
  assert.deepEqual([doc.summaries[0].parentId, doc.summaries[0].startNodeId, doc.summaries[0].endNodeId, doc.summaries[0].text], [doc.root.id, a.id, b.id, '小結'])
})

test('匯入的上限與壞檔訊息', async () => {
  const many = { title: 'r', children: Array.from({ length: 5000 }, () => ({ text: 'x' })) }
  assert.throws(() => buildDocument({ trees: [many] }), error => error instanceof ImportError && /超過 5000 個/u.test(error.message))
  await assert.rejects(importForeignFile('.xmind', new Uint8Array(0), 'a'), /空的/u)
  await assert.rejects(importForeignFile('.xmind', zip({ 'other.txt': 'x' }), 'a'), /找不到 content\.json/u)
  await assert.rejects(importForeignFile('.xmind', zip({ 'content.json': '{壞' }), 'a'), /content\.json 不是完整/u)
  await assert.rejects(importForeignFile('.docx', zip({ 'other.txt': 'x' }), 'a'), /找不到內文/u)
})
