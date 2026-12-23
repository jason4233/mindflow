/**
 * M-005：手機 App 匯出要真的有檔案（寫進 App 暫存區 → 系統分享選單）。
 * 用假的 Capacitor 外掛；畫布、圖片用最小替身。
 */
import { signOutline } from '../js/io/signature.js'
import test from 'node:test'
import assert from 'node:assert/strict'

import { createDefaultDoc, createNode } from '../js/editor/model.js'
import { exportSelectedFormat, nativeStatus } from '../js/editor/exportdialog.js'

const JPEG = Uint8Array.from([0xff, 0xd8, 0x11, 0x22, 0x33, 0xff, 0xd9])

function fakeFilesystem(existing = []) {
  const files = new Map()
  const folders = new Set(existing)
  return {
    files,
    folders,
    async writeFile({ path, data, directory, encoding }) {
      assert.equal(directory, 'CACHE')
      assert.equal(encoding, undefined, '二進位檔不可以指定文字編碼')
      files.set(path, Buffer.from(data, 'base64'))
      folders.add(path.split('/')[1])
    },
    async appendFile({ path, data }) {
      files.set(path, Buffer.concat([files.get(path), Buffer.from(data, 'base64')]))
    },
    async getUri({ path }) { return { uri: `file:///cache/${path}` } },
    async readdir({ path }) {
      assert.equal(path, 'shared-exports')
      return { files: [...folders].map(name => ({ name, type: 'directory' })) }
    },
    async rmdir({ path, recursive }) {
      assert.equal(recursive, true)
      folders.delete(path.split('/')[1])
    }
  }
}

function fakeShare(behaviour = async () => ({})) {
  const calls = []
  return { calls, async share(options) { calls.push(options); return behaviour(options) } }
}

/** 裝上假的 App 環境；canvases 記錄每張畫布的尺寸。 */
function installApp(t, { filesystem = fakeFilesystem(), share = fakeShare(), native = true } = {}) {
  const canvases = []
  const anchors = []
  const printed = []
  const previous = { window: globalThis.window, document: globalThis.document, Image: globalThis.Image }
  globalThis.window = {
    Capacitor: native
      ? { isNativePlatform: () => true, isPluginAvailable: () => true, Plugins: { Filesystem: filesystem, Share: share } }
      : undefined,
    open: () => { printed.push(true); return null },
    setTimeout: () => 0
  }
  globalThis.Image = class {
    set src(_value) { queueMicrotask(() => this.onload()) }
  }
  globalThis.document = {
    body: { append() {} },
    createElement(tag) {
      if (tag === 'a') {
        const anchor = { click() { anchors.push(anchor.download) }, remove() {} }
        return anchor
      }
      const canvas = {
        width: 0,
        height: 0,
        getContext: () => ({ scale() {}, fillRect() {}, drawImage() {} }),
        toBlob(callback, type) {
          canvases.push({ width: canvas.width, height: canvas.height, type })
          callback(new Blob([JPEG], { type }))
        }
      }
      return canvas
    }
  }
  t.after(() => Object.assign(globalThis, previous))
  return { filesystem, share, canvases, anchors, printed }
}

function makeDoc(title = '季度規劃 中文', children = 2) {
  const root = createNode('中心主題')
  root.children = Array.from({ length: children }, (_, index) => createNode(`分支 ${index}`))
  return createDefaultDoc({ title, root })
}

const only = map => { assert.equal(map.size, 1); return [...map.entries()][0] }

for (const [format, extension] of [['jpg', 'jpg'], ['png', 'png'], ['pdf', 'pdf'], ['word', 'doc'], ['txt', 'txt'], ['mindflow', 'mindflow']]) {
  test(`App 匯出 ${format}：寫到暫存區再開分享選單，檔名是文件標題`, async t => {
    const app = installApp(t)
    let ready = 0
    const result = await exportSelectedFormat(makeDoc(), format, { onReady: () => { ready += 1 } })
    const [path, data] = only(app.filesystem.files)
    assert.match(path, new RegExp(`^shared-exports/[^/]+/季度規劃 中文\\.${extension}$`))
    assert.ok(data.length > 0)
    assert.deepEqual(app.share.calls[0].files, [`file:///cache/${path}`])
    assert.equal(ready, 1)
    assert.equal(result.cancelled, false)
    assert.deepEqual(app.anchors, [], 'App 裡不能走瀏覽器下載')
    assert.deepEqual(app.printed, [], 'App 裡不能開列印視窗')
  })
}

test('App 匯出 txt：內容原封不動（含 BOM 與中文）', async t => {
  const app = installApp(t)
  await exportSelectedFormat(makeDoc(), 'txt')
  assert.equal(only(app.filesystem.files)[1].toString('utf8'), `\ufeff${signOutline('中心主題\n  分支 0\n  分支 1')}`)
})

test('App 匯出大檔：分段寫入，接起來一個位元組都不差', async t => {
  const app = installApp(t)
  const doc = makeDoc('大檔')
  doc.root.children[0].text = '很長的字'.repeat(200000)
  let appended = 0
  const original = app.filesystem.appendFile
  app.filesystem.appendFile = async options => { appended += 1; return original(options) }
  await exportSelectedFormat(doc, 'txt')
  assert.ok(appended >= 2)
  assert.equal(only(app.filesystem.files)[1].toString('utf8'), `\ufeff${signOutline(`中心主題\n  ${doc.root.children[0].text}\n  分支 1`)}`)
})

test('App 匯出 pdf：單頁 PDF 內嵌畫好的圖，xref 位置正確', async t => {
  const app = installApp(t)
  await exportSelectedFormat(makeDoc(), 'pdf')
  assert.equal(app.canvases[0].type, 'image/jpeg')
  const pdf = only(app.filesystem.files)[1]
  const text = pdf.toString('latin1')
  assert.ok(text.startsWith('%PDF-1.'))
  assert.ok(text.trimEnd().endsWith('%%EOF'))
  assert.equal(text.match(/\/Type \/Page\b/g).length, 1)
  assert.match(text, new RegExp(`/Width ${app.canvases[0].width} /Height ${app.canvases[0].height}`))
  assert.ok(pdf.includes(Buffer.from(JPEG)))
  const xref = Number(text.match(/startxref\n(\d+)/)[1])
  assert.equal(text.slice(xref, xref + 4), 'xref')
  const offsets = [...text.slice(xref).matchAll(/^(\d{10}) 00000 n /gm)].map(match => Number(match[1]))
  offsets.forEach((offset, index) => assert.ok(text.slice(offset).startsWith(`${index + 1} 0 obj`), `物件 ${index + 1}`))
})

test('App 匯出大圖：先估像素、自動降倍率並回報降成幾倍', async t => {
  const app = installApp(t)
  const result = await exportSelectedFormat(makeDoc('大圖', 500), 'png', { scale: 4 })
  const [{ width, height }] = app.canvases
  assert.ok(width * height <= 16_100_000, `${width}x${height}`)
  assert.ok(Math.max(width, height) <= 16384, `${width}x${height}`)
  assert.equal(result.requestedScale, 4)
  assert.ok(result.scale > 0 && result.scale < 4)
})

test('App 匯出小圖：照他選的倍率，不降', async t => {
  installApp(t)
  const result = await exportSelectedFormat(makeDoc(), 'png', { scale: 4 })
  assert.equal(result.scale, 4)
})

test('App 匯出：分享選單按取消不算失敗', async t => {
  installApp(t, { share: fakeShare(async () => { throw new Error('Share canceled') }) })
  const result = await exportSelectedFormat(makeDoc(), 'txt')
  assert.equal(result.cancelled, true)
})

test('App 匯出：真的失敗要把原因丟出來', async t => {
  installApp(t, { share: fakeShare(async () => { throw new Error('沒有可以接收的 App') }) })
  await assert.rejects(exportSelectedFormat(makeDoc(), 'txt'), /沒有可以接收的 App/)
})

test('App 匯出：舊版沒有分享外掛時明講，不假裝成功', async t => {
  const app = installApp(t, { share: {} })
  await assert.rejects(exportSelectedFormat(makeDoc(), 'txt'), /不支援分享檔案/)
  assert.deepEqual(app.anchors, [])
})

test('App 匯出：同名不互蓋；下次匯出清掉舊檔', async t => {
  const stale = `${Date.now() - 60 * 60_000}-1`
  const app = installApp(t, { filesystem: fakeFilesystem([stale]) })
  await exportSelectedFormat(makeDoc(), 'txt')
  await exportSelectedFormat(makeDoc(), 'txt')
  assert.equal(app.filesystem.files.size, 2)
  assert.ok(!app.filesystem.folders.has(stale))
  assert.equal(app.filesystem.folders.size, 2, '剛分享出去的檔，對方可能還在讀，先留著')
})

test('App 匯出：正在分享的檔再舊也不清', async t => {
  let release
  const share = fakeShare(options => (share.calls.length === 1 ? new Promise(resolve => { release = resolve }) : {}))
  const app = installApp(t, { share })
  const realNow = Date.now
  t.after(() => { Date.now = realNow })
  const first = exportSelectedFormat(makeDoc(), 'txt')
  for (let tick = 0; tick < 100 && !release; tick += 1) await new Promise(resolve => setImmediate(resolve))
  assert.ok(release, '第一次匯出沒有開分享選單')
  const [busy] = app.filesystem.folders
  Date.now = () => realNow() + 60 * 60_000
  await exportSelectedFormat(makeDoc(), 'txt')
  assert.ok(app.filesystem.folders.has(busy))
  release({})
  await first
})

test('App 匯出：很長的中文標題與特殊字元仍是合法檔名', async t => {
  const app = installApp(t)
  await exportSelectedFormat(makeDoc(`..50%#/${'長'.repeat(150)}`), 'mindflow')
  const name = only(app.filesystem.files)[0].split('/')[2]
  assert.ok(Buffer.byteLength(name) <= 200, String(Buffer.byteLength(name)))
  assert.doesNotMatch(name, /^\.|[%#/\\]/)
  assert.ok(name.endsWith('長.mindflow'))
})

test('網頁版與電腦版不變：照舊用瀏覽器下載，倍率不動', async t => {
  const app = installApp(t, { native: false })
  assert.equal(await exportSelectedFormat(makeDoc(), 'png', { scale: 4 }), true)
  assert.deepEqual(app.anchors, ['季度規劃 中文.png'])
  assert.equal(app.share.calls.length, 0)
})

test('畫面說實話：成功、取消、降倍率各說各的，不再說「開始下載」', () => {
  assert.equal(nativeStatus({ cancelled: false }), '已準備好，選要傳到哪裡')
  assert.equal(nativeStatus({ cancelled: true }), '已取消分享')
  assert.equal(nativeStatus({ cancelled: false, scale: 1.2, requestedScale: 4 }), '已準備好，選要傳到哪裡（圖太大，已自動降成 1.2 倍）')
  assert.equal(nativeStatus({ cancelled: false, scale: 4, requestedScale: 4 }), '已準備好，選要傳到哪裡')
})

/** 假的手機公用儲存區（下載資料夾）。 */
function phoneStorage(existing = [], { failOn, shortBy = 0, statError } = {}) {
  const files = new Map(existing.map(path => [path, Buffer.from('別人的內容')]))
  const calls = { deleted: [] }
  const check = directory => assert.equal(directory, 'EXTERNAL_STORAGE')
  return {
    files,
    calls,
    async stat({ path, directory }) {
      check(directory)
      if (statError) throw new Error(statError)
      if (!files.has(path)) throw Object.assign(new Error("'stat' failed because file does not exist."), { code: 'OS-PLUG-FILE-0008' })
      return { size: files.get(path).length - shortBy }
    },
    async writeFile({ path, data, directory, recursive }) {
      check(directory)
      assert.equal(recursive, true)
      files.set(path, Buffer.from(data, 'base64'))
      if (failOn === 'write') throw new Error('No space left on device')
    },
    async appendFile({ path, data }) {
      if (failOn === 'append') throw new Error('No space left on device')
      files.set(path, Buffer.concat([files.get(path), Buffer.from(data, 'base64')]))
    },
    async deleteFile({ path, directory }) {
      check(directory)
      calls.deleted.push(path)
      files.delete(path)
    },
    async getUri() { return { uri: 'file:///unused' } },
    async readdir() { return { files: [] } },
    async rmdir() {}
  }
}

const SAVED = 'Download/MindFlow/季度規劃 中文'

for (const [format, extension] of [['jpg', 'jpg'], ['png', 'png'], ['pdf', 'pdf'], ['word', 'doc'], ['txt', 'txt'], ['mindflow', 'mindflow']]) {
  test(`存到手機 ${format}：寫進下載／MindFlow，不開分享選單`, async t => {
    const app = installApp(t, { filesystem: phoneStorage() })
    const result = await exportSelectedFormat(makeDoc(), format, { target: 'phone' })
    const [path, data] = only(app.filesystem.files)
    assert.equal(path, `${SAVED}.${extension}`)
    assert.ok(data.length > 0)
    assert.equal(result.saved, `季度規劃 中文.${extension}`)
    assert.equal(app.share.calls.length, 0)
    assert.deepEqual(app.anchors, [])
  })
}

test('存到手機：同名不覆蓋，加 (2)、(3)', async t => {
  const app = installApp(t, { filesystem: phoneStorage([`${SAVED}.txt`]) })
  const first = await exportSelectedFormat(makeDoc(), 'txt', { target: 'phone' })
  const second = await exportSelectedFormat(makeDoc(), 'txt', { target: 'phone' })
  assert.deepEqual([first.saved, second.saved], ['季度規劃 中文 (2).txt', '季度規劃 中文 (3).txt'])
  assert.equal(app.filesystem.files.get(`${SAVED}.txt`).toString(), '別人的內容')
  assert.equal(app.filesystem.files.size, 3)
})

test('存到手機：查不出有沒有同名檔就不寫，免得蓋掉', async t => {
  const app = installApp(t, { filesystem: phoneStorage([`${SAVED}.txt`], { statError: 'user denied permission request' }) })
  await assert.rejects(exportSelectedFormat(makeDoc(), 'txt', { target: 'phone' }), /denied permission.*分享/su)
  assert.equal(app.filesystem.files.get(`${SAVED}.txt`).toString(), '別人的內容')
  assert.deepEqual(app.filesystem.calls.deleted, [])
})

for (const [label, fault] of [['第一段就失敗', 'write'], ['寫到一半失敗', 'append']]) {
  test(`存到手機：${label}要清掉半截檔、說原因、提示改用分享`, async t => {
    const app = installApp(t, { filesystem: phoneStorage([], { failOn: fault }) })
    const doc = makeDoc()
    doc.root.children[0].text = '很長的字'.repeat(200000)
    await assert.rejects(exportSelectedFormat(doc, 'txt', { target: 'phone' }), /No space left on device.*分享/su)
    assert.equal(app.filesystem.files.size, 0)
  })
}

test('存到手機：寫完大小對不上算失敗', async t => {
  const app = installApp(t, { filesystem: phoneStorage([], { shortBy: 1 }) })
  await assert.rejects(exportSelectedFormat(makeDoc(), 'txt', { target: 'phone' }), /大小不對.*分享/su)
  assert.equal(app.filesystem.files.size, 0)
})

test('存到手機的說法：路徑＋降倍率都看得到', () => {
  assert.equal(nativeStatus({ saved: '甲.png' }), '已存到手機：下載／MindFlow／甲.png')
  assert.equal(nativeStatus({ saved: '甲.png', scale: 1.27, requestedScale: 4 }), '已存到手機：下載／MindFlow／甲.png（圖太大，已自動降成 1.27 倍）')
})
