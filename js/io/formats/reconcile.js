/**
 * 對帳：把原始檔裡給人看的字和網址收成清單，跟匯入後的文件比，少了哪段就講哪段。
 * 收字不看轉換邏輯、不看元素叫什麼；只用「這個值像不像寫給人看的」判斷。
 */
import { normalizeUrl } from '../../editor/model.js'
import { decodeText } from '../decode.js'
import { attr, kid, kids, parseXml } from './common.js'
import { openZip } from './zip.js'

const MAX_LINES = 50
const SHOWN = 60
const URL_PATTERN = /(?:https?:\/\/|ftp:\/\/|mailto:|tel:|file:|xap:|www\.)[^\s（）<>"'「」：，。、]+/giu
const ONE_URL = /^(?:https?:\/\/|ftp:\/\/|mailto:|tel:|file:|xap:|www\.)\S+$/iu
// 空白、數字（含單位）、日期、開關值、顏色碼
const NOT_WORDS = /^(?:-?[\d.,\s]+(?:%|px|pt|cm|mm|in)?|\d{4}-\d\d-\d\d(?:[T ][\d:.]+(?:Z|[+-]\d\d:?\d\d)?)?|(?:mon|tue|wed|thu|fri|sat|sun), \d{1,2} [a-z]{3} \d{4} [\d:]+ (?:[a-z]+|[+-]\d{4})|true|false|yes|no|on|off|all|none|null|#[0-9a-f]{3,8})$/iu
// 包內的圖另外由圖片那條路負責
const PACKED_IMAGE = /^xap:.*\.(?:png|jpe?g|gif|webp|bmp|svg)$/iu
const STYLE_DECLARATION = /^\s*[a-z-]+\s*:(?!\/\/)[^;]*(?:;|$)/iu
const ALWAYS_XML = /^(?:TEXT|text|title|description|label|VALUE|category|(?:SOURCE|MIDDLE|TARGET)_LABEL)$/u
// <font NAME="…" SIZE="12"> 這種：旁邊有數值時，字型名是樣式不是他寫的字
const FONT_NAME = /font|family|face|^name$/iu
const ALWAYS_JSON = /^(?:title|content|text|label|name)$/u

const humanLike = value => ONE_URL.test(value) || /[^\u0000-\u024f\s\p{P}\p{S}\p{N}]/u.test(value)
  || (/(?<!\p{L})\p{L}{2,}\s+\p{L}{2}/u.test(value) && !STYLE_DECLARATION.test(value))

function take(out, value, always) {
  const text = String(value ?? '').trim()
  if (!text || text.startsWith('data:') || NOT_WORDS.test(text) || PACKED_IMAGE.test(text)) return
  if (always || humanLike(text)) out.push(text)
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const decodeEntities = text => text.replace(/&(#x?[\da-f]+|\w+);/giu, (whole, name) => name[0] === '#'
  ? String.fromCodePoint(parseInt(name.slice(/x/i.test(name[1]) ? 2 : 1), /x/i.test(name[1]) ? 16 : 10) || 32)
  : ENTITIES[name.toLowerCase()] ?? whole)

// JSON 裡整段的 HTML：一個區塊算一段，連結和圖的網址另外收
function takeHtml(out, html) {
  for (const match of html.matchAll(/\b(?:href|src)\s*=\s*(["'])(.*?)\1/giu)) take(out, decodeEntities(match[2]))
  const text = html.replace(/<(style|script)\b[\s\S]*?<\/\1>/giu, '').replace(/<\/?(?:p|div|li|ul|ol|br|tr|table|h[1-6]|body|html|head)\b[^>]*>/giu, '\n').replace(/<[^<>]*>/gu, '')
  for (const line of decodeEntities(text).split('\n')) take(out, line, true)
}

function fromJson(out, value, key = '') {
  if (typeof value === 'string') {
    if (/<\/?[a-z][^<>]*>/iu.test(value)) takeHtml(out, value)
    // name 常是 right-number 這種代號
    else if (!(key === 'name' && /^[a-z]+(?:[-.:_][a-z\d]+)+$/iu.test(value))) take(out, value, ALWAYS_JSON.test(key))
    return
  }
  if (!value || typeof value !== 'object') return
  if (Array.isArray(value)) return value.forEach(item => fromJson(out, item, key))
  // 鍵裡有冒號（svg:fill、fo:font-family）的是一包樣式值
  if (Object.keys(value).some(name => /^[a-z]+:/iu.test(name))) return
  const seen = new Set()
  for (const [name, item] of Object.entries(value)) {
    if (typeof item === 'string') {
      if (seen.has(item)) continue
      seen.add(item)
    }
    if (name !== 'notes') fromJson(out, item, name)
    else mergeVersions(out, Object.entries(item || {}).map(([version, content]) => {
      const list = []
      fromJson(list, content, version)
      return list
    }))
  }
}

// 備註的純文字版和 HTML 版是同一份內容：同一段取出現最多的那一版，不相加
function mergeVersions(out, versions) {
  const most = new Map()
  for (const list of versions) {
    const counts = new Map()
    for (const value of list) counts.set(value, (counts.get(value) || 0) + 1)
    for (const [value, count] of counts) most.set(value, Math.max(count, most.get(value) || 0))
  }
  for (const [value, count] of most) for (let index = 0; index < count; index += 1) out.push(value)
}

/** 直接有字的元素整個算一段（行內標籤不會把一句話切碎）。 */
function fromXml(out, root) {
  if (root.localName === 'notes') {
    return mergeVersions(out, Array.from(root.children, version => {
      const list = []
      fromXml(list, version)
      return list
    }))
  }
  const stack = [{ element: root, taken: false }]
  while (stack.length) {
    const { element, taken } = stack.pop()
    if (/^(?:style|script)$/iu.test(element.localName)) continue
    const attributes = Array.from(element.attributes).filter(({ name, namespaceURI }) => !name.startsWith('xmlns') && !/XMLSchema-instance/u.test(namespaceURI || ''))
    // 沒有內容、又帶字級／粗體這類值的元素是在講樣式：旁邊的字型名不算
    const styling = !element.firstElementChild && !element.textContent.trim() && attributes.some(({ value }) => NOT_WORDS.test(value.trim()) && value.trim())
    // 同一個元素上一樣的值（text、title、description 常重複）是同一份內容
    const seen = new Set()
    for (const { localName, value } of attributes) {
      const always = ALWAYS_XML.test(localName)
      if (seen.has(value) || (styling && !always && FONT_NAME.test(localName))) continue
      seen.add(value)
      take(out, value, always)
    }
    const mixed = !taken && Array.from(element.childNodes).some(node => (node.nodeType === 3 || node.nodeType === 4) && node.data.trim())
    if (mixed) take(out, element.textContent, true)
    for (let index = element.children.length - 1; index >= 0; index -= 1) {
      const child = element.children[index]
      if (child.localName === 'notes' && !taken && !mixed) fromXml(out, child)
      else stack.push({ element: child, taken: taken || mixed })
    }
  }
}

const inside = (element, name) => {
  for (let at = element.parentElement; at; at = at.parentElement) if (at.localName === name) return true
  return false
}

// Word：一段接起來的字、接起來的欄位代碼裡的網址
function fromWordPart(out, root, symbolOf, fieldUrls) {
  for (const paragraph of Array.from(root.getElementsByTagName('*'))) {
    if (paragraph.localName !== 'p' || inside(paragraph, 'Fallback') || inside(paragraph, 'del') || inside(paragraph, 'moveFrom')) continue
    let text = ''
    const walk = element => {
      for (const child of element.children) {
        if (/^(?:p|Fallback|del|moveFrom)$/u.test(child.localName)) continue
        if (child.localName === 't') text += child.textContent
        else if (child.localName === 'sym') text += symbolOf(child)
        else walk(child)
      }
    }
    walk(paragraph)
    take(out, text, true)
    for (const url of fieldUrls(paragraph)) take(out, url)
  }
}

// XMind 自己取的分頁名（Sheet 1、畫布 1）不是他寫的字
const DEFAULT_SHEET = /^(?:sheet|map|canvas|畫布|画布|工作表) ?\d+$/iu

async function sources(extension, bytes, word) {
  const out = []
  if (extension === '.mm' || extension === '.opml') {
    fromXml(out, parseXml(decodeText(bytes, { xml: true }), extension))
    return out
  }
  const zip = openZip(bytes)
  if (extension === '.xmind') {
    if (zip.has('content.json')) {
      const sheets = JSON.parse(await zip.text('content.json'))
      fromJson(out, sheets.map(sheet => DEFAULT_SHEET.test(sheet?.title) ? { ...sheet, title: '' } : sheet))
    }
    else {
      for (const name of ['content.xml', 'comments.xml']) {
        if (!zip.has(name)) continue
        const root = parseXml(await zip.text(name), name)
        for (const sheet of kids(root, 'sheet')) if (DEFAULT_SHEET.test(kid(sheet, 'title')?.textContent.trim())) kid(sheet, 'title').textContent = ''
        fromXml(out, root)
      }
    }
    return out
  }
  // 頁首頁尾有幾個就讀幾個
  const numbered = zip.names.map(name => name.match(/^word\/((?:header|footer)\d+)\.xml$/u)?.[1]).filter(Boolean)
  for (const part of ['document', 'footnotes', 'endnotes', 'comments', ...numbered]) {
    const root = zip.has(`word/${part}.xml`) && parseXml(await zip.text(`word/${part}.xml`), part)
    if (root) fromWordPart(out, root, word.symbolOf, word.fieldUrls)
    const rels = zip.has(`word/_rels/${part}.xml.rels`) && parseXml(await zip.text(`word/_rels/${part}.xml.rels`), part)
    const external = Array.from(rels ? rels.children : []).filter(item => item.getAttribute('TargetMode') === 'External')
    const targets = new Map(external.map(item => [item.getAttribute('Id'), item.getAttribute('Target')]))
    // 指到網頁裡某個位置的連結（w:anchor）：完整網址含 #位置
    const anchored = new Set()
    const plain = new Set()
    for (const link of root ? Array.from(root.getElementsByTagName('*')).filter(item => item.localName === 'hyperlink') : []) {
      const id = attr(link, 'id')
      if (!targets.has(id)) continue
      if (attr(link, 'anchor')) {
        anchored.add(id)
        take(out, word.anchored(targets.get(id), attr(link, 'anchor')))
      } else plain.add(id)
    }
    for (const [id, target] of targets) if (!anchored.has(id) || plain.has(id)) take(out, target)
  }
  return out
}

const squeeze = text => String(text ?? '').replace(/\s+/gu, '')
const sameUrl = url => normalizeUrl(url) || url

function documentStrings(doc) {
  // 標題常是照中心主題自動取的：算兩次會把別處同一句的遺漏抵銷掉
  const derived = String(doc.root.text).split('\n')[0].trim().slice(0, 100)
  const strings = doc.title === derived || doc.title === doc.root.text.trim() ? [] : [doc.title]
  const links = []
  const stack = [doc.root]
  while (stack.length) {
    const node = stack.pop()
    strings.push(node.text, node.notes)
    if (node.link) links.push(node.link)
    stack.push(...node.children)
  }
  for (const item of [...(doc.relations || []), ...(doc.summaries || [])]) strings.push(item.label, item.text)
  return { strings: strings.filter(Boolean), links }
}

/** 回傳要附在「沒帶進來」清單最後的幾行。 */
export function compare(found, doc, dropped = []) {
  const { strings, links } = documentStrings(doc)
  const told = [...strings, ...dropped]
  const urls = new Set(links.map(sameUrl))
  for (const text of told) for (const url of String(text).match(URL_PATTERN) || []) urls.add(sameUrl(url))
  // 整段一樣的次數
  const exact = new Map()
  for (const text of told) for (const line of new Set([text, ...String(text).split('\n')].map(squeeze))) exact.set(line, (exact.get(line) || 0) + 1)
  // 備註裡連結後面補的（網址）不算原文的一部分
  const whole = told.map(squeeze).join('\u0000')
  const bare = told.map(text => squeeze(String(text).replace(/（(?:https?|mailto|ftp|file|tel)[^（）]*）/giu, ''))).join('\u0000')
  const times = (hay, needle, limit) => {
    let count = 0
    for (let at = hay.indexOf(needle); at >= 0 && count < limit; at = hay.indexOf(needle, at + needle.length)) count += 1
    return count
  }
  const wanted = new Map()
  for (const value of found) {
    const key = squeeze(value)
    const item = wanted.get(key) || { value, count: 0 }
    item.count += 1
    wanted.set(key, item)
  }
  const missing = []
  for (const [key, { value, count }] of wanted) {
    if (ONE_URL.test(value)) {
      if (!urls.has(sameUrl(value))) missing.push(value)
    } else if ((exact.get(key) || 0) < count && Math.max(times(whole, key, count), times(bare, key, count)) < count) missing.push(value)
  }
  const lines = missing.slice(0, MAX_LINES).map(value => {
    const text = value.replace(/\s+/gu, ' ')
    return `沒帶進來的文字：「${text.length > SHOWN ? `${text.slice(0, SHOWN)}…` : text}」`
  })
  if (missing.length > MAX_LINES) lines.push(`另外還有 ${missing.length - MAX_LINES} 段`)
  return lines
}

export async function reconcile(extension, bytes, doc, word) {
  return compare(await sources(extension, bytes, word), doc, doc.dropped)
}
