const DEFAULT_MIN_ZOOM = 0.2
const DEFAULT_MAX_ZOOM = 4
const DEFAULT_TAP_DISTANCE = 10
// 按住這麼久之後：移動手指＝搬節點，直接放開＝開選單。
const DEFAULT_LONG_PRESS_MS = 450
const DEFAULT_DOUBLE_TAP_MS = 350
const DEFAULT_DOUBLE_TAP_DISTANCE = 24
// 自己會拖的控制點
const DRAG_HANDLES = '.relation-control, .relation-endpoint, .summary-boundary'

export function initTouchGestures(ctx) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {}
  const { canvas, nodesLayer } = ctx?.elements || {}
  if (!canvas || !nodesLayer || !isTouchEnvironment()) return () => {}

  ensureTouchStyles()
  document.documentElement.classList.add('mindflow-touch')
  document.body?.classList.add('mindflow-touch')

  const previousTouchAction = canvas.style.touchAction
  // Pointer Events 是否持續送 move 由 touch-action 在手勢開始前決定；inline 值避免 stylesheet 尚在載入時首個手勢被瀏覽器接管。
  canvas.style.touchAction = 'none'

  const pointers = new Map()
  const internalCancels = new Set()
  let pinch = null
  let lastTap = null
  let suppressClickUntil = 0
  let suppressNativeDoubleClickUntil = 0

  const nodeElement = id => nodesLayer.querySelector(`[data-node-id="${cssEscape(id)}"]`)

  const nodeAt = (x, y) => [...nodesLayer.querySelectorAll('.mind-node')].find(element => {
    const box = element.getBoundingClientRect()
    return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom
  })

  // 搬移、調整大小由原本的滑鼠那套接手（dnd.js、floating.js、圖片與寬度把手）；被第二指打斷時要叫它取消。
  const cancelNativeRoute = pointer => {
    if (!pointer.nativeRouted) return
    pointer.nativeRouted = false
    internalCancels.add(pointer.id)
    window.dispatchEvent(new PointerEvent('pointercancel', {
      bubbles: true,
      cancelable: false,
      pointerId: pointer.id,
      pointerType: 'touch'
    }))
  }

  const release = pointer => {
    window.clearTimeout(pointer.longPressTimer)
    if (pointer.nodeId) nodeElement(pointer.nodeId)?.classList.remove('is-touch-held')
  }

  const beginPinch = () => {
    const active = Array.from(pointers.values()).slice(0, 2)
    if (active.length < 2) return
    for (const pointer of active) {
      release(pointer)
      cancelNativeRoute(pointer)
      // 取消拖曳會重畫，原本按著的元素可能不見了；改由畫布接這根手指
      try { canvas.setPointerCapture?.(pointer.id) } catch { /* 手指已經放開 */ }
      pointer.wasPinch = true
      pointer.mode = 'pinch'
    }
    pinch = {
      ids: active.map(pointer => pointer.id),
      startPoints: active.map(pointer => ({ clientX: pointer.clientX, clientY: pointer.clientY })),
      startView: ctx.viewport.getState(),
      canvasRect: canvas.getBoundingClientRect()
    }
    lastTap = null
  }

  // 按住滿時間：先放大、震一下，讓人知道可以搬了。
  const hold = pointer => {
    if (!pointers.has(pointer.id) || pointers.size !== 1 || pinch || pointer.mode !== 'pending') return
    pointer.mode = 'held'
    lastTap = null
    // 收下打到一半的字會整層重畫，之後一律用編號找節點
    if (ctx.edit.isEditing) ctx.edit.commit()
    nodeElement(pointer.nodeId)?.classList.add('is-touch-held')
    navigator.vibrate?.(30)
  }

  const beginMove = pointer => {
    release(pointer)
    const element = nodeElement(pointer.nodeId)
    const isFixedRoot = pointer.nodeId === ctx.doc.root.id
    if (!element || isFixedRoot) { pointer.mode = 'pan'; return }
    pointer.mode = 'move'
    pointer.nativeRouted = true
    const target = pointer.target?.isConnected ? pointer.target : element.querySelector('.mind-node__text') || element
    const down = new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      button: 0,
      buttons: 1,
      pointerId: pointer.id,
      pointerType: 'touch',
      clientX: pointer.startX,
      clientY: pointer.startY
    })
    Object.defineProperty(down, 'mindflowTouchGesture', { value: true })
    target.dispatchEvent(down)
  }

  const openLongPressMenu = pointer => {
    const element = nodeElement(pointer.nodeId)
    if (!element) return
    ctx.selection.set([pointer.nodeId])
    const menu = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      view: window,
      button: 2,
      buttons: 0,
      clientX: pointer.clientX,
      clientY: pointer.clientY
    })
    Object.defineProperty(menu, 'mindflowTouchGesture', { value: true })
    element.dispatchEvent(menu)
  }

  const handleTap = pointer => {
    const current = {
      targetKey: pointer.nodeId ? `node:${pointer.nodeId}` : 'canvas',
      time: Date.now(),
      clientX: pointer.clientX,
      clientY: pointer.clientY
    }
    // 收合鈕的點按交給它自己的 click
    if (pointer.onCollapse || isMultiSelecting()) { lastTap = null; return }
    if (pointer.nodeId) {
      if (ctx.edit.isEditing) {
        if (ctx.edit.session.id === pointer.nodeId) return
        ctx.edit.commit()
      }
      // 按下時擋掉了預設動作，焦點不會自己離開文件名稱之類的輸入框
      if (document.activeElement?.matches?.('input, textarea')) document.activeElement.blur()
      ctx.selection.set([pointer.nodeId])
    }
    if (!isDoubleTap(lastTap, current)) {
      lastTap = current
      return
    }

    lastTap = null
    suppressNativeDoubleClickUntil = Date.now() + 500
    if (pointer.nodeId) {
      ctx.edit.start(pointer.nodeId)
      return
    }

    const target = pointer.target?.isConnected ? pointer.target : canvas
    const doubleClick = new MouseEvent('dblclick', {
      bubbles: true,
      cancelable: true,
      view: window,
      button: 0,
      buttons: 0,
      detail: 2,
      clientX: pointer.clientX,
      clientY: pointer.clientY
    })
    Object.defineProperty(doubleClick, 'mindflowTouchGesture', { value: true })
    target.dispatchEvent(doubleClick)
  }

  const onPointerDown = event => {
    if (event.pointerType !== 'touch' || event.mindflowTouchGesture) return
    suppressClickUntil = 0
    if (!canvas.contains(event.target)) return
    const handle = event.target.closest?.(DRAG_HANDLES)
    // 第一指拉控制點：讓原本那套接手，但要記著它，第二指一按下才取消得掉
    if (handle && pointers.size === 0) {
      pointers.set(event.pointerId, {
        id: event.pointerId, nodeId: null, mode: 'move', nativeRouted: true, wasPinch: false, longPressTimer: 0,
        startX: event.clientX, startY: event.clientY, clientX: event.clientX, clientY: event.clientY
      })
      return
    }
    if (!handle && isIgnoredTouchTarget(event.target)) return
    let node = event.target.closest?.('.mind-node') || null
    let onCollapse = Boolean(event.target.closest?.('[data-collapse-control]'))
    // 收合鈕放大的點按範圍蓋到某個節點本體時，算點節點（圖縮小時子節點就在旁邊）
    const covered = onCollapse && nodeAt(event.clientX, event.clientY)
    if (covered) { node = covered; onCollapse = false }
    const pointer = {
      id: event.pointerId,
      // 被蓋住而改算節點時，後面搬移也要從節點本體接手
      target: covered ? covered.querySelector('.mind-node__text') || covered : event.target,
      nodeId: node?.dataset.nodeId || null,
      onCollapse,
      covered: Boolean(covered),
      startX: event.clientX,
      startY: event.clientY,
      clientX: event.clientX,
      clientY: event.clientY,
      startedAt: Date.now(),
      startView: ctx.viewport.getState(),
      mode: 'pending',
      nativeRouted: false,
      wasPinch: false,
      longPressTimer: 0
    }
    pointers.set(pointer.id, pointer)
    // 手指按下不讓別的控制器直接接手：滑動一律是移動畫面
    event.preventDefault()
    event.stopPropagation()
    // 開著的右鍵選單靠 document 的 pointerdown 收起，上面擋掉了要補給它
    if (document.querySelector('.context-menu:not([hidden])')) document.dispatchEvent(new PointerEvent('pointerdown'))

    if (pointers.size >= 2) {
      beginPinch()
      return
    }

    if (!node) {
      // 只有真的空白處才抓住指標；概要框、關聯線抓住了，它們自己的點按會跑到畫布上
      if (event.target === canvas || ['world', 'nodes-layer', 'connections-layer'].includes(event.target.id)) canvas.setPointerCapture?.(event.pointerId)
      return
    }
    // 多選中按節點只算加入／拿掉（modes.js 看 click），不按住搬、不開選單
    if (!pointer.onCollapse && !isMultiSelecting()) pointer.longPressTimer = window.setTimeout(() => hold(pointer), DEFAULT_LONG_PRESS_MS)
  }

  const onPointerMove = event => {
    const pointer = pointers.get(event.pointerId)
    if (!pointer || event.pointerType !== 'touch') return
    pointer.clientX = event.clientX
    pointer.clientY = event.clientY

    if (pinch && pointers.size >= 2) {
      event.preventDefault()
      event.stopPropagation()
      const pair = pinch.ids.map(id => pointers.get(id)).filter(Boolean)
      if (pair.length === 2) {
        ctx.viewport.setView(calculatePinchView({
          startPoints: pinch.startPoints,
          currentPoints: pair.map(item => ({ clientX: item.clientX, clientY: item.clientY })),
          startView: pinch.startView,
          canvasRect: pinch.canvasRect
        }))
      }
      return
    }

    const distance = Math.hypot(pointer.clientX - pointer.startX, pointer.clientY - pointer.startY)
    if (distance > DEFAULT_TAP_DISTANCE) {
      if (pointer.mode === 'pending') {
        release(pointer)
        pointer.mode = 'pan'
      } else if (pointer.mode === 'held') {
        beginMove(pointer)
      }
    }

    if (pointer.mode === 'pan') {
      event.preventDefault()
      event.stopPropagation()
      ctx.viewport.setPan(
        pointer.startView.panX + pointer.clientX - pointer.startX,
        pointer.startView.panY + pointer.clientY - pointer.startY
      )
    }
  }

  const onPointerEnd = event => {
    if (internalCancels.delete(event.pointerId)) return
    const pointer = pointers.get(event.pointerId)
    if (!pointer || event.pointerType !== 'touch') return
    release(pointer)
    if (Number.isFinite(event.clientX)) pointer.clientX = event.clientX
    if (Number.isFinite(event.clientY)) pointer.clientY = event.clientY
    pointers.delete(pointer.id)

    if (pinch || pointer.wasPinch) {
      event.preventDefault()
      event.stopPropagation()
      suppressClickUntil = Date.now() + 500
      if (pointers.size < 2) {
        pinch = null
        // 剩下那一指接著移動畫面
        const remaining = pointers.values().next().value
        if (remaining) {
          remaining.startX = remaining.clientX
          remaining.startY = remaining.clientY
          remaining.startView = ctx.viewport.getState()
          remaining.nodeId = null
          remaining.mode = 'pan'
        }
      }
      return
    }

    const cancelled = event.type === 'pointercancel'
    // 搬移中的放開由接手的控制器處理，不能擋
    if (pointer.mode === 'move') return
    if (pointer.mode === 'pan') {
      suppressClickUntil = Date.now() + 500
      return
    }
    const kind = cancelled ? 'cancel' : classifyTouchRelease({
      distance: Math.hypot(pointer.clientX - pointer.startX, pointer.clientY - pointer.startY),
      duration: Date.now() - pointer.startedAt,
      longPressFired: pointer.mode === 'held'
    })
    if (!pointer.nodeId || kind === 'long-press') {
      event.preventDefault()
      event.stopPropagation()
    }
    if (pointer.covered) suppressClickUntil = Date.now() + 500
    if (kind === 'tap') handleTap(pointer)
    else if (kind === 'long-press' && pointer.nodeId && !isMultiSelecting()) {
      suppressClickUntil = Date.now() + 800
      openLongPressMenu(pointer)
    }
  }

  // 滑完、按住放開後瀏覽器可能還合成一下 click，不能讓它改選取或收合
  const onClickCapture = event => {
    // 按住放開叫出的選單就開在手指下，那一下 click 會直接按到選單項目
    if (Date.now() > suppressClickUntil || !(nodesLayer.contains(event.target) || event.target.closest?.('.context-menu'))) return
    suppressClickUntil = 0
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  // 甩動畫布時瀏覽器仍把它當成捲動，下一次點按會被拿去「停住捲動」；要用非 passive 的 touchmove 擋掉。
  // 正在打字的那一格不擋：一指按著畫布時，另一指照樣能在字裡面選字。
  const blockScroll = event => { if (pointers.size && event.cancelable && !event.target.closest?.('.mind-node.is-editing')) event.preventDefault() }
  // 按著的元素中途被重畫拿掉，事件就傳不到畫布，所以元素本身也要聽
  const onTouchStart = event => event.target.addEventListener('touchmove', blockScroll, { passive: false })

  // 系統自己的長按選單會搶在放開前跳出來
  const onNativeContextMenu = event => {
    if (event.mindflowTouchGesture || ![...pointers.values()].some(pointer => pointer.nodeId || pointer.mode !== 'pending')) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  const onDoubleClickCapture = event => {
    if (event.mindflowTouchGesture || Date.now() > suppressNativeDoubleClickUntil || !canvas.contains(event.target)) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  window.addEventListener('pointerdown', onPointerDown, true)
  window.addEventListener('pointermove', onPointerMove, true)
  window.addEventListener('pointerup', onPointerEnd, true)
  window.addEventListener('pointercancel', onPointerEnd, true)
  window.addEventListener('contextmenu', onNativeContextMenu, true)
  document.addEventListener('click', onClickCapture, true)
  document.addEventListener('dblclick', onDoubleClickCapture, true)
  canvas.addEventListener('touchstart', onTouchStart, { passive: true })
  canvas.addEventListener('touchmove', blockScroll, { passive: false })

  return () => {
    for (const pointer of pointers.values()) release(pointer)
    window.removeEventListener('pointerdown', onPointerDown, true)
    window.removeEventListener('pointermove', onPointerMove, true)
    window.removeEventListener('pointerup', onPointerEnd, true)
    window.removeEventListener('pointercancel', onPointerEnd, true)
    window.removeEventListener('contextmenu', onNativeContextMenu, true)
    document.removeEventListener('click', onClickCapture, true)
    document.removeEventListener('dblclick', onDoubleClickCapture, true)
    canvas.removeEventListener('touchstart', onTouchStart)
    canvas.removeEventListener('touchmove', blockScroll)
    canvas.style.touchAction = previousTouchAction
    document.documentElement.classList.remove('mindflow-touch')
    document.body?.classList.remove('mindflow-touch')
  }
}

export function screenPointToWorld(point, canvasRect, view) {
  return {
    x: (Number(point.clientX) - Number(canvasRect.left) - Number(view.panX)) / Number(view.zoom),
    y: (Number(point.clientY) - Number(canvasRect.top) - Number(view.panY)) / Number(view.zoom)
  }
}

export function calculatePinchView({
  startPoints,
  currentPoints,
  startView,
  canvasRect,
  minZoom = DEFAULT_MIN_ZOOM,
  maxZoom = DEFAULT_MAX_ZOOM
}) {
  const startDistance = pointDistance(startPoints[0], startPoints[1])
  const currentDistance = pointDistance(currentPoints[0], currentPoints[1])
  const startMidpoint = pointMidpoint(startPoints[0], startPoints[1])
  const currentMidpoint = pointMidpoint(currentPoints[0], currentPoints[1])
  const anchor = screenPointToWorld(startMidpoint, canvasRect, startView)
  const ratio = startDistance > 0 ? currentDistance / startDistance : 1
  const zoom = clamp(Number(startView.zoom) * ratio, minZoom, maxZoom)
  return {
    panX: currentMidpoint.clientX - Number(canvasRect.left) - anchor.x * zoom,
    panY: currentMidpoint.clientY - Number(canvasRect.top) - anchor.y * zoom,
    zoom
  }
}

export function classifyTouchRelease({
  distance,
  duration,
  longPressFired = false,
  tapDistance = DEFAULT_TAP_DISTANCE,
  longPressMs = DEFAULT_LONG_PRESS_MS
}) {
  if (longPressFired || (distance <= tapDistance && duration >= longPressMs)) return 'long-press'
  return distance <= tapDistance ? 'tap' : 'drag'
}

export function isDoubleTap(previous, current, {
  maxDelay = DEFAULT_DOUBLE_TAP_MS,
  maxDistance = DEFAULT_DOUBLE_TAP_DISTANCE
} = {}) {
  if (!previous || !current || previous.targetKey !== current.targetKey) return false
  const delay = Number(current.time) - Number(previous.time)
  return delay >= 0 && delay <= maxDelay && pointDistance(previous, current) <= maxDistance
}

function pointDistance(left, right) {
  return Math.hypot(Number(right.clientX) - Number(left.clientX), Number(right.clientY) - Number(left.clientY))
}

function pointMidpoint(left, right) {
  return {
    clientX: (Number(left.clientX) + Number(right.clientX)) / 2,
    clientY: (Number(left.clientY) + Number(right.clientY)) / 2
  }
}

function clamp(value, minimum, maximum) {
  return Math.max(Number(minimum), Math.min(Number(maximum), value))
}

function isTouchEnvironment() {
  return Number(navigator.maxTouchPoints) > 0 || window.matchMedia?.('(pointer: coarse)').matches
}

function isIgnoredTouchTarget(target) {
  // 節點裡面的東西（收合鈕、備註、圖片、寬度把手）滑過去一樣是移動畫面，只有正在打字的文字框交給瀏覽器
  // 電腦版選取節點後文字框只是預備打字（is-armed），還不是在打字
  // 打字中的節點整顆都算文字框：手指常壓在字的上下左右內距上
  const editable = target.closest?.('[contenteditable="true"], .mind-node.is-editing')
  if (editable && !editable.closest('.mind-node.is-armed')) return true
  if (target.closest?.('.mind-node')) return false
  return Boolean(target.closest?.(
    '.zoom-controls, .text-toolbar, .context-menu, .relation-control, .relation-endpoint, .summary-boundary, button:not(.summary-node), input, select, textarea'
  ))
}

function isMultiSelecting() {
  return document.body.classList.contains('is-multiselect') && !document.body.classList.contains('is-presentation-mode')
}

function ensureTouchStyles() {
  if (document.querySelector('link[data-mobile-styles]')) return
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = 'css/mobile.css'
  link.dataset.mobileStyles = 'true'
  document.head.append(link)
}

function cssEscape(value) {
  return globalThis.CSS?.escape ? CSS.escape(value) : String(value).replace(/[^\w-]/gu, '\\$&')
}
