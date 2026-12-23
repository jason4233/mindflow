/**
 * MindFlow 文件的純邏輯匯出器；只回傳字串，不下載檔案、不存取 DOM。
 */
import { getLayoutBounds, layout } from '../editor/layout.js'
import { buildMapContext, collectMapRoots, getFloatingMeta, serializeDoc, visibleNodeIds, walkNodes } from '../editor/model.js'
import { buildBranchLookup, getConnectionPath, watermarkText } from '../editor/render.js'
import { summaryGeometry } from '../editor/summary-geometry.js'
import { RELATION_DEFAULT_STYLE, cubicPoint, relationCap, relationCapTypes, relationDash, relationGeometry, relationLabelBox, relationLabelPoint } from '../editor/relation-geometry.js'
import { imageBox } from '../editor/image-box.js'
import { iconStripSize } from '../editor/icon-strip.js'
import { getLineAppearance, getNodeAppearance, getTheme } from '../editor/themes.js'

import { LINK_PREFIX, NOTE_PREFIX, signOutline } from './signature.js'

const DEFAULT_MARGIN = 80
const DEFAULT_MAX_TEXT_WIDTH = 220
const DEFAULT_INDENT = '  '
// overlay 樣式對齊 css/features.css 的 .relation-label / .summary-bracket / .summary-node。
const OVERLAY_FONT_FAMILY = 'Segoe UI, Noto Sans TC, sans-serif'
const SUMMARY_LABEL_HEIGHT = 28

/** 匯出原生 MindFlow JSON；預設維持舊 API 的緊湊格式。 */
export function exportDocumentJson(doc, options = {}) {
  const space = typeof options === 'number' ? options : options.space ?? 0
  const json = serializeDoc(doc)
  return space ? JSON.stringify(JSON.parse(json), null, clampInteger(space, 0, 10)) : json
}

/**
 * 匯出以兩個空白為一層的純文字大綱。
 * own=true（使用者下載的檔）：多寫備註、連結兩種行，最後加看不見的記號，匯回來才一字不差。
 */
export function exportDocumentTxt(doc, options = {}) {
  const own = Boolean(options.own)
  const indent = !own && typeof options.indent === 'string' ? options.indent : DEFAULT_INDENT
  const lines = []
  for (const { node, depth } of outlineRows(doc?.root)) {
    lines.push(`${indent.repeat(depth)}${own ? escapeOwnText(node.text) : escapeOutlineText(node.text)}`)
    if (own) lines.push(...metaLines(node, indent.repeat(depth + 1)))
  }
  const text = lines.join('\n')
  return own ? signOutline(text, 'txt') : text
}

const escapeLine = value => value === '' ? '' : escapeOutlineText(value).replace(/\ufeff/g, '\\ufeff')
// 節點文字剛好長得像備註行、連結行時，第一個字改用跳脫寫法
const escapeOwnText = value => escapeOutlineText(value).replace(/\ufeff/g, '\\ufeff')
  .replace(/^(?=備註：|連結：)./u, character => `\\u${character.charCodeAt(0).toString(16)}`)

function metaLines(node, pad) {
  const lines = typeof node.notes === 'string' ? node.notes.split('\n').map(line => `${pad}${NOTE_PREFIX}${escapeLine(line)}`) : []
  if (node.link) lines.push(`${pad}${LINK_PREFIX}${node.link}`)
  return lines
}

/** 匯出標準 Markdown：根節點是 H1，其餘節點是縮排項目。 */
export function exportDocumentMarkdown(doc, options = {}) {
  const rows = outlineRows(doc?.root)
  if (rows.length === 0) return ''

  const own = Boolean(options.own)
  const indent = !own && typeof options.indent === 'string' ? options.indent : DEFAULT_INDENT
  const escape = own ? escapeOwnText : escapeOutlineText
  const lines = []
  for (const { node, depth } of rows) {
    // 每張圖各自是一個 H1 段落：獨立心智圖不是主圖的項目
    if (depth === 0) {
      if (lines.length > 0) lines.push('')
      lines.push(`# ${escape(node.text)}`)
      if (own) lines.push(...metaLines(node, ''))
      lines.push('')
      continue
    }
    lines.push(`${indent.repeat(Math.max(0, depth - 1))}- ${escape(node.text)}`)
    if (own) lines.push(...metaLines(node, indent.repeat(depth)))
  }
  while (lines.length > 0 && lines.at(-1) === '') lines.pop()
  const text = lines.join('\n')
  return own ? signOutline(text, 'markdown') : text
}

/**
 * 匯出 Word 可直接開啟的 HTML 版 .doc。
 * MIME type 與副檔名由 UI 下載層決定，本函數只產生完整文件內容。
 */
export function exportDocumentWord(doc, options = {}) {
  const title = String(options.title ?? doc?.title ?? doc?.root?.text ?? 'MindFlow')
  const root = doc?.root
  const body = root
    ? collectMapRoots(root).map((mapRoot, index) => wordOutlineHtml(mapRoot, index === 0)).join('')
    : '<p class="empty"></p>'
  return `<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/1999/xhtml" lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="ProgId" content="Word.Document">
<meta name="Generator" content="MindFlow">
<title>${escapeHtml(title)}</title>
<!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View><w:Zoom>100</w:Zoom></w:WordDocument></xml><![endif]-->
<style>
@page { size: A4; margin: 2cm; }
body { font-family: "Microsoft JhengHei", "Noto Sans TC", sans-serif; color: #1f2937; line-height: 1.55; }
h1 { font-size: 22pt; margin: 0 0 14pt; }
ul { margin: 4pt 0 4pt 18pt; padding-left: 12pt; }
li { margin: 3pt 0; }
.empty { min-height: 1em; }
</style>
</head>
<body>${body}</body>
</html>`
}

/**
 * 將 Doc 畫成完整、獨立的 SVG 字串，供 UI 層再交給 Canvas 轉 PNG/JPG。
 * 預設只畫目前可見節點；includeCollapsedChildren=true 可展開後匯出。
 */
export function documentToSvg(doc, options = {}) {
  const sourceRoot = doc?.root
  const margin = finiteNumber(options.margin, DEFAULT_MARGIN, 0, 2000)
  const transparent = Boolean(options.transparent)
  if (!sourceRoot) return emptySvg(doc, margin, transparent)

  const activeTheme = getTheme(doc.themeId)
  const workingRoot = options.includeCollapsedChildren ? expandedClone(sourceRoot) : sourceRoot
  const workingDoc = { ...doc, root: workingRoot }
  const textLayouts = new Map()
  const measure = (node, depth) => measureSvgNode(node, depth, activeTheme, textLayouts, options)
  // 有畫面座標就照畫面：節點大小是瀏覽器量的，關聯線才會跟畫布上同一條
  // 座標少了看得見的節點（剛新增還沒重畫）就不能用，否則匯出會漏掉它
  const covers = positions => visibleNodeIds(workingRoot).every(id => positions.has(id))
  const screen = !options.includeCollapsedChildren && options.positions?.size && covers(options.positions) ? options.positions : null
  const positions = screen || layout(workingDoc, measure)

  const nodes = new Map()
  const parents = new Map()
  const branches = buildBranchLookup(workingRoot, activeTheme)

  // 與畫布同語意：獨立心智圖 root 是中心主題（depth 0），且不畫主圖連到它的線，
  // 否則匯出的 PNG/JPG/PDF 會重新出現晨睿回報的那條殘段。
  const mapContext = buildMapContext(workingRoot)
  walkNodes(workingRoot, (node, parent, depth) => {
    const entry = mapContext.get(node.id)
    nodes.set(node.id, { node, depth: entry ? entry.depth : depth })
    if (parent && !(entry && entry.isMapRoot)) parents.set(node.id, parent.id)
  }, { includeHidden: true })

  // overlay 幾何先算好，才能把關聯線標籤與概要括弧納入畫布邊界，避免匯出後被裁掉。
  const relationLayer = svgRelations(doc.relations, positions)
  const summaryLayer = svgSummaries(doc.summaries, nodes, positions, doc.layout)
  // 畫面上的圖示在節點框裡、文字左邊（節點寬度已經包含它）
  const iconStrips = []
  // 有畫面快照（dom-snapshot.js）的節點，內容照快照畫，圖示、照片、文字都不另外重畫
  const painted = screen && options.painted?.size ? options.painted : new Map()
  if (screen) {
    for (const [id, position] of positions) {
      if (painted.has(id)) continue
      const node = nodes.get(id)?.node
      const labels = Array.isArray(node?.icons) ? node.icons.map(exportIconLabel).filter(Boolean).join(' ') : ''
      if (!labels) continue
      const paddingX = finiteNumber(getNodeAppearance(node, nodes.get(id).depth, activeTheme).paddingX, 14, 0, 120)
      iconStrips.push({ x: position.x + paddingX, y: position.y + position.h / 2, labels })
    }
  }
  const iconBoxes = iconStrips.map(({ x, y, labels }) => ({ minX: x, minY: y - 11, maxX: x + estimateTextWidth(labels, 14), maxY: y + 11 }))
  const bounds = expandBounds(getLayoutBounds(positions), [...relationLayer.boxes, ...summaryLayer.boxes, ...iconBoxes, ...Array.from(painted.values(), item => item.box)])
  const width = Math.max(1, Math.ceil(bounds.width + margin * 2))
  const height = Math.max(1, Math.ceil(bounds.height + margin * 2))
  const offsetX = margin - bounds.minX
  const offsetY = margin - bounds.minY

  const pieces = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(doc.title || workingRoot.text || 'MindFlow')}" shape-rendering="geometricPrecision" text-rendering="optimizeLegibility">`
  ]

  if (!transparent) {
    pieces.push(`<rect width="100%" height="100%" fill="${escapeXml(resolveCanvasColor(doc, activeTheme))}"/>`)
  }
  const watermark = doc.canvas?.watermark
  if (watermark?.enabled) {
    pieces.push(`<defs><pattern id="mf-watermark" width="260" height="150" patternUnits="userSpaceOnUse">${watermarkText(watermark)}</pattern></defs><rect data-watermark="true" width="100%" height="100%" fill="url(#mf-watermark)"/>`)
  }
  pieces.push(`<g transform="translate(${formatNumber(offsetX)} ${formatNumber(offsetY)})">`)

  // 連線先畫，確保線條在節點盒下方。
  for (const [childId, parentId] of parents) {
    const parent = positions.get(parentId)
    const child = positions.get(childId)
    const record = nodes.get(childId)
    if (!parent || !child || !record) continue
    const branchColor = branches.get(childId) || activeTheme.branchPalette[0]
    const appearance = getLineAppearance(record.node, record.depth, activeTheme, branchColor)
    pieces.push(svgConnection(parent, child, appearance, child.connector || doc.layout))
  }
  pieces.push(...relationLayer.pieces, ...summaryLayer.pieces)

  for (const [id, position] of positions) {
    const record = nodes.get(id)
    if (!record) continue
    const branchColor = branches.get(id) || activeTheme.branchPalette[0]
    const appearance = getNodeAppearance(record.node, record.depth, activeTheme)
    const snapshot = painted.get(id)
    // 有圖示時文字只用右邊剩下的寬度
    const strip = screen && !snapshot ? iconStripSize(record.node).w : 0
    const textLayout = snapshot ? null : textLayouts.get(id)
      || { ...fitSvgText(record.node, record.depth, { ...position, w: position.w - strip }, activeTheme, options), offsetX: strip }
    pieces.push(svgNode(record.node, position, appearance, branchColor, textLayout, snapshot?.markup))
  }

  for (const { x, y, labels } of iconStrips) {
    pieces.push(`<text data-node-icons="true" x="${formatNumber(x)}" y="${formatNumber(y)}" dominant-baseline="central" font-family="${OVERLAY_FONT_FAMILY}" font-size="14">${escapeXml(labels)}</text>`)
  }
  // PDF 分頁用：節點與標籤在圖上的上下範圍
  options.boxes?.push(...[
    ...Array.from(positions, ([id, position]) => painted.get(id)?.box || { minX: position.x, maxX: position.x + position.w, minY: position.y, maxY: position.y + position.h }),
    ...relationLayer.labels, ...summaryLayer.labels, ...iconBoxes
  ].map(box => [box.minY + offsetY, box.maxY + offsetY, box.minX + offsetX, box.maxX + offsetX]))
  pieces.push('</g></svg>')
  return pieces.join('')
}

// 逐圖走訪：獨立心智圖（懸浮）自成一棵樹，depth 從 0 起算並標記 mapIndex，
// 文字類匯出才不會把它列成主圖的子項。
function outlineRows(root) {
  if (!root || typeof root !== 'object') return []
  const rows = []
  collectMapRoots(root).forEach((mapRoot, mapIndex) => {
    const skipIndependent = mapIndex === 0
    const stack = [{ node: mapRoot, depth: 0, mapIndex }]
    while (stack.length > 0) {
      const entry = stack.pop()
      rows.push(entry)
      const children = Array.isArray(entry.node.children) ? entry.node.children : []
      for (let index = children.length - 1; index >= 0; index -= 1) {
        const child = children[index]
        // 主圖走訪時跳過獨立圖：它們會各自成為下一輪的 mapRoot
        if (skipIndependent && entry.node === mapRoot && getFloatingMeta(child)) continue
        stack.push({ node: child, depth: entry.depth + 1, mapIndex })
      }
    }
  })
  return rows
}

function escapeOutlineText(value) {
  const source = String(value ?? '')
  if (source === '') return '\\0'
  let escaped = source
    .replace(/\\/g, '\\\\')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`)

  // 首尾空白若不跳脫，會與縮排或編輯器自動 trim 混在一起。
  escaped = escaped.replace(/^ +/, spaces => '\\s'.repeat(spaces.length))
  // 不用 / +$/：中間一長串空格時它會越跑越慢
  let end = escaped.length
  while (end > 0 && escaped[end - 1] === ' ') end -= 1
  return escaped.slice(0, end) + '\\s'.repeat(escaped.length - end)
}

function wordOutlineHtml(root, skipIndependent = false) {
  const pieces = [`<h1>${escapeHtmlWithBreaks(root.text)}</h1>`]
  // 獨立心智圖各自輸出一個 h1 段落，不當成主圖的清單項目
  const children = (Array.isArray(root.children) ? root.children : [])
    .filter(child => !(skipIndependent && getFloatingMeta(child)))
  if (children.length === 0) return pieces.join('')

  pieces.push('<ul>')
  const stack = []
  for (let index = children.length - 1; index >= 0; index -= 1) {
    stack.push({ type: 'node', node: children[index] })
  }

  while (stack.length > 0) {
    const event = stack.pop()
    if (event.type === 'close-list') pieces.push('</ul>')
    else if (event.type === 'close-node') pieces.push('</li>')
    else {
      const nodeChildren = Array.isArray(event.node.children) ? event.node.children : []
      pieces.push(`<li><span>${escapeHtmlWithBreaks(event.node.text)}</span>`)
      stack.push({ type: 'close-node' })
      if (nodeChildren.length > 0) {
        pieces.push('<ul>')
        stack.push({ type: 'close-list' })
        for (let index = nodeChildren.length - 1; index >= 0; index -= 1) {
          stack.push({ type: 'node', node: nodeChildren[index] })
        }
      }
    }
  }
  pieces.push('</ul>')
  return pieces.join('')
}

function measureSvgNode(node, depth, activeTheme, cache, options) {
  const appearance = getNodeAppearance(node, depth, activeTheme)
  const fontSize = finiteNumber(appearance.fontSize, depth === 0 ? 17 : 14, 8, 96)
  const paddingX = finiteNumber(appearance.paddingX, depth === 0 ? 22 : 14, 0, 120)
  const paddingY = finiteNumber(appearance.paddingY, depth === 0 ? 12 : 8, 0, 120)
  const maxTextWidth = finiteNumber(options.maxTextWidth, DEFAULT_MAX_TEXT_WIDTH, 1, 2000)
  const lineHeight = fontSize * finiteNumber(appearance.lineHeight, 1.35, 0.8, 4)
  const textLayout = wrapSvgRichText(node.richText, node.text, fontSize, maxTextWidth)
  const iconLabels = Array.isArray(node.icons) ? node.icons.map(exportIconLabel).filter(Boolean) : []
  const iconPrefix = iconLabels.length > 0 ? `${iconLabels.join(' ')} ` : ''
  if (iconPrefix) {
    textLayout.lines[0] = `${iconPrefix}${textLayout.lines[0]}`
    textLayout.runLines[0].unshift({ text: iconPrefix, style: {} })
  }
  textLayout.width = Math.min(maxTextWidth, Math.max(...textLayout.runLines.map(line => {
    return line.reduce((width, run) => width + estimateTextWidth(run.text, run.style.fontSize || fontSize), 0)
  }), 0))
  textLayout.lineHeight = lineHeight
  textLayout.fontSize = fontSize

  const imageWidth = node.image ? finiteNumber(node.image.w, 0, 0, 2000) : 0
  const imageHeight = node.image ? finiteNumber(node.image.h, 0, 0, 2000) : 0
  const contentWidth = Math.max(textLayout.width, imageWidth)
  const contentHeight = textLayout.lines.length * lineHeight + (imageHeight > 0 ? imageHeight + 6 : 0)
  const result = {
    w: Math.max(24, contentWidth + paddingX * 2),
    h: Math.max(20, contentHeight + paddingY * 2),
    textLayout: { ...textLayout, imageHeight }
  }
  cache.set(node.id, result.textLayout)
  return result
}

// 節點框是畫面量好的：估算字寬偏大而多折行時放寬，圖示另外畫
function fitSvgText(node, depth, position, activeTheme, options) {
  const appearance = getNodeAppearance(node, depth, activeTheme)
  const paddingY = finiteNumber(appearance.paddingY, depth === 0 ? 12 : 8, 0, 120)
  const imageHeight = node.image?.src ? imageBox(node.image).height + 10 : 0
  const paddingX = finiteNumber(appearance.paddingX, depth === 0 ? 22 : 14, 0, 120)
  // 一行不能比節點框寬：拖窄的節點要跟著折行
  const inner = Math.max(1, position.w - Math.min(8, paddingX * 2))
  let maxTextWidth = Math.min(inner, finiteNumber(options.maxTextWidth, DEFAULT_MAX_TEXT_WIDTH, 40, 2000))
  let textLayout
  do {
    textLayout = measureSvgNode({ ...node, icons: [] }, depth, activeTheme, new Map(), { ...options, maxTextWidth }).textLayout
    if (maxTextWidth >= inner) break
    maxTextWidth = Math.min(inner, maxTextWidth * 1.15)
  } while (textLayout.lines.length > Math.max(1, Math.floor((position.h - paddingY * 2 - imageHeight) / textLayout.lineHeight + 0.25)))
  return textLayout
}

function wrapSvgText(value, fontSize, maxWidth) {
  const sourceLines = String(value ?? '').replace(/\r\n?/g, '\n').split('\n')
  const lines = []
  for (const sourceLine of sourceLines) {
    if (sourceLine === '') {
      lines.push('')
      continue
    }
    let line = ''
    let width = 0
    for (const character of Array.from(sourceLine)) {
      const characterWidth = estimateTextWidth(character, fontSize)
      if (line && width + characterWidth > maxWidth) {
        lines.push(line)
        line = character
        width = characterWidth
      } else {
        line += character
        width += characterWidth
      }
    }
    lines.push(line)
  }
  if (lines.length === 0) lines.push('')
  return { lines, width: Math.max(...lines.map(line => estimateTextWidth(line, fontSize)), 0) }
}

function wrapSvgRichText(richText, plainText, fontSize, maxWidth) {
  const sourceRuns = richText ? parseRichTextRuns(richText) : []
  const runs = sourceRuns.length > 0 ? sourceRuns : [{ text: String(plainText ?? ''), style: {} }]
  const runLines = [[]]
  const lines = ['']
  let width = 0

  const nextLine = () => {
    runLines.push([])
    lines.push('')
    width = 0
  }
  for (const run of runs) {
    for (const character of Array.from(run.text)) {
      if (character === '\r') continue
      if (character === '\n') {
        nextLine()
        continue
      }
      const characterWidth = estimateTextWidth(character, run.style.fontSize || fontSize)
      if (lines.at(-1) && width + characterWidth > maxWidth) nextLine()
      lines[lines.length - 1] += character
      width += characterWidth
      const currentRuns = runLines.at(-1)
      const previous = currentRuns.at(-1)
      if (previous && sameTextStyle(previous.style, run.style)) previous.text += character
      else currentRuns.push({ text: character, style: { ...run.style } })
    }
  }
  if (runLines.length === 0) {
    runLines.push([])
    lines.push('')
  }
  return { lines, runLines, width: Math.max(...lines.map(line => estimateTextWidth(line, fontSize)), 0) }
}

export function parseRichTextRuns(html) {
  const tokens = String(html || '').match(/<[^>]*>|[^<]+/gu) || []
  const stack = [{ tag: '', style: {} }]
  const runs = []
  const append = (text, style = stack.at(-1).style) => {
    if (!text) return
    const decoded = decodeHtmlEntities(text).replace(/\u00a0/gu, ' ')
    if (!decoded) return
    const previous = runs.at(-1)
    if (previous && sameTextStyle(previous.style, style)) previous.text += decoded
    else runs.push({ text: decoded, style: { ...style } })
  }

  for (const token of tokens) {
    if (!token.startsWith('<')) {
      append(token)
      continue
    }
    if (/^<\s*br\b/iu.test(token)) {
      append('\n')
      continue
    }
    const closing = token.match(/^<\s*\/\s*([a-z0-9-]+)/iu)
    if (closing) {
      const tag = closing[1].toLowerCase()
      const index = stack.map(entry => entry.tag).lastIndexOf(tag)
      if (index > 0) stack.splice(index)
      if (/^(div|p|li)$/u.test(tag) && !runs.at(-1)?.text.endsWith('\n')) append('\n')
      continue
    }
    if (/^<\s*[!?]/u.test(token)) continue
    const opening = token.match(/^<\s*([a-z0-9-]+)/iu)
    if (!opening) continue
    const tag = opening[1].toLowerCase()
    if (/^(div|p|li)$/u.test(tag) && runs.length > 0 && !runs.at(-1).text.endsWith('\n')) append('\n')
    const style = { ...stack.at(-1).style, ...styleFromTag(tag, token) }
    if (!/\/\s*>$/u.test(token) && !/^(br|hr|img|meta|link|input)$/u.test(tag)) stack.push({ tag, style })
  }
  while (runs.at(-1)?.text.endsWith('\n')) {
    runs[runs.length - 1].text = runs.at(-1).text.slice(0, -1)
    if (!runs.at(-1).text) runs.pop()
  }
  return runs
}

function estimateTextWidth(value, fontSize) {
  let units = 0
  for (const character of Array.from(String(value))) {
    if (/\s/u.test(character)) units += 0.34
    else if (/^[\u0000-\u00ff]$/u.test(character)) units += 0.56
    else units += 1
  }
  return units * fontSize
}

function exportIconLabel(token) {
  const value = String(token || '')
  if (!value || value.startsWith('__floating__:')) return ''
  const splitAt = value.indexOf(':')
  if (splitAt < 0) return value
  const category = value.slice(0, splitAt)
  const detail = value.slice(splitAt + 1)
  if (category === 'priority') return detail ? `P${detail}` : ''
  if (category === 'progress') return detail ? `${detail}%` : ''
  if (category === 'flag') return detail ? '⚑' : ''
  if (category === 'emoji' || category === 'symbol') return detail
  if (category === 'sticker') return detail ? '▣' : ''
  return detail || category
}

function svgConnection(parent, child, appearance, connector) {
  const goesRight = child.x >= parent.x
  const startX = goesRight ? parent.x + parent.w : parent.x
  const endX = goesRight ? child.x : child.x + child.w
  const startY = parent.y + parent.h / 2
  const endY = child.y + child.h / 2
  const middleX = (startX + endX) / 2
  let pathData
  if (['org', 'tree-right', 'tree-left', 'tree', 'timeline-h', 'timeline-v', 'fishbone'].includes(connector)) {
    pathData = getConnectionPath(parent, child, appearance.shape, connector)
  } else if (appearance.shape === 'straight') {
    pathData = `M ${formatNumber(startX)} ${formatNumber(startY)} L ${formatNumber(endX)} ${formatNumber(endY)}`
  } else if (appearance.shape === 'orthogonal') {
    pathData = `M ${formatNumber(startX)} ${formatNumber(startY)} H ${formatNumber(middleX)} V ${formatNumber(endY)} H ${formatNumber(endX)}`
  } else {
    const controlOffset = Math.max(20, Math.abs(endX - startX) * 0.5)
    const cp1X = goesRight ? startX + controlOffset : startX - controlOffset
    const cp2X = goesRight ? endX - controlOffset : endX + controlOffset
    pathData = `M ${formatNumber(startX)} ${formatNumber(startY)} C ${formatNumber(cp1X)} ${formatNumber(startY)}, ${formatNumber(cp2X)} ${formatNumber(endY)}, ${formatNumber(endX)} ${formatNumber(endY)}`
  }
  const dash = strokeDasharray(appearance.style)
  return `<path d="${pathData}" fill="none" stroke="${escapeXml(appearance.color)}" stroke-width="${formatNumber(appearance.width)}"${dash ? ` stroke-dasharray="${dash}"` : ''} stroke-linecap="round"/>`
}

function svgRelations(relations, positions) {
  const pieces = []
  const boxes = []
  const labels = []
  if (!Array.isArray(relations)) return { pieces, boxes, labels }
  for (const relation of relations) {
    const geometry = relation && relationGeometry(positions, relation)
    if (!geometry) continue
    const { start, end, cp1, cp2 } = geometry
    const color = safeString(relation.style?.color || RELATION_DEFAULT_STYLE.color)
    const width = finiteNumber(relation.style?.width, RELATION_DEFAULT_STYLE.width, 1, 8)
    const dash = relationDash(relation.style?.lineStyle || RELATION_DEFAULT_STYLE.lineStyle)
    pieces.push(`<path data-relation-id="${escapeXml(relation.id || '')}" d="M ${formatNumber(start.x)} ${formatNumber(start.y)} C ${formatNumber(cp1.x)} ${formatNumber(cp1.y)}, ${formatNumber(cp2.x)} ${formatNumber(cp2.y)}, ${formatNumber(end.x)} ${formatNumber(end.y)}" fill="none" stroke="${escapeXml(color)}" stroke-width="${formatNumber(width)}"${dash ? ` stroke-dasharray="${dash}"` : ''} stroke-linecap="round"/>`)
    const caps = relationCapTypes(relation)
    for (const [side, name] of [['end', 'data-relation-arrow'], ['start', 'data-relation-tail']]) {
      const d = relationCap(caps[side], geometry, side === 'start', width)
      if (d) pieces.push(`<path ${name}="${escapeXml(relation.id || '')}" d="${d}" fill="${escapeXml(color)}"/>`)
    }
    // 外彎、拖過控制點的線會超出節點範圍，整條都要留在畫布裡
    for (let step = 0; step <= 20; step += 1) {
      const point = cubicPoint(start, cp1, cp2, end, step / 20)
      boxes.push({ minX: point.x - width, minY: point.y - width, maxX: point.x + width, maxY: point.y + width })
    }

    // 跟畫面同一個條件、同一串字
    const label = safeString(relation.label)
    if (!label) continue
    // 與畫面一致：換行、大小、避開節點都跟 relations.js drawRelations 共用同一套。
    const size = relationLabelBox(label)
    const middle = relationLabelPoint(positions, geometry, size)
    const content = size.lines.length === 1 ? escapeXml(label)
      : size.lines.map((line, index) => `<tspan x="0" y="${formatNumber((index - (size.lines.length - 1) / 2) * 16 + 1)}">${escapeXml(line)}</tspan>`).join('')
    pieces.push(`<g transform="translate(${formatNumber(middle.x)} ${formatNumber(middle.y)})"><rect x="${formatNumber(-size.width / 2)}" y="${formatNumber(-size.height / 2)}" width="${formatNumber(size.width)}" height="${formatNumber(size.height)}" rx="7" fill="#ffffff" stroke="#f1a56f" stroke-width="1"/><text x="0" y="1" text-anchor="middle" dominant-baseline="middle" font-family="${OVERLAY_FONT_FAMILY}" font-size="12" font-weight="600" fill="#7c3b11">${content}</text></g>`)
    labels.push({ minX: middle.x - size.width / 2, minY: middle.y - size.height / 2, maxX: middle.x + size.width / 2, maxY: middle.y + size.height / 2 })
    boxes.push(labels.at(-1))
  }
  return { pieces, boxes, labels }
}

function svgSummaries(summaries, nodes, positions, layoutName) {
  const pieces = []
  const boxes = []
  const labels = []
  if (!Array.isArray(summaries)) return { pieces, boxes, labels }
  for (const summary of summaries) {
    const parent = nodes.get(summary?.parentId)?.node
    if (!parent) continue
    const geometry = summaryGeometry(summary, parent, positions, layoutName)
    if (!geometry) continue
    const text = safeString(summary.text) || '概要'
    const labelWidth = Math.max(62, Math.min(180, estimateTextWidth(text, 12) + 20))
    // 標籤矩形依括號所在側對齊錨點（與 css/features.css 的 .summary-node[data-summary-side] 同一套規則）：
    // 右側＝左緣貼錨點、左側＝右緣貼錨點、下方＝上緣貼錨點且水平置中、上方＝下緣貼錨點且水平置中
    const labelLeft = geometry.side === 'right' ? geometry.labelX
      : geometry.side === 'left' ? geometry.labelX - labelWidth
        : geometry.labelX - labelWidth / 2
    const labelTop = geometry.side === 'bottom' ? geometry.labelY
      : geometry.side === 'top' ? geometry.labelY - SUMMARY_LABEL_HEIGHT
        : geometry.labelY - SUMMARY_LABEL_HEIGHT / 2
    // 尊重使用者自訂樣式（與畫面端 dnd.js decorateSummaryStyles 同一套對映）
    const summaryStyle = summary.style || {}
    const strokeColor = safeString(summaryStyle.lineColor) || '#f17e2e'
    const dash = ({ dotted: '2 7', dashed: '9 7', 'dash-dot': '10 5 2 5', 'long-dash': '16 8' })[summaryStyle.lineStyle] || ''
    const labelFill = safeString(summaryStyle.fill) || '#fff7ed'
    pieces.push(`<path d="${geometry.path}" stroke="${escapeXml(strokeColor)}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"${dash ? ` stroke-dasharray="${dash}"` : ''} fill="none"/>`)
    pieces.push(`<rect x="${formatNumber(labelLeft)}" y="${formatNumber(labelTop)}" width="${formatNumber(labelWidth)}" height="${SUMMARY_LABEL_HEIGHT}" rx="9" fill="${escapeXml(labelFill)}" stroke="#f2b487" stroke-width="1"/>`)
    pieces.push(`<text x="${formatNumber(labelLeft + 10)}" y="${formatNumber(labelTop + SUMMARY_LABEL_HEIGHT / 2)}" dominant-baseline="central" font-family="${OVERLAY_FONT_FAMILY}" font-size="12" font-weight="600" fill="#7c3b11">${escapeXml(text)}</text>`)
    labels.push({ minX: labelLeft, maxX: labelLeft + labelWidth, minY: labelTop, maxY: labelTop + SUMMARY_LABEL_HEIGHT })
    boxes.push({
      minX: Math.min(geometry.bounds.minX, labelLeft),
      minY: Math.min(geometry.bounds.minY, labelTop),
      maxX: Math.max(geometry.bounds.maxX, labelLeft + labelWidth),
      maxY: Math.max(geometry.bounds.maxY, labelTop + SUMMARY_LABEL_HEIGHT)
    })
  }
  return { pieces, boxes, labels }
}

function svgNode(node, position, appearance, branchColor, textLayout, painted) {
  const x = position.x
  const y = position.y
  const w = position.w
  const h = position.h
  const borderColor = appearance.borderColor === 'transparent' && appearance.shape !== 'underline'
    ? branchColor
    : appearance.borderColor
  const borderWidth = finiteNumber(appearance.borderWidth, appearance.shape === 'underline' ? 0 : 1, 0, 30)
  const fill = safeString(appearance.fill || 'transparent')
  const pieces = [`<g data-node-id="${escapeXml(node.id)}">`]
  const borderDash = strokeDasharray(appearance.borderStyle)
  const strokeAttrs = `stroke="${escapeXml(borderColor)}" stroke-width="${formatNumber(borderWidth)}"${borderDash ? ` stroke-dasharray="${borderDash}"` : ''}`

  if (appearance.shape === 'circle') {
    pieces.push(`<circle cx="${formatNumber(x + w / 2)}" cy="${formatNumber(y + h / 2)}" r="${formatNumber(Math.min(w, h) / 2)}" fill="${escapeXml(fill)}" ${strokeAttrs}/>`)
  } else if (appearance.shape === 'ellipse') {
    pieces.push(`<ellipse cx="${formatNumber(x + w / 2)}" cy="${formatNumber(y + h / 2)}" rx="${formatNumber(w / 2)}" ry="${formatNumber(h / 2)}" fill="${escapeXml(fill)}" ${strokeAttrs}/>`)
  } else if (appearance.shape === 'diamond') {
    pieces.push(`<polygon points="${formatNumber(x + w / 2)},${formatNumber(y)} ${formatNumber(x + w)},${formatNumber(y + h / 2)} ${formatNumber(x + w / 2)},${formatNumber(y + h)} ${formatNumber(x)},${formatNumber(y + h / 2)}" fill="${escapeXml(fill)}" ${strokeAttrs}/>`)
  } else if (appearance.shape === 'parallelogram') {
    const offset = Math.min(w * 0.12, h)
    pieces.push(`<polygon points="${formatNumber(x + offset)},${formatNumber(y)} ${formatNumber(x + w)},${formatNumber(y)} ${formatNumber(x + w - offset)},${formatNumber(y + h)} ${formatNumber(x)},${formatNumber(y + h)}" fill="${escapeXml(fill)}" ${strokeAttrs}/>`)
  } else if (appearance.shape === 'underline') {
    if (fill !== 'transparent') pieces.push(`<rect x="${formatNumber(x)}" y="${formatNumber(y)}" width="${formatNumber(w)}" height="${formatNumber(h)}" fill="${escapeXml(fill)}"/>`)
    pieces.push(`<line x1="${formatNumber(x)}" y1="${formatNumber(y + h - 1)}" x2="${formatNumber(x + w)}" y2="${formatNumber(y + h - 1)}" stroke="${escapeXml(branchColor)}" stroke-width="${formatNumber(Math.max(1, borderWidth))}"${borderDash ? ` stroke-dasharray="${borderDash}"` : ''}/>`)
  } else {
    const shapeRadius = ({ rounded: 4, 'rounded-large': 10, 'soft-rect': 16 })[appearance.shape]
    const radius = appearance.shape === 'pill' || appearance.shape.startsWith('pill-')
      ? h / 2
      : appearance.shape === 'rect' ? 0 : finiteNumber(appearance.hasCustomRadius ? appearance.radius : (shapeRadius ?? appearance.radius), 6, 0, Math.min(w, h) / 2)
    pieces.push(`<rect x="${formatNumber(x)}" y="${formatNumber(y)}" width="${formatNumber(w)}" height="${formatNumber(h)}" rx="${formatNumber(radius)}" fill="${escapeXml(fill)}" ${strokeAttrs}/>`)
  }

  if (!textLayout) {
    pieces.push(painted, '</g>')
    return pieces.join('')
  }

  if (node.image?.src && String(node.image.src).startsWith('data:image/')) {
    const imageWidth = Math.min(w, finiteNumber(node.image.w, 0, 0, w))
    const imageHeight = Math.min(h * 0.6, finiteNumber(node.image.h, 0, 0, h * 0.6))
    if (imageWidth > 0 && imageHeight > 0) {
      pieces.push(`<image href="${escapeXml(node.image.src)}" x="${formatNumber(x + (w - imageWidth) / 2)}" y="${formatNumber(y + 5)}" width="${formatNumber(imageWidth)}" height="${formatNumber(imageHeight)}" preserveAspectRatio="xMidYMid meet"/>`)
    }
  }

  const anchor = appearance.textAlign === 'left' ? 'start' : appearance.textAlign === 'right' ? 'end' : 'middle'
  const offsetX = textLayout.offsetX || 0
  const textX = anchor === 'start' ? x + 8 + offsetX : anchor === 'end' ? x + w - 8 : x + (w + offsetX) / 2
  const lineHeight = textLayout.lineHeight
  const textAreaCenterY = y + h / 2 + (textLayout.imageHeight || 0) / 2
  const firstY = textAreaCenterY - ((textLayout.lines.length - 1) * lineHeight) / 2
  const decoration = [appearance.underline ? 'underline' : '', appearance.strike ? 'line-through' : ''].filter(Boolean).join(' ')
  pieces.push(`<text x="${formatNumber(textX)}" y="${formatNumber(firstY)}" text-anchor="${anchor}" dominant-baseline="central" font-family="${escapeXml(appearance.fontFamily)}" font-size="${formatNumber(textLayout.fontSize)}" font-weight="${appearance.bold ? '700' : '400'}" font-style="${appearance.italic ? 'italic' : 'normal'}"${decoration ? ` text-decoration="${decoration}"` : ''} fill="${escapeXml(appearance.textColor)}">`)
  textLayout.runLines.forEach((line, index) => {
    const runs = line.length > 0 ? line : [{ text: '\u200b', style: {} }]
    runs.forEach((run, runIndex) => {
      const position = runIndex === 0
        ? ` x="${formatNumber(textX)}"${index === 0 ? '' : ` dy="${formatNumber(lineHeight)}"`}`
        : ''
      pieces.push(`<tspan${position}${svgRunAttributes(run.style)}>${escapeXml(run.text)}</tspan>`)
    })
  })
  pieces.push('</text></g>')
  return pieces.join('')
}

function styleFromTag(tag, token) {
  const style = {}
  if (tag === 'b' || tag === 'strong') style.bold = true
  if (tag === 'i' || tag === 'em') style.italic = true
  if (tag === 'u') style.underline = true
  if (tag === 's' || tag === 'strike' || tag === 'del') style.strike = true
  const styleText = readHtmlAttribute(token, 'style')
  for (const declaration of styleText.split(';')) {
    const splitAt = declaration.indexOf(':')
    if (splitAt < 1) continue
    const key = declaration.slice(0, splitAt).trim().toLowerCase()
    const value = declaration.slice(splitAt + 1).trim()
    if (key === 'color' && isSvgColor(value)) style.color = value
    if (key === 'font-weight' && (/bold/iu.test(value) || Number(value) >= 600)) style.bold = true
    if (key === 'font-style' && /italic|oblique/iu.test(value)) style.italic = true
    if (key === 'font-family' && value) style.fontFamily = value.replace(/["']/gu, '')
    if (key === 'font-size') {
      const size = Number.parseFloat(value)
      if (Number.isFinite(size)) style.fontSize = finiteNumber(size, 14, 6, 120)
    }
    if (key === 'text-decoration' && /underline/iu.test(value)) style.underline = true
    if (key === 'text-decoration' && /line-through/iu.test(value)) style.strike = true
  }
  const color = readHtmlAttribute(token, 'color')
  if (tag === 'font' && isSvgColor(color)) style.color = color
  const face = readHtmlAttribute(token, 'face')
  if (tag === 'font' && face) style.fontFamily = face.replace(/["']/gu, '')
  return style
}

function readHtmlAttribute(token, name) {
  const match = token.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'iu'))
  return decodeHtmlEntities(match?.[1] ?? match?.[2] ?? match?.[3] ?? '')
}

function decodeHtmlEntities(value) {
  return String(value).replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/giu, (entity, code) => {
    const normalized = code.toLowerCase()
    if (normalized.startsWith('#x')) return String.fromCodePoint(Number.parseInt(normalized.slice(2), 16))
    if (normalized.startsWith('#')) return String.fromCodePoint(Number.parseInt(normalized.slice(1), 10))
    return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' })[normalized] || entity
  })
}

function sameTextStyle(left, right) {
  return JSON.stringify(left || {}) === JSON.stringify(right || {})
}

function isSvgColor(value) {
  return /^(?:#[\da-f]{3,8}|rgba?\([^)]*\)|hsla?\([^)]*\)|[a-z]+)$/iu.test(String(value || '').trim())
}

function svgRunAttributes(style = {}) {
  const attributes = []
  if (style.bold) attributes.push('font-weight="700"')
  if (style.italic) attributes.push('font-style="italic"')
  if (style.color) attributes.push(`fill="${escapeXml(style.color)}"`)
  if (style.fontFamily) attributes.push(`font-family="${escapeXml(style.fontFamily)}"`)
  if (style.fontSize) attributes.push(`font-size="${formatNumber(style.fontSize)}"`)
  const decoration = [style.underline ? 'underline' : '', style.strike ? 'line-through' : ''].filter(Boolean).join(' ')
  if (decoration) attributes.push(`text-decoration="${decoration}"`)
  return attributes.length > 0 ? ` ${attributes.join(' ')}` : ''
}

function expandedClone(root) {
  const clone = typeof structuredClone === 'function'
    ? structuredClone(root)
    : JSON.parse(JSON.stringify(root))
  const stack = [clone]
  while (stack.length > 0) {
    const node = stack.pop()
    node.collapsed = false
    const children = Array.isArray(node.children) ? node.children : []
    for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index])
  }
  return clone
}

function resolveCanvasColor(doc, activeTheme) {
  const candidate = String(doc?.canvas?.background || activeTheme.canvasBg || '#ffffff').trim()
  // CSS gradient 不能直接放進 SVG fill；此處安全回退到主題底色。
  return /^(?:#[0-9a-f]{3,8}|rgba?\([^)]*\)|hsla?\([^)]*\)|[a-z]+)$/iu.test(candidate)
    ? candidate
    : activeTheme.canvasBg || '#ffffff'
}

function emptySvg(doc, margin, transparent) {
  const size = Math.max(1, Math.ceil(margin * 2))
  const background = transparent ? '' : `<rect width="100%" height="100%" fill="${escapeXml(doc?.canvas?.background || '#ffffff')}"/>`
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${background}</svg>`
}

function expandBounds(bounds, boxes) {
  if (boxes.length === 0) return bounds
  let { minX, minY, maxX, maxY } = bounds
  for (const box of boxes) {
    minX = Math.min(minX, box.minX)
    minY = Math.min(minY, box.minY)
    maxX = Math.max(maxX, box.maxX)
    maxY = Math.max(maxY, box.maxY)
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY }
}

function strokeDasharray(value) {
  return ({ dotted: '2 5', dashed: '7 5', 'dash-dot': '10 4 2 4', 'long-dash': '14 6 3 6' })[value] || ''
}

function finiteNumber(value, fallback, min, max) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback
}

function clampInteger(value, min, max) {
  return Math.min(max, Math.max(min, Math.trunc(Number(value) || 0)))
}

function formatNumber(value) {
  return Number(value.toFixed(2)).toString()
}

function safeString(value) {
  return typeof value === 'string' ? value : String(value ?? '')
}

function escapeHtmlWithBreaks(value) {
  return escapeHtml(value).replace(/\r\n?|\n/g, '<br>')
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character])
}

function escapeXml(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character])
}
