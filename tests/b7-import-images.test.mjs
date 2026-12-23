// B7-3：Markdown 裡的網路圖片帶不進來，匯入報告要點名是哪幾張；不下載。
import assert from 'node:assert/strict'
import test from 'node:test'
import { importTextFile } from '../js/io/import.js'

const read = (text, name = '筆記.md') => importTextFile(name.slice(name.lastIndexOf('.')), new TextEncoder().encode(text), name)

test('網路圖片逐張點名：說明文字、沒有說明用檔名、參照寫法、img 標籤', () => {
  const doc = read([
    '# 標題', '',
    '- ![流程圖](https://example.com/a/flow.png "提示")',
    '- ![](https://example.com/b/%E7%85%A7%E7%89%87.jpg?x=1)',
    '- [![徽章](https://example.com/badge.svg)](https://example.com/)',
    '- ![參照][pic]',
    '- <img width="20" src="https://example.com/logo.gif" alt="商標">',
    '', '[pic]: https://example.com/ref.png'
  ].join('\n'))
  assert.deepEqual(doc.dropped.map(line => line.match(/「(.*)」/u)[1]), ['流程圖', '照片.jpg', '徽章', '參照', '商標'])
  assert.ok(doc.dropped.every(line => /^圖片：.*網路圖片，沒有下載/u.test(line)))
  assert.equal(doc.root.children[0].text, '![流程圖](https://example.com/a/flow.png "提示")')
})

test('程式碼、註解、一般連結、本機路徑不算；沒有圖就沒有這一欄', () => {
  const doc = read('# 標題\n- `![a](https://example.com/a.png)`\n```\n![b](https://example.com/b.png)\n```\n<!-- ![c](https://example.com/c.png) -->\n- [d](https://example.com/d.png)\n- ![e](./e.png)\n')
  assert.equal(doc.dropped, undefined)
  assert.equal(read('![a](https://example.com/a.png)\n', 'x.txt').dropped, undefined)
})
