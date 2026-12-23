/**
 * 大綱的純邏輯：列的順序與層級、收合、清空的列能不能刪、整列搬到哪。不接觸 DOM。
 */
import { FLOATING_PREFIX, buildMapContext, findNode, findNodeContext, getFloatingMeta, walkNodes } from './model.js'

// 獨立心智圖自成一張圖：大綱要顯示成另一個 depth 0 段落，不是主圖的分支
export function outlineRecords(root) {
  const mapContext = buildMapContext(root)
  const records = []
  const closed = new Set() // 自己收著、或上層收著的節點：它的下級都看不到
  walkNodes(root, (node, parent, depth) => {
    const entry = mapContext.get(node.id)
    // 獨立心智圖不歸中心主題收合管，跟心智圖畫面一樣
    const hidden = Boolean(parent) && closed.has(parent.id) && !entry?.isMapRoot
    if (node.collapsed || hidden) closed.add(node.id)
    records.push({ node, depth: entry ? entry.depth : depth, hidden })
  })
  return records
}

// 有下級的節點：給 id 就只看那一枝，不給就整份（第一個是中心主題）
export function collapseTargets(root, id = root.id) {
  const ids = []
  const start = findNode(root, id)
  if (start) walkNodes(start, node => { if (node.children.length > 0) ids.push(node.id) })
  return ids
}

// 一次收合或展開一批節點，算一個復原步驟；本來就是那個狀態的不動
export function collapseCommand(doc, ids, collapsed, description = collapsed ? '收合' : '展開') {
  let changed = null
  const set = (id, value) => {
    const node = findNode(doc.root, id)
    if (node) node.collapsed = value
  }
  return {
    description,
    do: () => {
      changed ||= ids.filter(id => findNode(doc.root, id)?.collapsed === !collapsed)
      changed.forEach(id => set(id, collapsed))
      return changed.length > 0
    },
    undo: () => changed?.forEach(id => set(id, !collapsed))
  }
}

// 大綱只顯示文字：節點上的其他東西用淡字說一聲，空列才不會看起來什麼都沒有
export function extrasLabel(node) {
  const icons = (node.icons || []).map(String).filter(icon => !icon.startsWith(FLOATING_PREFIX))
  const names = [
    node.image && '圖片',
    node.notes && '備註',
    node.link && '連結',
    icons.some(icon => icon.startsWith('sticker:')) && '貼圖',
    icons.some(icon => !icon.startsWith('sticker:')) && '圖示',
    String(node.richText || '').includes('⟦formula:') && '公式'
  ].filter(Boolean)
  return names.length ? `（${names.join('・')}）` : ''
}

// 中心主題（含獨立心智圖的）不刪；有下級的、有圖片備註這些的不刪，看不到的東西不能跟著不見
export function canRemoveRow(root, id) {
  const context = findNodeContext(root, id)
  if (!context?.parent || context.node.children.length > 0 || extrasLabel(context.node)) return false
  return !(context.parent === root && getFloatingMeta(context.node))
}

// 跟上（-1）或下（1）一個同級換位置時，moveNode 要用的序號；沒得換回傳 null
export function siblingMoveIndex(root, id, delta) {
  const context = findNodeContext(root, id)
  if (!context?.parent) return null
  const floating = node => context.parent === root && Boolean(getFloatingMeta(node))
  if (floating(context.node)) return null
  const siblings = context.parent.children.filter(node => !floating(node))
  const target = siblings[siblings.indexOf(context.node) + delta]
  return target ? context.parent.children.indexOf(target) : null
}
