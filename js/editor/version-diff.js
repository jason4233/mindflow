/**
 * 舊版本和目前內容差在哪（用節點編號比）。純邏輯，不碰 DOM、不改傳進來的文件。
 * added＝這個版本有、現在沒有；removed＝現在有、這個版本沒有；changed＝兩邊都有但內容或上層不同。
 */
import { isBalancedParent } from './commands.js'
import { walkNodes } from './model.js'

export function diffVersion(version, current) {
  const then = indexNodes(version)
  const now = indexNodes(current)
  const added = []
  const changed = []
  for (const [id, record] of then) {
    if (!now.has(id)) added.push(id)
    else if (now.get(id).signature !== record.signature) changed.push(id)
  }
  const removed = [...now].filter(([id]) => !then.has(id)).map(([id, record]) => ({ id, text: record.node.text }))
  const othersDiffer = settings(version) !== settings(current) || order(version, now) !== order(current, then)
  return { added, removed, changed, othersDiffer }
}

function indexNodes(doc) {
  const found = new Map()
  walkNodes(doc.root, (node, parent) => {
    const signature = stable([
      // 左右側只有中心主題的下一層、和左右分的獨立圖／那一枝的下一層有意義
      Boolean(node.collapsed), parent && (parent === doc.root || isBalancedParent(doc, parent)) ? node.side ?? null : null,
      parent?.id ?? null, node.text, node.richText || null, node.notes || null, node.link || null,
      node.icons ?? [], node.image ?? null, node.style ?? {}
    ])
    found.set(node.id, { node, signature })
  })
  return found
}

// 節點內容以外的設定
const settings = doc => stable([doc.layout, doc.themeId, doc.canvas ?? null, doc.relations ?? [], doc.summaries ?? []])

// 兩邊都有的節點，各自的排列順序
function order(doc, other) {
  const ids = []
  walkNodes(doc.root, node => { if (other.has(node.id)) ids.push(node.id) })
  return ids.join()
}

const stable = value => JSON.stringify(value, (_key, item) => (
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
    : item
))
