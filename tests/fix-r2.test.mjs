/** 送第 2 輪之前獨立審查找到的：舊版文字檔的記號要講清楚。退格鍵連刪、剪貼簿佔空間在 tests/e2e/b4/review_r1.py 的 o1、o3。 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { exportDocumentTxt } from '../js/io/export.js'
import { importTextFile } from '../js/io/import.js'

const bytes = text => new TextEncoder().encode(text)
const node = (text, children = []) => ({ id: `n${text.length}${children.length}`, text, children })

test('正式版匯出的文字檔：字照原樣留著，而且講得出那些記號是什麼', () => {
  // 沒帶 own＝正式版的寫法，沒有新記號
  const text = exportDocumentTxt({ root: node('中心', [node('甲\n第二行'), node('')]) })
  const doc = importTextFile('.txt', bytes(text), 'a.txt')
  assert.equal(doc.own, undefined)
  assert.match(doc.notice, /舊版 MindFlow 匯出的文字檔/u)
  assert.match(doc.notice, /沒有換回來/u)
})

test('沒有那些記號、或是新版自己匯出的：不要多講', () => {
  assert.equal(importTextFile('.txt', bytes('清單\n  一\n  二\n'), 'a.txt').notice, undefined)
  const own = importTextFile('.txt', bytes(exportDocumentTxt({ root: node('中心', [node('甲\n第二行')]) }, { own: true })), 'a.txt')
  assert.equal(own.own, true)
  assert.equal(own.notice, undefined)
  assert.equal(own.root.children[0].text, '甲\n第二行')
})
