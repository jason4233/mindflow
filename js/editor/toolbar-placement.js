/**
 * 文字工具列的擺放：上方優先，擋到節點就放下方，再不行往外找最少遮擋的位置。
 * placeToolbar 只算座標（畫布內螢幕座標 {x, y, w, h}，不碰 DOM）；placeNextToNode 量 DOM 後套用。
 */
import { caretRect, settledOffset } from './live-size.js'

const GAP = 10
const REACH = 8 * 24 // 上下最多往外找幾步

// 工具列只會擺在節點附近、畫面裡：範圍外的節點不必比，500 個節點打字才不會卡。
function nearbyWindow(node, size, area) {
  const left = Math.max(area.x, node.x - size.w - GAP)
  const top = Math.max(area.y, node.y - size.h - GAP - REACH)
  return {
    x: left,
    y: top,
    w: Math.min(area.x + area.w, node.x + node.w + size.w + GAP) - left,
    h: Math.min(area.y + area.h, node.y + node.h + size.h + GAP + REACH) - top
  }
}

export function placeToolbar({ node, others: all = [], size, area }) {
  const near = nearbyWindow(node, size, area)
  const others = all.filter(other => overlap(other, near) > 0)
  const clampX = x => Math.max(area.x, Math.min(area.x + area.w - size.w, x))
  const clampY = y => Math.max(area.y, Math.min(area.y + area.h - size.h, y))
  const above = node.y - size.h - GAP
  const below = node.y + node.h + GAP
  const ys = [above, below]
  for (let step = 1; step <= 8; step += 1) ys.push(above - step * 24, below + step * 24)
  const xs = [node.x + node.w / 2 - size.w / 2, node.x, node.x + node.w - size.w]
  // 候選位置不超出「有比對過障礙」的範圍，免得挑到遠處其實有節點的地方。
  for (const other of others) {
    for (const x of [other.x + other.w + GAP, other.x - size.w - GAP]) {
      if (x >= near.x && x + size.w <= near.x + near.w) xs.push(x)
    }
  }

  let best = null
  const columns = new Set(xs.map(clampX))
  for (const rawY of ys) {
    for (const rawX of columns) {
      const box = { x: clampX(rawX), y: clampY(rawY), w: size.w, h: size.h }
      let score = overlap(box, node) * 1e6
      for (const other of others) score += overlap(box, other) * (other.weight || 100)
      // 沒遮擋時挑離編輯中節點最近的；垂直距離比水平偏移重要，上方同分時勝出。
      score += Math.abs(box.y + box.h / 2 - (node.y + node.h / 2)) * 3
        + Math.abs(box.x + box.w / 2 - (node.x + node.w / 2))
        + (box.y > node.y ? 1 : 0)
      if (!best || score < best.score) best = { x: box.x, y: box.y, score }
    }
  }
  return { x: best.x, y: best.y }
}

function overlap(a, b) {
  return Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
    * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
}

// 上次擺位時的條件；節點、工具列大小、可用範圍都沒變就不重擺（打字時不跳、也不重量整張圖）。
const placed = new WeakMap()

// 文字工具列與選取節點的浮動列共用：擺在節點旁，不蓋住節點與鄰居。
export function placeNextToNode(toolbar, nodeElement, nodesLayer) {
  const canvas = nodesLayer.closest('.canvas')
  const canvasRect = canvas.getBoundingClientRect()
  const panel = document.querySelector('#sidepanel:not(.is-collapsed)')?.getBoundingClientRect()
  const panelLeft = panel?.width && panel.width < canvasRect.width / 2 ? panel.left - canvasRect.left : canvas.clientWidth
  // 手機軟鍵盤蓋住的那段不算可用範圍。
  const visible = window.visualViewport
  const bottom = Math.min(canvas.clientHeight, visible ? visible.offsetTop + visible.height - canvasRect.top : Infinity)
  // 窄視窗的頂部工具列有兩排：從它下面開始算
  const header = document.querySelector('#editor-toolbar')?.getBoundingClientRect()
  const top = Math.max(64, header?.height ? header.bottom - canvasRect.top + 8 : 0)
  const area = { x: 8, y: top, w: panelLeft - 16, h: bottom - top - 8 }
  toolbar.style.maxWidth = `${area.w}px`
  // 畫布平移可能還在過渡中：用節點框加上尚未走完的位移算出最終位置。
  const world = nodeElement.closest('.world')
  const settled = settledOffset(world)
  const local = rect => ({ x: rect.left - canvasRect.left + settled.x, y: rect.top - canvasRect.top + settled.y, w: rect.width, h: rect.height })
  let node = local(nodeElement.getBoundingClientRect())
  const size = { w: toolbar.offsetWidth, h: toolbar.offsetHeight }
  // 框大到上下都塞不下工具列時，只要讓開正在打的那一行
  if (node.y - size.h - GAP < area.y && node.y + node.h + GAP + size.h > area.y + area.h) {
    const caret = nodeElement.classList.contains('is-editing') && caretRect(nodeElement.querySelector('.mind-node__text'))
    if (caret) node = { ...node, y: caret.top - canvasRect.top + settled.y, h: caret.height }
  }
  const key = [node.x, node.y, node.w, node.h, size.w, size.h, area.w, area.h].map(Math.round).join()
  const last = placed.get(toolbar)
  if (last?.element === nodeElement && last.key === key) return
  // 打字讓框變大變小時，原來的位置還貼著它、又沒蓋到它就不動，免得工具列一個字跳一下
  const resized = last?.element === nodeElement && nodeElement.classList.contains('is-editing')
    && (Math.round(node.w) !== last.w || Math.round(node.h) !== last.h) && [size.w, size.h, area.w, area.h].map(Math.round).join() === last.frame
  placed.set(toolbar, { element: nodeElement, key, w: Math.round(node.w), h: Math.round(node.h), frame: [size.w, size.h, area.w, area.h].map(Math.round).join() })
  // 其他節點從版面座標換算（不逐個量 DOM），只留畫面附近的。
  const layer = local(nodesLayer.getBoundingClientRect())
  const zoom = node.w / (nodeElement.offsetWidth || node.w || 1)
  const near = nearbyWindow(node, size, area)
  const others = []
  for (const element of nodesLayer.querySelectorAll('.mind-node')) {
    if (element === nodeElement) continue
    const { left, top, width, height } = element.style
    const box = { x: layer.x + parseFloat(left) * zoom, y: layer.y + parseFloat(top) * zoom, w: parseFloat(width) * zoom, h: parseFloat(height) * zoom }
    if (overlap(box, near) > 0) others.push({ ...box, weight: element.classList.contains('mind-node--root') || element.classList.contains('is-selected') ? 1e4 : 100 })
  }
  const zoomControls = canvas.querySelector('.zoom-controls')
  if (zoomControls) {
    const rect = zoomControls.getBoundingClientRect()
    others.push({ x: rect.left - canvasRect.left, y: rect.top - canvasRect.top, w: rect.width, h: rect.height })
  }
  if (resized) {
    const box = { x: parseFloat(toolbar.style.left), y: parseFloat(toolbar.style.top), ...size }
    const away = Math.max(node.y - (box.y + box.h), box.y - (node.y + node.h))
    if (away >= GAP - 2 && away <= GAP + 30 && !others.some(other => overlap(box, other) > 0)) return
  }
  const { x, y } = placeToolbar({ node, others, size, area })
  toolbar.style.left = `${x}px`
  toolbar.style.top = `${y}px`
}
