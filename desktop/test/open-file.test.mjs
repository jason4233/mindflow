// 雙擊 .mindflow 檔（B407）：啟動參數、路徑解析、讀檔、排隊與「先存好再換」。不碰這台電腦的檔案關聯。
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

import { createFileOpener, MAX_OPEN_BYTES, mindflowFileFromArgv, readMindflowFile } from '../open-file.mjs'
import { LIMITS } from '../../js/io/formats/common.js'

const HOME = 'mindflow://app/index.html'
const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'mf-open-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('啟動參數只認 .mindflow，中文、空白、#、% 原樣保留', () => {
  const path = resolve('C:/我的 文件', '年度 計畫 #1 100%.MindFlow')
  assert.equal(mindflowFileFromArgv(['MindFlow.exe', '--allow-file-access', path]), path)
  assert.equal(mindflowFileFromArgv(['MindFlow.exe', '圖 #2.mindflow'], 'C:/工作'), resolve('C:/工作', '圖 #2.mindflow'))
  for (const argv of [['MindFlow.exe'], ['electron.exe', '.'], ['x.exe', 'a.exe', 'b.json'], ['x.exe', '--file=a.mindflow'], ['only.mindflow'], null]) assert.equal(mindflowFileFromArgv(argv), null)
})

test('讀檔：太大、找不到、是資料夾都講清楚；上限跟匯入一樣', async t => {
  const dir = await folder(t)
  const file = join(dir, '圖 #1 100%.mindflow')
  await writeFile(file, '{"a":1}')
  assert.deepEqual(await readMindflowFile(file), { name: '圖 #1 100%.mindflow', text: '{"a":1}' })
  assert.match((await readMindflowFile(file, { maxBytes: 3 })).error, /太大/u)
  assert.match((await readMindflowFile(join(dir, '沒有.mindflow'))).error, /找不到/u)
  await writeFile(join(dir, '半.mindflow'), '{"id":')
  assert.match((await readMindflowFile(join(dir, '半.mindflow'))).error, /檔案壞掉了/u)
  await mkdir(join(dir, 'd.mindflow'))
  assert.match((await readMindflowFile(join(dir, 'd.mindflow'))).error, /不是一個檔案/u)
  assert.equal(MAX_OPEN_BYTES, LIMITS.fileBytes)
})

function fakeApp({ url = 'mindflow://app/editor.html?id=d1', flush = { ok: true }, result = { ok: true }, readyAfterMs = 0, crashed = false, busy = false, answer = 0, closeAfter = '' } = {}) {
  const log = []
  let closed = false
  let said = ''
  const contents = new EventEmitter()
  contents.isDestroyed = () => false
  contents.isCrashed = () => crashed
  contents.getURL = () => url
  contents.executeJavaScript = async script => {
    if (script.includes('.inline-rename')) { if (busy instanceof Error) throw busy; if (closeAfter === '問頁面') closed = true; return busy }
    if (script.includes('__mindflowFlushLocal')) { log.push('flush'); if (closeAfter === '存檔') closed = true; if (flush instanceof Error) throw flush; return flush }
    return new Function('window', `return ${script}`)(page)
  }
  // 頁面載完之後過一會兒，匯入的功能才掛上去
  const page = {}
  setTimeout(() => {
    page.__mindflowOpenFile = async ({ name }) => {
      if (result instanceof Error) throw result
      log.push(['open', name])
      if (result.ok) setImmediate(() => contents.emit('did-finish-load'))
      return result
    }
  }, readyAfterMs)
  const window = { isDestroyed: () => false, webContents: contents, loadURL: async next => { url = next; log.push(['load', next]) } }
  const dialog = { showMessageBox: async (_window, options) => {
    log.push([options.type === 'question' ? 'ask' : 'tell', options.message])
    said = options.detail
    if (closeAfter === '問他') closed = true
    return { response: options.type === 'question' ? answer : 0 }
  } }
  const opener = createFileOpener({ getWindow: () => (closed ? null : window), homeUrl: HOME, dialog, timeoutMs: 200 })
  return { log, opener, said: () => said, setUrl: next => { url = next } }
}

test('開機完成前先排著；開時先存好、回首頁、再匯入', async t => {
  const file = join(await folder(t), '甲.mindflow')
  await writeFile(file, '{}')
  const app = fakeApp()
  const done = app.opener.request(file)
  await new Promise(next => setTimeout(next, 30))
  assert.deepEqual(app.log, [])
  app.opener.start()
  await done
  assert.deepEqual(app.log, [['ask', '要打開「甲.mindflow」嗎？'], 'flush', ['load', HOME], ['open', '甲.mindflow']])
})

test('首頁載完了、匯入的功能還沒掛上：等它好了才匯入，不能停在首頁什麼都不說', async t => {
  const file = join(await folder(t), '甲.mindflow')
  await writeFile(file, '{}')
  const app = fakeApp({ readyAfterMs: 400 })
  app.opener.start()
  await app.opener.request(file)
  assert.deepEqual(app.log.at(-1), ['open', '甲.mindflow'])
})

test('打開到一半頁面出錯：要說沒有打開，下一個檔照樣開得了', async t => {
  const file = join(await folder(t), '甲.mindflow')
  await writeFile(file, '{}')
  const app = fakeApp({ result: new Error('頁面出錯') })
  app.opener.start()
  await app.opener.request(file)
  assert.deepEqual(app.log.at(-1), ['tell', '「甲.mindflow」沒有打開'])
  const before = app.log.length
  await app.opener.request(file)
  assert.ok(app.log.length > before)
})

test('連續兩次照順序各匯入一次（同一個檔兩次就是兩份，跟匯入一樣）', async t => {
  const file = join(await folder(t), '甲.mindflow')
  await writeFile(file, '{}')
  const app = fakeApp({ url: HOME })
  app.opener.start()
  app.opener.request(file)
  await app.opener.request(file)
  assert.equal(app.log.filter(item => item[0] === 'open').length, 2)
})

test('目前的圖存不進去就不換；壞檔講出匯入給的原因；讀不到不動畫面', async t => {
  const dir = await folder(t)
  const file = join(dir, '甲.mindflow')
  await writeFile(file, '{}')
  const stuck = fakeApp({ flush: { ok: false } })
  stuck.opener.start()
  await stuck.opener.request(file)
  assert.deepEqual(stuck.log, [['ask', '要打開「甲.mindflow」嗎？'], 'flush', ['tell', '「甲.mindflow」先沒有打開']])
  assert.match(stuck.said(), /還沒存好/u)
  // 頁面一直沒有回答：不能說「圖還沒存好」，首頁根本沒有圖
  const silent = fakeApp({ url: HOME, flush: new Promise(() => {}) })
  silent.opener.start()
  await silent.opener.request(file)
  assert.match(silent.said(), /沒有回應/u)
  const broken = fakeApp({ url: HOME, result: { ok: false, message: '檔案壞掉了' } })
  broken.opener.start()
  await broken.opener.request(file)
  assert.deepEqual(broken.log.at(-1), ['tell', '檔案壞掉了'])
  const missing = fakeApp()
  missing.opener.start()
  await missing.opener.request(join(dir, '沒有.mindflow'))
  assert.equal(missing.log.length, 1)
  assert.match(missing.log[0][1], /找不到/u)
})

test('頁面沒有明確說存好了就不換頁；頁面已經當掉才直接換', async t => {
  const file = join(await folder(t), '甲.mindflow')
  await writeFile(file, '{}')
  for (const flush of [null, {}, { ok: 'yes' }, new Error('Script failed to execute')]) {
    const app = fakeApp({ flush })
    app.opener.start()
    await app.opener.request(file)
    assert.deepEqual(app.log, [['ask', '要打開「甲.mindflow」嗎？'], 'flush', ['tell', '「甲.mindflow」先沒有打開']], String(flush))
  }
  const crashed = fakeApp({ crashed: true })
  crashed.opener.start()
  await crashed.opener.request(file)
  assert.deepEqual(crashed.log, [['load', HOME], ['open', '甲.mindflow']])
})

test('正在看圖、首頁有東西開著都先問；按「先不要」什麼都不動；首頁閒著直接開（拆開版外審 7～9）', async t => {
  const file = join(await folder(t), '甲.mindflow')
  await writeFile(file, '{}')
  const run = async options => { const app = fakeApp(options); app.opener.start(); await app.opener.request(file); return app.log }
  const asked = ['ask', '要打開「甲.mindflow」嗎？']
  assert.deepEqual(await run({ answer: 1 }), [asked])
  assert.deepEqual(await run({ url: HOME, busy: true, answer: 1 }), [asked])
  assert.deepEqual(await run({ url: HOME }), ['flush', ['open', '甲.mindflow']])
  // 他選「打開」：首頁重新載入，開著的東西收乾淨才匯入
  assert.deepEqual(await run({ url: HOME, busy: true }), [asked, 'flush', ['load', HOME], ['open', '甲.mindflow']])
  // 問完之後、他按了之後，視窗已經在關：什麼都不做
  assert.deepEqual(await run({ url: HOME, busy: true, closeAfter: '問頁面' }), [])
  assert.deepEqual(await run({ closeAfter: '問他' }), [asked])
  assert.deepEqual(await run({ closeAfter: '存檔' }), [asked, 'flush'])
  assert.deepEqual(await run({ closeAfter: '存檔', flush: { ok: false } }), [asked, 'flush'])
  // 頁面一直不回答：不會卡住，也先問他
  assert.deepEqual(await run({ url: HOME, busy: new Promise(() => {}), answer: 1 }), [asked])
  // 問不出頁面在做什麼，也先問他
  assert.deepEqual(await run({ url: HOME, busy: new Error('頁面沒有回應'), answer: 1 }), [asked])
})

test('安裝檔登記 .mindflow 用現有圖示，新模組有打包進去', () => {
  assert.deepEqual(packageJson.build.fileAssociations.map(item => [item.ext, item.icon]), [['mindflow', 'assets/icon.ico']])
  assert.ok(packageJson.build.files.includes('open-file.mjs'))
})
