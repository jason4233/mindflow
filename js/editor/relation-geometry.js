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

// 兩端可以各自選樣式。欄位放在關聯線本身（startCap／endCap），舊版改樣式時不會把它洗掉。
export const RELATION_CAPS = Object.freeze([['none', '無'], ['triangle', '三角'], ['arrow', '箭形'], ['square', '方塊'], ['diamond', '菱形'], ['dot', '圓點']])

// 沒選過（或看不懂的值）＝原本的樣子：起點沒有、終點三角。
export function relationCapTypes(relation) {
  const pick = (value, fallback) => (RELATION_CAPS.some(([id]) => id === value) ? value : fallback)
  return { start: pick(relation?.startCap, 'none'), end: pick(relation?.endCap, 'triangle') }
}

// 一端的圖形（實心路徑）；空字串＝不畫。尖端貼在端點上，身體沿著線往回長，大小隨線寬。
export function relationCap(type, geometry, atStart, width = 2) {
  if (type === 'none') return ''
  const { start, cp1, cp2, end } = atStart ? { start: geometry.end, cp1: geometry.cp2, cp2: geometry.cp1, end: geometry.start } : geometry
  if (type === 'triangle') return relationArrow({ start, cp1, cp2, end }, width)
  const from = [cp2, cp1, start].find(point => Math.hypot(end.x - point.x, end.y - point.y) > 0.5) || start
  const angle = Math.atan2(end.y - from.y, end.x - from.x)
  const size = width * 3 + 4
  // back＝從端點沿線退多少，side＝往旁邊偏多少
  const at = (back, side) => `${end.x - back * Math.cos(angle) - side * Math.sin(angle)} ${end.y - back * Math.sin(angle) + side * Math.cos(angle)}`
  const polygon = points => `M ${points.map(([back, side]) => at(back, side)).join(' L ')} Z`
  if (type === 'arrow') return polygon([[0, 0], [size, size * 0.6], [size * 0.45, 0], [size, -size * 0.6]])
  if (type === 'square') return polygon([[0, size * 0.36], [size * 0.72, size * 0.36], [size * 0.72, -size * 0.36], [0, -size * 0.36]])
  if (type === 'diamond') return polygon([[0, 0], [size * 0.6, size * 0.42], [size * 1.2, 0], [size * 0.6, -size * 0.42]])
  const radius = size * 0.4
  return `M ${at(0, 0)} A ${radius} ${radius} 0 1 0 ${at(radius * 2, 0)} A ${radius} ${radius} 0 1 0 ${at(0, 0)} Z`
}

// 選取時端點圓圈的半徑：比那一端的圖形大一圈，圈不住就看不出選了哪一種。最小 9（原本是 6，只會變大）。
const CAP_REACH = { none: 0, triangle: 1, arrow: 1.15, square: 0.82, diamond: 1.2, dot: 0.8 }
export function relationHandleRadius(type, width = 2) {
  return Math.max(9, Math.ceil((CAP_REACH[type] ?? 1) * (width * 3 + 4)) + 3)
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

// 標籤換行與大小：畫面和匯出的圖共用。字寬用估的（中日韓一個字 12px），不必碰 DOM。
const LABEL_LINE = 204
const charWidth = char => (char.codePointAt(0) >= 0x2e80 ? 12.2 : /[MWmw@%]/u.test(char) ? 11 : /[A-Z]/u.test(char) ? 8.6 : 7.2)

export function relationLabelBox(text) {
  const lines = []
  let line = ''
  let width = 0
  let widest = 0
  for (const char of String(text)) {
    const next = charWidth(char)
    if (line && width + next > LABEL_LINE) {
      // 英文盡量整個字換行；空白留在上一行尾，字一個都不少
      const space = line.lastIndexOf(' ')
      const cut = char !== ' ' && space > 0 ? space + 1 : line.length
      lines.push(line.slice(0, cut))
      line = line.slice(cut)
      width = [...line].reduce((sum, item) => sum + charWidth(item), 0)
    }
    line += char
    width += next
    widest = Math.max(widest, Math.min(width, LABEL_LINE))
  }
  lines.push(line)
  return {
    lines,
    width: lines.length === 1 ? Math.max(48, Math.min(180, String(text).length * 14 + 16), widest + 16) : widest + 20,
    height: 10 + lines.length * 16
  }
}

// 標籤放在哪：曲線中點被節點蓋住才挪（先沿著線找，再往上下找），都找不到就留在中點。
export function relationLabelPoint(positions, geometry, size) {
  const { start, cp1, cp2, end, label } = geometry
  const boxes = Array.from(positions.values())
  const free = point => !boxes.some(box => point.x - size.width / 2 < box.x + box.w && point.x + size.width / 2 > box.x
    && point.y - size.height / 2 < box.y + box.h && point.y + size.height / 2 > box.y)
  if (free(label)) return label
  const along = [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74].map(t => cubicPoint(start, cp1, cp2, end, t))
  for (const lift of [0, -1, 1, -2, 2, -3, 3, -4, 4, -6, 6]) {
    for (const point of along) {
      const moved = { x: point.x, y: point.y + lift * (size.height / 2 + 8) }
      if (free(moved)) return moved
    }
  }
  return label
}

export function relationDash(style) {
  return ({ dotted: '2 7', dashed: '9 7', 'dash-dot': '10 5 2 5', 'long-dash': '16 8' })[style] || ''
}

function centerX(position) { return position.x + position.w / 2 }
