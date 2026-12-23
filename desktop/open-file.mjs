/**
 * 在檔案總管雙擊 .mindflow 檔：從啟動參數找出檔案、讀進來、交給首頁走原本的匯入流程。
 * 命令列來的路徑一律當不可信資料：只收 .mindflow、一般檔案、大小有上限；只讀，不改原檔。
 */
import { readFile, stat } from 'node:fs/promises'
import { basename, resolve } from 'node:path'

// 跟匯入的上限（js/io/formats/common.js 的 LIMITS.fileBytes）一樣，有測試盯著
export const MAX_OPEN_BYTES = 100 * 1048576
const STORE_TIMEOUT_MS = 5_000
const LOAD_TIMEOUT_MS = 15_000
// 頁面載完之後程式還要跑起來，匯入的功能才會掛上去
const READY_TIMEOUT_MS = 10_000
// 編輯器才有這個入口；沒有入口、畫面上也沒有圖（首頁、還沒載完）就沒有東西要存。中途出錯當成沒存好。
const FLUSH_SCRIPT = `window.__mindflowFlushLocal
  ? Promise.resolve().then(window.__mindflowFlushLocal).catch(error => { console.error(error); return { ok: false } })
  : { ok: !document.querySelector('.mind-node') }`

// 換頁會清掉還沒按確定的字（插入連結、公式、取代為、版本名稱…）。正在看圖、或首頁有東西開著，就先問他；
// 不去猜哪一格有字：那種格子一直會變多，漏掉一個就是字不見。看不出來也問。
const BUSY_SCRIPT = `Boolean(document.querySelector('.mind-node, dialog[open], .inline-rename'))`

/** argv 第一個是執行檔本身；開關（-- 開頭）和其他東西一律不理。 */
export function mindflowFileFromArgv(argv, cwd = process.cwd()) {
  const found = (Array.isArray(argv) ? argv.slice(1) : [])
    .find(value => typeof value === 'string' && !value.startsWith('-') && /\.mindflow$/iu.test(value))
  return found ? resolve(cwd, found) : null
}

export async function readMindflowFile(path, { maxBytes = MAX_OPEN_BYTES } = {}) {
  const name = basename(path)
  const fail = reason => ({ name, error: `「${name}」沒有打開：${reason}` })
  try {
    const info = await stat(path)
    if (!info.isFile()) return fail('這不是一個檔案。')
    if (info.size > maxBytes) return fail(`檔案超過 ${maxBytes / 1048576} MB，太大了。`)
    const text = await readFile(path, 'utf8')
    // 內容不完整的先擋：不要為了一個壞檔把他正在看的圖換掉
    JSON.parse(text)
    return { name, text }
  } catch (error) {
    if (error instanceof SyntaxError) return fail('檔案壞掉了，內容不是完整的資料。')
    if (error?.code === 'ENOENT') return fail('找不到這個檔案，可能已經搬走或刪掉了。')
    return fail('讀不到這個檔案，可能沒有權限，或正被別的程式用著。')
  }
}

/** 換頁之前：請頁面收下打到一半的字、存好。沒有明確說存好了，都算沒存好；頁面已經當掉就沒有東西可以等。 */
async function pageStored(window, timeoutMs) {
  if (window.webContents.isCrashed?.()) return true
  let timer
  const timeout = new Promise(done => { timer = setTimeout(() => done(false), timeoutMs) })
  const flush = window.webContents.executeJavaScript(FLUSH_SCRIPT, true).then(
    result => result?.ok === true,
    error => { console.error('MindFlow 換頁前沒有收到頁面的回覆:', error?.message || error); return false }
  )
  return Promise.race([flush, timeout]).finally(() => clearTimeout(timer))
}

function waitForLoad(contents) {
  let finish
  const loaded = new Promise(done => { finish = done })
  const timer = setTimeout(finish, LOAD_TIMEOUT_MS)
  contents.once('did-finish-load', finish)
  return { loaded: loaded.then(() => clearTimeout(timer)), cancel: () => { contents.off('did-finish-load', finish); finish() } }
}

/**
 * 一次開一個檔，排隊做。start() 之前收到的先留著：開機救援做完才能動文件庫。
 * getWindow 回 null（正在關）就不做。
 */
export function createFileOpener({ getWindow, homeUrl, dialog, timeoutMs = STORE_TIMEOUT_MS }) {
  let ready
  let chain = new Promise(done => { ready = done })

  const tell = (window, message, detail = '') => dialog.showMessageBox(window, { type: 'warning', title: 'MindFlow', message, detail, noLink: true })

  async function ask(window, name) {
    const { response } = await dialog.showMessageBox(window, {
      type: 'question', title: 'MindFlow', message: `要打開「${name}」嗎？`,
      detail: '已經打好的會先存好。開著的小視窗、還沒按確定的字不會留下來。',
      buttons: ['打開', '先不要'], defaultId: 0, cancelId: 1, noLink: true
    })
    return response === 0
  }

  async function open(path) {
    const window = getWindow()
    if (!window || window.isDestroyed()) return
    const file = await readMindflowFile(path)
    if (file.error) return void await tell(window, file.error)
    const busy = window.webContents.isCrashed?.() ? false : await window.webContents.executeJavaScript(BUSY_SCRIPT, true).catch(() => true)
    if (busy && !await ask(window, file.name)) return
    // 目前開著的圖先存好（含打到一半的字）；存不好就留在原地
    if (!await pageStored(window, timeoutMs)) {
      return void await tell(window, `「${file.name}」先沒有打開`, '目前這張圖還沒存好。等它顯示已保存，再雙擊一次。')
    }
    if (window.webContents.getURL().split(/[?#]/u)[0] !== homeUrl) await window.loadURL(homeUrl)
    const next = waitForLoad(window.webContents)
    const input = JSON.stringify(JSON.stringify({ name: file.name, text: file.text }))
    const result = await window.webContents
      .executeJavaScript(`(async () => {
        for (const end = Date.now() + ${READY_TIMEOUT_MS}; !window.__mindflowOpenFile; await new Promise(done => setTimeout(done, 50))) {
          if (Date.now() > end) return { ok: false, message: ${JSON.stringify(`「${file.name}」沒有打開：首頁還沒準備好，請再雙擊一次。`)} }
        }
        return window.__mindflowOpenFile(JSON.parse(${input}))
      })()`, true)
      .catch(error => { next.cancel(); throw error })
    if (result?.ok) return void await next.loaded
    next.cancel()
    await tell(window, result?.message || `「${file.name}」沒有打開。`)
  }

  return {
    start: () => ready(),
    request(path) {
      if (!path) return chain
      chain = chain.then(() => open(path)).catch(async error => {
        console.error('MindFlow 打開檔案失敗', error)
        const window = getWindow()
        if (window && !window.isDestroyed()) await tell(window, `「${basename(path)}」沒有打開`, '檔案沒有被動到，請再雙擊一次。')
      }).catch(() => { /* 視窗正在關 */ })
      return chain
    }
  }
}
