/**
 * 節點剪貼簿：給別的程式的只有看得到的縮排文字；完整子樹（含備註、圖片）只留在 MindFlow 讀得到的地方，
 * HTML 裡只放一個隨機編號，貼上時認編號找回來——貼到郵件、網頁編輯器才不會把看不見的內容帶出去。
 */
import { createId, findNode, normalizeNode, walkNodes } from './model.js'
import { isLayoutName, normalizeLayoutName } from './layout.js'
import { getSummaryNodes, renderedPositions } from './summary-geometry.js'

export const CLIPBOARD_MIME = 'application/x-mindflow+json'
// 右鍵「貼上」走 navigator.clipboard.read()，只看得到瀏覽器的 web 自訂格式與 HTML
export const CLIPBOARD_WEB_MIME = `web ${CLIPBOARD_MIME}`

// 進文件前的上限：貼太多會撐爆儲存空間
export const CLIPBOARD_LIMITS = Object.freeze({ nodes: 2000, depth: 60, text: 20_000, size: 20 * 1024 * 1024 })
// 同一個來源的其他文件靠這份找回完整子樹；太大就不放，免得擠掉文件的儲存空間
const CLIPBOARD_STORE_KEY = 'mfclip.v2'
const CLIPBOARD_STORE_LIMIT = 300_000
// 換到另一張圖貼上時用的那份。放 sessionStorage：跟文件、版本紀錄用的空間是分開的，不會害存檔放不下
const clipStore = () => globalThis.sessionStorage

export class ClipboardLimitError extends Error {}
export const tooLargeError = () => new ClipboardLimitError('內容太大，最多 20 MB')

export function subtreesToText(nodes) {
  const lines = []
  const visit = (node, depth) => {
    lines.push('\t'.repeat(depth) + String(node.text || '').replace(/\s*[\r\n]+\s*/gu, ' '))
    for (const child of node.children || []) visit(child, depth + 1)
  }
  nodes.forEach(node => visit(node, 0))
  return lines.join('\n')
}

// 「- 」「* 」「+ 」「1. 」「1) 」要接空白才算清單符號（-5 度、3.14 保持原樣）；「・」「•」「1、」可直接接字
const LIST_MARKER = /^(?:[-*+–—]\s+|[•‧・●○◦▪■□]\s*|\d{1,3}[.)]\s+|\d{1,3}、\s*|[(（]\d{1,3}[)）]\s*)/u

export function parseOutline(text) {
  const roots = []
  const stack = []
  for (const line of String(text || '').split(/\r\n|\r|\n/u)) {
    const lead = /^[ \t\u00a0\u3000]*/u.exec(line)[0]
    const content = line.slice(lead.length).replace(LIST_MARKER, '').trim()
    if (!content) continue
    const indent = Array.from(lead).reduce((sum, char) => sum + (char === '\t' ? 4 : char === '\u3000' ? 2 : 1), 0)
    while (stack.length && stack.at(-1).indent >= indent) stack.pop()
    const entry = { text: content, children: [] }
    ;(stack.length ? stack.at(-1).entry.children : roots).push(entry)
    stack.push({ indent, entry })
  }
  return roots
}

// 剪貼簿可以是任何程式寫的：關聯線、概要每個欄位都要驗，不合就丟掉那一條
const isPlain = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const optional = (value, check) => value === undefined || check(value)
const isText = value => typeof value === 'string'
const isPoint = value => isPlain(value) && Number.isFinite(value.x) && Number.isFinite(value.y)
// 關聯線樣式只收畫得出來的那幾種
const LINE_STYLES = ['solid', 'dotted', 'dashed', 'dash-dot', 'long-dash']
const isLineLook = value => isPlain(value) && optional(value.width, Number.isFinite)
  && optional(value.color, color => isText(color) && /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/iu.test(color))
  && optional(value.lineStyle, style => LINE_STYLES.includes(style))
const isFlatStyle = value => isPlain(value) && Object.values(value).every(item => isText(item) || Number.isFinite(item))
const isRelation = item => isPlain(item) && isText(item.fromId) && isText(item.toId) && optional(item.label, isText)
  && optional(item.cp1, isPoint) && optional(item.cp2, isPoint) && optional(item.style, isLineLook)
  && optional(item.outer, side => side === 'left' || side === 'right')
const isSummary = item => isPlain(item) && isText(item.startNodeId) && isText(item.endNodeId)
  && optional(item.parentId, isText) && optional(item.text, isText) && optional(item.style, isFlatStyle)

const holds = (node, id) => Boolean(node) && (node.id === id || node.children.some(child => holds(child, id)))

// 結構不對回傳 null（當作沒有這個格式）；超過上限丟 ClipboardLimitError（講清楚、不貼）
export function validatePayload(value) {
  if (!Array.isArray(value?.nodes) || value.nodes.length === 0) return null
  let count = 0
  const byId = new Map()
  const stack = value.nodes.map(node => [node, 1])
  while (stack.length) {
    const [node, depth] = stack.pop()
    if (!node || typeof node !== 'object' || typeof node.text !== 'string' || !Array.isArray(node.children)) return null
    count += 1
    if (isText(node.id)) byId.set(node.id, node)
    if (count > CLIPBOARD_LIMITS.nodes) throw new ClipboardLimitError('太多了，最多 2,000 個')
    if (depth > CLIPBOARD_LIMITS.depth) throw new ClipboardLimitError('層數太多，最多 60 層')
    if (node.text.length > CLIPBOARD_LIMITS.text || String(node.notes || '').length > CLIPBOARD_LIMITS.text) {
      throw new ClipboardLimitError('單一格的字太多，最多 20,000 字')
    }
    for (const child of node.children) stack.push([child, depth + 1])
  }
  const list = (items, valid) => Array.isArray(items) ? items.filter(valid).slice(0, CLIPBOARD_LIMITS.nodes) : []
  return {
    nodes: value.nodes,
    relations: list(value.relations, isRelation),
    // 起點、終點不能是概要上級自己或它的祖先
    summaries: list(value.summaries, item => isSummary(item)
      && ![item.startNodeId, item.endNodeId].some(id => id === item.parentId || holds(byId.get(id), item.parentId))),
    containerId: typeof value.containerId === 'string' ? value.containerId : null,
    cut: value.cut === true
  }
}

export function parsePayload(raw) {
  if (!raw) return null
  if (raw.length > CLIPBOARD_LIMITS.size) throw tooLargeError()
  try {
    const payload = validatePayload(JSON.parse(raw))
    // 節點裡別的欄位壞掉時，在這裡先試建一次：整包不行就當沒有這個格式，退回純文字
    if (payload) instantiatePayload(payload)
    return payload
  } catch (error) {
    if (error instanceof ClipboardLimitError) throw error
    return null
  }
}

export function outlinePayload(text) {
  if (text.length > CLIPBOARD_LIMITS.size) throw tooLargeError()
  return validatePayload({ nodes: parseOutline(text) })
}

export function readClipId(html) {
  return /data-mindflow-id="([\w-]{1,80})"/u.exec(html || '')?.[1] || ''
}

// 回傳那次複製的內容（JSON 字串）；編號對不上、沒有或讀不到都回空字串。不給編號＝最後複製的那一份
export function readStoredClip(id) {
  try {
    const stored = JSON.parse(clipStore().getItem(CLIPBOARD_STORE_KEY))
    return stored && (id === undefined || stored.id === id) ? String(stored.data ?? '') : ''
  } catch {
    return ''
  }
}

// 最後複製的那份太大、沒有留下來：換一張圖就貼不了，要講對原因
export function lastClipTooLarge() {
  try {
    return JSON.parse(clipStore().getItem(CLIPBOARD_STORE_KEY))?.tooLarge === true
  } catch {
    return false
  }
}

function storeClip(id, data) {
  const store = clipStore()
  try {
    store?.removeItem(CLIPBOARD_STORE_KEY)
    store?.setItem(CLIPBOARD_STORE_KEY, JSON.stringify(data.length <= CLIPBOARD_STORE_LIMIT ? { id, data } : { id, tooLarge: true }))
  } catch {
    // 放不下：只留在這一頁
  }
}

// 連同兩端都在這批節點裡的關聯線、概要一起帶。局部版型本來就在 node.style.structure 上。
// containerId＝剪下中心主題時它只當容器，連到它的線貼上時改接到貼上目標。
export function collectPayload(doc, nodes, containerId = null) {
  const ids = new Set()
  nodes.forEach(node => walkNodes(node, child => ids.add(child.id)))
  const inside = id => ids.has(id) || (containerId !== null && id === containerId)
  const relations = (doc.relations || []).filter(item => inside(item.fromId) && inside(item.toId) && (ids.has(item.fromId) || ids.has(item.toId)))
  const summaries = []
  const positions = renderedPositions(doc)
  for (const summary of doc.summaries || []) {
    const parent = findNode(doc.root, summary.parentId)
    const covered = getSummaryNodes(summary, parent, doc.layout, positions)
    if (!covered.length || !covered.every(node => ids.has(node.id))) continue
    summaries.push({
      parentId: summary.parentId,
      startNodeId: summary.startNodeId || covered[0].id,
      endNodeId: summary.endNodeId || covered.at(-1).id,
      text: summary.text,
      style: summary.style
    })
  }
  return { v: 2, nodes, relations, summaries, containerId }
}

// 每個節點都正規化、換新 id 才能進文件；map 是舊 id → 新 id
export function instantiatePayload(payload) {
  const map = new Map()
  const build = raw => {
    const node = normalizeNode({ ...raw, id: createId('node'), children: [] })
    if (isLayoutName(raw.style?.structure)) node.style.structure = normalizeLayoutName(raw.style.structure)
    if (typeof raw.id === 'string') map.set(raw.id, node.id)
    node.children = raw.children.map(build)
    return node
  }
  return { nodes: payload.nodes.map(build), map }
}

// 回傳 false＝瀏覽器不給寫，呼叫端退回只在本頁記憶體的剪貼簿。必須在使用者按鍵／點擊的同一個動作裡呼叫。
export function writeSystemClipboard(payload, id) {
  const json = JSON.stringify(payload)
  storeClip(id, json)
  const documentRef = globalThis.document
  if (typeof documentRef?.execCommand !== 'function') return false
  const text = subtreesToText(payload.nodes)
  const escaped = text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;')
  const html = `<div data-mindflow-id="${id}" style="white-space:pre-wrap">${escaped}</div>`

  // 第一步（同步，不需要權限）：只放看得到的文字和編號
  let written = false
  const onCopy = event => {
    if (!event.clipboardData) return
    event.preventDefault()
    event.stopImmediatePropagation()
    event.clipboardData.setData('text/plain', text)
    event.clipboardData.setData('text/html', html)
    written = true
  }
  documentRef.addEventListener('copy', onCopy, true)
  try {
    documentRef.execCommand('copy')
  } catch { /* 不支援 */ } finally {
    documentRef.removeEventListener('copy', onCopy, true)
  }

  // 第二步：再覆寫一次，多一份 web 自訂格式放完整子樹（其他程式讀不到）。不支援或不給寫就保留第一步的結果。
  try {
    const blob = (value, type) => new Blob([value], { type })
    globalThis.navigator.clipboard.write([new ClipboardItem({
      'text/plain': blob(text, 'text/plain'),
      'text/html': blob(html, 'text/html'),
      [CLIPBOARD_WEB_MIME]: blob(json, CLIPBOARD_WEB_MIME)
    })]).catch(() => {})
  } catch { /* 沒有非同步剪貼簿或不支援自訂格式 */ }
  return written
}
