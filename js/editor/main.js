/**
 * 編輯器組裝入口：載入文件、串接 command、佈局、渲染與全部互動控制器。
 */
import { blankDocument } from './new-map.mjs'
import { DOC_KEY_PREFIX, createDocument, importDocumentCopy, loadDocument, preserveConflictCopy, recoverDocument, saveDocument } from '../store.js'
import { strings } from '../strings.js'
import { getMobileSyncApi, protectSyncAppliedReload } from '../settings.js'
import { initializeMobileApp } from '../mobile-app.mjs'
import { createMeasureFn, render } from './render.js'
import * as renderer from './render.js'
import { layout } from './layout.js'
import { withImageSize } from './image-box.js'
import { CommandManager, toggleCollapse, updateDocumentTitle, updateText } from './commands.js'
import { findNode, visibleNodeIds } from './model.js'
import { ViewportController } from './viewport.js'
import { SelectionManager } from './selection.js'
import { EditController } from './edit.js'
import { KeyboardController } from './keyboard.js'
import { DragDropController } from './dnd.js'
import { initializeToolbar } from './toolbar.js'
import { initializeSidepanel } from './sidepanel.js'
import { initializeStyleTools } from './styletools.js'
import { initializeContextMenu } from './contextmenu.js'
import { initializeKeyboardFocus } from './keyboardfocus.js'
import { installImeGuard } from '../ime.js'
import { initializeOutline } from './outline.js'
import { initializeNodeBar } from './nodebar.js'

// === PHASE-B INIT (DELTA import) ===
import { initializeDelta } from './attachments.js'
import { initializeGamma } from './viewmode.js'

// === PHASE-FINAL C1/C2 INIT imports ===
import {
  applyDefaultThemeToDocument,
  getTheme,
  measureNodeWithWidth
} from './themes.js'
import { initPresentation } from './presentation.js'
import { initFocus } from './focus.js'
import { initHistory } from './history.js'
import { initFormula } from './formula.js'
import { showImportReport } from './importreport.js'
import { separateMaps, spreadFlagKey } from './spread-maps.js'
import { initSplitscreen } from './splitscreen.js'
import { initMobileChrome } from './mobilechrome.js'
import { createKeyboardDropDetector } from './keyboard-rise.js'
import { BIG_MAP, SETTLE_MS, growBox, initLiveSize } from './live-size.js'
// === C1 MOBILE TOUCH INIT import ===
import { initTouchGestures } from './touch.js'
import { closeTopPanel } from './panels.js'

const elements = {
  canvas: document.querySelector('#canvas'),
  world: document.querySelector('#world'),
  svgLayer: document.querySelector('#connections-layer'),
  nodesLayer: document.querySelector('#nodes-layer'),
  measureLayer: document.querySelector('#measure-layer'),
  selectionRectangle: document.querySelector('#selection-rectangle'),
  indicator: document.querySelector('#drop-indicator'),
  zoomDisplay: document.querySelector('#zoom-display')
}

const requestedId = new URLSearchParams(window.location.search).get('id')
let doc = requestedId ? loadDocument(requestedId) : null
if (!doc && requestedId && localStorage.getItem(`${DOC_KEY_PREFIX}${requestedId}`) !== null) {
  // 主檔存在但解析失敗＝損毀。絕不能靜默換成空白新文件（舊行為會換掉網址，讓 30 份好快照永遠搆不到）
  doc = recoverDocument(requestedId)
  if (doc) {
    window.alert('這份文件的主檔資料損壞，已自動從最近的版本快照還原。')
  } else {
    window.alert('這份文件的資料損壞且沒有可用的版本快照。原始資料已保留未動，請回首頁或聯絡開發者處理。')
    window.location.href = 'index.html'
    throw new Error(`MindFlow：文件 ${requestedId} 損毀且無快照可還原`)
  }
}
if (!doc) {
  doc = createDocument(blankDocument())
  history.replaceState(null, '', `editor.html?id=${encodeURIComponent(doc.id)}`)
}
// 多分頁 CAS：追蹤本分頁所知的最後寫入版本，寫入前比對，舊分頁不得蓋掉新內容
let lastSavedUpdatedAt = doc.updatedAt || null
// === PHASE-FINAL C1 default theme hook ===
if (applyDefaultThemeToDocument(doc)) {
  const stamp = saveDocument(doc)
  if (stamp) lastSavedUpdatedAt = stamp
}
document.title = `${doc.title} — ${strings.productName}`

let positions = new Map()
// 換版型跟著移畫面要記的：上一次畫的版型、各版型離開時看的地方、上一次移到哪
let shownLayout = null
const layoutViews = new Map()
let placedView = null
let saveTimer = null
let toolbar = null
let selection = null
// 本分頁是否有尚未寫入 localStorage 的變更（多分頁防蓋寫的關鍵旗標）
let dirty = false
// 版本衝突後鎖住自動存檔，等使用者決定（重新載入或強制覆蓋）
let saveBlocked = false
// 存檔被鎖住時要帶回來的橫幅：版本衝突，或文件已在另一台裝置刪除
let showBlockedBanner = showConflictBanner
// 預覽保護窗：此時間之前 saveNow 不寫入，避免滑桿/色票拖曳中的暫態被 Ctrl+S 或殘留計時器落盤
let previewUntil = 0
let syncReloadTimer = null
// 離開前要收下的輸入（見 settleInputs）
const settlers = new Set()

const baseMeasureFn = createMeasureFn(elements.measureLayer, doc)
// === PHASE-FINAL C1 node width hook ===
const measureFn = (node, depth) => withImageSize(node, measureNodeWithWidth(node, baseMeasureFn(node, depth), depth, getTheme(doc.themeId)))
// 平移縮放時讓文字工具列跟著重新擺；編輯控制器建好之後才接上。
let repositionTextToolbar = () => {}
let nodeBar = null
const viewport = new ViewportController({
  canvas: elements.canvas,
  world: elements.world,
  zoomDisplay: elements.zoomDisplay,
  onChange: () => {
    repositionTextToolbar()
    nodeBar?.place()
  },
  getInsets: fitInsets
})

const manager = new CommandManager({
  limit: 100,
  // 打字中按收合、復原、演示面板……：先收字、再做事
  beforeChange: () => {
    if (edit.session && !edit.session.finishing) edit.commit()
    // 關聯線、概要的小輸入框：離開焦點就會收下
    if (document.activeElement?.matches?.('.feature-inline-editor')) document.activeElement.blur()
  },
  onChange: event => {
    // 換版型的復原、重做：選取留在原本那顆。改選中心主題的話畫面會跟著被帶走
    if (['undo', 'redo'].includes(event?.type) && doc.layout !== shownLayout && selection?.primaryId) event.command.keepSelection = true
    renderAll(event?.type)
    // 預覽（滑桿／色票拖曳中的暫時值）只重繪不入庫，等 commit 成正式 command 才存檔
    if (event?.type === 'preview') {
      previewUntil = Date.now() + 10000
    } else {
      previewUntil = 0
      scheduleSave()
    }
  }
})

selection = new SelectionManager({
  canvas: elements.canvas,
  nodesLayer: elements.nodesLayer,
  selectionRectangle: elements.selectionRectangle,
  getDoc: () => doc,
  getPositions: () => positions,
  viewport,
  isPanMode: () => viewport.spacePressed,
  world: elements.world,
  svgLayer: elements.svgLayer,
  onBlankClick: () => finishEditingFromBlankClick()
})

// 打字中框怎麼長只是畫面：排錯了也不能擋住收字和存檔
const lookOnly = draw => {
  try { draw() } catch (error) { console.error('MindFlow：打字中的框沒有排好', error) }
}
const edit = new EditController({
  nodesLayer: elements.nodesLayer,
  onCommit: (id, text) => manager.execute(updateText(doc, id, text)),
  // 編輯中每次輸入都排一次快照存檔（有 max-wait，連續輸入不會被無限延後）
  onLiveChange: () => {
    scheduleLiveSave()
    lookOnly(() => liveSize.update())
    edit.positionToolbar?.()
  },
  // 編輯結束（含 Esc 取消、沒改字的 Enter）後重新預備：這兩條路徑沒有 render，不會經過 selectionchange
  onSessionEnd: () => {
    lookOnly(() => liveSize.finish())
    syncArmedInput()
  }
})
edit.bindEvents()
edit.onBeforeCommit = () => lookOnly(() => liveSize.settle())
edit.onShown = () => lookOnly(() => liveSize.begin())
const liveSize = initLiveSize({
  doc, edit, viewport, measureFn,
  svgLayer: elements.svgLayer,
  nodesLayer: elements.nodesLayer,
  canvas: elements.canvas,
  getPositions: () => positions,
  setPositions: next => { positions = next },
  revealMargin
})

// 預備輸入（armed）接線：節點被選取且沒有在編輯時，讓它的文字元素先取得焦點，
// 中文輸入法才能從第一個鍵就組字。規則：
// - 指標按下時先解除（dnd 以 isContentEditable 判斷是否可拖，且 mousedown 預設動作會搶焦點），
//   指標放開（click 已派發）後再重新預備。
// - 焦點若在面板／對話框等其他控制項上，不搶焦點（否則使用者點色票時游標會跳回節點）。
// - 觸控裝置不預備：聚焦 contenteditable 會彈出軟鍵盤。
const COARSE_POINTER = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
let pointerHeldInCanvas = false
function focusIsFree() {
  const active = document.activeElement
  // 工具列按鈕（加下級、加同級…）按完焦點會留在按鈕上，但使用者下一步就是打字：視為可搶
  return !active || active === document.body || active === elements.canvas || elements.nodesLayer.contains(active)
    || Boolean(active.closest?.('.toolbar-capsule'))
}
function syncArmedInput() {
  if (COARSE_POINTER || pointerHeldInCanvas || edit.isEditing) return
  const id = selection?.primaryId
  if (!id || selection.ids.size !== 1 || !focusIsFree()) { edit.disarm(); return }
  edit.arm(id)
}
// 在空白處單擊＝完成編輯並取消選取，要再編輯就雙擊節點。
// 不能只靠 blur：viewport 為了平移會在空白處的 pointerdown 上 preventDefault，焦點根本不會離開編輯中的節點。
function finishEditingFromBlankClick() {
  // 先把焦點交回畫布再 commit：離開焦點時瀏覽器會先把輸入法組字中的文字寫進 DOM，commit 才讀得到；
  // 之後快捷鍵（Ctrl+Z 等）也照常由畫布接收
  if (document.activeElement !== elements.canvas) elements.canvas.focus({ preventScroll: true })
  // 先清選取再 commit：commit 會重繪並觸發 selectionchange，若節點仍被選取就會重新預備、把焦點搶回文字元素
  selection.clear()
  if (edit.isEditing) edit.commit()
  // 選取中的關聯線／概要也一併取消：它們的選取狀態不在 SelectionManager 裡，selection.clear() 管不到
  if (featureContext.featureState?.selectedOverlay) {
    featureContext.featureState.selectedOverlay = null
    renderAll()
  }
}
window.addEventListener('mindflow:selectionchange', syncArmedInput)

// 新增、方向鍵、復原等選到畫面外的節點時把畫布帶過去。用滑鼠點的節點本來就看得到，點一下不能讓畫布跳動。
let revealedId = null
let pointerOnNode = false
// 掛在 window capture 且早於 touch.js：觸控引擎會在那一層攔下事件，畫布裡的監聽收不到手指的按壓。
window.addEventListener('pointerdown', event => { if (elements.nodesLayer.contains(event.target)) pointerOnNode = true }, true)
window.addEventListener('pointerup', () => window.setTimeout(() => { pointerOnNode = false }, 0), true)
window.addEventListener('pointercancel', () => { pointerOnNode = false }, true)
window.addEventListener('mindflow:selectionchange', event => {
  const { ids = [], primaryId = null } = event.detail || {}
  const changed = primaryId !== revealedId
  revealedId = primaryId
  if (!changed || pointerOnNode || ids.length !== 1 || document.body.classList.contains('is-presentation-mode')) return
  viewport.reveal(positions.get(primaryId), revealMargin())
})
// 手機軟鍵盤彈出、畫面變矮後，正在打字的節點要留在看得到的地方；鍵盤收起時不動。
const visibleHeight = () => window.visualViewport?.height ?? window.innerHeight
const isTyping = () => edit.isEditing || Boolean(document.activeElement?.matches?.('input, textarea, [contenteditable="true"]'))
const keyboardRose = createKeyboardDropDetector(visibleHeight(), isTyping)
function keepEditingVisible() {
  if (!keyboardRose(visibleHeight()) || !edit.isEditing || !document.body.classList.contains('is-mobile-chrome')) return
  requestAnimationFrame(() => {
    if (!edit.isEditing) return
    const canvas = elements.canvas.getBoundingClientRect()
    const toolbarTop = document.querySelector('#text-toolbar:not([hidden])')?.getBoundingClientRect().top ?? Infinity
    const visible = window.visualViewport
    const bottom = Math.min(canvas.bottom, visible ? visible.offsetTop + visible.height : window.innerHeight, toolbarTop)
    viewport.reveal(positions.get(edit.session.id), { ...revealMargin(), bottom: canvas.bottom - bottom + 12 })
    // 框比看得到的地方還高時，整顆帶進來不夠：等平移走完再對準正在打的那一行
    window.setTimeout(() => liveSize.keepCaretVisible(), 400)
  })
}
window.visualViewport?.addEventListener('resize', keepEditingVisible)
window.addEventListener('resize', keepEditingVisible)
// 打字期間高度變過、打完卻不再變：離開輸入框時補看一次，下次才認得出鍵盤彈出
document.addEventListener('focusout', keepEditingVisible)
// 貼上多個節點是多選，上面那條不會平移：把新貼的整塊帶進畫面
window.addEventListener('mindflow:pasted', event => {
  const rects = (event.detail?.ids || []).map(id => positions.get(id)).filter(Boolean)
  if (rects.length === 0) return
  const x = Math.min(...rects.map(rect => rect.x))
  const y = Math.min(...rects.map(rect => rect.y))
  const w = Math.max(...rects.map(rect => rect.x + rect.w)) - x
  const h = Math.max(...rects.map(rect => rect.y + rect.h)) - y
  viewport.reveal({ x, y, w, h }, revealMargin())
})
// 右側面板打開時，選取的節點會被蓋住才把畫布挪開；本來看得見就不動。面板還在滑進來，用版面位置算。
function revealUnderPanel(id = edit.session?.id ?? selection.primaryId) {
  const position = positions.get(id)
  if (!position || elements.canvas.hidden || document.body.classList.contains('is-presentation-mode')) return
  const canvas = elements.canvas.getBoundingClientRect()
  const { panX, panY, zoom } = viewport.getState()
  const node = { left: canvas.left + panX + position.x * zoom, top: canvas.top + panY + position.y * zoom }
  node.right = node.left + position.w * zoom
  node.bottom = node.top + position.h * zoom
  for (const panel of document.querySelectorAll('#sidepanel:not(.is-collapsed), .feature-drawer:not([hidden]), .history-panel:not([hidden])')) {
    const base = panel.offsetParent?.getBoundingClientRect() || { left: 0, top: 0 }
    const left = base.left + panel.offsetLeft
    const top = base.top + panel.offsetTop
    // 貼著面板邊緣看起來也像被切掉，留一點空
    if (node.right + 16 <= left || node.left >= left + panel.offsetWidth || node.bottom <= top || node.top >= top + panel.offsetHeight) continue
    const margin = revealMargin()
    // 右側的面板：往左讓；手機從下面拉起的那種由 revealMargin 算
    if (left - canvas.left > 160) margin.right = Math.max(margin.right, canvas.right - left + 16)
    viewport.reveal(position, margin)
    return
  }
}
window.addEventListener('mindflow:panelopen', event => revealUnderPanel(event.detail?.id))
// 「適應」與開檔要避開的範圍。側欄用版面位置算：剛打開、還在滑進來也算得準。
function fitInsets() {
  if (document.body.classList.contains('is-mobile-chrome')) return null
  const insets = { top: 72, right: 24, bottom: 64, left: 24 }
  const panel = document.querySelector('#sidepanel:not(.is-collapsed)')
  if (panel?.offsetWidth && panel.offsetWidth < elements.canvas.clientWidth / 2) {
    insets.right = elements.canvas.clientWidth - (panel.offsetLeft - elements.canvas.offsetLeft) + 16
  }
  return insets
}
// 頂列、縮放列、開著的側欄都蓋在畫布上，要算成看不到。
function revealMargin() {
  const margin = { top: 72, right: 24, bottom: 64, left: 24 }
  const panel = document.querySelector('#sidepanel:not(.is-collapsed)')?.getBoundingClientRect()
  const canvas = elements.canvas.getBoundingClientRect()
  if (panel?.width && panel.width < canvas.width / 2) margin.right = Math.max(margin.right, canvas.right - panel.left + 16)
  if (document.body.classList.contains('is-mobile-chrome')) {
    // 手機：鍵盤、底列、打字列、從下面拉起的樣式面板都算看不到
    const visible = window.visualViewport
    let bottom = Math.min(canvas.bottom, visible ? visible.offsetTop + visible.height : window.innerHeight)
    for (const cover of document.querySelectorAll('.mobile-bottom-toolbar, .mobile-node-toolbar, #text-toolbar:not([hidden]), #sidepanel:not(.is-collapsed)')) {
      // 面板還在滑上來的途中，用版面位置算，不用畫面上當下的位置
      const box = cover.id === 'sidepanel' ? { top: cover.offsetTop, height: cover.offsetHeight } : cover.getBoundingClientRect()
      if (box.height && box.top > canvas.top + canvas.height * 0.3 && getComputedStyle(cover).visibility !== 'hidden') bottom = Math.min(bottom, box.top)
    }
    const header = document.querySelector('#editor-toolbar')?.getBoundingClientRect()
    margin.top = Math.max(8, (header?.bottom ?? canvas.top) - canvas.top + 8)
    margin.bottom = canvas.bottom - bottom + 12
  }
  return margin
}
// 手機：轉向、鍵盤彈出收起之後，選到的（或正在打字的）節點要還看得到。
function revealSelected() {
  if (!document.body.classList.contains('is-mobile-chrome') || document.body.classList.contains('is-presentation-mode') || elements.canvas.hidden) return
  viewport.reveal(positions.get(edit.session?.id ?? selection.primaryId), revealMargin())
}
let canvasSize = { width: elements.canvas.clientWidth, height: elements.canvas.clientHeight }
let revealTimer = 0
function onScreenChange() {
  if (!document.body.classList.contains('is-mobile-chrome')) return
  const { clientWidth: width, clientHeight: height } = elements.canvas
  // 轉向：原本在畫面中央的地方留在中央，不然整張圖會跑出去
  if (width && canvasSize.width && width !== canvasSize.width) {
    const { panX, panY } = viewport.getState()
    viewport.setPan(panX + (width - canvasSize.width) / 2, panY + (height - canvasSize.height) / 2)
  }
  if (width) canvasSize = { width, height }
  window.clearTimeout(revealTimer)
  revealTimer = window.setTimeout(revealSelected, 120)
}
window.addEventListener('resize', onScreenChange)
window.visualViewport?.addEventListener('resize', onScreenChange)
elements.canvas.addEventListener('pointerdown', () => { pointerHeldInCanvas = true; edit.disarm() }, true)
window.addEventListener('pointerup', () => {
  if (!pointerHeldInCanvas) return
  pointerHeldInCanvas = false
  // click 在 pointerup 之後同步派發；延到下一個 task 再預備，避免 mousedown/click 預設動作搶走焦點
  window.setTimeout(syncArmedInput, 0)
})
window.addEventListener('pointercancel', () => { pointerHeldInCanvas = false })
// 對話框／面板關閉後焦點回到畫布時，把單選節點重新預備（否則下一個字走回舊的 keydown 種字路徑）
elements.canvas.addEventListener('focus', () => window.setTimeout(syncArmedInput, 0))

const keyboard = new KeyboardController({
  doc,
  manager,
  selection,
  viewport,
  edit,
  save: saveNow,
  getPositions: () => positions
})
keyboard.bind()
repositionTextToolbar = () => edit.positionToolbar?.()
installImeGuard(window)
initializeKeyboardFocus({ canvas: elements.canvas })

const sidepanel = initializeSidepanel()
toolbar = initializeToolbar({
  doc,
  manager,
  getPositions: () => positions,
  prepareExport,
  onTitleChange: title => {
    if (!manager.execute(updateDocumentTitle(doc, title))) toolbar.update()
    document.title = `${doc.title} — ${strings.productName}`
  },
  actions: {
    undo: keyboard.actions.undo,
    redo: keyboard.actions.redo,
    insertChild: keyboard.actions.insertChild,
    insertAfter: keyboard.actions.insertAfter,
    toggleSidepanel: sidepanel.toggle
  }
})

new DragDropController({
  canvas: elements.canvas,
  nodesLayer: elements.nodesLayer,
  indicator: elements.indicator,
  doc,
  viewport,
  selection,
  manager,
  previewSize,
  findFlipped: keep => {
    const flipped = []
    layout(doc, measureFn, { keep, onFlip: id => flipped.push(id) })
    return flipped
  }
})

initializeContextMenu()
initializeOutline()

// === PHASE-B INIT (每流一行) ===
const featureContext = {
  doc,
  manager,
  selection,
  viewport,
  edit,
  sidepanel,
  elements,
  getPositions: () => positions,
  renderAll,
  revealSelected,
  flushLocal,
  settleInputs,
  settlers,
  previewSize
}
initializeDelta(featureContext)
initializeGamma(featureContext)
initializeStyleTools(featureContext)

// === PHASE-FINAL INIT (C1 owns marker; C2 modules pre-mounted) ===
initPresentation(featureContext)
initFocus(featureContext)
initHistory(featureContext)
initFormula(featureContext)
initSplitscreen(featureContext)
initMobileChrome(featureContext) // === C2 MOBILE CHROME INIT ===
initTouchGestures(featureContext) // === C1 MOBILE TOUCH INIT ===
nodeBar = initializeNodeBar(featureContext)

bindZoomControls()
// 剛匯入的別家檔：獨立圖照真正量到的大小推開一次
if (localStorage.getItem(spreadFlagKey(doc.id))) {
  localStorage.removeItem(spreadFlagKey(doc.id))
  if (separateMaps(doc, measureFn)) {
    // 這裡自動存檔的那套狀態還沒備好，直接存
    try {
      lastSavedUpdatedAt = saveDocument(doc, { expectedUpdatedAt: lastSavedUpdatedAt }) || lastSavedUpdatedAt
    } catch (error) {
      console.error('MindFlow 推開獨立圖後存檔失敗', error)
    }
  }
}
renderAll()
showImportReport(doc.id)
selection.set([doc.root.id])
requestAnimationFrame(() => viewport.fit(positions))

/**
 * 拖著改大小時的預覽：照放開後的樣子排版，只改畫面上的位置大小，不重建節點、不改文件。
 * update(ids, apply)：apply 暫時套上新大小並回傳還原函式，只有 ids 這幾顆要重量。
 * 大圖整張排一次要好幾格畫面：拖的時候只長自己那幾框，停手才讓別人讓位（跟打字一樣）。
 * finish() 放開前補上最後一格；cancel() 放回原樣。
 */
function previewSize() {
  const base = positions
  const isBig = base.size > BIG_MAP
  let shown = base
  let pending = null
  let frame = 0
  let timer = 0
  const stop = () => {
    window.cancelAnimationFrame(frame)
    window.clearTimeout(timer)
    frame = 0
  }
  const draw = () => {
    stop()
    if (!pending) return
    const { ids, apply } = pending
    pending = null
    const changed = new Set(ids)
    const restore = apply()
    try {
      shown = layout(doc, (node, depth) => (!changed.has(node.id) && base.get(node.id)) || measureFn(node, depth))
      renderer.reflow(doc, shown, elements)
    } finally {
      restore()
    }
  }
  const growOwn = () => {
    frame = 0
    if (!pending) return
    renderer.finishLayoutAnimation?.()
    const restore = pending.apply()
    try {
      for (const id of pending.ids) {
        const element = elements.nodesLayer.querySelector(`.mind-node[data-node-id="${CSS.escape(id)}"]`)
        const node = findNode(doc.root, id)
        if (element && node && shown.has(id)) growBox(element, shown.get(id), measureFn(node, Number(element.dataset.depth)))
      }
    } finally {
      restore()
    }
  }
  return {
    update(ids, apply) {
      pending = { ids, apply }
      frame ||= window.requestAnimationFrame(isBig ? growOwn : draw)
      if (!isBig) return
      window.clearTimeout(timer)
      timer = window.setTimeout(draw, SETTLE_MS)
    },
    finish: draw,
    cancel() {
      stop()
      pending = null
      // 拖到一半整張重畫過（例如按了復原）的話，base 已經過期，要放回現在的位置
      renderer.reflow(doc, positions, elements)
    }
  }
}

// 換版型後把圖移進畫面。復原、重做而且中間沒自己移過畫面，就回到原本看的地方。
const sameView = (a, b) => a && b && Math.abs(a.panX - b.panX) < 1 && Math.abs(a.panY - b.panY) < 1 && Math.abs(a.zoom - b.zoom) < 0.001
function followLayout(change) {
  const from = shownLayout
  shownLayout = doc.layout
  if (from === null || from === doc.layout || !elements.canvas.clientWidth) return
  const current = viewport.getState()
  const saved = layoutViews.get(doc.layout)
  const untouched = sameView(current, placedView)
  layoutViews.set(from, current)
  if ((change === 'undo' || change === 'redo') && untouched && saved) viewport.setView(saved, { animate: true })
  else {
    const focus = positions.get(selection?.primaryId) ?? positions.get(doc.root.id)
    viewport.showAll(positions, focus, revealMargin())
  }
  placedView = viewport.getState()
}

function renderAll(change) {
  // 重繪會整層替換節點 DOM；進行中的文字編輯先 commit，避免 session 抓著 detached 元素且輸入遺失
  if (edit?.session && !edit.session.finishing) edit.commit()
  positions = layout(doc, measureFn)
  // 有些考題用假的 viewport 開編輯器：沒有可視範圍就整張照常動
  const before = viewport.getVisibleWorldRect?.()
  followLayout(change)
  render(doc, positions, {
    svgLayer: elements.svgLayer,
    nodesLayer: elements.nodesLayer,
    onToggleCollapse: id => manager.execute(toggleCollapse(doc, id)),
    views: before && [before, viewport.getVisibleWorldRect()]
  })
  selection?.prune()
  toolbar?.update()
}

// 匯出前把畫布排成「回到心智圖會看到的樣子」：大綱模式畫布是藏著的（量不到尺寸）、
// 演示模式會淡化節點、剛改完可能還沒重畫。回傳的 restore 把畫面放回原狀。
function prepareExport() {
  settleInputs()
  const canvas = elements.canvas
  const { hidden } = canvas
  const presenting = document.body.classList.contains('is-presentation-mode')
  if (presenting) document.body.classList.remove('is-presentation-mode')
  if (hidden) {
    canvas.hidden = false
    canvas.style.opacity = '0'
    canvas.style.pointerEvents = 'none'
  }
  // 大圖重排要幾百毫秒，畫面已經是最新的就不重做
  if (hidden || visibleNodeIds(doc.root).some(id => !positions.has(id))) renderAll()
  return {
    positions,
    // 只還原自己改過、而且現在沒被別人改掉的東西（使用者可能已經切了模式）
    restore: () => {
      const showing = selector => { const element = document.querySelector(selector); return Boolean(element && !element.hidden) }
      if (presenting && showing('.presentation-ui')) document.body.classList.add('is-presentation-mode')
      if (!hidden) return
      if (canvas.style.opacity === '0') canvas.style.opacity = ''
      if (canvas.style.pointerEvents === 'none') canvas.style.pointerEvents = ''
      if (showing('.outline-pane')) canvas.hidden = true
    }
  }
}

function scheduleSave() {
  dirty = true
  toolbar?.setSaveStatus('pending')
  window.clearTimeout(saveTimer)
  saveTimer = window.setTimeout(saveNow, 500)
}

// 編輯進行中的存檔節流：trailing debounce 800ms，但最多等 4 秒一定落盤。
// 純 debounce 會被連續輸入無限延後，等於長段落完全沒有崩潰保護。
let liveSaveTimer = null
let liveSaveDeadline = 0
// storage 目前是否留著與 canonical 不同的 live 快照（見 saveNow 的說明）
let liveSnapshotPersisted = false
// 取消掉的那一份已經用原文蓋回去了，只是目錄或版本紀錄還沒寫成
let originalPutBack = false

function scheduleLiveSave() {
  const now = Date.now()
  if (!liveSaveDeadline) liveSaveDeadline = now + 4000
  const delay = Math.max(0, Math.min(800, liveSaveDeadline - now))
  window.clearTimeout(liveSaveTimer)
  liveSaveTimer = window.setTimeout(() => {
    liveSaveTimer = null
    liveSaveDeadline = 0
    saveNow()
  }, delay)
}

function cancelLiveSave() {
  window.clearTimeout(liveSaveTimer)
  liveSaveTimer = null
  liveSaveDeadline = 0
}

// 把進行中編輯的即時文字暫時寫進 doc 供存檔快照使用，回傳還原函式。
// 只在同步的存檔區間內生效：不進 undo 堆疊、不觸發重繪，因此不會打斷編輯。
function applyLiveEditToDoc() {
  const live = edit?.getLiveEdit?.()
  if (!live?.changed) return null
  const node = findNode(doc.root, live.id)
  if (!node) return null
  const previousText = node.text
  const previousRich = node.richText
  node.text = live.text
  // richText 一起寫：render 只要 richText 非空就優先畫它，只寫 text 會在重載後被舊 HTML 蓋掉
  node.richText = live.richText
  return () => {
    node.text = previousText
    node.richText = previousRich
  }
}

// 離開、關視窗、進背景之前：每一種打到一半的輸入都先收進文件。
// 節點、大綱、關聯線、概要、檔名離開焦點就會收下；備註不會，另外登記（ctx.settlers）。
// 有一樣收不進去（備註的節點不在了、正在演示）就回 false。
function settleInputs() {
  let settled = true
  if (edit?.session && !edit.session.finishing) edit.commit()
  const active = document.activeElement
  if (active?.closest?.('[data-outline-text], .feature-inline-editor, #document-title')) active.blur()
  for (const settle of settlers) {
    try { if (settle() === false) settled = false } catch (error) { settled = false; console.error('MindFlow：打到一半的字沒有收下', error) }
  }
  return settled
}

/** 給版本還原、看大圖：先收下、存好，回報有沒有存成功。 */
async function flushLocal() {
  saveNow(true)
  // 按 Esc 取消之後要把原文蓋回去：蓋不回去（空間滿）時 dirty 是 false，儲存區裡卻還是取消掉的那一份
  return { ok: !saveBlocked && !dirty && (!liveSnapshotPersisted || originalPutBack) }
}

function saveNow(force = false) {
  // 關窗／強制存檔才 commit（結束編輯無妨）；週期性存檔改用快照，
  // 否則 commit 會 cleanup contenteditable，把正在輸入的使用者踢出編輯狀態。
  if (force) settleInputs()
  window.clearTimeout(saveTimer)
  saveTimer = null
  cancelLiveSave()
  if (saveBlocked) {
    // 使用者把橫幅按掉但衝突還沒解決：下一次存檔嘗試時把橫幅帶回來，不准無聲吞掉變更
    if (dirty && !document.querySelector('[data-mindflow-banner="save-error"]')) showBlockedBanner()
    return
  }
  // 進行中的編輯尚未 commit 成 command，doc 仍是「乾淨」的；但這一頁確實有較新內容，
  // 仍要落盤（CAS 會擋掉舊版覆寫），否則週期存檔不再 commit 後會失去崩潰保護。
  const restoreLiveEdit = applyLiveEditToDoc()
  // 本分頁沒有未儲存變更就不寫入：避免多分頁時「乾淨的舊分頁」在關閉時把新內容蓋回舊版。
  // 但若 storage 還留著先前的 live 快照（使用者改回原狀或按 Esc 取消），必須再寫一次
  // 把 canonical 蓋回去，否則被刪掉的文字會在重載後復活。
  if (!dirty && !restoreLiveEdit && !liveSnapshotPersisted) return
  // 預覽進行中不落盤（關閉頁面例外：寧可存下預覽值也不丟失已確認的變更）
  if (!force && previewUntil && Date.now() < previewUntil) {
    restoreLiveEdit?.()
    saveTimer = window.setTimeout(saveNow, 600)
    return
  }
  try {
    // 先記下「storage 可能已含 live 快照」再寫：部分寫入（文件本體已寫、index 才失敗）
    // 時仍要成立，否則之後的取消／改回原狀不會觸發寫回，幽靈內容會留在 storage。
    if (restoreLiveEdit) {
      liveSnapshotPersisted = true
      originalPutBack = false
    }
    const stamp = saveDocument(doc, { expectedUpdatedAt: lastSavedUpdatedAt })
    if (stamp === false) {
      // 文件已被永久刪除（別台經同步刪除，或本機另一個視窗）：存不回去，dirty 會一直是 true、返回鍵也永遠不放行。
      // 鎖住存檔並說明原因，讓使用者把畫面上的內容另存成新文件。
      saveBlocked = true
      showBlockedBanner = showDeletedElsewhereBanner
      liveSnapshotPersisted = false
      toolbar?.setSaveStatus('failed')
      showDeletedElsewhereBanner()
      return
    }
    // 這次寫進 storage 的是不是「與 canonical 不同的 live 快照」
    liveSnapshotPersisted = Boolean(restoreLiveEdit)
    dirty = false
    lastSavedUpdatedAt = stamp
    toolbar?.setSaveStatus('saved')
    hideSaveBanner('save-error')
  } catch (error) {
    toolbar?.setSaveStatus('failed')
    // 部分寫入：文件本體已落盤，先把版本戳校正到已生效的值，
    // 否則下一次存檔會與自己剛寫入的版本衝突、把使用者鎖在衝突橫幅裡
    if (error?.appliedUpdatedAt) {
      lastSavedUpdatedAt = error.appliedUpdatedAt
      originalPutBack = !restoreLiveEdit
    }
    if (error?.name === 'MindflowSaveConflictError') {
      // 另一個視窗已寫入較新版本：停止自動存檔，讓使用者決定，不做任何靜默覆蓋
      saveBlocked = true
      showBlockedBanner = showConflictBanner
      showConflictBanner()
      return
    }
    console.error('MindFlow 儲存失敗', error)
    showSaveBanner('save-error', '⚠ 無法儲存（儲存空間可能已滿）。變更尚未寫入，請匯出備份或清理文件後重試。', '#dc2626', [
      { label: '重試儲存', onClick: () => { dirty = true; saveNow() } }
    ])
  } finally {
    // 衝突分支會提前 return，還原必須放 finally，否則 doc 會留著未 commit 的即時文字
    restoreLiveEdit?.()
  }
}

// 以我為準覆蓋前，先把儲存區裡對方的版本另存成衝突副本，覆蓋不再讓任何一邊的內容消失。
function overwriteWithMine() {
  let copy = null
  try {
    copy = preserveConflictCopy(doc.id)
  } catch (error) {
    // 另存失敗（例如儲存空間已滿）就不覆蓋：寧可維持衝突橫幅，也不能默默丟掉對方的版本。
    console.error('MindFlow 保留衝突副本失敗', error)
    showSaveBanner('save-error', '⚠ 無法先保留對方的版本（儲存空間可能已滿），為避免遺失資料已取消覆蓋。請先匯出備份或清理文件後再試。', '#dc2626')
    return
  }
  saveBlocked = false
  lastSavedUpdatedAt = null
  dirty = true
  saveNow()
  if (copy) showEditorToast(`對方的版本已另存為「${copy.title}」，可在首頁找到。`)
}

function showEditorToast(message) {
  let toast = document.querySelector('[data-editor-toast]')
  if (!toast) {
    toast = document.createElement('div')
    toast.className = 'feature-toast'
    toast.dataset.editorToast = 'true'
    toast.setAttribute('role', 'status')
    toast.setAttribute('aria-live', 'polite')
    document.body.append(toast)
  }
  toast.textContent = message
  toast.hidden = false
  window.clearTimeout(showEditorToast.timer)
  showEditorToast.timer = window.setTimeout(() => { toast.hidden = true }, 6000)
}

function showConflictBanner() {
  showSaveBanner('save-error', '⚠ 這份文件已被另一個視窗改過，為避免互相覆蓋已暫停儲存。', '#dc2626', [
    { label: '載入對方版本', onClick: () => window.location.reload() },
    { label: '以我為準覆蓋', onClick: overwriteWithMine }
  ])
}

function showDeletedElsewhereBanner() {
  showSaveBanner('save-error', '⚠ 這份文件已在另一台裝置或另一個視窗刪除，變更無法存回原文件。', '#dc2626', [
    { label: '另存為新文件', onClick: saveAsNewDocument }
  ])
}

// 原文件已不存在：把畫面上的內容（含進行中的文字編輯）以新 id 另存，再開啟新文件。
function saveAsNewDocument() {
  if (edit?.session && !edit.session.finishing) edit.commit()
  const restoreLiveEdit = applyLiveEditToDoc()
  let copy = null
  try {
    copy = importDocumentCopy(doc, doc.title)
  } catch (error) {
    console.error('MindFlow 另存新文件失敗', error)
    showSaveBanner('save-error', '⚠ 無法另存為新文件（儲存空間可能已滿）。內容仍在這個畫面，請先匯出備份或清理文件後再試。', '#dc2626', [
      { label: '重試', onClick: saveAsNewDocument }
    ])
    return
  } finally {
    restoreLiveEdit?.()
  }
  // 內容已在新文件裡：這一頁不再有待存的修改，離開時也不會再試著寫回已刪除的原文件
  dirty = false
  hideSaveBanner('save-error')
  window.location.replace(`editor.html?id=${encodeURIComponent(copy.id)}`)
}

// ── 頂部持續性警示橫幅（儲存失敗／多分頁衝突用，不自動消失）──
function showSaveBanner(id, message, background, buttons = []) {
  hideSaveBanner(id)
  const banner = document.createElement('div')
  banner.dataset.mindflowBanner = id
  Object.assign(banner.style, {
    position: 'fixed', top: '0', left: '0', right: '0', zIndex: '10000',
    background, color: '#fff', padding: '10px 16px', fontSize: '14px',
    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '12px'
  })
  const text = document.createElement('span')
  text.textContent = message
  banner.append(text)
  for (const spec of buttons) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = spec.label
    Object.assign(button.style, {
      background: 'rgba(255,255,255,.2)', color: '#fff', border: '1px solid rgba(255,255,255,.6)',
      borderRadius: '6px', padding: '4px 10px', cursor: 'pointer'
    })
    button.addEventListener('click', spec.onClick)
    banner.append(button)
  }
  const dismiss = document.createElement('button')
  dismiss.type = 'button'
  dismiss.textContent = '×'
  dismiss.setAttribute('aria-label', '關閉警示')
  Object.assign(dismiss.style, { background: 'none', color: '#fff', border: 'none', fontSize: '18px', cursor: 'pointer' })
  dismiss.addEventListener('click', () => hideSaveBanner(id))
  banner.append(dismiss)
  document.body.append(banner)
}

function hideSaveBanner(id) {
  document.querySelector(`[data-mindflow-banner="${id}"]`)?.remove()
}

function bindZoomControls() {
  const zoomOut = document.querySelector('#zoom-out-button')
  const zoomIn = document.querySelector('#zoom-in-button')
  const fit = document.querySelector('#fit-button')
  zoomOut.textContent = strings.editor.zoomOut
  zoomOut.setAttribute('aria-label', strings.editor.zoomOut)
  zoomIn.textContent = strings.editor.zoomIn
  zoomIn.setAttribute('aria-label', strings.editor.zoomIn)
  fit.textContent = strings.editor.fit
  fit.setAttribute('aria-label', strings.editor.fitLabel)
  elements.zoomDisplay.setAttribute('aria-label', strings.editor.zoomReset)
  zoomOut.addEventListener('click', keyboard.actions.zoomOut)
  zoomIn.addEventListener('click', keyboard.actions.zoomIn)
  elements.zoomDisplay.addEventListener('click', keyboard.actions.zoomReset)
  fit.addEventListener('click', keyboard.actions.fit)
}

window.addEventListener('beforeunload', () => saveNow(true))
// 電腦版雙擊別的 .mindflow 檔：主程式換頁之前先來問這一張存好了沒（desktop/open-file.mjs）
// 換頁之後框裡的字就沒了，所以比平常存檔嚴一點：收不進去的也不放行
window.__mindflowFlushLocal = async () => {
  // 浮水印的字這類欄位，離開焦點才算改完
  if (document.activeElement?.matches?.('input, textarea')) document.activeElement.blur()
  const stored = await flushLocal()
  return stored.ok && !settleInputs() ? { ok: false, why: 'note' } : stored
}
// Android：返回鍵先結束文字編輯、再回首頁；App 進背景時立即存檔並推送同步（不等 45 秒）
initializeMobileApp({
  page: 'editor',
  saveNow: () => saveNow(true),
  // 存檔被衝突擋住或寫入失敗時 dirty 仍為 true：不能離開，否則記憶體裡的修改會遺失。
  canLeave: () => !saveBlocked && !dirty,
  getSyncApi: getMobileSyncApi,
  onBack() {
    if (closeTopPanel()) return true
    if (!edit.isEditing) return false
    edit.commit()
    return true
  }
})
window.addEventListener('mindflow:sync-applied', event => {
  if (!syncEventAffectsDocument(event, doc.id)) return
  window.clearTimeout(syncReloadTimer)
  if (blockSyncReloadForLocalEdits()) return
  showSyncAppliedToast()
  syncReloadTimer = window.setTimeout(() => {
    syncReloadTimer = null
    // 排定 reload 後仍可能開始打字；真正導頁前必須再次檢查 session/dirty。
    if (blockSyncReloadForLocalEdits()) return
    window.location.reload()
  }, 850)
})
// 另一個分頁寫入同一份文件時警告（storage 事件只在其他分頁觸發）
window.addEventListener('storage', event => {
  if (event.key === `mindflow.doc.${doc.id}` && event.newValue !== null) {
    showSaveBanner('tab-conflict', '這份文件正被另一個視窗編輯，兩邊同時改會互相覆蓋，建議關閉其中一個。', '#b45309')
  }
})

function syncEventAffectsDocument(event, documentId) {
  const detail = event?.detail
  if (!detail || typeof detail !== 'object') return true
  const ids = detail.changedDocIds || detail.documentIds || detail.docIds || detail.ids
  return Array.isArray(ids) ? ids.includes(documentId) : true
}

function blockSyncReloadForLocalEdits() {
  return protectSyncAppliedReload({
    edit,
    isDirty: () => dirty,
    onConflict: () => {
      // 同步已權威更新 localStorage；本分頁內容留在記憶體，交給既有 CAS 決策橫幅，禁止自動覆蓋。
      window.clearTimeout(saveTimer)
      saveTimer = null
      saveBlocked = true
      // 同步是把這份文件整個刪掉（別台永久刪除）而不是改了它：「載入對方版本」只會開出空白文件、丟掉這裡的修改
      if (localStorage.getItem(`${DOC_KEY_PREFIX}${doc.id}`) === null) {
        showBlockedBanner = showDeletedElsewhereBanner
        showDeletedElsewhereBanner()
        return
      }
      showBlockedBanner = showConflictBanner
      showConflictBanner()
    }
  })
}

function showSyncAppliedToast() {
  let toast = document.querySelector('[data-sync-applied-toast]')
  if (!toast) {
    toast = document.createElement('div')
    toast.className = 'feature-toast sync-applied-toast'
    toast.dataset.syncAppliedToast = 'true'
    toast.setAttribute('role', 'status')
    toast.setAttribute('aria-live', 'polite')
    document.body.append(toast)
  }
  toast.textContent = '已套用雲端更新，正在重新載入文件…'
  toast.hidden = false
}
