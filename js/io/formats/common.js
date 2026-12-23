/**
 * 各匯入格式共用：上限、錯誤、XML 讀取，以及「中介樹 → MindFlow 文件」。
 * 中介節點：{ key, text, notes, link, collapsed, side, image: { bytes|src, mime, w, h }, children }
 */
import { FLOATING_PREFIX, createId, normalizeDoc, normalizeUrl } from '../../editor/model.js'

export const LIMITS = Object.freeze({ fileBytes: 100 * 1048576, unzippedBytes: 200 * 1048576, nodes: 5000, depth: 200, textBytes: 20 * 1048576 })

/** 訊息是直接給使用者看的。 */
export class ImportError extends Error {}

// 純文字類的檔讀進來會膨脹好幾倍，太大的一開始就不讀
const TEXT_KINDS = new Set(['.txt', '.md', '.opml', '.mm', '.json'])
export function checkTextSize(extension, size) {
  if (TEXT_KINDS.has(extension) && size > LIMITS.textBytes) throw new ImportError(`檔案太大（${Math.ceil(size / 1048576)} MB），請拆開再匯入`)
}

export function parseXml(source, label) {
  // 實體宣告一律拒收：外部實體與層層展開的炸彈都靠它
  if (/<!ENTITY/i.test(source)) throw new ImportError(`${label} 裡有自訂實體宣告，基於安全沒有匯入`)
  const document = new DOMParser().parseFromString(source.replace(/^\uFEFF/, ''), 'application/xml')
  const failure = document.getElementsByTagName('parsererror')[0]
  if (failure) {
    const line = failure.textContent.match(/line (\d+)/i)?.[1]
    throw new ImportError(`檔案壞掉了：${label} 的內容格式不對${line ? `（第 ${line} 行附近）` : ''}`)
  }
  return document.documentElement
}

export const kids = (element, name) => Array.from(element?.children || []).filter(child => !name || child.localName === name)
export const kid = (element, name) => kids(element, name)[0] || null
export const attr = (element, name) => {
  for (const attribute of element?.attributes || []) if (attribute.localName === name) return attribute.value
  return null
}

/** XHTML／HTML 片段 → 純文字；順便收裡面的圖和連結。urls：連結網址要不要寫進文字。 */
export function htmlText(element, { urls = true } = {}) {
  const images = []
  const links = []
  const jumps = []
  let out = ''
  const walk = item => {
    if (item.nodeType === 3 || item.nodeType === 4) out += item.data.replace(/\s+/g, ' ')
    if (item.nodeType !== 1 || /^(head|style|script)$/i.test(item.localName)) return
    const tag = item.localName.toLowerCase()
    const block = /^(p|li|div|tr|h[1-6])$/.test(tag)
    if (block || tag === 'br') out += '\n'
    if (tag === 'img') images.push(attr(item, 'src') || '')
    const from = out.length
    for (const child of item.childNodes) walk(child)
    const href = tag === 'a' ? attr(item, 'href') : null
    if (href?.startsWith('#')) jumps.push(href)
    else if (href) {
      links.push(href)
      if (urls && out.slice(from).trim() !== href) out += `（${href}）`
    }
    if (block) out += '\n'
  }
  if (element) walk(element)
  return { text: out.split('\n').map(line => line.trim()).filter(Boolean).join('\n'), images, links, jumps }
}

const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml' }
export const mimeOf = name => MIME[String(name).split('.').pop().toLowerCase()] || ''

export function toDataUrl(bytes, mime) {
  let binary = ''
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  return `data:${mime};base64,${btoa(binary)}`
}

/**
 * trees：第一棵是主圖，其餘擺成獨立心智圖。
 * relations：[{ from, to, label }]、summaries：[{ parent, start, end, text }]（值都是節點的 key）。
 */
export function buildDocument({ title, trees, relations = [], summaries = [], dropped = [] }) {
  const lost = [...dropped]
  if (!trees.length) throw new ImportError('檔案裡沒有任何主題可以匯入')
  const ids = new Map()
  let count = 0
  const convert = (source, depth) => {
    count += 1
    if (count > LIMITS.nodes) throw new ImportError(`節點超過 ${LIMITS.nodes} 個，太大了，沒有匯入。請拆成幾個檔再匯入`)
    if (depth > LIMITS.depth) throw new ImportError(`層數超過 ${LIMITS.depth} 層，沒有匯入`)
    const id = createId('node')
    if (source.key) ids.set(source.key, id)
    if (source.link && !normalizeUrl(source.link)) lost.push(`連結（不是網頁網址）：節點「${String(source.text ?? '').slice(0, 20)}」的 ${source.link}`)
    return {
      id,
      text: String(source.text ?? ''),
      notes: source.notes || null,
      link: source.link || null,
      collapsed: Boolean(source.collapsed && source.children?.length),
      side: source.side || null,
      icons: [],
      style: {},
      image: source.image?.src ? { src: source.image.src, w: source.image.w || 160, h: source.image.h || 120 } : null,
      children: (source.children || []).map(child => convert(child, depth + 1))
    }
  }
  const [root, ...others] = trees.map(tree => convert(tree, 0))
  others.forEach((tree, index) => {
    tree.icons = [`${FLOATING_PREFIX}${520 * (index + 1)},-520`]
    root.children.push(tree)
  })
  const linked = relations.filter(item => ids.has(item.from) && ids.has(item.to) && item.from !== item.to)
  const selfLinked = relations.filter(item => ids.has(item.from) && item.from === item.to)
  for (const item of selfLinked) lost.push(`關聯線：起點和終點是同一個主題${item.label ? `，上面的字「${item.label}」` : ''}`)
  const unknown = relations.length - linked.length - selfLinked.length
  if (unknown) lost.push(`關聯線 ${unknown} 條（兩端的主題找不到）`)
  const doc = normalizeDoc({
    title: String(title || root.text || '').slice(0, 100),
    root,
    // 概要要蓋住的節點得排在同一側，左右分開就畫不出大括號
    ...(summaries.length ? { layout: 'mindmap-right' } : {}),
    relations: linked.map(item => ({ id: createId('relation'), fromId: ids.get(item.from), toId: ids.get(item.to), label: item.label || '' })),
    summaries: summaries.filter(item => ids.has(item.parent) && ids.has(item.start) && ids.has(item.end))
      .map(item => ({ id: createId('summary'), parentId: ids.get(item.parent), startNodeId: ids.get(item.start), endNodeId: ids.get(item.end), text: item.text || '概要', style: {} }))
  })
  if (lost.length) doc.dropped = lost
  return doc
}
