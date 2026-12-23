/**
 * 節點拖曳重掛：ghost、候選父節點高亮、插入線與左右側切換。
 */
import { findNode, findNodeContext, getFloatingMeta, isDescendant, structuredCloneSafe } from './model.js'
import { getNodeWidth, withNodeWidth } from './themes.js'
import { hasIndexSummaries, isBalancedParent, moveNode, trackSummaries } from './commands.js'
import { isHorizontalSiblingLayout, shownSide, summarySideGroups } from './summary-geometry.js'
import { cancelOnEscape, swallowNextClick } from './dragcancel.js'
import { createEdgeScroll } from './edge-scroll.js'

const MIN_NODE_WIDTH = 60
const MAX_NODE_WIDTH = 500

export class DragDropController {
  constructor({ canvas, nodesLayer, indicator, doc, viewport, selection, manager, previewSize, findFlipped }) {
    this.previewSize = previewSize
    // Map（節點編號 → 要留在哪一側）→ 照現在的文件排，不記下來就會換邊的編號
    this.findFlipped = findFlipped
    this.canvas = canvas
    this.nodesLayer = nodesLayer
    this.indicator = indicator
    this.doc = doc
    this.viewport = viewport
    this.selection = selection
    this.manager = manager
    this.pending = null
    this.drag = null
    this.decorateQueued = false
    this.edgeScroll = createEdgeScroll({ canvas, viewport, getPositions: () => selection.getPositions() })
    this.bindEvents()
    this.bindOwnedDecorations()
  }

  bindEvents() {
    this.nodesLayer.addEventListener('pointerdown', event => {
      if (event.target.closest('.node-width-handle') || this.viewport.spacePressed) return
      const element = event.target.closest('.mind-node')
      if (event.button !== 0 || !element || event.target.closest('[data-collapse-control]') || event.target.isContentEditable || element.classList.contains('is-editing')) return
      const id = element.dataset.nodeId
      if (id === this.doc.root.id) return
      // Ctrl/Meta+點擊由 SelectionManager 在 click 階段 toggle；這裡若提前 set 會造成第二次 toggle 把它移除。
      if (!this.selection.ids.has(id) && !event.ctrlKey && !event.metaKey) this.selection.set([id])
      this.pending = {
        id,
        element,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY
      }

      let disposeEscape = () => {}
      const move = moveEvent => {
        this.handleMove(moveEvent)
        // 只有真的拖起來才攔 Esc；單純按著節點時 Esc 照原本的行為。
        if (this.drag && !this.drag.escapeBound) {
          this.drag.escapeBound = true
          disposeEscape = cancelOnEscape(() => {
            detach()
            this.cleanup()
            swallowNextClick({ released: false })
          })
        }
      }
      const detach = () => {
        disposeEscape()
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', end)
        window.removeEventListener('pointercancel', end)
      }
      const end = endEvent => {
        if (!this.pending || endEvent.pointerId !== this.pending.pointerId) return
        const wasDragging = Boolean(this.drag)
        const drop = endEvent.type === 'pointercancel' ? null : this.drag?.drop
        const movingIds = this.drag?.ids || []
        const movedId = this.pending.id
        this.cleanup()
        detach()
        if (drop) this.applyDrop(movedId, movingIds, drop)
        // pointerup 後瀏覽器會合成 click，必須在 capture 階段吃掉，避免選取狀態被重設。
        if (wasDragging) swallowNextClick()
      }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', end)
      window.addEventListener('pointercancel', end)
    })
  }

  applyDrop(movedId, movingIds, drop) {
    const parent = findNode(this.doc.root, drop.parentId)
    if (!parent) return
    // 拖到一半按了復原：已經不在的節點不搬
    movingIds = (movingIds.length ? movingIds : [movedId]).filter(id => findNode(this.doc.root, id))
    if (!movingIds.length) return
    movingIds = withSummaryGroup(this.doc, movingIds, drop)
    // 拖完選取跟拖之前一樣（含上級和下級一起選的情況）。
    const selected = this.selection.ids.has(movedId) ? this.selection.getSelectedIds() : [movedId]
    let command
    if (movingIds.length <= 1) {
      // 只剩一個最上層節點時（抓著下級、上級也被選到），搬的是那個上級。
      const id = movingIds[0]
      const context = findNodeContext(this.doc.root, id)
      command = moveNode(this.doc, id, drop.parentId, adjustIndexAfterRemoval(drop.rawIndex, context, parent), drop.side)
    } else {
      // 多選一起搬：插在「落點之後第一個沒被搬的兄弟」前面，彼此維持原本順序。
      const anchorId = parent.children.slice(drop.rawIndex).find(child => !movingIds.includes(child.id))?.id || null
      command = createMoveNodesCommand(this.doc, movingIds, drop.parentId, anchorId, drop.side)
    }
    if (drop.side) command = keepSides(this.doc, parent, movingIds, command, this.findFlipped)
    if (!this.manager.execute(expandTargetCommand(this.doc, drop.parentId, command))) return
    this.selection.set(selected, movedId)
    this.revealMoved(movingIds, movedId)
  }

  // 落點在畫面外就帶過去；整批放不進畫面時至少看得到抓著的那個。
  revealMoved(ids, grabbedId) {
    const positions = this.selection.getPositions()
    const boxes = ids.map(id => positions.get(id)).filter(Boolean)
    if (!boxes.length) return
    const x = Math.min(...boxes.map(box => box.x))
    const y = Math.min(...boxes.map(box => box.y))
    let box = { x, y, w: Math.max(...boxes.map(item => item.x + item.w)) - x, h: Math.max(...boxes.map(item => item.y + item.h)) - y }
    const zoom = this.viewport.zoom
    if (box.w * zoom > this.canvas.clientWidth - 48 || box.h * zoom > this.canvas.clientHeight - 136) box = positions.get(grabbedId) || boxes[0]
    this.viewport.reveal(box, { top: 72, right: 24, bottom: 64, left: 24 })
  }

  bindOwnedDecorations() {
    const queueDecorate = () => {
      if (this.decorateQueued) return
      this.decorateQueued = true
      queueMicrotask(() => {
        this.decorateQueued = false
        this.decorateResizeHandles()
        this.decorateSummaryStyles()
      })
    }
    window.addEventListener('mindflow:selectionchange', queueDecorate)
    const world = this.nodesLayer.closest('.world') || this.nodesLayer
    this.decorationObserver = new MutationObserver(queueDecorate)
    this.decorationObserver.observe(world, { childList: true, subtree: true })
    queueDecorate()
  }

  decorateResizeHandles() {
    const selected = new Set(this.selection.getSelectedIds())
    for (const element of this.nodesLayer.querySelectorAll('.mind-node')) {
      const id = element.dataset.nodeId
      const shouldShow = selected.has(id)
      if (!shouldShow) {
        element.querySelectorAll('.node-width-handle').forEach(handle => handle.remove())
        continue
      }
      // 分支的內側邊黏著上級不會動，只給會跟著游標的外側把手
      const grows = this.selection.getPositions().get(id)?.side
      const sides = grows === 'left' || grows === 'right' ? [grows] : ['left', 'right']
      element.querySelectorAll('.node-width-handle').forEach(handle => { if (!sides.includes(handle.dataset.resizeSide)) handle.remove() })
      for (const side of sides) {
        if (element.querySelector(`.node-width-handle--${side}`)) continue
        const handle = document.createElement('span')
        handle.className = `node-width-handle node-width-handle--${side}`
        handle.dataset.resizeSide = side
        handle.title = `拖曳${side === 'left' ? '左' : '右'}邊緣調整寬度`
        handle.addEventListener('pointerdown', event => this.beginNodeResize(event, element, side))
        element.append(handle)
      }
    }
  }

  decorateSummaryStyles() {
    for (const summary of this.doc.summaries || []) {
      const style = summary.style || {}
      const path = this.canvas.querySelector(`[data-summary-id="${cssEscape(summary.id)}"]`)
      const label = this.canvas.querySelector(`[data-summary-node="${cssEscape(summary.id)}"]`)
      if (path) {
        path.style.stroke = style.lineColor || ''
        path.style.strokeDasharray = lineDash(style.lineStyle)
      }
      if (label) label.style.background = style.fill || ''
    }
  }

  beginNodeResize(event, element, side) {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopImmediatePropagation()
    const id = element.dataset.nodeId
    if (!this.selection.ids.has(id)) this.selection.set([id])
    const ids = this.selection.getSelectedIds()
    const positions = this.selection.getPositions()
    const position = positions.get(id)
    const startWidth = getNodeWidth(findNode(this.doc.root, id)) || position?.w || element.getBoundingClientRect().width / this.viewport.zoom
    const startX = event.clientX
    const pointerId = event.pointerId
    let width = clampNodeWidth(startWidth)
    element.setPointerCapture?.(pointerId)

    const move = moveEvent => {
      if (moveEvent.pointerId !== pointerId) return
      const delta = (moveEvent.clientX - startX) / Math.max(0.2, this.viewport.zoom)
      width = clampNodeWidth(startWidth + (side === 'left' ? -delta : delta))
      // 照放開後的樣子整張排一次：外框、鄰居、連線當場讓位
      preview.update(ids, () => previewNodeWidth(this.doc, ids, width))
    }
    const preview = this.previewSize()
    const detach = () => {
      disposeEscape()
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', cancel)
    }
    const restore = () => preview.cancel()
    const end = endEvent => {
      if (endEvent.pointerId !== pointerId) return
      detach()
      preview.finish()
      if (this.manager) this.manager.execute(createNodeWidthCommand(this.doc, ids, width))
      swallowNextClick()
    }
    const cancel = cancelEvent => {
      if (cancelEvent.pointerId !== pointerId) return
      detach()
      restore()
    }
    const disposeEscape = cancelOnEscape(() => {
      detach()
      restore()
      swallowNextClick({ released: false })
    })
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', cancel)
  }

  handleMove(event) {
    if (!this.pending || event.pointerId !== this.pending.pointerId) return
    const distance = Math.hypot(event.clientX - this.pending.startX, event.clientY - this.pending.startY)
    if (!this.drag && distance < 5) return
    if (!this.drag) this.beginDrag(event)
    event.preventDefault()

    this.drag.ghost.style.left = `${event.clientX}px`
    this.drag.ghost.style.top = `${event.clientY}px`
    const { clientX, clientY, pointerType } = event
    const refresh = () => {
      this.clearDropVisuals()
      this.drag.drop = this.resolveDrop(clientX, clientY)
      if (pointerType === 'touch') this.showDropHint()
    }
    refresh()
    // 停在邊緣時畫布自己捲，落點跟著重算
    this.edgeScroll.update(clientX, clientY, pointerType, () => { if (this.drag) refresh() })
  }

  // 手指會蓋住落點，另外用一句話講會接到哪裡
  showDropHint() {
    const drop = this.drag.drop
    this.drag.hint ||= document.body.appendChild(Object.assign(document.createElement('div'), { className: 'drop-hint' }))
    const name = id => `「${[...String(findNode(this.doc.root, id)?.text || '').replace(/\s+/g, ' ')].slice(0, 10).join('')}」`
    this.drag.hint.textContent = !drop ? '放開不搬' : this.drag.highlighted || drop.parentId !== this.doc.root.id
      ? `放開：${this.drag.highlighted ? '接到' : '排在'}${name(drop.parentId)}下面`
      : `放開：排在${name(drop.parentId)}旁邊`
  }

  beginDrag(event) {
    const rect = this.pending.element.getBoundingClientRect()
    const ghost = this.pending.element.cloneNode(true)
    ghost.classList.add('drag-ghost')
    ghost.classList.toggle('drag-ghost--touch', event.pointerType === 'touch')
    ghost.classList.remove('is-selected')
    ghost.querySelector('.collapse-control')?.remove()
    ghost.style.width = `${rect.width}px`
    ghost.style.height = `${rect.height}px`
    ghost.style.left = `${event.clientX}px`
    ghost.style.top = `${event.clientY}px`
    const ids = this.movingIds(this.pending.id)
    if (ids.length > 1) {
      const count = document.createElement('span')
      count.className = 'drag-ghost__count'
      count.textContent = String(ids.length)
      ghost.append(count)
    }
    document.body.append(ghost)
    const sources = ids.map(id => this.nodesLayer.querySelector(`[data-node-id="${cssEscape(id)}"]`)).filter(Boolean)
    for (const source of sources) source.classList.add('is-drag-source')
    this.drag = { ghost, ids, sources, drop: null, highlighted: null, touch: event.pointerType === 'touch' }
  }

  // 要一起搬的節點：拖的是選取中的節點就整批；上級被選到，下級跟著它走。獨立心智圖不併進整批。
  movingIds(id) {
    if (!this.selection.ids.has(id) || this.selection.ids.size < 2) return [id]
    const ids = topSelectedIds(this.doc.root, this.selection.ids)
    const top = ids.find(candidate => candidate === id || isDescendant(this.doc.root, candidate, id))
    return top ? ids : [id]
  }

  resolveDrop(clientX, clientY) {
    const under = document.elementFromPoint(clientX, clientY)
    const hit = under?.closest('.mind-node')
    const sourceContext = findNodeContext(this.doc.root, this.pending.id)
    if (!sourceContext?.parent) return null

    const moving = this.drag.ids
    if (!hit || hit.dataset.nodeId === this.pending.id) {
      const gap = !hit && this.canvas.contains(under) ? this.resolveGapDrop(clientX, clientY) : null
      if (gap) return gap
      return this.resolveEmptySideDrop(clientX, clientY, sourceContext)
    }

    const targetId = hit.dataset.nodeId
    if (moving.some(id => id === targetId || isDescendant(this.doc.root, id, targetId))) return null
    const targetContext = findNodeContext(this.doc.root, targetId)
    if (!targetContext) return null
    const rect = hit.getBoundingClientRect()

    if (targetId === this.doc.root.id) {
      const side = this.sideAt(clientX)
      const rawIndex = rootInsertionIndex(this.doc, side, clientY, this.nodesLayer)
      this.highlightParent(hit)
      this.showIndicator(clientY, rect.left - 44, rect.right + 44)
      return { parentId: this.doc.root.id, rawIndex, side }
    }

    // 同級左右排列的版型（組織圖、水平時間軸、魚骨）看左右位置
    const positions = this.selection.getPositions()
    const across = isHorizontalSiblingLayout(positions.get(targetId)?.connector)
    const ratio = across ? (clientX - rect.left) / Math.max(1, rect.width) : (clientY - rect.top) / Math.max(1, rect.height)
    if (targetContext.parent && !getFloatingMeta(targetContext.node) && (ratio < 0.24 || ratio > 0.76)) {
      const past = ratio > 0.76
      // 魚骨圖的畫面順序和資料順序相反（只看版型：拿頭尾位置比的話，旁邊的獨立圖、只有一個兄弟都會判錯）
      const reversed = positions.get(targetId)?.connector === 'fishbone'
      const rawIndex = targetContext.index + (past !== reversed ? 1 : 0)
      if (across) this.showColumnIndicator(past ? rect.right + 6 : rect.left - 6, rect.top - 6, rect.bottom + 6)
      else this.showIndicator(past ? rect.bottom : rect.top, rect.left - 10, rect.right + 10)
      this.showSlot(targetContext.parent.id, across ? (past ? rect.right + 6 : rect.left - 6) : rect.left + rect.width / 2, across ? rect.top + rect.height / 2 : (past ? rect.bottom : rect.top), across)
      return {
        parentId: targetContext.parent.id,
        rawIndex,
        side: isBalancedParent(this.doc, targetContext.parent) ? shownSide(this.doc, targetContext.node) : null
      }
    }

    this.highlightParent(hit)
    this.showChildSlot(targetId, rect)
    return {
      parentId: targetId,
      rawIndex: targetContext.node.children.length,
      side: null
    }
  }

  // 兩個同級中間的空隙、最前面那個之前、最後面那個之後
  resolveGapDrop(clientX, clientY) {
    const positions = this.selection.getPositions()
    const canvas = this.canvas.getBoundingClientRect()
    const { panX, panY, zoom } = this.viewport.getState()
    const touch = this.drag.touch
    const pad = (touch ? 28 : 18) * Math.max(1, zoom)
    const reach = (touch ? 52 : 40) * Math.max(1, zoom)
    const moving = new Set(this.drag.ids)
    let best = null

    const consider = (parent, group, connector) => {
      const across = isHorizontalSiblingLayout(connector)
      const list = group.map(({ node, index }) => {
        const box = positions.get(node.id)
        const left = canvas.left + panX + box.x * zoom
        const top = canvas.top + panY + box.y * zoom
        const right = left + box.w * zoom
        const bottom = top + box.h * zoom
        return { node, index, left, right, top, bottom, from: across ? left : top, to: across ? right : bottom,
          low: across ? top : left, high: across ? bottom : right }
      }).sort((a, b) => a.from - b.from)
      const along = across ? clientX : clientY
      const cross = across ? clientY : clientX
      // 魚骨圖的畫面順序和資料順序相反
      const reversed = connector === 'fishbone'
      for (let i = 0; i <= list.length; i++) {
        const before = list[i - 1]
        const after = list[i]
        const from = before ? before.to : after.from - reach
        const to = after ? after.from : before.to + reach
        if (along < from || along > to) continue
        const near = [before, after].filter(Boolean)
        const low = Math.min(...near.map(item => item.low))
        const high = Math.max(...near.map(item => item.high))
        if (cross < low - pad || cross > high + pad) continue
        const score = Math.abs(cross - (low + high) / 2) + (to - from) / 4
        if (best && best.score <= score) continue
        const rawIndex = before && after ? Math.max(before.index, after.index)
          : after ? after.index + (reversed ? 1 : 0) : before.index + (reversed ? 0 : 1)
        const at = before && after ? (from + to) / 2 : before ? before.to + 6 : after.from - 6
        best = { score, parent, rawIndex, across, at, near, anchor: (after || before).node }
      }
    }

    const walk = parent => {
      if (parent.collapsed || moving.has(parent.id)) return
      const groups = new Map()
      parent.children.forEach((node, index) => {
        const box = positions.get(node.id)
        if (!box || getFloatingMeta(node)) return
        // 平衡心智圖左右兩邊各自排
        const key = box.connector === 'mindmap-both' ? box.side : ''
        if (!groups.has(key)) groups.set(key, { connector: box.connector, list: [] })
        groups.get(key).list.push({ node, index })
      })
      for (const { connector, list } of groups.values()) consider(parent, list, connector)
      parent.children.forEach(walk)
    }
    walk(this.doc.root)
    if (!best) return null

    const { parent, rawIndex, across, at, near, anchor } = best
    const side = isBalancedParent(this.doc, parent) ? shownSide(this.doc, anchor) : null
    // 插回原本的位置等於沒搬，不畫線
    if (moving.size === 1) {
      const source = findNodeContext(this.doc.root, this.pending.id)
      if (source.parent === parent && (rawIndex === source.index || rawIndex === source.index + 1) &&
        (!side || side === shownSide(this.doc, source.node))) return null
    }
    const low = Math.min(...near.map(item => item.low))
    const high = Math.max(...near.map(item => item.high))
    if (across) this.showColumnIndicator(at, low - 6, high + 6)
    else this.showIndicator(at, low - 10, high + 10)
    this.showSlot(parent.id, across ? at : (low + high) / 2, across ? (low + high) / 2 : at, across)
    return { parentId: parent.id, rawIndex, side }
  }

  resolveEmptySideDrop(clientX, clientY, sourceContext) {
    if (this.doc.layout !== 'mindmap-both' || sourceContext.parent !== this.doc.root) return null
    // 整批換邊只支援全部都是第一層分支。
    if (this.drag.ids.some(id => findNodeContext(this.doc.root, id)?.parent !== this.doc.root)) return null
    const nextSide = this.sideAt(clientX)
    if (nextSide === shownSide(this.doc, sourceContext.node)) return null
    const rawIndex = this.doc.root.children.length
    this.showIndicator(clientY, clientX - 50, clientX + 50)
    return {
      parentId: this.doc.root.id,
      rawIndex,
      side: nextSide
    }
  }

  sideAt(clientX) {
    const root = this.nodesLayer.querySelector(`[data-node-id="${CSS.escape(this.doc.root.id)}"]`)
    const rootCenter = root ? root.getBoundingClientRect().left + root.getBoundingClientRect().width / 2 : this.canvas.getBoundingClientRect().left + this.canvas.clientWidth / 2
    return clientX < rootCenter ? 'left' : 'right'
  }

  highlightParent(element) {
    element.classList.add('is-drop-parent')
    this.drag.highlighted = element
  }

  showIndicator(screenY, screenLeft, screenRight) {
    const canvasRect = this.canvas.getBoundingClientRect()
    this.indicator.hidden = false
    this.indicator.style.height = ''
    this.indicator.style.left = `${screenLeft - canvasRect.left}px`
    this.indicator.style.top = `${screenY - canvasRect.top}px`
    this.indicator.style.width = `${Math.max(30, screenRight - screenLeft)}px`
  }

  showColumnIndicator(screenX, screenTop, screenBottom) {
    this.showIndicator(screenTop, screenX - 1, screenX + 1)
    this.indicator.style.width = '3px'
    this.indicator.style.height = `${screenBottom - screenTop}px`
  }

  // 接到某個節點底下時，佔位塊放在它長下級的那一邊
  showChildSlot(parentId, rect) {
    const position = this.selection.getPositions().get(parentId)
    const zoom = this.viewport.zoom
    const down = isHorizontalSiblingLayout(position?.connector)
    const x = down ? rect.left + rect.width / 2 : position?.side === 'left' ? rect.left - 40 * zoom : rect.right + 40 * zoom
    const y = down ? rect.bottom + 28 * zoom : rect.top + rect.height / 2
    this.showSlot(parentId, x, y, down)
  }

  // 落點佔位塊，加一條連回上級的預覽線
  showSlot(parentId, screenX, screenY, down) {
    const parent = this.nodesLayer.querySelector(`[data-node-id="${cssEscape(parentId)}"]`)
    if (!parent) return
    if (!this.slot) {
      this.slot = document.createElement('div')
      this.slot.className = 'drop-slot'
      this.slotLine = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      this.slotLine.setAttribute('class', 'drop-link')
      this.slotLine.append(document.createElementNS('http://www.w3.org/2000/svg', 'path'))
      document.body.append(this.slotLine, this.slot)
    }
    const zoom = this.viewport.zoom
    const [width, height] = [44 * zoom, 16 * zoom]
    Object.assign(this.slot.style, { left: `${screenX - width / 2}px`, top: `${screenY - height / 2}px`, width: `${width}px`, height: `${height}px` })
    const from = parent.getBoundingClientRect()
    const fx = down ? from.left + from.width / 2 : screenX < from.left ? from.left : from.right
    const fy = down ? from.bottom : from.top + from.height / 2
    const tx = down ? screenX : screenX + (screenX < fx ? width / 2 : -width / 2)
    const ty = down ? screenY - height / 2 : screenY
    this.slotLine.firstChild.setAttribute('d', down
      ? `M ${fx} ${fy} C ${fx} ${(fy + ty) / 2}, ${tx} ${(fy + ty) / 2}, ${tx} ${ty}`
      : `M ${fx} ${fy} C ${(fx + tx) / 2} ${fy}, ${(fx + tx) / 2} ${ty}, ${tx} ${ty}`)
    this.slot.hidden = false
    this.slotLine.style.display = ''
  }

  hideSlot() {
    if (!this.slot) return
    this.slot.hidden = true
    this.slotLine.style.display = 'none'
  }

  clearDropVisuals() {
    this.hideSlot()
    this.drag?.highlighted?.classList.remove('is-drop-parent')
    if (this.drag) this.drag.highlighted = null
    this.indicator.hidden = true
  }

  cleanup() {
    this.edgeScroll.stop()
    this.clearDropVisuals()
    this.drag?.ghost.remove()
    this.drag?.hint?.remove()
    for (const source of this.drag?.sources || []) source.classList.remove('is-drag-source')
    this.drag = null
    this.pending = null
  }
}

// 選取中「最上層」的節點，依樹的順序（也就是畫面上的兄弟順序）。
export function topSelectedIds(root, selectedIds) {
  const result = []
  const walk = node => {
    for (const child of node.children || []) {
      if (selectedIds.has(child.id) && !getFloatingMeta(child)) result.push(child.id)
      else walk(child)
    }
  }
  walk(root)
  return result
}

// 平衡心智圖裡沒指定左右的節點是照高度自動分的，搬一個進來別人就可能換邊，線畫的位置就不準了：
// 搬完真的會換邊的那幾個，記下原本的邊，跟搬移算同一次復原。沒換邊的一個字都不寫（寫了會跟別台的搬移撞在一起）。
function keepSides(doc, parent, movingIds, move, findFlipped) {
  let kept = []
  return {
    description: move.description,
    affectedIds: move.affectedIds,
    do: () => {
      kept = parent.children
        .filter(node => !movingIds.includes(node.id) && !getFloatingMeta(node))
        .map(node => ({ node, before: node.side, shown: shownSide(doc, node) }))
      if (move.do() === false) return false
      const flipped = new Set(findFlipped(new Map(kept.filter(({ shown }) => shown === 'left' || shown === 'right').map(({ node, shown }) => [node.id, shown]))))
      for (const { node, shown } of kept) if (flipped.has(node.id)) node.side = shown
      return true
    },
    undo: () => {
      for (const { node, before } of kept) node.side = before
      move.undo()
    }
  }
}

// 目標收合著就先展開，跟搬移算同一次復原；不然搬進去的節點會看不到。
export function expandTargetCommand(doc, parentId, move) {
  let expanded = false
  return {
    description: move.description,
    affectedIds: move.affectedIds,
    do: () => {
      if (move.do() === false) return false
      const parent = findNode(doc.root, parentId)
      expanded = Boolean(parent?.collapsed)
      if (expanded) parent.collapsed = false
      return true
    },
    undo: () => {
      if (expanded) findNode(doc.root, parentId).collapsed = true
      move.undo()
    }
  }
}

// 平衡心智圖的概要兩端永遠同側：把其中一個拖到中心主題另一側，整組照原本順序一起過去。
export function withSummaryGroup(doc, ids, { parentId, side }) {
  const parent = findNode(doc.root, parentId)
  if (!side || !parent || !isBalancedParent(doc, parent)) return ids
  const groups = summarySideGroups(parent, doc.summaries)
  const crossing = parent.children.filter(node => ids.includes(node.id) && groups.has(node.id) && ![null, side].includes(shownSide(doc, node)))
  if (!crossing.length) return ids
  return topSelectedIds(doc.root, new Set([...ids, ...crossing.flatMap(node => [...groups.get(node.id).ids])]))
}

// 多個節點搬到同一個上級，一次復原。
export function createMoveNodesCommand(doc, ids, parentId, anchorId, side = null) {
  let done = []
  let summaries = null
  return {
    description: '移動多個節點',
    affectedIds: [...ids, parentId],
    do: () => {
      const parent = findNode(doc.root, parentId)
      if (!parent || ids.some(id => id === parentId || isDescendant(doc.root, id, parentId))) return false
      done = []
      // 同一個上級裡只調順序、換邊的不算搬走
      summaries = trackSummaries(doc, ids.filter(id => findNodeContext(doc.root, id)?.parent !== parent || hasIndexSummaries(doc, parentId)))
      for (const id of ids) {
        const siblings = parent.children.filter(child => child.id !== id)
        const at = anchorId ? siblings.findIndex(child => child.id === anchorId) : -1
        const command = moveNode(doc, id, parentId, at < 0 ? siblings.length : at, side, { followSummaries: false })
        if (command.do() !== false) done.push(command)
      }
      summaries.follow()
      return done.length > 0
    },
    undo: () => {
      for (const command of [...done].reverse()) command.undo()
      summaries.restore()
    }
  }
}

function adjustIndexAfterRemoval(rawIndex, sourceContext, targetParent) {
  return sourceContext.parent === targetParent && sourceContext.index < rawIndex ? rawIndex - 1 : rawIndex
}

function rootInsertionIndex(doc, side, clientY, nodesLayer) {
  const sideChildren = doc.root.children
    .map((node, index) => ({ node, index }))
    .filter(item => !getFloatingMeta(item.node) && shownSide(doc, item.node) === side)
  for (const item of sideChildren) {
    const element = nodesLayer.querySelector(`[data-node-id="${CSS.escape(item.node.id)}"]`)
    if (element && clientY < element.getBoundingClientRect().top + element.getBoundingClientRect().height / 2) return item.index
  }
  return sideChildren.at(-1)?.index + 1 || doc.root.children.length
}

export function clampNodeWidth(value) {
  const width = Number(value)
  return Math.round(Number.isFinite(width) ? Math.max(MIN_NODE_WIDTH, Math.min(MAX_NODE_WIDTH, width)) : MIN_NODE_WIDTH)
}

// 暫時套上新寬度給排版算，回傳還原函式（不進復原紀錄、不存檔）
function previewNodeWidth(doc, ids, width) {
  const changed = ids.map(id => findNode(doc.root, id)).filter(Boolean).map(node => [node, node.style])
  for (const [node, style] of changed) node.style = { ...style, lineStyle: withNodeWidth(style.lineStyle || '', width) }
  return () => { for (const [node, style] of changed) node.style = style }
}

export function createNodeWidthCommand(doc, ids, width) {
  const targetIds = Array.from(new Set(ids || [])).filter(Boolean)
  const nextWidth = clampNodeWidth(width)
  let previous = null
  return {
    description: '調整節點寬度',
    affectedIds: targetIds.slice(),
    do: () => {
      const nodes = targetIds.map(id => findNode(doc.root, id)).filter(Boolean)
      const changed = nodes.filter(node => getNodeWidth(node) !== nextWidth)
      if (changed.length === 0) return false
      if (!previous) previous = changed.map(node => ({ id: node.id, style: structuredCloneSafe(node.style) }))
      for (const node of changed) node.style.lineStyle = withNodeWidth(node.style.lineStyle || '', nextWidth)
      return true
    },
    undo: () => {
      for (const record of previous || []) {
        const node = findNode(doc.root, record.id)
        if (node) node.style = structuredCloneSafe(record.style)
      }
    }
  }
}

function lineDash(style) {
  return ({ dotted: '2 7', dashed: '9 7', 'dash-dot': '10 5 2 5', 'long-dash': '16 8' })[style] || ''
}

function cssEscape(value) {
  return globalThis.CSS?.escape ? CSS.escape(value) : String(value).replace(/["\\]/g, '\\$&')
}
