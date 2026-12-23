/**
 * 演示的分頁與換頁規則（純函式，不碰 DOM、不改文件）。
 *
 * 分頁：每張心智圖先一頁總覽（整張看得清楚就整張，否則中心＋第一層，再放不下就切成幾頁），
 * 接著每支第一層分支一頁；分支放不下才往下一層分。「放不放得下」由呼叫端的 fits(ids) 決定。
 */
import { collectMapRoots, getFloatingMeta, isBlank } from './model.js'

export const PROGRESS_DOT_LIMIT = 20

export function minReadablePx(width) {
  return width < 768 ? 12 : 14
}

export function clickZone({ x, width, phone }) {
  if (!phone) return x < width / 2 ? 'prev' : 'next'
  if (x < width / 3) return 'prev'
  return x > width * 2 / 3 ? 'next' : 'menu'
}

export function progressMode(count) {
  return count > PROGRESS_DOT_LIMIT ? 'bar' : 'dots'
}

export function fitPage(bounds, { width, height, insets, minZoom = 0.2, maxZoom = 2.5 }) {
  const availableWidth = Math.max(1, width - insets.left - insets.right)
  const availableHeight = Math.max(1, height - insets.top - insets.bottom)
  const scale = Math.min(availableWidth / Math.max(1, bounds.maxX - bounds.minX), availableHeight / Math.max(1, bounds.maxY - bounds.minY))
  const zoom = Math.max(minZoom, Math.min(maxZoom, scale))
  return {
    zoom,
    panX: insets.left + availableWidth / 2 - (bounds.minX + bounds.maxX) / 2 * zoom,
    panY: insets.top + availableHeight / 2 - (bounds.minY + bounds.maxY) / 2 * zoom
  }
}

// 演示看得到的子節點：收合的不展開；主圖底下的懸浮節點屬於另一組
function shownChildren(node, root) {
  if (node.collapsed) return []
  const children = node.children || []
  return node === root ? children.filter(child => !getFloatingMeta(child)) : children
}

function subtreeIds(node, root) {
  return [node.id, ...shownChildren(node, root).flatMap(child => subtreeIds(child, root))]
}

/**
 * @param fits  (ids) => 這些節點放在同一頁看不看得清楚
 * @param order (children) => 切頁時的排列順序（畫面上相鄰的放同一頁）
 * @param onlyId 只演示這個節點的分支
 */
export function buildPresentationPages(root, { fits = () => true, order = list => list, onlyId = null } = {}) {
  if (!root) return []
  const pages = []
  const add = (node, ids) => pages.push({ branchId: node.id, label: node.text || '分支', ids })

  // 中心＋第一層；一頁放不下就把子節點切成幾組，中心放得下才跟著
  const addLevel = (head, children) => {
    if (fits([head.id, ...children.map(child => child.id)])) {
      add(head, [head.id, ...children.map(child => child.id)])
      return false
    }
    const groups = []
    let group = []
    for (const child of order(children)) {
      if (group.length && !fits([...group, child.id])) {
        groups.push(group)
        group = []
      }
      group.push(child.id)
    }
    if (group.length) groups.push(group)
    const chunks = groups.map(ids => (fits([head.id, ...ids]) ? [head.id, ...ids] : ids))
    if (!chunks.some(ids => ids[0] === head.id)) add(head, [head.id])
    chunks.forEach(ids => add(head, ids))
    return true
  }

  const addBranch = node => {
    const ids = subtreeIds(node, root)
    if (fits(ids)) add(node, ids)
    else split(node)
  }

  const split = node => {
    // 只有一個子節點的一長串：能併在同一頁的層數就併，不要一層一頁
    const lead = [node.id]
    let tail = node
    while (shownChildren(tail, root).length === 1 && fits([...lead, shownChildren(tail, root)[0].id])) {
      tail = shownChildren(tail, root)[0]
      lead.push(tail.id)
    }
    if (tail !== node) {
      add(node, lead)
      if (shownChildren(tail, root).length) addBranch(tail)
      return
    }
    const children = shownChildren(node, root)
    if (!children.length) {
      add(node, [node.id])
      return
    }
    addLevel(node, children)
    children.filter(child => shownChildren(child, root).length).forEach(addBranch)
  }

  const addMap = mapRoot => {
    const children = shownChildren(mapRoot, root)
    const whole = subtreeIds(mapRoot, root)
    let chunked = false
    if (fits(whole)) add(mapRoot, whole)
    else chunked = addLevel(mapRoot, children)
    for (const branch of children) {
      const hasChildren = shownChildren(branch, root).length > 0
      // 第一層已經分好幾頁秀過了，沒有子節點的就不再各開一頁
      if (chunked && !hasChildren) continue
      const ids = [mapRoot.id, ...subtreeIds(branch, root)]
      if (fits(ids)) add(branch, ids)
      else addBranch(branch)
    }
  }

  const maps = collectMapRoots(root)
  if (onlyId) {
    const map = maps.find(item => item.id === onlyId)
    const node = map || findShown(root, onlyId)
    if (map) addMap(map)
    else if (node) addBranch(node)
  } else {
    maps.forEach(addMap)
  }
  return pages
}

function findShown(node, id) {
  if (node.id === id) return node
  for (const child of node.children || []) {
    const found = findShown(child, id)
    if (found) return found
  }
  return null
}

function pathTo(node, id) {
  if (node.id === id) return [id]
  for (const child of node.children || []) {
    const path = pathTo(child, id)
    if (path) return [node.id, ...path]
  }
  return null
}

// 從指定節點開始：它自己那一頁；沒有就找含它的最小一頁；藏在收合裡就往上找
export function startPageIndex(pages, root, nodeId) {
  const path = pathTo(root, nodeId) || []
  for (const id of path.reverse()) {
    const own = pages.findIndex(page => page.branchId === id)
    if (own >= 0) return own
    const holding = pages.filter(page => page.ids.includes(id))
    if (holding.length) return pages.indexOf(holding.reduce((best, page) => (page.ids.length < best.ids.length ? page : best)))
  }
  return 0
}

/**
 * 最前面的兩頁（不是畫布上的範圍）：標題頁，加上第一層分支的格狀總覽。
 * 第一層只有 0 或 1 個就沒有總覽。沒有作者資料，所以只放中心主題和最後修改日。
 */
export function openingPages(doc) {
  const root = doc?.root
  if (!root) return []
  const page = (kind, label, extra) => ({ kind, label, branchId: null, ids: [], ...extra })
  const date = new Date(doc.updatedAt)
  const title = page('title', '標題', {
    title: isBlank(root.text) ? doc.title || '' : root.text.trim(),
    date: Number.isNaN(date.getTime()) ? '' : `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日`
  })
  const branches = (root.children || []).filter(child => !getFloatingMeta(child))
  if (branches.length < 2) return [title]
  const cells = branches.map(child => ({ id: child.id, text: isBlank(child.text) ? '（沒有文字）' : child.text.trim() }))
  return [title, page('overview', '總覽', { cells })]
}

// 這一頁上收合起來、沒顯示的節點總數
export function hiddenCount(root, ids) {
  const wanted = new Set(ids)
  const count = node => (node.children || []).reduce((sum, child) => sum + 1 + count(child), 0)
  // 主圖中心收合只收它這張圖，掛在它底下的獨立心智圖不算
  const folded = node => (node === root ? { children: (node.children || []).filter(child => !getFloatingMeta(child)) } : node)
  const visit = node => (wanted.has(node.id) && node.collapsed ? count(folded(node)) : (node.children || []).reduce((sum, child) => sum + visit(child), 0))
  return root ? visit(root) : 0
}
