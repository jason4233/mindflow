import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'
import * as outline from '../js/io/import.js'
import { exportDocumentMarkdown, exportDocumentTxt } from '../js/io/export.js'
import { FLOATING_PREFIX, createDefaultDoc, createNode } from '../js/editor/model.js'
import { openZip } from '../js/io/formats/zip.js'

// 改之前沒有 importTextFile：照當時首頁的做法（固定 UTF-8 解碼）跑，紅的才是真原因
const load = (name, data) => {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
  const extension = name.slice(name.lastIndexOf('.')).toLowerCase()
  if (outline.importTextFile) return outline.importTextFile(extension, bytes, name)
  const read = extension === '.md' ? outline.importDocumentMarkdown : outline.importDocumentTxt
  return read(new TextDecoder().decode(bytes))
}
const flat = node => [node, ...node.children.flatMap(flat)]
const texts = doc => flat(doc.root).map(node => node.text)
const floating = node => (node.icons || []).some(icon => icon.startsWith(FLOATING_PREFIX))
const shape = node => [node.text, ...node.children.map(shape)]
const hex = value => new Uint8Array(Buffer.from(value, 'hex'))

test('反斜線：外來檔原樣進來', () => {
  assert.deepEqual(texts(load('a.md', '# 路徑\n- 放在 C:\\new\\temp\\reports 底下')), ['路徑', '放在 C:\\new\\temp\\reports 底下'])
  assert.deepEqual(texts(load('a.txt', '樣式\n  \\d+\\n\n  換行 \\n 符號')), ['樣式', '\\d+\\n', '換行 \\n 符號'])
  assert.deepEqual(texts(load('a.txt', '伺服器\n  \\\\server\\share')), ['伺服器', '\\\\server\\share'])
})

test('反斜線：自家匯出的檔仍然還原', () => {
  const doc = createDefaultDoc({ title: 't' })
  doc.root = createNode('  中心 ', { children: [createNode('a\\s b\nc\td'), createNode('C:\\new\\temp'), createNode(''), createNode('說明 note:\n下一行')] })
  for (const [name, text] of [['a.txt', exportDocumentTxt(doc, { own: true })], ['a.md', exportDocumentMarkdown(doc, { own: true })]]) {
    assert.deepEqual(shape(load(name, text).root), shape(doc.root), name)
  }
})

test('程式碼區塊：整塊原樣進上一個節點的備註', () => {
  const block = '```bash\n# 先下載\n\n  - npm i\n```'
  const doc = load('a.md', `# 標題\n## 安裝\n${block}\n## 使用\n~~~~\n~~~\n## 不是標題\n~~~~\n- 後面`)
  assert.deepEqual(shape(doc.root), ['標題', ['安裝'], ['使用', ['後面']]])
  assert.equal(doc.root.children[0].notes, block)
  assert.equal(doc.root.children[1].notes, '~~~~\n~~~\n## 不是標題\n~~~~')
  assert.deepEqual(texts(load('a.md', '```\n# x\n```')), ['```\n# x\n```'])
  const inList = load('a.md', '# t\n- ```js\n  # a\n  ```\n- 下一個')
  assert.deepEqual(texts(inList), ['t', '```js', '下一個'])
  assert.equal(inList.root.children[0].notes, '  # a\n  ```')
})

test('最上層超過 8 行：檔名當中心，全部掛在底下', () => {
  const lines = Array.from({ length: 9 }, (_, i) => `第${i}行`)
  const doc = load('清單.txt', lines.join('\n'))
  assert.equal(doc.title, '清單')
  assert.deepEqual(texts(doc), ['清單', ...lines])
  assert.ok(!flat(doc.root).some(floating))
  const eight = load('清單.txt', [lines[0], '  下級', ...lines.slice(1, 8)].join('\n'))
  assert.equal(eight.root.text, '第0行')
  assert.equal(eight.root.children.filter(floating).length, 7)
})

test('3 行以上、每一行都沒有下級：也是一般清單，不散成好幾張圖', () => {
  const list = load('採買.txt', '牛奶\n蛋\n麵包')
  assert.deepEqual(texts(list), ['採買', '牛奶', '蛋', '麵包'])
  assert.ok(!flat(list.root).some(floating))
  const two = load('兩張.txt', '甲\n乙')
  assert.deepEqual([two.root.text, two.root.children.filter(floating).length], ['甲', 1])
})

test('md 有一級標題：它當中心，同級超過 8 個就掛在底下', () => {
  const rest = Array.from({ length: 8 }, (_, i) => `# 節${i}`).join('\n')
  const doc = load('讀我.md', `<div>\n# 中心\n## 子\n${rest}`)
  assert.equal(doc.root.text, '中心')
  assert.deepEqual(doc.root.children.map(node => node.text), ['<div>', '子', ...Array.from({ length: 8 }, (_, i) => `節${i}`)])
  assert.ok(!flat(doc.root).some(floating))
  const few = load('讀我.md', '前言\n# 中心\n### 深\n# 另一張')
  assert.deepEqual(shape(few.root), ['中心', ['深'], ['前言'], ['另一張']])
  const noH1 = load('無.md', `${Array.from({ length: 9 }, (_, i) => `段${i}`).join('\n')}\n## 甲\n- 子\n## 乙`)
  assert.deepEqual(noH1.root.children.map(node => node.text).slice(-3), ['段8', '甲', '乙'])
})

test('往返：1 張主圖＋3 張獨立圖', () => {
  const doc = createDefaultDoc({ title: 't' })
  const island = n => createNode(`獨立${n}`, { icons: [`${FLOATING_PREFIX}${520 * n},-520`], children: [createNode(`子${n}`)] })
  doc.root = createNode('主圖', { children: [createNode('枝'), island(1), island(2), island(3)] })
  for (const [name, text] of [['a.txt', exportDocumentTxt(doc, { own: true })], ['a.md', exportDocumentMarkdown(doc, { own: true })]]) {
    const back = load(name, text)
    assert.deepEqual(shape(back.root), shape(doc.root), name)
    assert.equal(back.root.children.filter(floating).length, 3, name)
  }
})

test('編碼：BOM、Big5、看不懂就拒收', () => {
  assert.deepEqual(texts(load('a.txt', hex('a4a4a4e5'))), ['中文'])
  assert.deepEqual(texts(load('a.txt', hex('fffe2d4e8765'))), ['中文'])
  assert.deepEqual(texts(load('a.txt', hex('feff4e2d6587'))), ['中文'])
  const reject = /文字編碼看不懂，請用記事本另存成 UTF-8/u
  assert.throws(() => load('a.txt', hex('e920ff')), reject)
  assert.throws(() => load('a.txt', hex('61006200')), reject) // 沒有 BOM 的 UTF-16
  // 簡體 GB2312：每個位元組對 Big5 都合法，但解出來是亂碼
  assert.throws(() => load('a.txt', hex('d6d0cec4b5c4cac7d4dad3d0d5e2b8f6')), reject)
})

test('decodeText：XML 照檔頭宣告', async () => {
  assert.ok(existsSync(new URL('../js/io/decode.js', import.meta.url)), '還沒有 decode.js')
  const { decodeText } = await import('../js/io/decode.js')
  const xml = (encoding, body) => new Uint8Array(Buffer.concat([Buffer.from(`<?xml version="1.0" encoding="${encoding}"?><a>`), Buffer.from(body, 'hex')]))
  assert.match(decodeText(xml('ISO-8859-1', '436166e9'), { xml: true }), /Café/u)
  assert.match(decodeText(xml('Big5', 'a4a4a4e5'), { xml: true }), /中文/u)
  assert.match(decodeText(xml('UTF-16', '616263'), { xml: true }), /abc/u)
  assert.throws(() => decodeText(xml('UTF-8', 'e920'), { xml: true }), /編碼看不懂/u)
  assert.throws(() => decodeText(xml('x-nothing', '61'), { xml: true }), /編碼看不懂/u)
})

test('上限：節點與層數，超過的很快拒收', () => {
  const started = performance.now()
  assert.throws(() => load('a.txt', 'x\n'.repeat(8658)), /節點超過 5000 個/u)
  assert.ok(performance.now() - started < 1000)
  assert.throws(() => load('a.txt', 'x\n'.repeat(5000)), /節點超過 5000 個/u) // 加上檔名中心是 5001
  assert.equal(texts(load('a.txt', 'x\n'.repeat(4999))).length, 5000)
  const deep = n => Array.from({ length: n }, (_, i) => `${' '.repeat(i)}x`).join('\n')
  assert.throws(() => load('a.txt', deep(202)), /層數超過 200 層/u)
  assert.equal(texts(load('a.txt', deep(201))).length, 201)
})

test('訊息：空檔、加密或舊版 .doc', () => {
  for (const name of ['a.md', 'a.txt']) {
    assert.throws(() => load(name, ''), /這個檔是空的/u)
    assert.throws(() => load(name, ' \r\n\t\n'), /這個檔是空的/u)
  }
  const ole = hex('d0cf11e0a1b11ae1000000000000000000000000000000000000')
  const message = /有密碼保護，或是舊版 \.doc，請先用 Word 打開、拿掉密碼、另存成 \.docx/u
  assert.throws(() => load('a.txt', ole), message)
  assert.throws(() => openZip(ole), message)
})

// 一個字都不能少：另外寫一份「去標記、去空白」的切法，不借用匯入器的程式
const real = process.env.MF_REAL || new URL('../../evidence/b3/real-samples/', import.meta.url)
test('真檔 md／txt：原始檔的每一段都在節點或備註裡', { skip: !existsSync(real) }, () => {
  let checked = 0
  for (const folder of ['files/', 'bad/']) {
    const base = typeof real === 'string' ? new URL(`file:///${real.replace(/\\/g, '/')}/${folder}`) : new URL(folder, real)
    for (const name of readdirSync(base).filter(item => /\.(md|txt)$/.test(item) && item !== 'empty.md' && item !== 'empty.txt')) {
      const bytes = readFileSync(new URL(name, base))
      let doc
      try { doc = load(name, new Uint8Array(bytes)) } catch (error) {
        assert.match(error.message, /節點超過/u, name)
        continue
      }
      const encoding = bytes[0] === 0xff ? 'utf-16le' : name === 'big5.txt' ? 'big5' : 'utf-8'
      let inFence = false
      const wanted = new TextDecoder(encoding).decode(bytes).split(/\r\n?|\n/).map(line => {
        const fence = /^\s*(?:[-+*]\s+)?(```|~~~)/.test(line)
        const raw = inFence || fence || !name.endsWith('.md')
        if (fence) inFence = !inFence
        return (raw ? line : line.replace(/^\s*(?:#{1,6}|[-+*]|\d+[.)])[ \t]+/, '')).replace(/\s+/g, '')
      }).filter(Boolean).sort((a, b) => b.length - a.length)
      let pool = flat(doc.root).map(node => `${node.text}\u0001${node.notes || ''}`.replace(/\s+/g, '')).join('\u0001')
      for (const piece of wanted) {
        const at = pool.indexOf(piece)
        assert.ok(at >= 0, `${name} 少了：${piece.slice(0, 80)}`)
        pool = `${pool.slice(0, at)}\u0002${pool.slice(at + piece.length)}`
      }
      checked += 1
    }
  }
  assert.ok(checked >= 10, `只比到 ${checked} 個`)
})
