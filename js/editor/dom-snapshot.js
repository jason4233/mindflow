/**
 * 匯出用：把畫布上每個節點「裡面畫了什麼」照瀏覽器量到的位置轉成 SVG。
 * 不逐一認元素種類（照片、貼紙、圖示、公式、記號、收合數量都走同一條），畫面多一種東西匯出自動跟上。
 * 節點外框與連線仍由 io/export.js 畫。
 */
const EDITING_ONLY = '.node-image__resize, .node-image__delete'
const SVG_PAINT = ['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'fill-opacity', 'stroke-opacity']

/** 回傳 Map<nodeId, { markup, box }>（世界座標）。畫布沒顯示時回傳空 Map。 */
export async function snapshotNodes(positions, { root = document, signal } = {}) {
  const result = new Map()
  const cache = new Map()
  let pause = performance.now()
  for (const element of root.querySelectorAll('.mind-node[data-node-id]')) {
    const position = positions?.get(element.dataset.nodeId)
    // 大圖分批做，畫面不卡住、Esc 進得來
    if (performance.now() - pause > 40) {
      await new Promise(resolve => setTimeout(resolve))
      signal?.throwIfAborted()
      pause = performance.now()
    }
    if (!element.isConnected) throw new Error('匯出途中畫面重畫了，請再匯出一次')
    const origin = element.getBoundingClientRect()
    if (!position || !origin.width) continue
    const scale = origin.width / position.w
    const box = { minX: position.x, minY: position.y, maxX: position.x + position.w, maxY: position.y + position.h }
    // 畫面 px → 世界座標
    const place = rect => {
      const x = position.x + (rect.left - origin.left) / scale
      const y = position.y + (rect.top - origin.top) / scale
      const w = rect.width / scale
      const h = rect.height / scale
      box.minX = Math.min(box.minX, x)
      box.minY = Math.min(box.minY, y)
      box.maxX = Math.max(box.maxX, x + w)
      box.maxY = Math.max(box.maxY, y + h)
      return { x, y, w, h }
    }
    const pieces = []
    for (const child of element.childNodes) await paint(child, pieces, place, scale, element, cache)
    result.set(element.dataset.nodeId, { markup: pieces.join(''), box })
  }
  return result
}

async function paint(node, pieces, place, scale, nodeElement, cache) {
  if (node.nodeType === 3) return paintText(node, pieces, place, scale, nodeElement)
  if (node.nodeType !== 1 || node.matches(EDITING_ONLY)) return
  const style = getComputedStyle(node)
  if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return
  const faded = Number(style.opacity) < 1
  if (faded) pieces.push(`<g opacity="${style.opacity}">`)
  paintBox(node, style, pieces, place)
  if (node.tagName === 'IMG') {
    const href = await inlineSource(node.getAttribute('src'), cache)
    const rect = node.getBoundingClientRect()
    if (href && rect.width) {
      const { x, y, w, h } = place(rect)
      const pad = Number.parseFloat(style.paddingLeft) || 0
      pieces.push(`<image href="${escape(href)}" x="${n(x + pad)}" y="${n(y + pad)}" width="${n(Math.max(1, w - pad * 2))}" height="${n(Math.max(1, h - pad * 2))}" preserveAspectRatio="xMidYMid meet"/>`)
    }
  } else if (node.tagName.toLowerCase() === 'svg') {
    paintSvg(node, style, pieces, place)
  } else {
    for (const child of node.childNodes) await paint(child, pieces, place, scale, nodeElement, cache)
  }
  if (faded) pieces.push('</g>')
}

function paintBox(element, style, pieces, place) {
  const fill = visible(style.backgroundColor) ? style.backgroundColor : ''
  const sides = ['Top', 'Right', 'Bottom', 'Left'].map(side => ({
    width: style[`border${side}Style`] === 'none' ? 0 : Number.parseFloat(style[`border${side}Width`]) || 0,
    color: style[`border${side}Color`]
  }))
  const bordered = sides.map(side => side.width > 0 && visible(side.color))
  if (!fill && !bordered.some(Boolean)) return
  // 行內元素（文字底色）換行時一行一塊
  for (const rect of element.getClientRects()) {
    if (!rect.width || !rect.height) continue
    const { x, y, w, h } = place(rect)
    const radius = style.borderTopLeftRadius.endsWith('%')
      ? Math.min(w, h) / 2
      : Math.min(Number.parseFloat(style.borderTopLeftRadius) || 0, w / 2, h / 2)
    const all = bordered.every(Boolean)
    if (fill || all) {
      const inset = all ? sides[0].width / 2 : 0
      pieces.push(`<rect x="${n(x + inset)}" y="${n(y + inset)}" width="${n(Math.max(0, w - inset * 2))}" height="${n(Math.max(0, h - inset * 2))}" rx="${n(radius)}" fill="${escape(fill || 'none')}"${all ? ` stroke="${escape(sides[0].color)}" stroke-width="${n(sides[0].width)}"` : ''}/>`)
    }
    if (all) continue
    const edges = [[x, y, x + w, y], [x + w, y, x + w, y + h], [x, y + h, x + w, y + h], [x, y, x, y + h]]
    edges.forEach(([x1, y1, x2, y2], index) => {
      if (bordered[index]) pieces.push(`<line x1="${n(x1)}" y1="${n(y1)}" x2="${n(x2)}" y2="${n(y2)}" stroke="${escape(sides[index].color)}" stroke-width="${n(sides[index].width)}"/>`)
    })
  }
}

function paintSvg(svg, style, pieces, place) {
  const rect = svg.getBoundingClientRect()
  if (!rect.width) return
  const clone = svg.cloneNode(true)
  // 樣式表給的顏色搬到屬性上：匯出的圖裡沒有樣式表
  const sources = [svg, ...svg.querySelectorAll('*')]
  const targets = [clone, ...clone.querySelectorAll('*')]
  sources.forEach((source, index) => {
    const computed = getComputedStyle(source)
    for (const property of SVG_PAINT) targets[index].setAttribute(property, computed.getPropertyValue(property))
  })
  const { x, y, w, h } = place(rect)
  clone.setAttribute('x', n(x))
  clone.setAttribute('y', n(y))
  clone.setAttribute('width', n(w))
  clone.setAttribute('height', n(h))
  clone.setAttribute('color', style.color)
  clone.removeAttribute('class')
  pieces.push(new XMLSerializer().serializeToString(clone))
}

function paintText(node, pieces, place, scale, nodeElement) {
  const value = node.textContent
  if (!value.replace(/\u200b/g, '').trim()) return
  const style = getComputedStyle(node.parentElement)
  // 底線／刪除線不會出現在子元素的 computed style，要一路往上收
  const decorations = new Set()
  for (let element = node.parentElement; element; element = element.parentElement) {
    for (const item of getComputedStyle(element).textDecorationLine.split(' ')) if (item !== 'none') decorations.add(item)
    if (element === nodeElement) break
  }
  const range = document.createRange()
  const lines = []
  let offset = 0
  for (const character of value) {
    range.setStart(node, offset)
    offset += character.length
    range.setEnd(node, offset)
    const rect = range.getClientRects()[0]
    if (!rect || character === '\n') continue
    let line = lines.at(-1)
    if (!line || Math.abs(line.top - rect.top) > rect.height / 2) {
      line = { text: '', left: rect.left, right: rect.right, top: rect.top, height: rect.height }
      lines.push(line)
    }
    line.text += character
    line.left = Math.min(line.left, rect.left)
    line.right = Math.max(line.right, rect.right)
  }
  for (const line of lines) {
    const text = line.text.replace(/\u200b/g, '')
    if (!text.trim() || line.right <= line.left) continue
    const { x, y, w, h } = place({ left: line.left, top: line.top, width: line.right - line.left, height: line.height })
    pieces.push(`<text xml:space="preserve" x="${n(x)}" y="${n(y + h / 2)}" dominant-baseline="central" textLength="${n(w)}" lengthAdjust="spacingAndGlyphs" font-family="${escape(style.fontFamily)}" font-size="${n(Number.parseFloat(style.fontSize))}" font-weight="${style.fontWeight}" font-style="${style.fontStyle}"${decorations.size ? ` text-decoration="${[...decorations].join(' ')}"` : ''} fill="${escape(style.color)}">${escape(text)}</text>`)
  }
}

// SVG 轉圖片時不會再去抓外部檔案，所以圖一律塞進來
async function inlineSource(source, cache) {
  if (!source || source.startsWith('data:')) return source || ''
  if (!cache.has(source)) {
    cache.set(source, fetch(source)
      .then(response => { if (!response.ok) throw new Error(`HTTP ${response.status}`); return response.blob() })
      .then(blob => new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result)
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(blob)
      }))
      .catch(error => { throw new Error(`圖片讀不到，沒有匯出：${source.slice(0, 80)}（${error.message}）`) }))
  }
  return cache.get(source)
}

const visible = color => Boolean(color) && color !== 'transparent' && !/,\s*0\)$/.test(color)
const n = value => Number(value.toFixed(2)).toString()
const escape = value => String(value ?? '')
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
  .replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character])
