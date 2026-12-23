/**
 * 畫布 pan / zoom / fit 控制；座標以 canvas 左上角為視口原點。
 */
import { isImeKey } from '../ime.js'
import { getLayoutBounds } from './layout.js'
import { isTextPress } from './text-press.js'

const MIN_ZOOM = 0.2
const OPEN_MIN_ZOOM = 0.7
const MAX_ZOOM = 4
const REVEAL_MS = 160
const ZOOM_SETTLE_MS = 120

// 讓 rect（世界座標）進到可視範圍所需的最少平移；本來就看得到就原樣回傳。
export function computeRevealPan({ panX, panY, zoom }, rect, size, margin) {
  const axis = (pan, start, length, total, before, after) => {
    const screenStart = pan + start * zoom
    const screenLength = length * zoom
    const max = total - after - screenLength
    // 比可視範圍還大：對齊開頭。
    if (screenStart < before || max < before) return pan + before - screenStart
    if (screenStart > max) return pan + max - screenStart
    return pan
  }
  return {
    panX: axis(panX, rect.x, rect.w, size.width, margin.left, margin.right),
    panY: axis(panY, rect.y, rect.h, size.height, margin.top, margin.bottom)
  }
}

export class ViewportController {
  constructor({ canvas, world, zoomDisplay, onChange = () => {}, getInsets = null }) {
    this.canvas = canvas
    this.world = world
    this.zoomDisplay = zoomDisplay
    this.onChange = onChange
    // 回傳畫布四邊被工具列、縮放列、側欄蓋住多少；回傳 null＝照整個畫布算。
    this.getInsets = getInsets
    this.panX = 0
    this.panY = 0
    this.zoom = 1
    this.listeners = new Set()
    this.spacePressed = false
    this.spaceKeyPressed = false
    this.handToolActive = false
    this.initialPlacementDone = false
    this.drag = null
    this.bindEvents()
    this.mountHandTool()
    this.apply()
  }

  bindEvents() {
    this.canvas.addEventListener('wheel', event => this.handleWheel(event), { passive: false })
    // capture 先於節點拖曳；手形模式才能可靠地把節點上的左鍵改成平移。
    this.canvas.addEventListener('pointerdown', event => this.handlePointerDown(event), true)
    this.canvas.addEventListener('click', event => {
      if (!this.spacePressed || presenting() || event.target.closest?.('.zoom-controls')) return
      event.preventDefault()
      event.stopImmediatePropagation()
    }, true)
    this.canvas.addEventListener('contextmenu', event => { if (!isTextPress(event)) event.preventDefault() })
    window.addEventListener('keydown', event => {
      if (event.code !== 'Space' || event.repeat || isImeKey(event)) return
      // 預備輸入中的節點文字是 contenteditable，語意仍是「選取」：按住空白鍵一樣能平移
      if (isEditableTarget(event.target) && !event.target.closest('.mind-node.is-armed')) return
      // Space 在有明確編輯目標時屬於「編輯」快捷鍵（放開才生效）；不能 preventDefault，
      // 否則 KeyboardController 會把它視為已處理而 no-op。
      const hasEditableSelection = this.canvas.querySelector(
        '.mind-node.is-selected, .relation-overlay.is-selected, .summary-node.is-selected'
      )
      // 焦點在按鈕上時空白鍵一律是按按鈕，跟有沒有選節點無關
      if (event.target.closest?.('button, [role="button"]')) return
      this.spaceKeyPressed = true
      this.updatePanMode()
      if (!hasEditableSelection) event.preventDefault()
    })
    window.addEventListener('keyup', event => {
      if (event.code !== 'Space') return
      this.spaceKeyPressed = false
      this.updatePanMode()
    })
    window.addEventListener('blur', () => {
      this.spaceKeyPressed = false
      this.updatePanMode()
    })
  }

  handleWheel(event) {
    event.preventDefault()
    if (event.ctrlKey) {
      const rect = this.canvas.getBoundingClientRect()
      const anchor = { x: event.clientX - rect.left, y: event.clientY - rect.top }
      const factor = Math.exp(-event.deltaY * 0.002)
      this.setZoom(this.zoom * factor, anchor)
      return
    }

    if (event.shiftKey) this.panX -= event.deltaY || event.deltaX
    else {
      this.panX -= event.deltaX
      this.panY -= event.deltaY
    }
    this.apply()
  }

  handlePointerDown(event) {
    // 左鍵與中鍵：右鍵交給框選/右鍵選單流程，避免干擾。
    const middle = event.button === 1
    if (event.button !== 0 && !middle) return
    // 官方操作是直接拖曳空白平移；Ctrl/Meta+拖曳保留給框選。
    if (event.target.closest?.('.zoom-controls, .minimap-panel, .node-toolbar')) return
    // overlay 的拖曳把手（概要邊界、關聯線控制點／端點）也算互動元件：這個 listener 是 capture 階段、
    // 比把手自己的 pointerdown 先跑，把手的 stopPropagation 擋不住它；若在這裡起平移，畫布會跟著指標走、
    // 指標的世界座標永遠不變，把手就「拖不動」。
    const interactive = event.target.closest?.('.mind-node, button, input, select, textarea, [contenteditable="true"], .summary-boundary, .relation-control, .relation-endpoint, .relation-overlay, .summary-bracket')
    // 中鍵和空白鍵一樣：按在節點上也是平移；演示中手形工具讓位給翻頁點擊
    const forcedPan = middle || (this.spacePressed && !presenting())
    const shouldPan = forcedPan || (!event.ctrlKey && !event.metaKey && !interactive)
    if (!shouldPan) return
    // 重入守衛：第二個 pointer（觸控雙指）不得覆蓋進行中的拖曳，否則舊的 window listener 永遠拆不掉
    if (this.drag) return
    event.preventDefault()
    if (forcedPan) event.stopImmediatePropagation()
    this.drag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      panX: this.panX,
      panY: this.panY
    }
    this.canvas.classList.add('is-panning')
    this.canvas.setPointerCapture?.(event.pointerId)

    const move = moveEvent => {
      if (!this.drag || moveEvent.pointerId !== this.drag.pointerId) return
      this.panX = this.drag.panX + moveEvent.clientX - this.drag.startX
      this.panY = this.drag.panY + moveEvent.clientY - this.drag.startY
      this.apply()
    }
    const end = endEvent => {
      if (!this.drag || endEvent.pointerId !== this.drag.pointerId) return
      this.drag = null
      this.canvas.classList.remove('is-panning')
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
  }

  mountHandTool() {
    const controls = this.canvas.querySelector('.zoom-controls')
    if (!controls || controls.querySelector('[data-hand-tool]')) return
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'zoom-button hand-tool-button'
    button.dataset.handTool = 'true'
    button.textContent = '✋'
    button.title = '手形工具'
    button.setAttribute('aria-label', '手形工具：拖曳任意位置平移畫布')
    button.setAttribute('aria-pressed', 'false')
    button.addEventListener('click', () => this.setHandTool(!this.handToolActive))
    const fullscreen = controls.querySelector('#fullscreen-button')
    controls.insertBefore(button, fullscreen || null)
    this.handToolButton = button
  }

  setHandTool(active) {
    const next = Boolean(active)
    if (next === this.handToolActive) return false
    this.handToolActive = next
    this.updatePanMode()
    return true
  }

  updatePanMode() {
    this.spacePressed = this.handToolActive || this.spaceKeyPressed
    this.canvas.classList.toggle('is-hand-tool', this.handToolActive)
    this.handToolButton?.classList.toggle('is-active', this.handToolActive)
    this.handToolButton?.setAttribute('aria-pressed', String(this.handToolActive))
  }

  setZoom(value, anchor = null) {
    const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number(value)))
    if (!Number.isFinite(nextZoom) || nextZoom === this.zoom) return
    const point = anchor || { x: this.canvas.clientWidth / 2, y: this.canvas.clientHeight / 2 }
    const worldX = (point.x - this.panX) / this.zoom
    const worldY = (point.y - this.panY) / this.zoom
    this.zoom = nextZoom
    this.panX = point.x - worldX * this.zoom
    this.panY = point.y - worldY * this.zoom
    this.apply()
  }

  zoomBy(factor) {
    this.setZoom(this.zoom * factor)
  }

  resetZoom() {
    this.setZoom(1)
  }

  setPan(panX, panY) {
    const nextX = Number(panX)
    const nextY = Number(panY)
    if (!Number.isFinite(nextX) || !Number.isFinite(nextY)) return false
    if (nextX === this.panX && nextY === this.panY) return false
    this.panX = nextX
    this.panY = nextY
    this.apply()
    return true
  }

  setView({ panX = this.panX, panY = this.panY, zoom = this.zoom } = {}, options) {
    const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number(zoom)))
    const nextX = Number(panX)
    const nextY = Number(panY)
    if (![nextZoom, nextX, nextY].every(Number.isFinite)) return false
    this.zoom = nextZoom
    this.panX = nextX
    this.panY = nextY
    this.apply(options)
    return true
  }

  fit(positions, padding = 60) {
    const bounds = getLayoutBounds(positions)
    if (positions.size === 0) return
    const width = this.canvas.clientWidth
    const height = this.canvas.clientHeight
    // 畫布藏著（停在大綱）量不到大小：先照 100%，切回心智圖時會自己對準
    if (!this.initialPlacementDone && (!width || !height)) {
      this.initialPlacementDone = true
      this.zoom = 1
      this.apply()
      // 從首頁的搜尋結果點進來：照樣選到那個節點
      const focusId = new URLSearchParams(window.location.search).get('focus')
      if (focusId && positions.has(focusId)) window.dispatchEvent(new CustomEvent('mindflow:focusnode', { detail: { id: focusId } }))
      return
    }
    const insets = this.getInsets?.() || null
    const side = value => Math.max(padding, value || 0)
    const box = { left: side(insets?.left), top: side(insets?.top), right: side(insets?.right), bottom: side(insets?.bottom) }
    const contentWidth = Math.max(1, bounds.width)
    const contentHeight = Math.max(1, bounds.height)
    // 適應只縮小、不放大：小圖撐滿整個畫面反而不好讀。
    const fitted = Math.max(MIN_ZOOM, Math.min(1,
      Math.max(1, width - box.left - box.right) / contentWidth,
      Math.max(1, height - box.top - box.bottom) / contentHeight))
    const show = (zoom, area) => {
      this.zoom = zoom
      this.panX = (area.left + width - area.right - (bounds.minX + bounds.maxX) * zoom) / 2
      this.panY = (area.top + height - area.bottom - (bounds.minY + bounds.maxY) * zoom) / 2
      this.apply()
    }
    if (!this.initialPlacementDone) {
      this.initialPlacementDone = true
      this.zoom = 1
      const focusId = new URLSearchParams(window.location.search).get('focus')
      const focusPosition = focusId ? positions.get(focusId) : null
      if (focusPosition) {
        this.centerOn(focusPosition)
        window.dispatchEvent(new CustomEvent('mindflow:focusnode', { detail: { id: focusId } }))
        return
      }
      // 100% 置中就整張看得到的維持原樣；看不到才縮小，最多縮到七成（再小字就不能讀，要看整張按「適應」）；手機不縮。
      const half = { x: contentWidth / 2, y: contentHeight / 2 }
      const whole = !insets || (width / 2 - half.x >= insets.left && width / 2 + half.x <= width - insets.right &&
        height / 2 - half.y >= insets.top && height / 2 + half.y <= height - insets.bottom)
      show(whole ? 1 : Math.max(fitted, OPEN_MIN_ZOOM), whole ? { left: 0, top: 0, right: 0, bottom: 0 } : box)
      return
    }
    show(fitted, box)
  }

  // 換版型後：放得下就整張看得到；要縮到字看不清楚才放得下時停在七成，把 focus 放中間。
  showAll(positions, focus, margin) {
    const width = this.canvas.clientWidth
    const height = this.canvas.clientHeight
    if (!positions.size || !width || !height || !this.initialPlacementDone) return false
    const bounds = getLayoutBounds(positions)
    const areaWidth = Math.max(1, width - margin.left - margin.right)
    const areaHeight = Math.max(1, height - margin.top - margin.bottom)
    const fitted = Math.min(1, areaWidth / Math.max(1, bounds.width), areaHeight / Math.max(1, bounds.height))
    const zoom = Math.max(OPEN_MIN_ZOOM, fitted)
    const target = fitted >= OPEN_MIN_ZOOM || !focus ? { x: bounds.minX, y: bounds.minY, w: bounds.width, h: bounds.height } : focus
    return this.setView({
      zoom,
      panX: margin.left + areaWidth / 2 - (target.x + target.w / 2) * zoom,
      panY: margin.top + areaHeight / 2 - (target.y + target.h / 2) * zoom
    }, { animate: true })
  }

  // 選到畫面外的節點時把它帶進來。過渡用 CSS，不擋下一個按鍵；結束後再通知一次讓浮層對位。
  reveal(position, margin) {
    const size = { width: this.canvas.clientWidth, height: this.canvas.clientHeight }
    if (!position || !size.width || !size.height || !this.initialPlacementDone) return false
    const next = computeRevealPan(this.getState(), position, size, margin)
    if (Math.abs(next.panX - this.panX) < 0.5 && Math.abs(next.panY - this.panY) < 0.5) return false
    this.panX = next.panX
    this.panY = next.panY
    this.apply({ animate: true })
    return true
  }

  centerOn(position) {
    if (!position) return false
    this.panX = this.canvas.clientWidth / 2 - (position.x + position.w / 2) * this.zoom
    this.panY = this.canvas.clientHeight / 2 - (position.y + position.h / 2) * this.zoom
    this.apply()
    return true
  }

  screenToWorld(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect()
    return {
      x: (clientX - rect.left - this.panX) / this.zoom,
      y: (clientY - rect.top - this.panY) / this.zoom
    }
  }

  getVisibleWorldRect() {
    return {
      x: -this.panX / this.zoom,
      y: -this.panY / this.zoom,
      width: this.canvas.clientWidth / this.zoom,
      height: this.canvas.clientHeight / this.zoom
    }
  }

  subscribe(listener) {
    if (typeof listener !== 'function') throw new TypeError('viewport listener 必須是函式')
    this.listeners.add(listener)
    listener(this.getState())
    return () => this.listeners.delete(listener)
  }

  // 樣式要照倍率調大小的（好點的範圍）才用 --zoom。改它會讓每個節點重算樣式，縮放停了再改，縮放途中才不卡。
  publishZoom() {
    window.clearTimeout(this.zoomTimer)
    const publish = () => { this.publishedZoom = this.zoom; this.world.style.setProperty('--zoom', String(this.zoom)) }
    if (this.publishedZoom === undefined) publish()
    else if (this.publishedZoom !== this.zoom) this.zoomTimer = window.setTimeout(publish, ZOOM_SETTLE_MS)
  }

  apply({ animate = false } = {}) {
    window.clearTimeout(this.revealTimer)
    this.world.classList.toggle('is-revealing', animate)
    if (animate) this.revealTimer = window.setTimeout(() => this.apply(), REVEAL_MS + 20)
    this.publishZoom()
    this.world.style.transform = `translate(${this.panX}px, ${this.panY}px) scale(${this.zoom})`
    if (this.zoomDisplay) this.zoomDisplay.textContent = `${Math.round(this.zoom * 100)}%`
    const state = this.getState()
    this.onChange(state)
    for (const listener of this.listeners) listener(state)
  }

  getState() {
    return { panX: this.panX, panY: this.panY, zoom: this.zoom }
  }
}

function isEditableTarget(target) {
  return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
}

function presenting() {
  return document.body.classList.contains('is-presentation-mode')
}
