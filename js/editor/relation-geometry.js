/**
 * 關聯線的純計算（座標、線型），無 DOM 依賴：畫布（relations.js）與 SVG 匯出（io/export.js）共用同一份。
 */
export const RELATION_DEFAULT_STYLE = Object.freeze({ color: '#f17e2e', width: 2, lineStyle: 'dashed' })

// outer（只有新畫的同側關聯線有）：兩端都接在外側邊，曲線往外鼓。舊檔沒有這個欄位，畫法不變。
export function relationGeometry(positions, relation) {
  const from = positions.get(relation.fromId)
  const to = positions.get(relation.toId)
  if (!from || !to) return null
  const outer = relation.outer === 'left' || relation.outer === 'right'
    ? (from.side === 'left' || from.side === 'right' ? from.side : relation.outer)
    : null
  const goesRight = centerX(to) >= centerX(from)
  const start = { x: (outer ? outer === 'right' : goesRight) ? from.x + from.w : from.x, y: from.y + from.h / 2 }
  const end = { x: (outer ? outer === 'right' : !goesRight) ? to.x + to.w : to.x, y: to.y + to.h / 2 }
  const baseCp1 = { x: start.x + (end.x - start.x) * 0.34, y: start.y + (end.y - start.y) * 0.22 }
  const baseCp2 = { x: start.x + (end.x - start.x) * 0.66, y: start.y + (end.y - start.y) * 0.78 }
  const cp1Offset = normalizePoint(relation.cp1, { x: 0, y: -48 })
  const cp2Offset = normalizePoint(relation.cp2, { x: 0, y: 48 })
  // 節點後來換到另一側：水平偏移跟著翻面，才不會往內彎。
  if (outer && outer !== relation.outer) { cp1Offset.x = -cp1Offset.x; cp2Offset.x = -cp2Offset.x }
  const cp1 = { x: baseCp1.x + cp1Offset.x, y: baseCp1.y + cp1Offset.y }
  const cp2 = { x: baseCp2.x + cp2Offset.x, y: baseCp2.y + cp2Offset.y }
  return {
    outer,
    start,
    end,
    cp1,
    cp2,
    baseCp1,
    baseCp2,
    path: `M ${start.x} ${start.y} C ${cp1.x} ${cp1.y}, ${cp2.x} ${cp2.y}, ${end.x} ${end.y}`,
    label: cubicPoint(start, cp1, cp2, end, 0.5)
  }
}

// 終點的實心三角形；大小隨線寬
export function relationArrow({ cp1, cp2, start, end }, width = 2) {
  const from = [cp2, cp1, start].find(point => Math.hypot(end.x - point.x, end.y - point.y) > 0.5) || start
  const angle = Math.atan2(end.y - from.y, end.x - from.x)
  const size = width * 3 + 4
  const corner = turn => `${end.x - size * Math.cos(angle + turn)} ${end.y - size * Math.sin(angle + turn)}`
  return `M ${end.x} ${end.y} L ${corner(0.45)} L ${corner(-0.45)} Z`
}

export function normalizePoint(point, fallback = { x: 0, y: 0 }) {
  return {
    x: Number.isFinite(Number(point?.x)) ? Number(point.x) : fallback.x,
    y: Number.isFinite(Number(point?.y)) ? Number(point.y) : fallback.y
  }
}

export function cubicPoint(p0, p1, p2, p3, t) {
  const a = (1 - t) ** 3
  const b = 3 * (1 - t) ** 2 * t
  const c = 3 * (1 - t) * t ** 2
  const d = t ** 3
  return { x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y }
}

export function relationDash(style) {
  return ({ dotted: '2 7', dashed: '9 7', 'dash-dot': '10 5 2 5', 'long-dash': '16 8' })[style] || ''
}

function centerX(position) { return position.x + position.w / 2 }
