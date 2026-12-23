// B10-5、7：Markdown 網路圖片報告、關聯線標籤匯出。跑法：node --test tests/e2e/b10/io.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { importTextFile } from '../../../js/io/import.js'
import { documentToSvg } from '../../../js/io/export.js'
import { createDefaultDoc, createNode } from '../../../js/editor/model.js'

const bytes = text => new TextEncoder().encode(text)
const names = text => (importTextFile('.md', bytes(text), '筆記.md').dropped || []).map(line => line.match(/「(.*)」/u)[1])

// FreeMind（B10-6）要瀏覽器的 DOMParser，考題在 freemind.py
test('不是圖的不報：跳脫、沒閉合、縮排程式碼', () => {
  assert.deepEqual(names('# t\n- \\![a](https://img/a.jpg)\n- \\<img src="https://img/b.jpg">\n'), [])
  assert.deepEqual(names('# t\n- ![a](https://img/a.jpg\n- ![b](https://img/b.jpg "沒收尾\n'), [])
  assert.deepEqual(names('# t\n\n    ![a](https://img/a.jpg)\n\t<img src="https://img/b.jpg">\n'), [])
})

test('清單裡縮排四格的項目照樣算', () => {
  assert.deepEqual(names('# t\n- 甲\n    - ![深](https://img/deep.jpg)\n'), ['深'])
})

test('不漏：簡短參照、說明裡有中括號、沒引號的 src', () => {
  assert.deepEqual(names('# t\n- ![pic]\n\n[pic]: https://img/a.jpg\n'), ['pic'])
  assert.deepEqual(names('# t\n- ![圖 [1] 號](https://img/b.jpg)\n'), ['圖 [1] 號'])
  assert.deepEqual(names('# t\n- <img alt=標 src=https://img/c.jpg>\n'), ['標'])
  assert.deepEqual(names('# t\n- ![沒定義]\n'), [])
})

test('檔名有括號', () => {
  assert.deepEqual(names('# t\n- ![](https://img/a(b).png)\n- ![](<https://img/c d(.png> "提示")\n'), ['a(b).png', 'c d(.png'])
})

test('關聯線標籤匯出跟畫面一樣，前後空白不另外修掉', () => {
  const node = id => ({ ...createNode(id), id })
  const root = node('root')
  root.children = [node('A'), node('B')]
  const doc = createDefaultDoc({ root })
  doc.relations = [{ id: 'r', fromId: 'A', toId: 'B', label: '  前後有空白  ', style: {} }]
  assert.match(documentToSvg(doc), />  前後有空白  <\/text>/u)
})
