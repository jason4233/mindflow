// 隔離的電腦版（視窗在螢幕外）：匯出真的寫進下載、同名加 (2)、下載資料夾寫不進去時的兩種結果。
// 用法：node desktop-export.mjs <隔離副本> <證據資料夾>
// 副本要先把另存視窗換成替身（QA-DIALOG），螢幕上不會跳任何東西。
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
const dir = resolve(process.argv[2]); const out = resolve(process.argv[3]); const downloads = join(dir, 'downloads')
rmSync(downloads, { recursive: true, force: true }); mkdirSync(downloads)
// 只照自己副本的路徑認行程
const mine = () => execFileSync('powershell', ['-NoProfile', '-Command', `@(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'electron.exe' -and $_.CommandLine -like '*desktop-b3*' }).Count`]).toString().trim()
console.log('開場自己的 Electron', mine())
const PORT = Number(process.env.MF_PORT || 18937); const log = openSync(join(dir, 'electron.log'), 'w')
const env = { ...process.env, MINDFLOW_USER_DATA_DIR: join(dir, 'userdata') }; delete env.ELECTRON_RUN_AS_NODE
const child = spawn(join(dir, 'desktop/node_modules/electron/dist/electron.exe'), [`--remote-debugging-port=${PORT}`, '--disable-features=CalculateNativeWinOcclusion', '.'], { cwd: join(dir, 'desktop'), env, stdio: ['ignore', log, log] })
console.log('electron PID', child.pid, '除錯埠', PORT)
const wait = ms => new Promise(r => setTimeout(r, ms))
const kill = () => { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch {} }
let failed = 0
const check = (ok, ...message) => { if (!ok) failed += 1; console.log(ok ? 'PASS' : 'FAIL', ...message) }
const watchdog = setTimeout(() => { console.log('逾時'); kill(); process.exit(1) }, 150_000)
try {
  let ws
  for (let i = 0; i < 40 && !ws; i += 1) {
    await wait(500)
    const page = await fetch(`http://127.0.0.1:${PORT}/json`).then(r => r.json()).then(l => l.find(p => p.type === 'page' && p.url.startsWith('mindflow:'))).catch(() => null)
    if (page) { ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j }) }
  }
  let id = 0; const pending = new Map()
  ws.onmessage = ({ data }) => { const m = JSON.parse(data); if (m.id) { pending.get(m.id)?.(m); pending.delete(m.id) } }
  const send = (method, params = {}) => new Promise(r => { id += 1; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })) })
  const ev = async expression => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description?.slice(0, 300)); return r.result.result.value }
  const shot = async name => { const r = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(out, `${name}.png`), Buffer.from(r.result.data, 'base64')) }
  await send('Runtime.enable'); await send('Page.enable'); await wait(1200)
  await ev("document.querySelector('#create-document').click()"); await wait(2500)
  // 真的點擊：按鈕被藏起來或蓋住時要紅
  const click = async selector => {
    const at = await ev(`(() => { const e = document.querySelector('${selector}'); const b = e.getBoundingClientRect(); const x = b.x + b.width / 2, y = b.y + b.height / 2
      return e.contains(document.elementFromPoint(x, y)) ? { x, y } : null })()`)
    if (!at) throw new Error(`點不到 ${selector}`)
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 })
  }
  // shotName：提示還在畫面上時就拍，兩個情境的圖才分得出來
  const exportAs = async (format, shotName) => {
    await ev(`document.querySelectorAll('[data-editor-toast], .feature-toast').forEach(e => e.textContent = '')`)
    for (const selector of ['#export-button', `[data-export-format="${format}"]`, '[data-export-submit]']) { await click(selector); await wait(300) }
    for (let i = 0; i < 35 && !await ev("[...document.querySelectorAll('[class*=toast]')].some(e=>e.textContent) || /失敗/.test(document.querySelector('[data-export-status]').textContent)"); i += 1) await wait(100)
    await wait(400)
    if (shotName) await shot(shotName)
    await wait(2000)
    return {
      open: await ev("document.querySelector('[data-export-dialog]').open"),
      status: await ev("document.querySelector('[data-export-status]').textContent"),
      toast: await ev("[...document.querySelectorAll('[class*=toast]')].map(e=>e.textContent).join('|')")
    }
  }
  let r = await exportAs('pdf')
  const first = readdirSync(downloads)
  check(first.length === 1 && statSync(join(downloads, first[0])).size > 1000 && !r.open && r.toast.includes(`已存到下載：${first[0]}`), '第一次', JSON.stringify(first), r.toast)
  writeFileSync(join(out, 'desktop.pdf'), readFileSync(join(downloads, first[0])))
  r = await exportAs('pdf', 'desktop-second')
  const second = readdirSync(downloads).filter(name => !first.includes(name))
  check(second.length === 1 && second[0].includes('(2)') && r.toast.includes(`已存到下載：${second[0]}`), '同名第二次', JSON.stringify(second), r.toast)
  // 下載資料夾寫不進去（換成同名的檔案）
  renameSync(downloads, `${downloads}.off`); writeFileSync(downloads, 'x')
  try {
    r = await exportAs('txt', 'desktop-fallback')
    check(!r.open && r.toast.includes('寫不進去（資料夾不存在）') && r.toast.includes('已存到') && existsSync(join(dir, 'chosen', first[0].replace('.pdf', '.txt'))), '寫不進去→自己選位置', r.toast)
    check(!readFileSync(join(out, 'desktop-second.png')).equals(readFileSync(join(out, 'desktop-fallback.png'))), '兩個情境的截圖分得出來')
    writeFileSync(join(dir, 'cancel-dialog'), '')
    r = await exportAs('txt')
    check(r.open && r.status.includes('匯出失敗') && r.status.includes('寫不進去') && !r.status.includes('已存到'), '寫不進去→取消', r.status)
    await shot('desktop-failed')
  } finally {
    rmSync(downloads); renameSync(`${downloads}.off`, downloads); rmSync(join(dir, 'cancel-dialog'), { force: true })
  }
  // 匯入磁碟上真的檔案：匯入前後位元組和修改時間都不變，資料夾裡也不多檔
  const originals = join(dir, 'originals'); mkdirSync(originals, { recursive: true })
  const samples = { 'a.mm': '<map><node TEXT="中心"><node TEXT="甲"/></node></map>', 'b.txt': '清單\r\n  一\r\n', 'c.md': '# 標題\n- 一\n', 'd.opml': '<opml><body><outline text="a"/></body></opml>' }
  for (const [name, text] of Object.entries(samples)) writeFileSync(join(originals, name), text)
  const home = await ev("new URL('index.html', location.href).href")
  const stamps = () => readdirSync(originals).map(name => [name, readFileSync(join(originals, name)).toString('hex'), statSync(join(originals, name)).mtimeMs])
  const beforeImport = JSON.stringify(stamps())
  await send('DOM.enable')
  for (const name of Object.keys(samples)) {
    await send('Page.navigate', { url: home }); await wait(1200)
    const { result: { root } } = await send('DOM.getDocument')
    const { result: { nodeId } } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' })
    await send('DOM.setFileInputFiles', { nodeId, files: [join(originals, name)] })
    await wait(1800)
    check(await ev("location.href.includes('editor.html') && !!document.querySelector('[data-import-report]')"), '匯入', name)
  }
  check(JSON.stringify(stamps()) === beforeImport, '匯入後原檔位元組、時間、資料夾內容都不變')
  console.log(readFileSync(join(dir, 'electron.log'), 'utf8').split('\n').filter(line => line.includes('QA-DIALOG')).join('\n'))
} catch (error) { failed += 1; console.log('FAIL', error.message) } finally {
  clearTimeout(watchdog); kill()
  let left = mine()
  for (let i = 0; i < 10 && left !== '0'; i += 1) { await wait(500); left = mine() }
  console.log('收尾自己的 Electron', left)
  if (left !== '0') failed += 1
}
process.exit(failed ? 1 : 0)
