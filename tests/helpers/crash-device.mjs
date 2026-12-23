/**
 * 會斷電的假手機：在 Node 裡跑「真的」MindFlow 首頁（js/dashboard.js、js/settings.js、js/store.js、手機同步），
 * 底下的磁碟、網路、時鐘都是假的，可以在任何時間點把 App 關掉或斷電再重開。
 *
 *   const world = await createWorld(t)              // 假 GitHub（本機、不連外）
 *   const phone = world.device('手機')
 *   let page = await phone.boot({ page: 'home' })
 *   phone.flushDisk(['mindflow.doc.x'])              // localStorage 只有這個 key 真的寫進磁碟
 *   phone.crash()                                    // App 被關掉：localStorage 還沒進磁碟的都沒了，私有檔案還在
 *   page = await phone.boot({ page: 'home' })        // 同一顆磁碟重開
 *
 * 每次 boot() 都是全新的一份模組（模組網址帶 ?realm=編號，所以模組裡的變數不會跨頁、跨裝置共用），
 * 模組看到的 localStorage、Date、setTimeout、fetch、window… 都換成這一頁自己的。
 * 頁面死掉之後，它剩下的程式碼碰不到磁碟、也送不出請求。
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { startFakeGitHubServer } from '../../desktop/test/fake-github-server.mjs'
import { FakeDocument, FakeElement, FakeNode, inert } from './fake-page.mjs'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
/** 要測的程式在哪；弄壞對照時指到改過的副本。 */
const DEV_ROOT = process.env.MINDFLOW_CRASH_ROOT || REPO_ROOT
const GITHUB_API = 'https://api.github.com'
const STUCK_MS = 15_000
const realNow = Date.now
const nextTurn = () => new Promise(resolve => setImmediate(resolve))
const never = () => new Promise(() => {})

export const TOKEN = 'TEST-ONLY-NOT-A-REAL-TOKEN-crash-device'

// ───────────────────────── 模組：每一頁一份，全域換成那一頁的 ─────────────────────────

const pages = new Map()
globalThis[Symbol.for('mindflow.crash-device.pages')] = pages
let nextPageId = 1

const SHADOWED = [
  'globalThis', 'window', 'self', 'document', 'localStorage', 'sessionStorage', 'navigator', 'location',
  'history', 'crypto', 'fetch', 'performance', 'Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
  'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'BroadcastChannel', 'alert', 'confirm',
  'CSS', 'Node', 'Option', 'Element', 'HTMLElement', 'MutationObserver', 'ResizeObserver', 'IntersectionObserver', 'getComputedStyle', 'matchMedia', 'console'
]
const sourceCache = new Map()
const pageIdOf = url => /[?&]realm=(\d+)/u.exec(url ?? '')?.[1] ?? null

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('mindflow-page:')) return { url: specifier, shortCircuit: true }
    const pageId = pageIdOf(context.parentURL)
    if (pageId && /^\.{0,2}\//u.test(specifier)) {
      const url = new URL(specifier, context.parentURL)
      url.search = `?realm=${pageId}`
      return { url: url.href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.startsWith('mindflow-page:')) {
      const names = SHADOWED.map(name => `export const _${name} = scope.${name};`).join('')
      const list = SHADOWED.map(name => `_${name} as ${name}`).join(', ')
      return {
        format: 'module',
        shortCircuit: true,
        source: `const scope = globalThis[Symbol.for('mindflow.crash-device.pages')].get(${JSON.stringify(url.split(':')[1])}).scope;${names}export { ${list} }`
      }
    }
    const pageId = pageIdOf(url)
    if (!pageId) return nextLoad(url, context)
    const path = fileURLToPath(url.split('?')[0])
    return { format: 'module', shortCircuit: true, source: shadowGlobals(pageId, readSource(path)) }
  }
})

function readSource(path) {
  if (!sourceCache.has(path)) sourceCache.set(path, readFileSync(path, 'utf8'))
  return sourceCache.get(path)
}

/** 加在第一行前面（不換行，錯誤訊息的行號才對得上）；模組自己有宣告同名變數的就不換。 */
function shadowGlobals(pageId, source) {
  const declared = name => new RegExp(`^(?:export\\s+)?(?:const|let|var|class|(?:async\\s+)?function)\\s+${name}\\b`, 'mu').test(source)
  const used = SHADOWED.filter(name => new RegExp(`\\b${name}\\b`, 'u').test(source) && !declared(name))
  return used.length ? `import { ${used.join(', ')} } from 'mindflow-page:${pageId}';${source}` : source
}

// ───────────────────────── 舊版程式：git 取出放暫存資料夾 ─────────────────────────

const builds = new Map()

/** 這個 clone 有沒有那一版（CI 只抓最新一版時沒有）。 */
export function hasBuild(revision) {
  try {
    execFileSync('git', ['--no-optional-locks', '-C', REPO_ROOT, 'cat-file', '-e', `${revision}^{commit}`], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function buildRoot(build) {
  if (build === 'dev') return DEV_ROOT
  if (builds.has(build)) return builds.get(build)
  const git = (args, options = {}) => execFileSync('git', ['--no-optional-locks', '-C', REPO_ROOT, ...args], { maxBuffer: 256 * 1024 * 1024, ...options })
  const root = mkdtempSync(join(tmpdir(), `mindflow-old-${build}-`))
  process.on('exit', () => rmSync(root, { recursive: true, force: true }))
  const files = git(['ls-tree', '-r', '--name-only', build, '--', 'js', 'index.html'], { encoding: 'utf8' }).split('\n').filter(Boolean)
  // 一次把全部檔案要出來：每個檔的回應是「<sha> blob <長度>\n<內容>\n」。
  let rest = git(['cat-file', '--batch'], { input: files.map(file => `${build}:${file}\n`).join('') })
  for (const file of files) {
    const headerEnd = rest.indexOf(10)
    const size = Number(rest.subarray(0, headerEnd).toString('utf8').split(' ')[2])
    const target = join(root, file)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, rest.subarray(headerEnd + 1, headerEnd + 1 + size))
    rest = rest.subarray(headerEnd + 2 + size)
  }
  builds.set(build, root)
  return root
}

// ───────────────────────── 世界：假 GitHub 加幾台裝置 ─────────────────────────

export async function createWorld(t, { repos = ['me/x'], start = '2026-12-01T08:00:00.000Z' } = {}) {
  const servers = new Map()
  for (const name of repos) servers.set(name.toLowerCase(), await startServer(name))
  const devices = []
  const world = {
    device(name, options = {}) {
      const device = new CrashDevice(world, name, { start, ...options })
      devices.push(device)
      return device
    },
    /** 每一台的時鐘一起往前走（不跑計時器）。 */
    tick(ms) { for (const device of devices) device.clock.step(ms) },
    /** 這個請求該送到哪一個假 repo；不認得的（例如查新版）回 null，絕不連外。 */
    route(path) { return servers.get(repoOf(path)?.toLowerCase()) ?? null }
  }
  t.after(async () => {
    for (const device of devices) device.dispose()
    for (const server of servers.values()) await server.close()
  })
  return world
}

/** 這個請求要連哪個 repo。 */
function repoOf(path) {
  const repo = /^\/repos\/([^/]+\/[^/?]+)/u.exec(path)?.[1]
  return repo && decodeURIComponent(repo)
}

async function startServer(name) {
  const [owner, repo] = name.split('/')
  // 系統給的埠偶爾是 fetch 拒用的（bad port）：換一個。
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const server = await startFakeGitHubServer({ owner, repo, branch: 'main' })
    try {
      await (await fetch(`${server.apiBase}/repos/${name}`)).text()
      server.requests.length = 0
      return server
    } catch {
      await server.close()
    }
  }
  throw new Error('假 GitHub 開不起來')
}

// ───────────────────────── 裝置 ─────────────────────────

export class CrashDevice {
  constructor(world, name, { start }) {
    Object.assign(this, { world, name })
    this.clock = createClock(start)
    this.pages = new Set()
    this.timers = []
    this.plan = null
    this.online = false
    /** (key) => true 時，localStorage 寫這個 key 會丟空間不足。 */
    this.localStorageFails = null
    /** localStorage 總共能放幾個字；null 不限。跟真的一樣：會變長而且超過才失敗，改成一樣長的值寫得進去。 */
    this.storageQuota = null
    /** ({ op, path }) => null｜'error'｜'truncate'：手機檔案系統失敗（空間不足），或寫進去的內容少一截。 */
    this.fileFails = null
    this.storage = { memory: new Map(), disk: new Map() }
    this.native = { preferences: new Map(), secure: new Map(), files: new Map() }
    /** 同一個 App 程序裡換頁，sessionStorage 還在；App 被關掉就沒了。 */
    this.session = createPlainStorage()
  }

  // ── 磁碟 ──

  /** localStorage 落盤。不給參數＝全部；給 key 的陣列、或 key => true/false，就只有那些真的寫進磁碟。 */
  flushDisk(which = null) {
    const { memory, disk } = this.storage
    const chosen = Array.isArray(which) ? key => which.includes(key) : which ?? (() => true)
    for (const key of new Set([...memory.keys(), ...disk.keys()])) {
      if (!chosen(key)) continue
      if (memory.has(key)) disk.set(key, memory.get(key))
      else disk.delete(key)
    }
  }

  /** App 被關掉：localStorage 還沒落盤的都沒了。斷電連剛寫的檔案都可能只剩一截，由考題自己弄（native.files）。 */
  crash() {
    for (const page of [...this.pages]) page.die()
    this.timers = []
    this.storage.memory = new Map(this.storage.disk)
    this.session = createPlainStorage()
  }

  /** 在第 nth 個「會改到磁碟的動作」關掉。saved：那一刻 localStorage 已經做的都真的進了磁碟；不然就是一個都還沒。
   * when：before 動作生效前｜after 生效後、程式還不知道｜delivered 程式剛收到通知。 */
  crashAt({ nth = 1, when = 'after', saved = false, match = () => true } = {}) {
    this.plan = { nth, when, saved, match, seen: 0, target: null, fired: false, at: null }
    return this.plan
  }

  /** 每個會改到磁碟的動作都經過這裡。 */
  effect(phase, kind, info) {
    const { plan } = this
    if (!plan || plan.fired) return
    if (phase === 'before' && plan.match(kind, info)) {
      plan.seen += 1
      if (plan.seen === plan.nth) plan.target = info
    }
    if (phase !== plan.when || plan.target !== info) return
    plan.fired = true
    plan.at = `${kind} ${info.key}`
    if (plan.saved) this.flushDisk()
    this.crash()
  }

  /** 正常關掉 App：頁面收到離開事件、把手上的事做完，磁碟全部寫完。 */
  async quit() {
    for (const page of [...this.pages]) await page.leave()
    this.flushDisk()
    this.crash()
  }

  /** localStorage 現在用了幾個字。 */
  storageUsed() { return [...this.storage.memory].reduce((sum, [key, value]) => sum + key.length + value.length, 0) }

  /** localStorage 整個不見（WebView 資料損壞）；手機的設定與備份檔還在。 */
  loseLocalStorage() {
    this.crash()
    this.storage = { memory: new Map(), disk: new Map() }
  }

  /** 把整顆磁碟複製一份（App 要先關掉），之後可以 restore 回來重跑同一個情境。 */
  snapshot() {
    if (this.pages.size) throw new Error('先 quit() 或 crash() 再複製磁碟')
    const { preferences, secure, files } = this.native
    return { disk: new Map(this.storage.disk), native: { preferences: new Map(preferences), secure: new Map(secure), files: new Map(files) }, wall: this.clock.now() }
  }
  restore(snapshot) {
    this.crash()
    this.plan = null
    this.localStorageFails = this.fileFails = this.storageQuota = null
    this.storage = { memory: new Map(snapshot.disk), disk: new Map(snapshot.disk) }
    const { preferences, secure, files } = snapshot.native
    this.native = { preferences: new Map(preferences), secure: new Map(secure), files: new Map(files) }
    this.clock.set(snapshot.wall)
  }

  // ── 時間 ──

  /** 時間往前走：到期的計時器照順序跑，每跑一個就等它做完。 */
  async advance(ms) {
    const target = this.clock.mono + ms
    for (;;) {
      const next = this.timers.filter(timer => timer.due <= target).sort((a, b) => a.due - b.due || a.id - b.id)[0]
      if (!next) break
      this.clock.step(Math.max(0, next.due - this.clock.mono))
      this.#fire(next)
      await this.settle()
    }
    this.clock.step(target - this.clock.mono)
    await this.settle()
  }

  #fire(timer) {
    if (timer.interval === null) this.timers.splice(this.timers.indexOf(timer), 1)
    else timer.due = this.clock.mono + Math.max(1, timer.interval)
    if (timer.page.alive) timer.callback()
  }

  /** 等到頁面沒有事在做（請求、讀寫檔案、立即到期的計時器）。時間不往前走。 */
  async settle() {
    const deadline = realNow() + STUCK_MS
    for (let quiet = 0; quiet < 4;) {
      const due = this.timers.find(timer => timer.due <= this.clock.mono)
      if (due) this.#fire(due)
      await nextTurn()
      quiet = due || [...this.pages].some(page => page.busy) ? 0 : quiet + 1
      if (realNow() > deadline) throw new Error(`${this.name}：等了 ${STUCK_MS / 1000} 秒還有事沒做完（${[...this.pages].map(page => page.describeBusy()).join('；')}）`)
    }
  }

  /** 等一個 promise；中途斷電就回傳 undefined。它如果在等計時器，時間會一點一點往前走。 */
  async pump(promise, page = null) {
    let state = 'pending'
    let value
    promise.then(result => { state = 'done'; value = result }, error => { state = 'failed'; value = error })
    const deadline = realNow() + STUCK_MS
    const watched = page ?? [...this.pages][0]
    let waited = 0
    while (state === 'pending') {
      await this.settle()
      if (watched && !watched.alive) return undefined
      if (state !== 'pending') break
      if (realNow() > deadline || waited > 60_000) throw new Error(`${this.name}：一直等不到結果（時間已經往前走了 ${waited} 毫秒）`)
      waited += 100
      await this.advance(100)
    }
    if (state === 'failed') throw value
    return value
  }

  // ── 開頁面 ──

  /**
   * 開一個頁面，等到它可以用為止。開機途中被關掉（crashAt）時回傳的 page.alive 是 false。
   * @param {'dashboard'|'home'} options.page  dashboard 只有文件庫和同步，沒有畫面（跑得快）；home 是真的首頁（index.html 加 dashboard.js）
   * @param {string} options.build  'dev' 或 git 版本（舊版程式）
   */
  async boot({ page: view = 'dashboard', build = 'dev' } = {}) {
    for (let round = 0; round < 4; round += 1) {
      const [previous] = this.pages
      if (previous) { await previous.leave(); previous.die() }
      const page = new Page(this, { view, root: buildRoot(build), session: this.session })
      await page.load()
      // 程式自己要求重新載入（例如從備份還原之後）：照瀏覽器的樣子再開一次。
      if (!page.alive || !page.reloadRequested) return page
    }
    throw new Error(`${this.name}：頁面一直要求重新載入`)
  }

  dispose() {
    this.crash()
  }
}

function createClock(start) {
  const clock = {
    wall: Date.parse(start),
    mono: 0,
    now: () => clock.wall,
    iso: () => new Date(clock.wall).toISOString(),
    /** 改系統時間（可以往回調）；計時器不受影響。 */
    set(value) { clock.wall = typeof value === 'number' ? value : Date.parse(value) },
    step(ms) { clock.wall += ms; clock.mono += ms }
  }
  return clock
}

// ───────────────────────── 頁面 ─────────────────────────

class Page {
  constructor(device, { view, root, session }) {
    Object.assign(this, { device, view, root, session })
    this.id = String(nextPageId++)
    this.alive = true
    this.pending = new Map()
    this.reloadRequested = false
    this.navigatedTo = null
    this.alerts = []
    this.logs = []
    this.deadStorage = null
    this.scope = createScope(this)
    pages.set(this.id, this)
    device.pages.add(this)
  }

  get busy() { return this.pending.size > 0 }
  describeBusy() { return [...this.pending.values()].join('、') || '沒有請求' }

  /** 正在做的事；settle() 會等它。頁面死掉之後就永遠不會有結果。 */
  async track(label, work) {
    if (!this.alive) return never()
    const key = Symbol(label)
    this.pending.set(key, label)
    try {
      const result = await work()
      return this.alive ? result : await never()
    } catch (error) {
      if (!this.alive) return never()
      throw error
    } finally {
      this.pending.delete(key)
    }
  }

  url(file) { return `${pathToFileURL(join(this.root, file)).href}?realm=${this.id}` }

  async load() {
    const load = async () => {
      if (this.view === 'home') await import(this.url('js/dashboard.js'))
      this.settings = await import(this.url('js/settings.js'))
      this.store = await import(this.url('js/store.js'))
    }
    await this.device.pump(load(), this)
    await this.device.settle()
  }

  die() {
    if (!this.alive) return
    this.deadStorage = new Map(this.device.storage.memory)
    this.alive = false
    this.device.pages.delete(this)
    this.device.timers = this.device.timers.filter(timer => timer.page !== this)
    this.pending.clear()
  }

  /** 關閉分頁或換頁：頁面收到離開事件，把手上的事做完。 */
  async leave() {
    if (!this.alive) return
    for (const type of ['pagehide', 'beforeunload']) this.scope.window.dispatchEvent(new Event(type))
    await this.device.settle()
  }

  // ── 首頁上的操作 ──

  /** 新增一份文件；topics 是第一層節點的文字，節點 id 依序是 `<文件 id>-1`、`-2`… */
  async create(title, topics = [], extra = {}) {
    const id = extra.id ?? `doc-${nextPageId++}`
    const children = topics.map((text, index) => ({ id: `${id}-${index + 1}`, text, children: [] }))
    const doc = await this.store.createDocument({ id, title, root: { id: `${id}-root`, text: title, children }, ...extra })
    await this.device.settle()
    return doc.id
  }
  async favorite(id, on = true) { await this.store.toggleFavorite(id, on); await this.device.settle() }
  async toTrash(id) { await this.store.deleteDocument(id); await this.device.settle() }
  async restore(id) { await this.store.restoreDocument(id); await this.device.settle() }
  /** 丟回收筒再按永久刪除。 */
  async deleteForever(id) {
    await this.store.deleteDocument(id)
    // 使用者確認的是畫面上看到的那一列。
    await this.store.permanentlyDeleteDocument(id, (await this.store.listTrashedDocuments()).find(row => row.id === id))
    await this.device.settle()
  }
  /** 使用者看得到的全部文件（清單加回收筒），內容用真的 loadDocument 讀。 */
  async docs() {
    const rows = [
      ...(await this.store.listDocuments()).map(meta => ({ ...meta, where: '清單' })),
      ...(await this.store.listTrashedDocuments()).map(meta => ({ ...meta, where: '回收筒' }))
    ]
    const result = []
    for (const { id, title, favorite, where } of rows) result.push({ id, title, favorite, where, doc: await this.store.loadDocument(id) })
    return result.sort((left, right) => left.id.localeCompare(right.id))
  }
  async read(id) { return (await this.docs()).find(item => item.id === id)?.doc ?? null }
  async text(id, nodeId) { return findNode((await this.read(id))?.root, nodeId)?.text ?? null }

  /** 用跟編輯器一樣的方式改一個節點的字、存檔（不經過畫面）；每台的時鐘一起往前走一秒。 */
  async write(id, nodeId, text) {
    const doc = this.store.loadDocument(id)
    findNode(doc.root, nodeId).text = text
    this.device.world.tick(1000)
    this.store.saveDocument(doc, { expectedUpdatedAt: doc.updatedAt })
    await this.device.settle()
  }

  /** 按下畫面上寫著這個字的按鈕；inside 只在這一塊裡面找。 */
  async click(label, inside = this.scope.document.body) {
    const button = inside.querySelectorAll('button').find(item => [item.textContent.trim(), item.getAttribute('aria-label')].some(text => text === label || (label instanceof RegExp && label.test(text ?? ''))))
    if (!button) throw new Error(`畫面上沒有「${label}」這顆按鈕`)
    button.click()
    await this.device.settle()
  }
  // ── 同步 ──

  get engine() { return this.settings.getMobileSyncApi() }
  /** 連上網路、按「立即同步」、等它整個做完、再斷線。 */
  async sync() { return this.#online(() => this.engine.syncNow({ reason: 'manual' })) }
  async configure({ repo = 'me/x', token = TOKEN, ...rest } = {}) {
    const result = await this.#online(() => this.engine.setConfig({ enabled: true, repo, token, ...rest }))
    if (this.alive && !result?.ok) throw new Error(`${this.device.name}：同步設定沒有存成功（${result?.error}）`)
    return result
  }
  async #online(run) {
    this.device.online = true
    try {
      const result = await this.device.pump(run(), this)
      if (this.alive) await this.device.settle()
      return result
    } finally {
      this.device.online = false
    }
  }
}

function findNode(node, id) {
  if (!node) return null
  if (node.id === id) return node
  for (const child of node.children ?? []) {
    const found = findNode(child, id)
    if (found) return found
  }
  return null
}

// ───────────────────────── 一頁看得到的全域 ─────────────────────────

function createScope(page) {
  const { device } = page
  const document = new FakeDocument()
  const html = readFileSync(join(page.root, 'index.html'), 'utf8')
  if (page.view === 'home') document.body.append(...Object.assign(document.createElement('div'), { innerHTML: /<body[^>]*>([\s\S]*)<\/body>/u.exec(html)[1].replace(/<script[\s\S]*?<\/script>/gu, '') }).children.slice())
  const events = new FakeElement(document, 'window')
  const localStorage = createLocalStorage(page)
  const setTimer = (callback, delay, args, interval) => {
    const timer = { id: nextPageId++, page, due: device.clock.mono + Math.max(0, Number(delay) || 0), interval, callback: () => callback(...args), unref() { return this }, ref() { return this } }
    if (page.alive) device.timers.push(timer)
    return timer
  }
  const clearTimer = timer => { const index = device.timers.indexOf(timer); if (index !== -1) device.timers.splice(index, 1) }
  const log = level => (...args) => {
    page.logs.push([level, ...args])
    if (process.env.CRASH_DEVICE_LOG) console[level](`[${device.name}]`, ...args)
  }

  const overrides = {
    document,
    localStorage,
    sessionStorage: page.session,
    Date: createDate(device.clock),
    performance: { now: () => device.clock.mono, mark() {}, measure() {} },
    setTimeout: (callback, delay, ...args) => setTimer(callback, delay, args, null),
    setInterval: (callback, delay, ...args) => setTimer(callback, delay, args, Number(delay) || 0),
    clearTimeout: clearTimer,
    clearInterval: clearTimer,
    requestAnimationFrame: callback => setTimer(callback, 16, [device.clock.mono + 16], null),
    cancelAnimationFrame: clearTimer,
    requestIdleCallback: callback => setTimer(callback, 1, [{ didTimeout: false, timeRemaining: () => 10 }], null),
    cancelIdleCallback: clearTimer,
    crypto: {
      getRandomValues: array => crypto.getRandomValues(array),
      randomUUID: () => crypto.randomUUID(),
      subtle: new Proxy(crypto.subtle, { get: (subtle, name) => (...args) => page.track(`subtle.${String(name)}`, () => subtle[name](...args)) })
    },
    fetch: (input, init) => sendRequest(page, input, init),
    navigator: {
      onLine: true,
      userAgent: 'crash-device',
      storage: { persist: async () => true, persisted: async () => true, estimate: async () => ({ usage: 0, quota: 1e9 }) }
    },
    location: {
      search: '',
      get href() { return page.navigatedTo ?? `https://localhost/${page.view}.html` },
      set href(value) { page.navigatedTo = value },
      replace(value) { page.navigatedTo = value },
      assign(value) { page.navigatedTo = value },
      reload() { page.reloadRequested = true }
    },
    history: { replaceState() {}, pushState() {}, back() {} },
    alert: message => { page.alerts.push(String(message)) },
    confirm: () => true,
    console: { log: log('log'), info: log('info'), debug: log('debug'), warn: log('warn'), error: log('error') },
    CSS: { escape: value => String(value) },
    Node: FakeNode,
    Element: FakeElement,
    HTMLElement: FakeElement,
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return [] } },
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    getSelection: () => inert('selection'),
    // 真的 Node 有這個，會把不同裝置接在一起；要用跨分頁通知時再做一個同裝置限定的。
    BroadcastChannel: undefined,
    Option: function Option(text, value) { return Object.assign(document.createElement('option'), { textContent: text, value }) },
    matchMedia: page.view === 'home' ? () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) : undefined,
    addEventListener: (...args) => events.addEventListener(...args),
    removeEventListener: (...args) => events.removeEventListener(...args),
    dispatchEvent: event => events.dispatchEvent(event)
  }
  overrides.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: createPlugins(page) }

  const real = globalThis
  const scope = new Proxy({}, {
    get: (_target, key) => (['window', 'self', 'globalThis'].includes(key) ? scope : Object.hasOwn(overrides, key) ? overrides[key] : Reflect.get(real, key)),
    set: (_target, key, value) => { overrides[key] = value; return true },
    has: (_target, key) => key in overrides || key in real
  })
  document.defaultView = scope
  return scope
}

function createDate(clock) {
  return class PageDate extends Date {
    constructor(...args) { args.length ? super(...args) : super(clock.now()) }
    static now() { return clock.now() }
  }
}

function quotaError() {
  return new DOMException('空間不足（測試注入）', 'QuotaExceededError')
}

/** 每一頁自己的 Storage 類別（同步引擎會改 prototype，不能共用），底下是同一台裝置的同一份資料。 */
function createLocalStorage(page) {
  const { device } = page
  const map = () => (page.alive ? device.storage.memory : page.deadStorage)
  const change = (key, value) => {
    const old = map().get(key) ?? null
    if (old === value) return
    const info = { key }
    device.effect('before', 'localStorage', info)
    if (value === null) map().delete(key)
    else map().set(key, value)
    if (!page.alive) return
    for (const other of device.pages) {
      if (other === page) continue
      setImmediate(() => { if (other.alive) other.scope.window.dispatchEvent(Object.assign(new Event('storage'), { key, oldValue: old, newValue: value, storageArea: other.scope.localStorage })) })
    }
    device.effect('after', 'localStorage', info)
  }
  class PageStorage {
    get length() { return map().size }
    key(index) { return [...map().keys()][index] ?? null }
    getItem(key) { return map().get(String(key)) ?? null }
    setItem(key, value) {
      const grows = String(value).length - (map().get(String(key))?.length ?? -String(key).length)
      const full = device.storageQuota !== null && grows > 0 && device.storageUsed() + grows > device.storageQuota
      if (page.alive && (full || device.localStorageFails?.(String(key)))) throw quotaError()
      change(String(key), String(value))
    }
    removeItem(key) { change(String(key), null) }
    clear() { for (const key of [...map().keys()]) change(key, null) }
  }
  return new PageStorage()
}

function createPlainStorage() {
  const values = new Map()
  return {
    get length() { return values.size },
    key: index => [...values.keys()][index] ?? null,
    getItem: key => values.get(String(key)) ?? null,
    setItem: (key, value) => { values.set(String(key), String(value)) },
    removeItem: key => { values.delete(String(key)) },
    clear: () => values.clear()
  }
}

// ── 手機原生外掛：寫入成功就是在磁碟上 ──

function createPlugins(page) {
  const { device } = page
  const missing = path => Object.assign(new Error(`${path} does not exist.`), { code: 'OS-PLUG-FILE-0008' })
  /** 改一筆原生資料；內容沒變就不算一個動作。 */
  const write = (kind, map, key, value) => page.track(`${kind}.write`, async () => {
    if ((map.get(key) ?? null) === value) return
    const info = { key }
    device.effect('before', kind, info)
    if (!page.alive) return
    if (value === null) map.delete(key)
    else map.set(key, value)
    device.effect('after', kind, info)
  })
  const keyed = (kind, map) => ({
    get: ({ key }) => page.track(`${kind}.get`, async () => ({ value: map().get(key) ?? null })),
    set: ({ key, value }) => write(kind, map(), key, String(value)),
    remove: ({ key }) => write(kind, map(), key, null)
  })
  const file = ({ path, directory = 'DATA' }) => `${directory}/${path}`
  const checked = (op, target, run) => page.track(`Filesystem.${op}`, async () => {
    const fault = device.fileFails?.({ op, path: target }) ?? null
    if (fault === 'error') throw new Error('空間不足，檔案寫不進去（測試注入）')
    return run(fault)
  })
  const readFile = target => {
    if (!device.native.files.has(target)) throw missing(target)
    return device.native.files.get(target)
  }
  const secure = keyed('secure', () => device.native.secure)
  return {
    Preferences: keyed('preferences', () => device.native.preferences),
    MindflowSecureStorage: { isAvailable: async () => ({ available: true }), ...secure },
    Filesystem: {
      writeFile: options => checked('writeFile', file(options), async fault => {
        const text = String(options.data)
        await write('file', device.native.files, file(options), fault === 'truncate' ? text.slice(0, Math.floor(text.length / 2)) : text)
        return { uri: `file:///${file(options)}` }
      }),
      readFile: options => checked('readFile', file(options), async () => ({ data: readFile(file(options)) })),
      stat: options => checked('stat', file(options), async () => ({ size: readFile(file(options)).length, type: 'file' })),
      copy: options => checked('copy', file({ path: options.to, directory: options.toDirectory ?? options.directory }), async () => {
        await write('file', device.native.files, file({ path: options.to, directory: options.toDirectory ?? options.directory }), readFile(file({ path: options.from, directory: options.directory })))
      }),
      rename: options => checked('rename', file({ path: options.to, directory: options.toDirectory ?? options.directory }), async () => {
        const from = file({ path: options.from, directory: options.directory })
        const text = readFile(from)
        await write('file', device.native.files, file({ path: options.to, directory: options.toDirectory ?? options.directory }), text)
        device.native.files.delete(from)
      }),
      deleteFile: options => checked('deleteFile', file(options), async () => { readFile(file(options)); await write('file', device.native.files, file(options), null) }),
      readdir: options => checked('readdir', file(options), async () => ({
        files: [...device.native.files.keys()].filter(path => path.startsWith(`${file(options)}/`)).map(path => ({ name: path.slice(file(options).length + 1), type: 'file' }))
      })),
      mkdir: options => checked('mkdir', file(options), async () => {}),
      getUri: async options => ({ uri: `file:///${file(options)}` })
    },
    App: { addListener: async () => ({ remove: async () => {} }), getInfo: async () => ({ build: '1', version: '0.0.0-test' }), minimizeApp: async () => {} },
    Share: { share: async () => {} }
  }
}

/** 只送到本機的假 GitHub；離線、或不認得的網址一律當成連不上。 */
function sendRequest(page, input, init = {}) {
  const { device } = page
  return page.track('fetch', async () => {
    const url = String(input?.url ?? input)
    const path = url.startsWith(GITHUB_API) ? url.slice(GITHUB_API.length) : null
    const server = path && device.online ? device.world.route(path.split('?')[0]) : null
    if (!server) throw new TypeError('fetch failed')
    const response = await fetch(`${server.apiBase}${path}`, init)
    const text = await response.text()
    return { ok: response.ok, status: response.status, headers: response.headers, text: async () => text, json: async () => JSON.parse(text) }
  })
}
