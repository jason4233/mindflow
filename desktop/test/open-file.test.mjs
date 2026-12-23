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

function fakeApp({ url = 'mindflow://app/editor.html?id=d1', flush = { ok: true }, result = { ok: true }, readyAfterMs = 0, crashed = false } = {}) {
  const log = []
  const details = []
  const contents = new EventEmitter()
  contents.isDestroyed = () => false
  contents.isCrashed = () => crashed
  contents.getURL = () => url
  contents.executeJavaScript = async script => {
    if (script.includes('__mindflowFlushLocal')) { log.push('flush'); if (flush instanceof Error) throw flush; return flush }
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
  const dialog = { showMessageBox: async (_window, options) => { log.push(['tell', options.message]); details.push(options.detail); return { response: 0 } } }
  const opener = createFileOpener({ getWindow: () => window, homeUrl: HOME, dialog, timeoutMs: 200 })
  return { log, details, opener, setUrl: next => { url = next } }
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
  assert.deepEqual(app.log, ['flush', ['load', HOME], ['open', '甲.mindflow']])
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
  assert.deepEqual(stuck.log, ['flush', ['tell', '「甲.mindflow」先沒有打開']])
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
    assert.deepEqual(app.log, ['flush', ['tell', '「甲.mindflow」先沒有打開']], String(flush))
  }
  const crashed = fakeApp({ crashed: true })
  crashed.opener.start()
  await crashed.opener.request(file)
  assert.deepEqual(crashed.log, [['load', HOME], ['open', '甲.mindflow']])
})

test('小視窗開著、格子裡有草稿、備註收不進去都不換頁，而且講得出是哪一樣（拆開版外審 7-2、7-3、8-1、8-2）', async t => {
  const file = join(await folder(t), '甲.mindflow')
  await writeFile(file, '{}')
  // 真的把送進頁面的那段程式跑一次：小視窗開著就不會去問存檔
  const ask = async (open, flush, { focused = null, front = true, drafts = [] } = {}) => {
    const contents = new EventEmitter()
    let script
    contents.getURL = () => HOME
    contents.executeJavaScript = async code => { script ??= code; return { ok: false } }
    const opener = createFileOpener({ getWindow: () => ({ isDestroyed: () => false, webContents: contents, loadURL: async () => {} }), homeUrl: HOME, dialog: { showMessageBox: async () => {} }, timeoutMs: 200 })
    opener.start()
    await opener.request(file)
    const page = flush ? { __mindflowFlushLocal: flush } : {}
    const result = await new Function('window', 'document', `return ${script}`)(page, { activeElement: focused, hasFocus: () => front, querySelector: selector => (selector === 'dialog[open]' ? open : null), querySelectorAll: () => drafts })
    return result
  }
  let asked = 0
  const stored = () => { asked += 1; return { ok: true } }
  assert.deepEqual(await ask({}, stored), { ok: false, why: 'dialog' })
  assert.deepEqual(await ask({}, null), { ok: false, why: 'dialog' })
  assert.equal(asked, 0)
  assert.deepEqual(await ask(null, stored), { ok: true })
  assert.deepEqual(await ask(null, null), { ok: true })
  // 首頁正在改檔名：先離開焦點讓它收下
  const box = () => { const sent = []; return { sent, matches: () => true, blur: () => sent.push('離開'), dispatchEvent: event => sent.push(event.type) } }
  const [near, far] = [box(), box()]
  await ask(null, null, { focused: near })
  await ask(null, null, { focused: far, front: false })
  assert.deepEqual([near.sent, far.sent], [['離開'], ['離開', 'change', 'blur']])
  const draft = (value, shown) => ({ value, getClientRects: () => (shown ? [{}] : []) })
  assert.deepEqual(await ask(null, stored, { drafts: [draft('', true), draft('新字', true)] }), { ok: false, why: 'draft' })
  assert.deepEqual(await ask(null, stored, { drafts: [draft('', true), draft('面板關著', false)] }), { ok: true })
  assert.deepEqual(await ask(null, () => { throw new Error('壞了') }), { ok: false })
  for (const [why, said] of [['dialog', /小視窗還開著/u], ['draft', /取代為.*版本名稱/u], ['note', /備註還沒存進去/u], ['別的', /還沒存好/u]]) {
    const app = fakeApp({ flush: { ok: false, why } })
    app.opener.start()
    await app.opener.request(file)
    assert.deepEqual(app.log, ['flush', ['tell', '「甲.mindflow」先沒有打開']])
    assert.match(app.details[0], said)
  }
})

test('安裝檔登記 .mindflow 用現有圖示，新模組有打包進去', () => {
  assert.deepEqual(packageJson.build.fileAssociations.map(item => [item.ext, item.icon]), [['mindflow', 'assets/icon.ico']])
  assert.ok(packageJson.build.files.includes('open-file.mjs'))
})
