/**
 * 將 model + layout 座標冪等渲染為 SVG 連線、HTML 節點與可擴充 overlay。
 */
import { collectMapRoots, countDescendants, getFloatingMeta, walkNodes } from './model.js'
import { rememberPositions } from './summary-geometry.js'
import { iconStripSize } from './icon-strip.js'
import { getLineAppearance, getNodeAppearance, getTheme } from './themes.js'
import { strings } from '../strings.js'

const SVG_NS = 'http://www.w3.org/2000/svg'
const overlays = new Set()
// 只跟座標有關、畫在節點外面的那幾層（關聯線、概要）：打字中框變大時要跟著重畫
const geometryOverlays = new Set()
let lastContext = null

export function registerOverlay(drawFn, { geometry = false } = {}) {
  if (typeof drawFn !== 'function') throw new TypeError('Overlay 必須是函式')
  overlays.add(drawFn)
  if (geometry) geometryOverlays.add(drawFn)
  return () => { overlays.delete(drawFn); geometryOverlays.delete(drawFn) }
}

/** 節點一個都不重建，只把大小、位置、連線、關聯線、概要換成新座標（打字中、拖著改大小的預覽用）。 */
export function reflow(doc, positions, { svgLayer, nodesLayer }) {
  if (!lastContext) return
  finishLayoutAnimation()
  rememberPositions(doc, positions)
  for (const element of nodesLayer.querySelectorAll('.mind-node')) {
    const position = positions.get(element.dataset.nodeId)
    if (!position) continue
    element.dataset.side = position.side || ''
    const next = { left: `${position.x}px`, top: `${position.y}px`, width: `${position.w}px`, height: `${position.h}px` }
    for (const key in next) if (element.style[key] !== next[key]) element.style[key] = next[key]
  }
  for (const path of svgLayer.querySelectorAll(':scope > .connection-path')) {
    const parent = positions.get(path.dataset.linkParent)
    const child = positions.get(path.dataset.childId)
    if (!parent || !child) continue
    const d = getConnectionPath(parent, child, path.dataset.linkShape, child.connector || doc.layout)
    if (path.getAttribute('d') !== d) path.setAttribute('d', d)
  }
  for (const element of svgLayer.querySelectorAll(':scope > :not(.connection-path)')) element.remove()
  for (const element of nodesLayer.querySelectorAll(':scope > .summary-node, :scope > .relation-handles-layer')) element.remove()
  drawOverlays(geometryOverlays, { ...lastContext, doc, positions })
}

function drawOverlays(list, context) {
  for (const draw of list) {
    try {
      draw(context)
    } catch (error) {
      console.error('MindFlow overlay 渲染失敗', error)
    }
  }
}

// 量節點大小前要先把文字畫成畫面上的樣子（公式是畫出來的，不是那串代碼）
let decorateText = () => {}
export function registerTextDecorator(decorate) { decorateText = decorate }

const EMPTY_WIDTH = 44

export function createMeasureFn(measureLayer, doc) {
  const probe = document.createElement('div')
  const text = document.createElement('div')
  text.className = 'mind-node__text'
  probe.append(text)
  measureLayer.replaceChildren(probe)

  return (node, depth) => {
    const activeTheme = getTheme(doc.themeId)
    const appearance = getNodeAppearance(node, depth, activeTheme)
    probe.className = nodeClassName(depth)
    applyAppearance(probe, appearance, activeTheme.branchPalette[0])
    probe.style.position = 'static'
    probe.style.width = 'max-content'
    probe.style.height = 'auto'
    const icons = iconStripSize(node)
    probe.style.maxWidth = `${250 + icons.w}px`
    probe.style.paddingLeft = `${(Number(appearance.paddingX) || 0) + icons.w}px`
    // 字刪光、也沒有圖片圖示的節點照一個空行量，再給最小寬度：看得到、點得到（文件裡照舊是空字串）
    // 有圖片或圖示的本來就看得到，大小一點都不動
    const empty = !String(node.text ?? '').trim() && !node.image?.src && !icons.w
    setTextContent(text, empty ? '\u200b' : node.text, empty ? null : appearance.richText)
    decorateText(text)
    const rect = probe.getBoundingClientRect()
    let width = Math.ceil(rect.width)
    let height = Math.max(Math.ceil(rect.height), icons.h ? icons.h + 4 : 0)
    if (empty) width = Math.max(width, EMPTY_WIDTH)
    if (appearance.shape === 'circle') width = height = Math.max(width, height, 48)
    if (appearance.shape === 'ellipse') width = Math.max(width, height * 1.65)
    if (appearance.shape === 'diamond') {
      width = Math.max(width + 28, height * 1.7)
      height += 18
    }
    return { w: width, h: height }
  }
}

export function render(doc, positions, {
  svgLayer,
  nodesLayer,
  onToggleCollapse = () => {},
  views = null
}) {
  rememberPositions(doc, positions)
  const activeTheme = getTheme(doc.themeId)
  // 正在滑的節點讀到的是滑到一半的位置，接著從那裡滑
  const previousRects = readRenderedRects(nodesLayer)
  const previousLinks = readRenderedLinks(svgLayer)
  stopLayoutAnimation()
  const nodeLookup = new Map()
  const parentLookup = new Map()
  const branchLookup = buildBranchLookup(doc.root, activeTheme)

  // 獨立心智圖（懸浮）自成一張圖：depth 從 0 起算，所以它渲染成中心主題、子節點是分支；
  // 也不畫「原圖 → 獨立圖」的連線，否則兩張圖看起來還是同一張。
  const independentIds = new Set()
  walkNodes(doc.root, (node, parent, depth) => {
    const isIndependentRoot = parent === doc.root && Boolean(getFloatingMeta(node))
    const inIndependentMap = isIndependentRoot || Boolean(parent && independentIds.has(parent.id))
    if (inIndependentMap) independentIds.add(node.id)
    nodeLookup.set(node.id, { node, parent, depth: inIndependentMap ? depth - 1 : depth })
    if (parent && !isIndependentRoot) parentLookup.set(node.id, parent.id)
  }, { includeHidden: false })

  const fragment = document.createDocumentFragment()
  const elements = new Map()
  for (const [id, position] of positions) {
    const record = nodeLookup.get(id)
    if (!record) continue
    const element = createNodeElement(record.node, record.depth, position, activeTheme, branchLookup.get(id), onToggleCollapse)
    elements.set(id, element)
    fragment.append(element)
  }
  nodesLayer.replaceChildren(fragment)

  const paths = document.createDocumentFragment()
  const links = new Map()
  for (const [childId, parentId] of parentLookup) {
    const parentPosition = positions.get(parentId)
    const childPosition = positions.get(childId)
    const record = nodeLookup.get(childId)
    if (!parentPosition || !childPosition || !record) continue
    const branchColor = branchLookup.get(childId) || activeTheme.branchPalette[0]
    const appearance = getLineAppearance(record.node, record.depth, activeTheme, branchColor)
    const layoutName = childPosition.connector || doc.layout
    const connection = createConnection(parentPosition, childPosition, appearance, layoutName)
    // 標記這條線屬於哪個子節點：拖曳整張獨立圖時要一起平移圖內連線，
    // 用索引對位很脆弱（節點缺 position 就整排錯位）。
    connection.dataset.childId = childId
    // 節點移動中要照當下的位置重畫這條線
    connection.dataset.linkParent = parentId
    connection.dataset.linkShape = appearance.shape
    connection.dataset.linkLayout = layoutName
    links.set(childId, connection)
    paths.append(connection)
  }
  svgLayer.replaceChildren(paths)
  animateLayoutChange({ positions, elements, links, previousRects, previousLinks, svgLayer, views })

  const canvas = nodesLayer.closest('.canvas')
  if (canvas) canvas.style.background = doc.canvas?.background || activeTheme.canvasBg
  const context = { doc, positions, svgLayer, nodesLayer, canvas, theme: activeTheme, nodeLookup, branchLookup }
  lastContext = context
  drawOverlays(overlays, context)
}

function createNodeElement(node, depth, position, activeTheme, branchColor, onToggleCollapse) {
  const element = document.createElement('div')
  const appearance = getNodeAppearance(node, depth, activeTheme)
  element.className = nodeClassName(depth)
  element.dataset.nodeId = node.id
  element.dataset.depth = String(depth)
  element.dataset.side = position.side || ''
  element.style.left = `${position.x}px`
  element.style.top = `${position.y}px`
  element.style.width = `${position.w}px`
  element.style.height = `${position.h}px`
  applyAppearance(element, appearance, branchColor)

  const text = document.createElement('div')
  text.className = 'mind-node__text'
  setTextContent(text, node.text, appearance.richText)
  element.append(text)

  // 電腦版根節點不顯示摺疊鈕（Ctrl+/ 仍可切換）；手機沒有鍵盤，中心主題也要有。
  if ((depth > 0 || document.body.classList.contains('is-mobile-chrome')) && node.children.length > 0) {
    const control = document.createElement('button')
    control.type = 'button'
    control.className = `collapse-control${node.collapsed ? ' is-collapsed' : ''}`
    control.dataset.collapseControl = 'true'
    control.textContent = node.collapsed ? `+${countDescendants(node)}` : '−'
    control.setAttribute('aria-label', node.collapsed ? strings.editor.expand : strings.editor.collapse)
    control.addEventListener('pointerdown', event => event.stopPropagation())
    control.addEventListener('click', event => {
      event.stopPropagation()
      onToggleCollapse(node.id)
    })
    element.append(control)
  }

  return element
}

function nodeClassName(depth) {
  const levelClass = depth === 0 ? 'mind-node--root' : depth === 1 ? 'mind-node--branch' : 'mind-node--leaf'
  return `mind-node ${levelClass}`
}

function applyAppearance(element, appearance, branchColor) {
  const shape = appearance.shape
  element.dataset.shape = shape
  element.style.setProperty('--branch-color', branchColor || appearance.lineColor)
  element.style.padding = `${Number(appearance.paddingY) || 0}px ${Number(appearance.paddingX) || 0}px`
  element.style.background = appearance.fill
  element.style.color = appearance.textColor
  element.style.borderColor = appearance.borderColor
  element.style.borderWidth = `${Number(appearance.borderWidth) || 0}px`
  element.style.borderStyle = cssBorderStyle(appearance.borderStyle)
  element.style.fontSize = `${Number(appearance.fontSize) || 13}px`
  element.style.fontFamily = appearance.fontFamily
  element.style.fontWeight = appearance.bold ? '700' : '400'
  element.style.fontStyle = appearance.italic ? 'italic' : 'normal'
  element.style.textDecoration = [appearance.underline && 'underline', appearance.strike && 'line-through'].filter(Boolean).join(' ')
  element.style.textAlign = appearance.textAlign
  element.style.lineHeight = String(appearance.lineHeight)
  const shapeRadius = ({ rounded: 4, 'rounded-large': 10, 'soft-rect': 16 })[shape]
  element.style.borderRadius = shape.includes('pill') ? '999px' : ['circle', 'ellipse'].includes(shape) ? '50%' : `${appearance.hasCustomRadius ? Math.max(0, Number(appearance.radius) || 0) : (shapeRadius ?? Math.max(0, Number(appearance.radius) || 0))}px`
  element.style.clipPath = shape === 'diamond'
    ? 'polygon(50% 0, 100% 50%, 50% 100%, 0 50%)'
    : shape === 'parallelogram'
      ? 'polygon(12% 0, 100% 0, 88% 100%, 0 100%)'
      : ''
  if (shape === 'underline') {
    element.style.background = 'transparent'
    element.style.borderWidth = '0 0 2px'
    element.style.borderColor = branchColor || appearance.borderColor || appearance.lineColor
  }
}

function createConnection(parent, child, appearance, layoutName) {
  const pathData = getConnectionPath(parent, child, appearance.shape, layoutName)

  const path = document.createElementNS(SVG_NS, 'path')
  path.classList.add('connection-path')
  path.setAttribute('d', pathData)
  path.setAttribute('stroke', appearance.color)
  path.setAttribute('stroke-width', String(appearance.width))
  const dash = strokeDasharray(appearance.style)
  if (dash) path.setAttribute('stroke-dasharray', dash)
  return path
}

export function getConnectionPath(parent, child, appearanceShape = 'curved', layoutName = '') {
  if (layoutName === 'org') {
    const startX = parent.x + parent.w / 2
    const startY = parent.y + parent.h
    const endX = child.x + child.w / 2
    const endY = child.y
    const middleY = (startY + endY) / 2
    return `M ${startX} ${startY} L ${startX} ${middleY} L ${endX} ${middleY} L ${endX} ${endY}`
  }

  if (layoutName === 'tree-right' || layoutName === 'tree-left' || layoutName === 'tree') {
    const leftward = layoutName === 'tree-left'
    const startX = leftward ? parent.x + parent.w - 12 : parent.x + 12
    const startY = parent.y + parent.h
    const endX = leftward ? child.x + child.w : child.x
    const endY = child.y + child.h / 2
    return `M ${startX} ${startY} L ${startX} ${endY} L ${endX} ${endY}`
  }

  if (layoutName === 'fishbone') {
    const startX = child.x < parent.x ? parent.x : parent.x + parent.w
    const startY = parent.y + parent.h / 2
    const endX = child.x < parent.x ? child.x + child.w : child.x
    const endY = child.y + child.h / 2
    const tailX = endX + (startX > endX ? 12 : -12)
    return `M ${startX} ${startY} L ${tailX} ${endY} L ${endX} ${endY}`
  }

  if (layoutName === 'timeline-h') {
    const startX = parent.x + parent.w
    const startY = parent.y + parent.h / 2
    const endX = child.x + child.w / 2
    const endY = child.y < parent.y ? child.y + child.h : child.y
    return `M ${startX} ${startY} L ${endX} ${startY} L ${endX} ${endY}`
  }

  if (layoutName === 'timeline-v') {
    const startX = parent.x + parent.w / 2
    const startY = parent.y + parent.h
    const endX = child.x < parent.x ? child.x + child.w : child.x
    const endY = child.y + child.h / 2
    return `M ${startX} ${startY} L ${startX} ${endY} L ${endX} ${endY}`
  }

  const goesRight = child.x >= parent.x
  const startX = goesRight ? parent.x + parent.w : parent.x
  const endX = goesRight ? child.x : child.x + child.w
  const startY = parent.y + parent.h / 2
  const endY = child.y + child.h / 2
  const middleX = (startX + endX) / 2
  let pathData
  if (appearanceShape === 'straight') {
    pathData = `M ${startX} ${startY} L ${endX} ${endY}`
  } else if (appearanceShape === 'orthogonal') {
    pathData = `M ${startX} ${startY} L ${middleX} ${startY} L ${middleX} ${endY} L ${endX} ${endY}`
  } else {
    const controlOffset = Math.max(20, Math.abs(endX - startX) * 0.5)
    const cp1X = goesRight ? startX + controlOffset : startX - controlOffset
    const cp2X = goesRight ? endX - controlOffset : endX + controlOffset
    pathData = `M ${startX} ${startY} C ${cp1X} ${startY}, ${cp2X} ${endY}, ${endX} ${endY}`
  }

  return pathData
}

// 畫面與匯出共用的分支配色
export function buildBranchLookup(root, activeTheme) {
  const palette = activeTheme.branchPalette
  const lookup = new Map()
  // 每張心智圖各自從 palette 頭開始配色：獨立心智圖是中心主題，
  // 它的第一層子節點才是分支，不該共用主圖某一條分支的顏色。
  for (const mapRoot of collectMapRoots(root)) {
    lookup.set(mapRoot.id, palette[0])
    const branches = (mapRoot.children || []).filter(child => !(mapRoot === root && getFloatingMeta(child)))
    branches.forEach((branch, index) => {
      const color = activeTheme.rainbow ? palette[index % palette.length] : palette[0]
      walkNodes(branch, node => lookup.set(node.id, color))
    })
  }
  return lookup
}

function readRenderedRects(nodesLayer) {
  const result = new Map()
  for (const element of nodesLayer.querySelectorAll('.mind-node')) {
    const x = Number.parseFloat(element.style.left)
    const y = Number.parseFloat(element.style.top)
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    result.set(element.dataset.nodeId, {
      x, y, w: Number.parseFloat(element.style.width) || 0, h: Number.parseFloat(element.style.height) || 0
    })
  }
  return result
}

function readRenderedLinks(svgLayer) {
  return new Map([...svgLayer.querySelectorAll(':scope > .connection-path')].map(path => [path.dataset.childId, path]))
}

/** 節點滑到新位置要多久。 */
export const LAYOUT_MOVE_MS = 320
const MOVE_MS = 300
const FADE_MS = 200
// 跟原本的 CSS 過渡同一條曲線
const ease = cubicBezier(.2, .8, .2, 1)

// 節點和連線由同一個迴圈、在同一格畫面裡寫進去，線才不會比節點快或慢
let motion = null
let fadeTimer = 0

function stopLayoutAnimation() {
  if (!motion) return
  window.cancelAnimationFrame(motion.frame)
  window.clearTimeout(motion.timer)
  motion = null
}

/** 要拿節點目前的座標當起點做事（拖整張獨立圖、拉大小）之前，先讓滑到一半的直接到位。 */
export function finishLayoutAnimation() {
  if (!motion) return
  const running = motion
  stopLayoutAnimation()
  drawFrame(running, 1)
  for (const { element } of running.nodes) element.classList.remove('is-layout-moving')
}

function animateLayoutChange({ positions, elements, links, previousRects, previousLinks, svgLayer, views }) {
  // 剛開檔沒有舊畫面，不用過渡
  if (!previousRects.size || globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  // 畫面外的直接到位：大圖一次動上千個節點會掉格，看不到的不用動
  const seen = box => !views || views.some(view => box.x < view.x + view.width + 200 && box.x + box.w > view.x - 200 &&
    box.y < view.y + view.height + 200 && box.y + box.h > view.y - 200)
  const moved = id => {
    const from = previousRects.get(id)
    const to = positions.get(id)
    return from && to && (Math.abs(from.x - to.x) > 0.5 || Math.abs(from.y - to.y) > 0.5)
  }
  const run = { nodes: [], lines: [], start: 0, frame: 0, timer: 0 }
  const entering = []
  const sliding = new Set()
  for (const [id, element] of elements) {
    const before = previousRects.get(id)
    if (!before) { entering.push(element); continue }
    if (!moved(id)) continue
    const to = positions.get(id)
    if (!seen(to) && !seen({ ...to, x: before.x, y: before.y })) continue
    element.classList.add('is-layout-moving')
    sliding.add(id)
    run.nodes.push({ element, from: before, to, left: '', top: '' })
  }
  // 一條線的兩端各自從哪裡到哪裡：跟節點本身走同一段（沒在滑的節點，線端也不動），大小用新的
  const track = id => {
    const to = positions.get(id)
    return { from: sliding.has(id) ? previousRects.get(id) : to, to }
  }
  const addLine = (path, parent, child, shape, layoutName) => {
    const ends = [parent.from, parent.to, child.from, child.to]
    const x = Math.min(...ends.map(end => end.x))
    const y = Math.min(...ends.map(end => end.y))
    const box = { x, y, w: Math.max(...ends.map((end, i) => end.x + (i < 2 ? parent : child).to.w)) - x,
      h: Math.max(...ends.map((end, i) => end.y + (i < 2 ? parent : child).to.h)) - y }
    if (seen(box)) run.lines.push({ path, parent, child, shape, layoutName, d: path.getAttribute('d') })
  }
  for (const [childId, path] of links) {
    const { linkParent: parentId, linkShape: shape, linkLayout: layoutName } = path.dataset
    if (!previousLinks.has(childId)) entering.push(path)
    if (moved(childId) || moved(parentId)) addLine(path, track(parentId), track(childId), shape, layoutName)
  }
  // 刪掉、收起來的線：淡出，上級還在的那一端跟著上級走
  const leaving = []
  for (const [childId, path] of previousLinks) {
    if (links.has(childId)) continue
    const { linkParent: parentId, linkShape: shape, linkLayout: layoutName } = path.dataset
    const rect = previousRects.get(childId)
    if (!rect) continue
    // 換掉類別：演示、拖曳獨立圖找「連線」時不能把快消失的也算進去
    path.setAttribute('class', 'connection-leaving')
    delete path.dataset.childId
    svgLayer.prepend(path)
    leaving.push(path)
    if (moved(parentId)) addLine(path, track(parentId), { from: rect, to: rect }, shape, layoutName)
  }

  for (const element of entering) element.classList.add('is-entering')
  if (entering.length || leaving.length) {
    window.clearTimeout(fadeTimer)
    fadeTimer = window.setTimeout(() => {
      for (const element of entering) element.classList.remove('is-entering')
      for (const path of leaving) path.remove()
    }, FADE_MS + 40)
  }

  if (!run.nodes.length && !run.lines.length) return
  motion = run
  // 第一格畫在舊位置
  drawFrame(run, 0)
  const tick = now => {
    if (motion !== run) return
    run.start ||= now
    const elapsed = (now - run.start) / MOVE_MS
    if (elapsed >= 1) { finishLayoutAnimation(); return }
    drawFrame(run, ease(Math.max(0, elapsed)))
    run.frame = window.requestAnimationFrame(tick)
  }
  run.frame = window.requestAnimationFrame(tick)
  // 分頁藏起來時不會有下一格，時間到一樣收尾
  run.timer = window.setTimeout(() => { if (motion === run) finishLayoutAnimation() }, MOVE_MS + 400)
}

function drawFrame(run, t) {
  const at = ({ from, to }) => ({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t, w: to.w, h: to.h })
  for (const item of run.nodes) {
    const { element } = item
    // 有別人改過這個節點的位置（打字中框長大）就讓給他
    if (item.gone || (item.left && element.style.left !== item.left)) { item.gone = true; continue }
    const box = t >= 1 ? item.to : at(item)
    element.style.left = `${box.x}px`
    element.style.top = `${box.y}px`
    item.left = element.style.left
  }
  for (const line of run.lines) {
    const { path } = line
    if (line.gone || path.getAttribute('d') !== line.d) { line.gone = true; continue }
    line.d = getConnectionPath(at(line.parent), at(line.child), line.shape, line.layoutName)
    path.setAttribute('d', line.d)
  }
}

function cubicBezier(x1, y1, x2, y2) {
  const curve = (a, b, u) => 3 * a * u * (1 - u) ** 2 + 3 * b * u * u * (1 - u) + u ** 3
  return x => {
    let low = 0
    let high = 1
    for (let i = 0; i < 20; i++) {
      const middle = (low + high) / 2
      if (curve(x1, x2, middle) < x) low = middle
      else high = middle
    }
    return curve(y1, y2, low)
  }
}

function setTextContent(element, plainText, richText) {
  // 墊的那個看不見的字元，跟他自己貼的長得一樣：在這裡標清楚，打字時才知道要不要拿掉（edit.js）
  element.toggleAttribute('data-padded', !plainText)
  if (!richText) {
    element.textContent = plainText || '\u200b'
    return
  }
  const template = document.createElement('template')
  template.innerHTML = richText
  sanitizeRichTree(template.content)
  element.replaceChildren(template.content.cloneNode(true))
  if (!element.textContent) element.textContent = plainText || '\u200b'
}

function sanitizeRichTree(root) {
  const allowedTags = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'SPAN', 'BR', 'DIV'])
  const allowedStyles = new Set(['color', 'background-color', 'font-family', 'font-size', 'font-weight', 'font-style', 'text-decoration'])
  for (const element of Array.from(root.querySelectorAll('*'))) {
    if (!allowedTags.has(element.tagName)) {
      element.replaceWith(...element.childNodes)
      continue
    }
    for (const attribute of Array.from(element.attributes)) {
      if (attribute.name !== 'style') element.removeAttribute(attribute.name)
    }
    if (element.hasAttribute('style')) {
      const kept = []
      for (const property of allowedStyles) {
        const value = element.style.getPropertyValue(property)
        if (value && !/url\s*\(|expression\s*\(/i.test(value)) kept.push(`${property}:${value}`)
      }
      if (kept.length > 0) element.setAttribute('style', kept.join(';'))
      else element.removeAttribute('style')
    }
  }
}

function cssBorderStyle(value) {
  return ({ dotted: 'dotted', dashed: 'dashed', 'dash-dot': 'dashed', 'long-dash': 'dashed' })[value] || 'solid'
}

function strokeDasharray(value) {
  return ({ dotted: '2 5', dashed: '7 5', 'dash-dot': '10 4 2 4', 'long-dash': '14 6 3 6' })[value] || ''
}

// 畫面與匯出共用的浮水印單格（260×150 重複鋪滿）
export function watermarkText(watermark) {
  const angle = watermark.rotation === 'right' ? 24 : watermark.rotation === 'horizontal' ? 0 : -24
  const opacity = Math.max(0, Math.min(1, watermark.opacity / 100))
  return `<text x="130" y="75" dominant-baseline="middle" text-anchor="middle" transform="rotate(${angle} 130 75)" font-family="Segoe UI, sans-serif" font-size="${Number(watermark.size) || 18}" font-weight="600" fill="${escapeXml(watermark.color)}" fill-opacity="${opacity}">${escapeXml(watermark.text)}</text>`
}

function drawWatermark({ doc, canvas, theme }) {
  if (!canvas) return
  let layer = canvas.querySelector(':scope > .canvas-watermark')
  if (!layer) {
    layer = document.createElement('div')
    layer.className = 'canvas-watermark'
    canvas.prepend(layer)
  }
  const watermark = doc.canvas?.watermark
  layer.hidden = !watermark?.enabled
  if (layer.hidden) return
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="260" height="150" viewBox="0 0 260 150">${watermarkText(watermark)}</svg>`
  layer.style.backgroundImage = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
}

function escapeXml(value) {
  return String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character])
}

registerOverlay(drawWatermark)
