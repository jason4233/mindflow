/**
 * 全域與局部佈局引擎；只依賴 Doc 與 measureFn，絕不讀寫 DOM 或修改輸入資料。
 */

import { SPACING_MIN, getFloatingMeta } from './model.js'
import { summarySideGroups } from './summary-geometry.js'
import { DEFAULT_SPACING, getScopedSpacing } from './themes.js'
import { iconStripSize } from './icon-strip.js'

export const HORIZONTAL_GAP = 48
export const VERTICAL_GAP = 42
export const SIBLING_GAP = 16
export const SUBTREE_GAP = 26
export const TREE_INDENT = 46

export const LAYOUT_DEFINITIONS = Object.freeze([
  { id: 'mindmap-both', name: '心智圖', group: 'mindmap' },
  { id: 'mindmap-right', name: '邏輯圖 · 向右', group: 'logic' },
  { id: 'mindmap-left', name: '邏輯圖 · 向左', group: 'logic' },
  { id: 'org', name: '組織圖', group: 'org' },
  { id: 'tree-right', name: '目錄樹', group: 'tree' },
  { id: 'timeline-h', name: '水平時間軸', group: 'timeline' },
  { id: 'timeline-v', name: '垂直時間軸', group: 'timeline' },
  { id: 'fishbone', name: '魚骨圖', group: 'fishbone' }
])

const LAYOUT_ALIASES = Object.freeze({
  mindmap: 'mindmap-both',
  'logic-right': 'mindmap-right',
  'logic-left': 'mindmap-left',
  tree: 'tree-right'
})

const SUPPORTED_LAYOUTS = new Set([
  ...LAYOUT_DEFINITIONS.map(item => item.id),
  'tree-left'
])

export function normalizeLayoutName(value, fallback = 'mindmap-both') {
  const candidate = LAYOUT_ALIASES[String(value || '')] || String(value || '')
  if (SUPPORTED_LAYOUTS.has(candidate)) return candidate
  const safeFallback = LAYOUT_ALIASES[String(fallback || '')] || String(fallback || '')
  return SUPPORTED_LAYOUTS.has(safeFallback) ? safeFallback : 'mindmap-both'
}

export function isLayoutName(value) {
  const candidate = LAYOUT_ALIASES[String(value || '')] || String(value || '')
  return SUPPORTED_LAYOUTS.has(candidate)
}

/**
 * keep：Map（節點編號 → 'left'｜'right'），平衡心智圖裡要留在這一側的節點。沒指定左右、自動分又會換邊的，
 * 照 keep 排，並呼叫 onFlip(編號)。從第一個分到最後一個，前面留住的會算進後面的分法，所以排一次就找齊。
 */
export function layout(doc, measureFn, { keep = null, onFlip } = {}) {
  if (!doc?.root || typeof measureFn !== 'function') return new Map()

  const globalLayout = normalizeLayoutName(doc.layout)
  // 獨立心智圖（懸浮）不參與主圖排版：留在主樹裡會佔掉一個子節點位置，
  // 在原圖上留下一條通往空位的連線殘段（晨睿 2026-09-06 回報的畫面）。
  const independentRoots = (Array.isArray(doc.root.children) ? doc.root.children : [])
    .filter(child => getFloatingMeta(child))
  const scaleX = documentScale(doc.canvas?.spacingH)
  const scaleY = documentScale(doc.canvas?.spacingV)
  // 間距縮小：排版時縮空隙（節點大小不變，不會疊）；放大：排完再把中心距離拉開。
  const gap = { x: Math.min(1, scaleX), y: Math.min(1, scaleY) }
  const spread = { x: Math.max(1, scaleX), y: Math.max(1, scaleY) }

  const meta = buildMeta(doc.root, 0, measureFn, independentRoots)
  const context = { summaries: doc.summaries, keep, onFlip }
  const box = composeSubtree(meta, globalLayout, null, gap, context)
  applyManualOffsets(box.positions, meta)
  spreadAround(box.positions, doc.root.id, spread)
  const root = box.positions.get(doc.root.id)
  if (!root) return new Map()
  const rootOffset = manualOffset(doc.root)

  // 根節點中心固定在世界座標原點，切換佈局時 viewport 不會無故漂移。
  const centered = translatePositions(box.positions, rootOffset.x - root.x - root.w / 2, rootOffset.y - root.y - root.h / 2)

  // 每張獨立心智圖用同一套演算法自成一棵樹（depth 從 0 起算＝中心主題），
  // 再整棵平移到它自己的座標，子節點因此永遠跟著走。
  for (const independent of independentRoots) {
    const anchor = getFloatingMeta(independent)
    const subMeta = buildMeta(independent, 0, measureFn)
    const subBox = composeSubtree(subMeta, globalLayout, null, gap, context)
    if (!subBox.positions.get(independent.id)) continue
    applyManualOffsets(subBox.positions, subMeta)
    spreadAround(subBox.positions, independent.id, spread)
    // token 座標定義為獨立圖 root 的最終位置：先套後代的手動位移，再整棵對齊 token，
    // 這樣舊檔即使 root 帶 legacy offset 也不會位移（過去 overlay 會把 root 壓回 token）。
    const offsetRoot = subBox.positions.get(independent.id)
    const placed = translatePositions(subBox.positions, anchor.x - offsetRoot.x, anchor.y - offsetRoot.y)
    for (const [id, position] of placed) centered.set(id, position)
  }
  return centered
}

function buildMeta(node, depth, measureFn, excluded = []) {
  const measured = measureFn(node, depth) || {}
  // 圖片最寬 360 再加左右留白，不能被一般節點的 360 上限切掉。
  const w = finiteDimension(measured.w, 80, (node.image?.src ? 520 : 360) + iconStripSize(node).w)
  const h = finiteDimension(measured.h, 32, 1000)
  // 圖示在節點框裡面（量測時已經算進寬高），排版不用另外留位置
  return {
    node,
    depth,
    w,
    h,
    children: node.collapsed
      ? []
      : (Array.isArray(node.children) ? node.children : [])
        .filter(child => !excluded.includes(child))
        .map(child => buildMeta(child, depth + 1, measureFn))
  }
}

// branchSide：平衡心智圖裡這棵子樹長在哪一側。只有中心主題左右分配，下面每一層都順著自己那一側往外長。
function composeSubtree(meta, inheritedLayout, branchSide, inheritedGap, context) {
  const scoped = getScopedSpacing(meta.node)
  const scale = { x: scopedScale(scoped?.spacingH), y: scopedScale(scoped?.spacingV) }
  const gap = { x: inheritedGap.x * Math.min(1, scale.x), y: inheritedGap.y * Math.min(1, scale.y) }
  const finish = () => {
    spreadAround(positions, meta.node.id, { x: Math.max(1, scale.x), y: Math.max(1, scale.y) })
    return makeBox(meta, positions)
  }
  const localLayout = normalizeStructure(meta.node.style?.structure, inheritedLayout)
  const positions = new Map([[
    meta.node.id,
    { x: 0, y: 0, w: meta.w, h: meta.h, depth: meta.depth, side: null, connector: null }
  ]])
  if (meta.children.length === 0) return makeBox(meta, positions)

  const compose = (child, side = null) => ({ meta: child, box: composeSubtree(child, localLayout, side, gap, context) })
  if (localLayout === 'mindmap-both') {
    // 節點自己指定平衡心智圖時照它的（左右分）；繼承來的才順著所在側。
    const ownStructure = !isInheritStructure(meta.node.style?.structure)
    if (branchSide && !ownStructure) {
      arrangeVerticalGroup(meta, positions, meta.children.map(child => compose(child, branchSide)), branchSide === 'left' ? -1 : 1, 'mindmap-both', gap)
    } else arrangeBalanced(meta, positions, compose, gap, context)
    return finish()
  }

  const children = meta.children.map(child => compose(child))
  if (localLayout === 'mindmap-left') arrangeVerticalGroup(meta, positions, children, -1, localLayout, gap)
  else if (localLayout === 'org') arrangeOrg(meta, positions, children, gap)
  else if (localLayout === 'tree-right' || localLayout === 'tree-left') arrangeTree(meta, positions, children, localLayout, gap)
  else if (localLayout === 'timeline-h') arrangeTimelineHorizontal(meta, positions, children, gap)
  else if (localLayout === 'timeline-v') arrangeTimelineVertical(meta, positions, children, gap)
  else if (localLayout === 'fishbone') arrangeFishbone(meta, positions, children, gap)
  else arrangeVerticalGroup(meta, positions, children, 1, 'mindmap-right', gap)

  return finish()
}

const ownSide = node => node?.side === 'left' || node?.side === 'right' ? node.side : null

function arrangeBalanced(meta, positions, compose, gap, { summaries, keep, onFlip }) {
  const groups = { left: [], right: [] }
  let leftHeight = 0
  let rightHeight = 0
  const together = summarySideGroups(meta.node, summaries)
  for (const childMeta of meta.children) {
    const group = together.get(childMeta.node.id)
    const fixed = group ? group.side : ownSide(childMeta.node)
    const auto = leftHeight <= rightHeight ? 'left' : 'right'
    const kept = keep?.get(childMeta.node.id) ?? auto
    const side = fixed || kept
    if (!fixed && kept !== auto) onFlip(childMeta.node.id)
    if (group) group.side = side
    const child = compose(childMeta, side)
    groups[side].push(child)
    const height = child.box.bounds.height + (groups[side].length > 1 ? SUBTREE_GAP * gap.y : 0)
    if (side === 'left') leftHeight += height
    else rightHeight += height
  }
  arrangeVerticalGroup(meta, positions, groups.left, -1, 'mindmap-both', gap)
  arrangeVerticalGroup(meta, positions, groups.right, 1, 'mindmap-both', gap)
}

function arrangeVerticalGroup(meta, positions, children, direction, connector, gap) {
  if (children.length === 0) return
  const totalHeight = children.reduce((sum, child) => sum + child.box.bounds.height, 0) + childrenGap(children) * gap.y
  let cursorY = meta.h / 2 - totalHeight / 2

  children.forEach((child, index) => {
    const bounds = child.box.bounds
    const dx = direction > 0
      ? meta.w + HORIZONTAL_GAP * gap.x - bounds.minX
      : -HORIZONTAL_GAP * gap.x - bounds.maxX
    const dy = cursorY - bounds.minY
    mergeBox(positions, child.box, dx, dy, {
      rootId: child.meta.node.id,
      connector,
      side: direction > 0 ? 'right' : 'left'
    })
    cursorY += bounds.height + (index < children.length - 1 ? childGap(child, children[index + 1]) * gap.y : 0)
  })
}

function arrangeOrg(meta, positions, children, gap) {
  const totalWidth = children.reduce((sum, child) => sum + child.box.bounds.width, 0) + Math.max(0, children.length - 1) * SUBTREE_GAP * gap.x
  let cursorX = meta.w / 2 - totalWidth / 2
  for (const child of children) {
    const bounds = child.box.bounds
    mergeBox(positions, child.box, cursorX - bounds.minX, meta.h + VERTICAL_GAP * gap.y - bounds.minY, {
      rootId: child.meta.node.id,
      connector: 'org',
      side: 'down'
    })
    cursorX += bounds.width + SUBTREE_GAP * gap.x
  }
}

function arrangeTree(meta, positions, children, layoutName, gap) {
  const leftward = layoutName === 'tree-left'
  let cursorY = meta.h + SIBLING_GAP * gap.y
  children.forEach((child, index) => {
    const bounds = child.box.bounds
    const dx = leftward ? -TREE_INDENT * gap.x - bounds.maxX : TREE_INDENT * gap.x - bounds.minX
    mergeBox(positions, child.box, dx, cursorY - bounds.minY, {
      rootId: child.meta.node.id,
      connector: layoutName,
      side: leftward ? 'left' : 'right'
    })
    cursorY += bounds.height + (index < children.length - 1 ? SIBLING_GAP * gap.y : 0)
  })
}

function arrangeTimelineHorizontal(meta, positions, children, gap) {
  let cursorX = meta.w + HORIZONTAL_GAP * gap.x
  children.forEach((child, index) => {
    const bounds = child.box.bounds
    const above = index % 2 === 0
    const dx = cursorX - bounds.minX
    const dy = above ? -VERTICAL_GAP * gap.y - bounds.maxY : meta.h + VERTICAL_GAP * gap.y - bounds.minY
    mergeBox(positions, child.box, dx, dy, {
      rootId: child.meta.node.id,
      connector: 'timeline-h',
      side: above ? 'up' : 'down'
    })
    cursorX += bounds.width + HORIZONTAL_GAP * gap.x
  })
}

function arrangeTimelineVertical(meta, positions, children, gap) {
  let cursorY = meta.h + VERTICAL_GAP * gap.y
  children.forEach((child, index) => {
    const bounds = child.box.bounds
    const leftward = index % 2 === 0
    const dx = leftward ? -HORIZONTAL_GAP * gap.x - bounds.maxX : meta.w + HORIZONTAL_GAP * gap.x - bounds.minX
    mergeBox(positions, child.box, dx, cursorY - bounds.minY, {
      rootId: child.meta.node.id,
      connector: 'timeline-v',
      side: leftward ? 'left' : 'right'
    })
    cursorY += bounds.height + VERTICAL_GAP * gap.y
  })
}

function arrangeFishbone(meta, positions, children, gap) {
  let cursorX = -HORIZONTAL_GAP * gap.x
  children.forEach((child, index) => {
    const bounds = child.box.bounds
    const above = index % 2 === 0
    const dx = cursorX - bounds.maxX
    const dy = above ? -VERTICAL_GAP * gap.y - bounds.maxY : meta.h + VERTICAL_GAP * gap.y - bounds.minY
    mergeBox(positions, child.box, dx, dy, {
      rootId: child.meta.node.id,
      connector: 'fishbone',
      side: above ? 'up' : 'down'
    })
    cursorX -= bounds.width + HORIZONTAL_GAP * gap.x
  })
}

// 以 anchorId 為中心把其他節點的中心距離拉開（倍率 ≥1，拉開不會造成重疊）。
function spreadAround(positions, anchorId, scale) {
  const anchor = positions.get(anchorId)
  if (!anchor || (scale.x === 1 && scale.y === 1)) return
  const anchorX = anchor.x + anchor.w / 2
  const anchorY = anchor.y + anchor.h / 2
  for (const [id, position] of positions) {
    if (id === anchorId) continue
    position.x = anchorX + (position.x + position.w / 2 - anchorX) * scale.x - position.w / 2
    position.y = anchorY + (position.y + position.h / 2 - anchorY) * scale.y - position.h / 2
  }
}

// 間距值換成倍率。10～80（舊版的範圍）算法一個字都沒變，舊檔打開位置一樣。
// 低於 10 的新範圍繼續收緊，但倍率一直大於 0：空隙只會變窄，節點不會疊在一起。
const NARROW_FROM = 10
const NARROWEST_SCALE = 0.1

function documentScale(value) {
  const spacing = spacingNumber(value)
  const legacy = number => Math.max(0.72, Math.min(4.4, 1 + (number - DEFAULT_SPACING) / 50))
  return spacing >= NARROW_FROM ? legacy(spacing) : narrowScale(spacing, legacy(NARROW_FROM))
}

function scopedScale(value) {
  const spacing = spacingNumber(value)
  return spacing >= NARROW_FROM ? spacing / DEFAULT_SPACING : narrowScale(spacing, NARROW_FROM / DEFAULT_SPACING)
}

// 0 是合法的值，不能當成沒填
function spacingNumber(value) {
  return value === null || value === undefined || !Number.isFinite(Number(value)) ? DEFAULT_SPACING : Number(value)
}

function narrowScale(spacing, from) {
  const ratio = Math.max(0, (spacing - SPACING_MIN) / (NARROW_FROM - SPACING_MIN))
  return NARROWEST_SCALE + (from - NARROWEST_SCALE) * ratio
}

function makeBox(meta, positions) {
  return { meta, positions, bounds: getLayoutBounds(positions) }
}

function mergeBox(target, box, dx, dy, rootOptions) {
  for (const [id, source] of box.positions) {
    const position = { ...source, x: source.x + dx, y: source.y + dy }
    if (id === rootOptions.rootId) {
      position.connector = rootOptions.connector
      position.side = rootOptions.side
    }
    target.set(id, position)
  }
}

function translatePositions(source, dx, dy) {
  return new Map(Array.from(source, ([id, position]) => [id, {
    ...position,
    x: position.x + dx,
    y: position.y + dy
  }]))
}

function isInheritStructure(value) {
  return !value || value === 'inherit' || value === 'default'
}

function normalizeStructure(value, inheritedLayout) {
  if (isInheritStructure(value)) return normalizeLayoutName(inheritedLayout)
  return normalizeLayoutName(value, inheritedLayout)
}

function applyManualOffsets(positions, meta) {
  walkMeta(meta, current => {
    const position = positions.get(current.node.id)
    if (!position) return
    const offset = manualOffset(current.node)
    position.x += offset.x
    position.y += offset.y
  })
}

function manualOffset(node) {
  const style = node.style || {}
  const nested = style.manualOffset && typeof style.manualOffset === 'object' ? style.manualOffset : {}
  return { x: finiteOffset(style.offsetX ?? style.manualX ?? nested.x), y: finiteOffset(style.offsetY ?? style.manualY ?? nested.y) }
}

function walkMeta(meta, visitor) {
  visitor(meta)
  meta.children.forEach(child => walkMeta(child, visitor))
}

function childrenGap(children) {
  let total = 0
  for (let index = 1; index < children.length; index += 1) total += childGap(children[index - 1], children[index])
  return total
}

function childGap(previous, next) {
  return previous.meta.children.length > 0 || next.meta.children.length > 0 ? SUBTREE_GAP : SIBLING_GAP
}

function finiteDimension(value, fallback, max) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.min(number, max) : fallback
}

function finiteOffset(value) {
  const number = Number(value)
  return Number.isFinite(number) ? number : 0
}

export function getLayoutBounds(positions) {
  if (!positions || positions.size === 0) return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 }
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const position of positions.values()) {
    minX = Math.min(minX, position.x)
    minY = Math.min(minY, position.y)
    maxX = Math.max(maxX, position.x + position.w)
    maxY = Math.max(maxY, position.y + position.h)
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY }
}

export function createLayoutPreviewSvg(layoutName, { width = 144, height = 88 } = {}) {
  const sample = {
    root: {
      id: 'root', text: '', style: {}, children: Array.from({ length: 4 }, (_, index) => ({
        id: `branch-${index}`, text: '', side: index % 2 ? 'left' : 'right', style: {}, collapsed: false,
        children: index < 2 ? [{ id: `leaf-${index}`, text: '', style: {}, collapsed: false, children: [] }] : []
      })), collapsed: false
    },
    layout: layoutName
  }
  const positions = layout(sample, (_node, depth) => ({ w: depth === 0 ? 30 : 23, h: depth === 0 ? 15 : 11 }))
  const bounds = getLayoutBounds(positions)
  const scale = Math.min((width - 18) / Math.max(1, bounds.width), (height - 16) / Math.max(1, bounds.height), 1.4)
  const offsetX = (width - bounds.width * scale) / 2 - bounds.minX * scale
  const offsetY = (height - bounds.height * scale) / 2 - bounds.minY * scale
  const parentById = new Map()
  const collect = node => node.children.forEach(child => { parentById.set(child.id, node.id); collect(child) })
  collect(sample.root)
  const lines = Array.from(parentById, ([id, parentId]) => {
    const parent = positions.get(parentId)
    const child = positions.get(id)
    return `<path d="M ${format((parent.x + parent.w / 2) * scale + offsetX)} ${format((parent.y + parent.h / 2) * scale + offsetY)} L ${format((child.x + child.w / 2) * scale + offsetX)} ${format((child.y + child.h / 2) * scale + offsetY)}"/>`
  }).join('')
  const nodes = Array.from(positions, ([id, position]) => `<rect x="${format(position.x * scale + offsetX)}" y="${format(position.y * scale + offsetY)}" width="${format(position.w * scale)}" height="${format(position.h * scale)}" rx="${id === 'root' ? 5 : 3}" class="${id === 'root' ? 'root' : ''}"/>`).join('')
  return `<svg viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${lines}</g><g fill="#fff" stroke="currentColor" stroke-width="1.3">${nodes}</g></svg>`
}

function format(value) {
  return Number(value.toFixed(2))
}
