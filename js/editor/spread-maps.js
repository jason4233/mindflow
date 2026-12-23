/** 匯入別家的檔那一刻：獨立心智圖展開後互相蓋住就往下推開。只跑一次，之後位置都是使用者的。 */
import { layout } from './layout.js'
import { FLOATING_PREFIX, getFloatingMeta } from './model.js'

export const spreadFlagKey = id => `mindflow.import-spread.${id}`
const GAP = 40
// 一張一張找空位最多花這麼久，之後直接往最下面排
const BUDGET_MS = 500

const expanded = node => ({ ...node, collapsed: false, children: node.children.map(expanded) })

function boundsOf(node, positions, skip = () => false) {
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  const stack = [node]
  while (stack.length) {
    const item = stack.pop()
    const at = positions.get(item.id)
    if (at) {
      box.minX = Math.min(box.minX, at.x)
      box.minY = Math.min(box.minY, at.y)
      box.maxX = Math.max(box.maxX, at.x + at.w)
      box.maxY = Math.max(box.maxY, at.y + at.h)
    }
    stack.push(...item.children.filter(child => !skip(child)))
  }
  return box
}

const tooClose = (a, b) => a.minX < b.maxX + GAP && b.minX < a.maxX + GAP && a.minY < b.maxY + GAP && b.minY < a.maxY + GAP

/** 主圖不動；回傳有沒有搬過（搬的是 doc 裡獨立圖的座標）。 */
export function separateMaps(doc, measureFn, budget = BUDGET_MS) {
  const deadline = performance.now() + budget
  const floating = doc.root.children.filter(getFloatingMeta)
  if (!floating.length) return false
  const positions = layout({ ...doc, root: expanded(doc.root) }, measureFn)
  const placed = [boundsOf(doc.root, positions, getFloatingMeta)]
  let bottom = placed[0].maxY
  let late = false
  let moved = false
  for (const node of floating) {
    const box = boundsOf(node, positions)
    let shift = 0
    // 每撞一次就移到那一張下面，只往下走，一定停得下來
    for (let hit; !(late ||= performance.now() > deadline) && (hit = placed.find(other => tooClose(box, other)));) {
      const step = Math.ceil(hit.maxY + GAP - box.minY)
      box.minY += step
      box.maxY += step
      shift += step
    }
    if (late) {
      // 排在目前最下面那一張之下，一定不會蓋到任何一張
      const step = Math.ceil(bottom + GAP - box.minY)
      box.minY += step
      box.maxY += step
      shift += step
    }
    placed.push(box)
    bottom = Math.max(bottom, box.maxY)
    if (!shift) continue
    const { x, y } = getFloatingMeta(node)
    node.icons = node.icons.map(icon => icon.startsWith(FLOATING_PREFIX) ? `${FLOATING_PREFIX}${x},${y + shift}` : icon)
    moved = true
  }
  return moved
}
