/**
 * 演示模式與 C1 面板 command：演示只切換視圖，所有樣式異動仍走可逆 command。
 */
import { registerAction, runAction } from './actions.js'
import { findNode, findNodeContext, structuredCloneSafe, walkNodes } from './model.js'
import {
  buildPresentationPages, clickZone, fitPage, hiddenCount, minReadablePx, openingPages, progressMode, startPageIndex
} from './presentation-steps.js'
import { registerOverlay } from './render.js'
import { getSummaryNodes } from './summary-geometry.js'
import {
  getLineAppearance,
  getTheme,
  withLineAppearance,
  withNodeShape,
  withScopedSpacing
} from './themes.js'

const MENU_HIDE_MS = 4000
const BACKGROUNDS = ['dark', 'doc', 'light']
const BACKGROUND_KEY = 'mindflow.presentation.bg'
const PAGE_BACKGROUND = { dark: [11, 18, 32], light: [255, 255, 255] }
const MARKS = ['is-presentation-visible', 'is-presentation-muted', 'presentation-ink']

export function buildPresentationSteps(root) {
  return buildPresentationPages(root)
}

export function createSummaryStyleCommand(doc, summaryId, patch = {}) {
  const allowed = Object.fromEntries(
    Object.entries(patch).filter(([key, value]) => (
      ['lineColor', 'lineStyle', 'fill'].includes(key) && typeof value === 'string' && value
    ))
  )
  let previous = null
  return {
    description: '設定概要樣式',
    affectedIds: [summaryId],
    do: () => {
      const summary = doc.summaries?.find(item => item.id === summaryId)
      if (!summary || Object.keys(allowed).length === 0) return false
      const next = { ...(summary.style || {}), ...allowed }
      if (JSON.stringify(next) === JSON.stringify(summary.style || {})) return false
      if (!previous) previous = structuredCloneSafe(summary.style || {})
      summary.style = next
      return true
    },
    undo: () => {
      const summary = doc.summaries?.find(item => item.id === summaryId)
      if (summary && previous) summary.style = structuredCloneSafe(previous)
    }
  }
}

export function initPresentation(ctx) {
  ensurePresentationStylesheet()
  registerC1PanelActions(ctx)

  const controller = new PresentationController(ctx)
  ctx.manager.isLocked = () => controller.active
  registerAction('presentation', () => controller.enter())
  registerAction('presentFromContext', event => controller.enter({
    startId: event?.target?.closest?.('.mind-node')?.dataset.nodeId || ctx.selection.primaryId
  }))
  mountStartMenu(ctx, controller)
  return controller
}

export class PresentationController {
  constructor(ctx) {
    this.ctx = ctx
    this.steps = []
    this.index = 0
    this.active = false
    this.restore = null
    this.contextNodeId = null
    this.enteredFullscreen = false
    this.background = readBackground()
    this.press = null
    this.overlay = createPresentationOverlay()
    this.progress = this.overlay.querySelector('[data-presentation-progress]')
    this.menu = this.overlay.querySelector('[data-presentation-menu]')
    this.note = this.overlay.querySelector('[data-presentation-note]')
    this.card = this.overlay.querySelector('[data-presentation-card]')
    this.slide = this.overlay.querySelector('[data-presentation-slide]')
    this.handleKeydown = event => this.onKeydown(event)
    this.handleClick = event => this.onCanvasClick(event)
    this.handleContextMenu = event => this.onContextMenu(event)
    this.handleResize = () => this.queueRefresh()
    this.handleFullscreenChange = () => {
      if (this.active && this.enteredFullscreen && !document.fullscreenElement) this.exit({ leaveFullscreen: false })
    }
    this.bindOverlay()
    this.guardDocument()
    // 重畫會換掉整批節點元素（同步套用、復原等）：演示中要重新分頁、重新上亮暗
    registerOverlay(() => { if (this.active) this.queueRefresh() })
  }

  bindOverlay() {
    this.menu.addEventListener('click', event => {
      const action = event.target.closest('[data-presentation-action]')?.dataset.presentationAction
      if (!action) return
      event.stopPropagation()
      this.hideMenu()
      if (action === 'from-current') this.startFromCurrentNode()
      if (action === 'start') this.show(0)
      if (action === 'end') this.show(this.steps.length - 1)
      if (action === 'background') this.nextBackground()
      if (action === 'exit') this.exit()
    })
    this.progress.addEventListener('click', event => {
      const dot = event.target.closest('[data-presentation-step]')
      if (!dot) return
      event.stopPropagation()
      this.show(Number(dot.dataset.presentationStep))
    })
    this.card.addEventListener('click', () => { this.card.hidden = true })
    // 標題頁、總覽頁蓋在畫布上面：點左右半邊、右鍵照畫布的規則
    this.slide.addEventListener('click', event => {
      const cell = event.target.closest('[data-presentation-branch]')
      if (!cell) return this.onCanvasClick(event)
      event.stopPropagation()
      this.hideMenu()
      this.show(startPageIndex(this.steps, this.ctx.doc.root, cell.dataset.presentationBranch))
    })
    this.slide.addEventListener('contextmenu', this.handleContextMenu)
  }

  // 演示只能看：節點上的按壓、雙擊、貼上都不得往下傳給拖曳／編輯／觸控手勢。
  // 掛在 window capture，且早於 touch.js 註冊，才攔得到手指。
  guardDocument() {
    window.addEventListener('pointerdown', event => {
      if (!this.active) return
      this.press = { x: event.clientX, y: event.clientY, type: event.pointerType }
      if (event.target.closest?.('#canvas .mind-node, #canvas .summary-node, #canvas .relation-overlay, #canvas .summary-bracket')) {
        event.stopImmediatePropagation()
      }
    }, true)
    for (const type of ['dblclick', 'paste', 'cut', 'drop']) {
      window.addEventListener(type, event => {
        if (!this.active) return
        event.preventDefault()
        event.stopImmediatePropagation()
      }, true)
    }
  }

  enter({ startId = null, onlyId = null } = {}) {
    if (this.active) return false
    if (!this.ctx.doc.root) return false
    if (document.body.classList.contains('is-c1-focus-mode')) runAction('focus')
    runAction('cancelExport')
    const { canvas } = this.ctx.elements
    // 打到一半的字要在鎖住文件之前收下（畫布、大綱、備註、檔名）
    this.ctx.settleInputs?.()
    document.activeElement?.blur?.()
    this.restore = {
      view: this.ctx.viewport.getState(),
      selected: this.ctx.selection.getSelectedIds(),
      overlay: this.ctx.featureState?.selectedOverlay || null,
      canvasHidden: canvas.hidden
    }
    this.active = true
    this.index = 0
    this.onlyId = onlyId
    document.body.classList.add('is-presentation-mode')
    document.body.dataset.presentationBg = this.background
    canvas.hidden = false
    this.overlay.hidden = false
    // 選取框、調寬把手、控制點都跟著選取走：清掉選取再重畫
    this.ctx.selection.clear()
    if (this.ctx.featureState) this.ctx.featureState.selectedOverlay = null
    this.ctx.renderAll()
    this.ctx.viewport.setView(this.restore.view)
    this.steps = this.buildPages()
    if (this.steps.length === 0) {
      this.exit()
      return false
    }
    this.renderProgress()
    this.bindRuntimeEvents()
    this.show(startId ? startPageIndex(this.steps, this.ctx.doc.root, startId) : 0)

    const request = document.documentElement.requestFullscreen?.()
    Promise.resolve(request).then(() => {
      this.enteredFullscreen = Boolean(document.fullscreenElement)
    }).catch(() => {
      // 瀏覽器拒絕全螢幕時仍保留可用的頁內演示。
      this.enteredFullscreen = false
    })
    return true
  }

  exit({ leaveFullscreen = true } = {}) {
    if (this.active) runAction('cancelExport')
    if (!this.active) return false
    this.active = false
    this.unbindRuntimeEvents()
    this.hideMenu()
    this.card.hidden = true
    this.overlay.hidden = true
    this.slide.hidden = true
    this.slide.replaceChildren()
    const { canvas } = this.ctx.elements
    for (const element of canvas.querySelectorAll(MARKS.map(mark => `.${mark}`).join(','))) element.classList.remove(...MARKS)
    const { view, selected, overlay, canvasHidden } = this.restore
    // 還在演示模式的 class 底下還原選取，畫布才不會自己平移過去
    this.ctx.selection.set(selected)
    if (this.ctx.featureState) this.ctx.featureState.selectedOverlay = overlay
    this.ctx.renderAll()
    document.body.classList.remove('is-presentation-mode')
    delete document.body.dataset.presentationBg
    canvas.hidden = canvasHidden
    this.ctx.viewport.setView(view)
    if (leaveFullscreen && this.enteredFullscreen && document.fullscreenElement) {
      Promise.resolve(document.exitFullscreen?.()).catch(() => {})
    }
    this.enteredFullscreen = false
    return true
  }

  bindRuntimeEvents() {
    document.addEventListener('keydown', this.handleKeydown, true)
    this.ctx.elements.canvas.addEventListener('click', this.handleClick, true)
    this.ctx.elements.canvas.addEventListener('contextmenu', this.handleContextMenu, true)
    document.addEventListener('fullscreenchange', this.handleFullscreenChange)
    window.addEventListener('resize', this.handleResize)
  }

  unbindRuntimeEvents() {
    document.removeEventListener('keydown', this.handleKeydown, true)
    this.ctx.elements.canvas.removeEventListener('click', this.handleClick, true)
    this.ctx.elements.canvas.removeEventListener('contextmenu', this.handleContextMenu, true)
    document.removeEventListener('fullscreenchange', this.handleFullscreenChange)
    window.removeEventListener('resize', this.handleResize)
  }

  onKeydown(event) {
    if (!this.active) return
    const consume = () => {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    if (event.key === 'Escape') {
      consume()
      this.exit()
      return
    }
    // 焦點在演示工具列的按鈕上：Enter／空白鍵是按那顆按鈕
    if ((event.key === 'Enter' || event.key === ' ') && event.target?.closest?.('.presentation-ui button')) {
      event.stopImmediatePropagation()
      return
    }
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown' || event.key === ' ' || event.key === 'Enter') {
      consume()
      this.next()
      return
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      consume()
      this.previous()
      return
    }
    // 總覽頁要能用 Tab 走到每一格
    if (event.key === 'Tab' && this.steps[this.index]?.kind === 'overview') {
      event.stopImmediatePropagation()
      return
    }
    // 其餘按鍵不得傳給編輯快捷鍵；瀏覽器自己的功能鍵照舊（不擋預設行為）
    event.stopImmediatePropagation()
    if (event.key === 'Tab' || ((event.ctrlKey || event.metaKey) && /^[asp]$/i.test(event.key))) event.preventDefault()
  }

  onCanvasClick(event) {
    if (!this.active) return
    // 連結照常開啟
    if (event.target.closest?.('a.node-link')) return
    event.preventDefault()
    event.stopImmediatePropagation()
    const press = this.press
    if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) return
    if (event.target.closest?.('.node-attachment-button')) {
      const node = findNode(this.ctx.doc.root, event.target.closest('.mind-node')?.dataset.nodeId)
      this.card.textContent = node?.notes || ''
      this.card.hidden = !node?.notes
      return
    }
    if (!this.card.hidden) {
      this.card.hidden = true
      return
    }
    const phone = press?.type === 'touch' || window.innerWidth < 768
    const zone = clickZone({ x: event.clientX, width: window.innerWidth, phone })
    const menuOpen = !this.menu.hidden
    this.hideMenu()
    // 右鍵選單開著時，點外面只是關掉它
    if (menuOpen && (!phone || zone === 'menu')) return
    if (zone === 'menu') this.showMenu()
    else if (zone === 'next') this.next()
    else this.previous()
  }

  onContextMenu(event) {
    if (!this.active) return
    event.preventDefault()
    event.stopImmediatePropagation()
    this.contextNodeId = event.target.closest('.mind-node')?.dataset.nodeId || this.steps[this.index]?.branchId
    this.showMenu({ x: event.clientX, y: event.clientY })
  }

  // 沒給座標＝底部工具列（幾秒沒動作自己收起）；有座標＝右鍵選單
  showMenu(at = null) {
    clearTimeout(this.menuTimer)
    this.menu.classList.toggle('is-bar', !at)
    this.menu.hidden = false
    this.menu.style.left = at ? `${Math.min(window.innerWidth - 210, Math.max(12, at.x))}px` : ''
    this.menu.style.top = at ? `${Math.max(12, Math.min(window.innerHeight - this.menu.offsetHeight - 12, at.y))}px` : ''
    if (!at) this.menuTimer = setTimeout(() => this.hideMenu(), MENU_HIDE_MS)
  }

  hideMenu() {
    clearTimeout(this.menuTimer)
    if (this.menu) this.menu.hidden = true
  }

  next() {
    if (this.index < this.steps.length - 1) this.show(this.index + 1)
  }

  previous() {
    if (this.index > 0) this.show(this.index - 1)
  }

  startFromCurrentNode() {
    this.show(startPageIndex(this.steps, this.ctx.doc.root, this.contextNodeId))
  }

  nextBackground() {
    this.background = BACKGROUNDS[(BACKGROUNDS.indexOf(this.background) + 1) % BACKGROUNDS.length]
    document.body.dataset.presentationBg = this.background
    try { localStorage.setItem(BACKGROUND_KEY, this.background) } catch { /* 存不了就只管這一次 */ }
    this.show(this.index)
  }

  queueRefresh() {
    if (this.refreshQueued) return
    this.refreshQueued = true
    // 等所有 overlay 畫完（概要、關聯線、圖片）再量
    requestAnimationFrame(() => {
      this.refreshQueued = false
      if (!this.active) return
      const current = this.steps[this.index]
      this.steps = this.buildPages()
      if (current?.kind) {
        this.renderProgress()
        this.show(this.steps.findIndex(step => step.kind === current.kind))
        return
      }
      const holds = step => step.branchId === current?.branchId && step.ids.includes(current.ids.at(-1))
      const exact = this.steps.findIndex(step => holds(step) && step.part === current.part)
      const same = exact >= 0 ? exact : this.steps.findIndex(holds)
      this.renderProgress()
      this.show(same >= 0 ? same : startPageIndex(this.steps, this.ctx.doc.root, current?.branchId))
    })
  }

  buildPages() {
    this.scene = this.measureScene()
    const minPx = minReadablePx(window.innerWidth)
    const view = this.viewSize()
    const positions = this.ctx.getPositions()
    const pages = buildPresentationPages(this.ctx.doc.root, {
      onlyId: this.onlyId,
      fits: ids => {
        const { bounds, font } = this.pageBox(ids)
        return !bounds || fitPage(bounds, view).zoom * font >= minPx
      },
      order: nodes => orderOnScreen(nodes, positions)
    })
    const sliced = pages.flatMap(page => this.slicePage(page, view, minPx))
    // 只演示某個分支時不放標題頁
    return this.onlyId || !sliced.length ? sliced : [...openingPages(this.ctx.doc), ...sliced]
  }

  // 一個節點就比畫面高（字縮到看得清楚的最小值也放不下）：同一個節點分幾頁，由上往下看
  slicePage(page, view, minPx) {
    if (page.ids.length !== 1) return [page]
    const { bounds, font } = this.pageBox(page.ids)
    if (!bounds || fitPage(bounds, view).zoom * font >= minPx) return [page]
    const { width, height, insets } = view
    const readable = minPx / font
    const zoom = Math.max(readable, Math.min(1, (width - insets.left - insets.right) / (bounds.maxX - bounds.minX)))
    const shown = (height - insets.top - insets.bottom) / zoom
    const rest = bounds.maxY - bounds.minY - shown
    if (rest <= 0) return [page]
    // 相鄰兩頁重疊一成五，讀到一半的那一行接得上
    const count = Math.ceil(rest / (shown * 0.85)) + 1
    return Array.from({ length: count }, (_, part) => ({
      ...page,
      part,
      label: `${page.label.slice(0, 20)}（${part + 1}／${count}）`,
      view: {
        zoom,
        panX: insets.left + (width - insets.left - insets.right) / 2 - (bounds.minX + bounds.maxX) / 2 * zoom,
        panY: insets.top - (bounds.minY + rest * part / (count - 1)) * zoom
      }
    }))
  }

  viewSize() {
    const { canvas } = this.ctx.elements
    const insets = window.innerWidth < 768
      ? { top: 16, right: 10, bottom: 68, left: 10 }
      : { top: 32, right: 40, bottom: 76, left: 40 }
    return { width: canvas.clientWidth, height: canvas.clientHeight, insets }
  }

  // 每個節點的最小字級，以及概要、關聯線佔的位置（世界座標）
  measureScene() {
    const { nodesLayer, svgLayer } = this.ctx.elements
    const fonts = new Map()
    // 文字比排版給的框還高的節點（排版高度有上限）：實際佔到的上下範圍
    const tall = new Map()
    const positions = this.ctx.getPositions()
    const toWorld = element => {
      const rect = element.getBoundingClientRect()
      const from = this.ctx.viewport.screenToWorld(rect.left, rect.top)
      const to = this.ctx.viewport.screenToWorld(rect.right, rect.bottom)
      return { minX: from.x, minY: from.y, maxX: to.x, maxY: to.y }
    }
    for (const element of nodesLayer.querySelectorAll('.mind-node')) {
      const id = element.dataset.nodeId
      fonts.set(id, smallestFont(element))
      const text = element.querySelector('.mind-node__text')
      const position = positions.get(id)
      if (!text || !position || text.offsetHeight <= position.h) continue
      const { minY, maxY } = toWorld(text)
      tall.set(id, { minY, maxY })
    }
    const extras = []
    for (const summary of this.ctx.doc.summaries || []) {
      const parent = findNode(this.ctx.doc.root, summary.parentId)
      const ids = parent ? getSummaryNodes(summary, parent, this.ctx.doc.layout, positions).map(node => node.id) : []
      const label = nodesLayer.querySelector(`[data-summary-node="${CSS.escape(summary.id)}"]`)
      const bracket = svgLayer.querySelector(`[data-summary-id="${CSS.escape(summary.id)}"]`)
      if (ids.length && label && bracket) extras.push({ key: summary.id, ids, rects: [toWorld(label), toWorld(bracket)], font: smallestFont(label) })
    }
    for (const relation of this.ctx.doc.relations || []) {
      const group = svgLayer.querySelector(`.relation-overlay[data-relation-id="${CSS.escape(relation.id)}"]`)
      if (!group) continue
      const text = group.querySelector('.relation-label text')
      extras.push({ ids: [relation.fromId, relation.toId], rects: [toWorld(group)], font: text ? parseFloat(getComputedStyle(text).fontSize) : Infinity })
    }
    return { fonts, tall, extras }
  }

  pageBox(ids) {
    const wanted = new Set(ids)
    const positions = this.ctx.getPositions()
    const rects = []
    let font = Infinity
    for (const id of ids) {
      const position = positions.get(id)
      if (!position) continue
      const tall = this.scene.tall.get(id)
      rects.push({ minX: position.x, minY: tall?.minY ?? position.y, maxX: position.x + position.w, maxY: tall?.maxY ?? position.y + position.h })
      font = Math.min(font, this.scene.fonts.get(id) ?? Infinity)
    }
    for (const extra of this.scene.extras) {
      if (!extra.ids.every(id => wanted.has(id))) continue
      rects.push(...extra.rects)
      font = Math.min(font, extra.font)
    }
    if (rects.length === 0) return { bounds: null, font }
    return {
      bounds: {
        minX: Math.min(...rects.map(rect => rect.minX)),
        minY: Math.min(...rects.map(rect => rect.minY)),
        maxX: Math.max(...rects.map(rect => rect.maxX)),
        maxY: Math.max(...rects.map(rect => rect.maxY))
      },
      font
    }
  }

  show(index) {
    if (!this.active || this.steps.length === 0) return
    this.index = Math.max(0, Math.min(this.steps.length - 1, Number(index) || 0))
    const step = this.steps[this.index]
    this.card.hidden = true
    this.highlight(new Set(step.ids))
    this.showSlide(step)
    this.updateProgress()
    const hidden = hiddenCount(this.ctx.doc.root, step.ids)
    this.note.hidden = hidden === 0
    this.note.textContent = hidden ? `這裡還有 ${hidden} 個收起來的節點` : ''
    requestAnimationFrame(() => {
      if (!this.active || this.steps[this.index] !== step) return
      const { bounds } = this.pageBox(step.ids)
      if (bounds) this.ctx.viewport.setView(step.view || fitPage(bounds, this.viewSize()))
    })
  }

  // 標題頁、總覽頁：蓋在畫布上的一張紙；其他頁收起來
  showSlide(step) {
    const { canvas } = this.ctx.elements
    this.slide.hidden = !step.kind
    if (!step.kind) return this.slide.replaceChildren()
    this.slide.style.background = this.background === 'doc' ? getComputedStyle(canvas).backgroundColor : ''
    const make = (tag, className, text) => {
      const element = document.createElement(tag)
      element.className = className
      element.textContent = text
      return element
    }
    if (step.kind === 'title') {
      this.slide.replaceChildren(make('h1', 'presentation-slide__title', step.title), make('p', 'presentation-slide__date', step.date))
      return
    }
    const grid = make('div', 'presentation-slide__grid', '')
    // 電腦上盡量排成接近正方形，手機的欄數由 CSS 決定
    grid.style.setProperty('--columns', String(Math.min(4, Math.ceil(Math.sqrt(step.cells.length)))))
    grid.append(...step.cells.map(cell => {
      const button = make('button', 'presentation-slide__cell', cell.text)
      button.type = 'button'
      button.dataset.presentationBranch = cell.id
      return button
    }))
    this.slide.replaceChildren(grid)
  }

  highlight(visible) {
    const { canvas, nodesLayer, svgLayer } = this.ctx.elements
    const mark = (element, on) => {
      element.classList.toggle('is-presentation-visible', on)
      element.classList.toggle('is-presentation-muted', !on)
    }
    const parents = new Map()
    walkNodes(this.ctx.doc.root, (node, parent) => { if (parent) parents.set(node.id, parent.id) })
    for (const element of nodesLayer.querySelectorAll('.mind-node')) mark(element, visible.has(element.dataset.nodeId))
    for (const path of svgLayer.querySelectorAll('.connection-path')) {
      mark(path, visible.has(path.dataset.childId) && visible.has(parents.get(path.dataset.childId)))
    }
    for (const summary of this.ctx.doc.summaries || []) {
      const covered = this.scene?.extras.find(item => item.key === summary.id)?.ids
      const on = Boolean(covered?.every(id => visible.has(id)))
      for (const element of canvas.querySelectorAll(`[data-summary-id="${CSS.escape(summary.id)}"], [data-summary-node="${CSS.escape(summary.id)}"]`)) mark(element, on)
    }
    for (const relation of this.ctx.doc.relations || []) {
      const on = visible.has(relation.fromId) && visible.has(relation.toId)
      for (const element of svgLayer.querySelectorAll(`.relation-overlay[data-relation-id="${CSS.escape(relation.id)}"]`)) mark(element, on)
    }
    this.applyInk()
  }

  // 主題的字色是配淺色畫布的：沒有底色的節點在演示背景上看不清楚時，換成看得清楚的顏色
  applyInk() {
    const { canvas, nodesLayer } = this.ctx.elements
    const background = PAGE_BACKGROUND[this.background] || parseColor(getComputedStyle(canvas).backgroundColor)
    const ink = luminance(background) < 0.4 ? '#f8fafc' : '#111827'
    document.body.style.setProperty('--presentation-ink', ink)
    for (const element of nodesLayer.querySelectorAll('.presentation-ink')) element.classList.remove('presentation-ink')
    for (const node of nodesLayer.querySelectorAll('.mind-node')) {
      const fill = parseColor(getComputedStyle(node).backgroundColor)
      if (fill[3] > 0.5) continue
      for (const element of [node, ...node.querySelectorAll('.mind-node__text, .mind-node__text *')]) {
        const style = getComputedStyle(element)
        if (parseColor(style.backgroundColor)[3] > 0.5 && element !== node) continue
        if (contrast(parseColor(style.color), background) < 4.5) element.classList.add('presentation-ink')
      }
    }
  }

  renderProgress() {
    if (progressMode(this.steps.length) === 'bar') {
      const count = document.createElement('span')
      count.dataset.presentationCount = 'true'
      const bar = document.createElement('span')
      bar.className = 'presentation-bar'
      bar.append(document.createElement('i'))
      this.progress.replaceChildren(count, bar)
      return
    }
    this.progress.replaceChildren(...this.steps.map((step, index) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.dataset.presentationStep = String(index)
      button.title = step.label
      button.setAttribute('aria-label', `第 ${index + 1} 步：${step.label}`)
      return button
    }))
  }

  updateProgress() {
    this.progress.querySelectorAll('[data-presentation-step]').forEach((dot, dotIndex) => {
      dot.classList.toggle('is-active', dotIndex === this.index)
      dot.setAttribute('aria-current', dotIndex === this.index ? 'step' : 'false')
    })
    const count = this.progress.querySelector('[data-presentation-count]')
    if (!count) return
    count.textContent = `${this.index + 1}／${this.steps.length}`
    this.progress.querySelector('.presentation-bar i').style.width = `${(this.index + 1) / this.steps.length * 100}%`
  }
}

// 演示鈕旁的小三角：從頭／從選取的節點／只演示選取的分支
function mountStartMenu(ctx, controller) {
  const trigger = document.querySelector('#presentation-menu-button')
  if (!trigger) return
  const menu = document.createElement('div')
  menu.className = 'presentation-start-menu'
  menu.setAttribute('role', 'menu')
  menu.hidden = true
  const reason = document.createElement('p')
  reason.textContent = '後兩項要先選一個節點'
  const items = [
    ['從頭開始', false, () => controller.enter()],
    ['從選取的節點開始', true, id => controller.enter({ startId: id })],
    ['只演示選取的分支', true, id => controller.enter({ onlyId: id })]
  ].map(([label, needsNode, run]) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.setAttribute('role', 'menuitem')
    button.textContent = label
    button.addEventListener('click', () => {
      const id = ctx.selection.primaryId
      close()
      run(id)
    })
    return { button, needsNode }
  })
  menu.append(...items.map(item => item.button), reason)
  document.body.append(menu)

  function close() {
    menu.hidden = true
    trigger.setAttribute('aria-expanded', 'false')
  }
  trigger.setAttribute('aria-haspopup', 'menu')
  trigger.setAttribute('aria-expanded', 'false')
  trigger.addEventListener('click', () => {
    if (!menu.hidden) return close()
    const missing = !ctx.selection.primaryId
    for (const { button, needsNode } of items) button.disabled = needsNode && missing
    reason.hidden = !missing
    menu.hidden = false
    trigger.setAttribute('aria-expanded', 'true')
    const anchor = trigger.getBoundingClientRect()
    menu.style.top = `${anchor.bottom + 8}px`
    menu.style.left = `${Math.max(8, Math.min(window.innerWidth - menu.offsetWidth - 8, anchor.right - menu.offsetWidth))}px`
    items[0].button.focus({ preventScroll: true })
  })
  document.addEventListener('pointerdown', event => {
    if (!menu.hidden && !menu.contains(event.target) && event.target !== trigger) close()
  }, true)
  window.addEventListener('keydown', event => {
    if (menu.hidden || event.key !== 'Escape') return
    event.preventDefault()
    event.stopImmediatePropagation()
    close()
    trigger.focus()
  }, true)
}

function registerC1PanelActions(ctx) {
  const spacingPreviews = new Map()

  registerAction('setNodeShape', shape => mutateSelectedStyles(ctx, '設定節點形狀', node => {
    node.style.shape = withNodeShape(node.style.shape || '', shape)
  }))

  // 覆寫舊 action，避免只改線型時把主題的 lineShape 寫死在節點 token。
  registerAction('setLineStyle', (config = {}) => mutateSelectedStyles(ctx, '設定連接線樣式', (node, context) => {
    const selectedTheme = getTheme(ctx.doc.themeId)
    const current = getLineAppearance(node, context.semanticDepth ?? context.depth, selectedTheme)
    const shapeExplicit = Object.hasOwn(config, 'shape')
    const nextStyle = config.style || current.style
    const nextShape = shapeExplicit ? config.shape : current.shape
    node.style.lineStyle = withLineAppearance(node.style.lineStyle || '', {
      lineStyle: nextStyle,
      lineShape: nextShape,
      themeShape: selectedTheme.lineShape,
      shapeExplicit,
      styleExplicit: Object.hasOwn(config, 'style')
    })
  }))

  registerAction('applySummaryStyle', patch => {
    const selected = runAction('getSelectedOverlay')
    return selected?.type === 'summary'
      ? ctx.manager.execute(createSummaryStyleCommand(ctx.doc, selected.id, patch))
      : false
  })

  registerAction('previewScopedSpacing', (key, patch = {}) => {
    const id = ctx.selection.primaryId
    const node = findNode(ctx.doc.root, id)
    if (!node) return false
    const sessionKey = `${id}:${key}`
    if (!spacingPreviews.has(sessionKey)) spacingPreviews.set(sessionKey, node.style.lineStyle)
    node.style.lineStyle = withScopedSpacing(node.style.lineStyle || '', patch)
    ctx.manager.preview()
    return true
  })

  registerAction('commitScopedSpacing', (key, patch = {}) => {
    const id = ctx.selection.primaryId
    const node = findNode(ctx.doc.root, id)
    if (!node) return false
    const sessionKey = `${id}:${key}`
    if (spacingPreviews.has(sessionKey)) {
      const previous = spacingPreviews.get(sessionKey)
      if (previous === undefined) delete node.style.lineStyle
      else node.style.lineStyle = previous
      spacingPreviews.delete(sessionKey)
    }
    return ctx.manager.execute(setScopedSpacingCommand(ctx.doc, id, patch))
  })
}

function setScopedSpacingCommand(doc, nodeId, patch) {
  let previous
  return {
    description: '設定選取子樹間距',
    affectedIds: [nodeId],
    do: () => {
      const node = findNode(doc.root, nodeId)
      if (!node) return false
      if (previous === undefined) previous = node.style.lineStyle
      const next = withScopedSpacing(node.style.lineStyle || '', patch)
      if (next === node.style.lineStyle) return false
      node.style.lineStyle = next
      return true
    },
    undo: () => {
      const node = findNode(doc.root, nodeId)
      if (!node) return
      if (previous === undefined) delete node.style.lineStyle
      else node.style.lineStyle = previous
    }
  }
}

function mutateSelectedStyles(ctx, description, mutate) {
  const ids = ctx.selection.getSelectedIds()
  if (ids.length === 0) return false
  let previous = null
  return ctx.manager.execute({
    description,
    affectedIds: ids.slice(),
    do: () => {
      const records = ids.map(id => findNodeContext(ctx.doc.root, id)).filter(Boolean)
      if (records.length === 0) return false
      if (!previous) previous = records.map(record => ({ id: record.node.id, style: structuredCloneSafe(record.node.style) }))
      const before = records.map(record => JSON.stringify(record.node.style))
      records.forEach(record => mutate(record.node, record))
      return records.some((record, index) => JSON.stringify(record.node.style) !== before[index])
    },
    undo: () => {
      for (const record of previous || []) {
        const node = findNode(ctx.doc.root, record.id)
        if (node) node.style = structuredCloneSafe(record.style)
      }
    }
  })
}

function createPresentationOverlay() {
  const overlay = document.createElement('div')
  overlay.className = 'presentation-ui'
  overlay.hidden = true
  overlay.innerHTML = `
    <div class="presentation-slide" data-presentation-slide hidden></div>
    <div class="presentation-note" data-presentation-note hidden></div>
    <div class="presentation-card" data-presentation-card hidden></div>
    <nav class="presentation-progress" data-presentation-progress aria-label="演示進度"></nav>
    <div class="presentation-menu" data-presentation-menu hidden>
      <button type="button" data-presentation-action="from-current">從當前節點開始</button>
      <button type="button" data-presentation-action="start">從頭</button>
      <button type="button" data-presentation-action="end">最後</button>
      <button type="button" data-presentation-action="background">換背景</button>
      <button type="button" data-presentation-action="exit">離開</button>
    </div>`
  document.body.append(overlay)
  return overlay
}

function readBackground() {
  try {
    const saved = localStorage.getItem(BACKGROUND_KEY)
    return BACKGROUNDS.includes(saved) ? saved : BACKGROUNDS[0]
  } catch {
    return BACKGROUNDS[0]
  }
}

// 切頁時讓畫面上相鄰的節點排在一起：先分左右，再照主要排列方向
function orderOnScreen(nodes, positions) {
  const at = node => positions.get(node.id) || { x: 0, y: 0, side: '' }
  const spread = key => {
    const values = nodes.map(node => at(node)[key])
    return Math.max(...values) - Math.min(...values)
  }
  const [main, cross] = spread('y') >= spread('x') ? ['y', 'x'] : ['x', 'y']
  return [...nodes].sort((a, b) => String(at(a).side).localeCompare(String(at(b).side))
    || at(a)[main] - at(b)[main] || at(a)[cross] - at(b)[cross])
}

// 公式的上下標本來就小，不拿來當「看不看得清楚」的依據
function smallestFont(element) {
  const host = element.querySelector('.mind-node__text') || element
  const texts = [host, ...host.querySelectorAll('*')].filter(item => !item.closest('.phasec-formula'))
  const sizes = texts.map(item => parseFloat(getComputedStyle(item).fontSize)).filter(size => size > 0)
  return sizes.length ? Math.min(...sizes) : parseFloat(getComputedStyle(element).fontSize) || 13
}

function parseColor(value) {
  const [r = 0, g = 0, b = 0, a = 1] = String(value).match(/[\d.]+/g)?.map(Number) || [0, 0, 0, 0]
  return [r, g, b, a]
}

function luminance(color) {
  return color.slice(0, 3)
    .map(value => (value / 255 <= 0.03928 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4))
    .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0)
}

function contrast(first, second) {
  const [high, low] = [luminance(first), luminance(second)].sort((a, b) => b - a)
  return (high + 0.05) / (low + 0.05)
}

function ensurePresentationStylesheet() {
  if (document.querySelector('link[data-c1-presentation]')) return
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = new URL('../../css/presentation.css', import.meta.url).href
  link.dataset.c1Presentation = 'true'
  document.head.append(link)
}
