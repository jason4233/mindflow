/**
 * 整個節點的文字格式（粗體、斜體、底線、刪除線、顏色）。
 * 節點樣式只管「整個節點」；打字時對部分字下的格式存在 richText 裡，整個切換時要一起清掉，
 * 否則局部格式會蓋過節點樣式。只改標籤與 style，文字內容一個字都不動。不碰 DOM。
 */
import { indexNodes, structuredCloneSafe } from './model.js'
import { getNodeAppearance, getTheme } from './themes.js'

export const TEXT_FORMAT_KEYS = Object.freeze(['bold', 'italic', 'underline', 'strike'])

// highlight（螢光底色）沒有整個節點的樣式欄位，只存在 richText 裡
const FORMAT_TAGS = { bold: ['b', 'strong'], italic: ['i', 'em'], underline: ['u'], strike: ['s', 'strike'], textColor: [], highlight: [] }
const DECORATION = { underline: 'underline', strike: 'line-through' }
const TOKEN = /<[^>]*>|[^<]+/gu
const HAS_FORMATTING = /<(b|strong|i|em|u|s|strike|span)\b/i

function readTag(token) {
  const match = token.match(/^<\s*(\/?)\s*([a-z0-9]+)/iu)
  return match ? { closing: Boolean(match[1]), name: match[2].toLowerCase() } : null
}

function readStyle(token) {
  const match = token.match(/\sstyle\s*=\s*"([^"]*)"/iu)
  if (!match) return []
  return match[1].replace(/&quot;/g, "'").split(';').map(part => {
    const at = part.indexOf(':')
    return at < 0 ? null : [part.slice(0, at).trim().toLowerCase(), part.slice(at + 1).trim()]
  }).filter(Boolean)
}

function stripDeclaration([name, value], key) {
  if (key === 'bold' && name === 'font-weight') return null
  if (key === 'italic' && name === 'font-style') return null
  if (key === 'textColor' && name === 'color') return null
  if (key === 'highlight' && (name === 'background-color' || name === 'background')) return null
  if (DECORATION[key] && /^text-decoration(-line)?$/u.test(name)) {
    const rest = value.split(/\s+/u).filter(word => word !== DECORATION[key])
    return rest.some(word => Object.values(DECORATION).includes(word)) ? [name, rest.join(' ')] : null
  }
  return [name, value]
}

// 回傳清掉指定格式後的 richText；沒有任何格式剩下就回 null（改用純文字顯示）。
export function stripRichFormat(html, keys) {
  if (!html) return null
  const tags = new Set(keys.flatMap(key => FORMAT_TAGS[key] || []))
  const open = []
  let output = ''
  for (const token of String(html).match(TOKEN) || []) {
    const tag = token.startsWith('<') ? readTag(token) : null
    if (!tag || tag.name === 'br') { output += token; continue }
    if (tag.closing) {
      const entry = open.pop()
      if (!entry || entry.keep) output += token
      continue
    }
    if (tags.has(tag.name)) { open.push({ keep: false }); continue }
    const declarations = readStyle(token)
    let next = declarations
    for (const key of keys) next = next.map(item => stripDeclaration(item, key)).filter(Boolean)
    const style = next.map(([name, value]) => `${name}: ${value}`).join('; ')
    const keep = !(tag.name === 'span' && !style)
    open.push({ keep })
    if (keep) output += style ? `<${tag.name} style="${style};">` : `<${tag.name}>`
  }
  return HAS_FORMATTING.test(output) ? output : null
}

const HIGHLIGHT_COLOR = /^#[0-9a-f]{6}$/iu

// 每一段字各包一層：換行用的 <br>、<div> 照原樣，底色才會每一行都有。
export function paintHighlight(html, plainText, color) {
  const source = html || String(plainText ?? '').replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/\r?\n/gu, '<br>')
  return source.replace(TOKEN, token => (token.startsWith('<') || !token.trim() ? token : `<span style="background-color: ${color};">${token}</span>`))
}

function applyTag(current, key, name, declarations) {
  // 底線、刪除線的裝飾線會往下傳，子層取消不掉
  if (DECORATION[key]) {
    return current || FORMAT_TAGS[key].includes(name)
      || declarations.some(([property, value]) => property.startsWith('text-decoration') && value.includes(DECORATION[key]))
  }
  const property = key === 'bold' ? 'font-weight' : 'font-style'
  const own = declarations.find(item => item[0] === property)?.[1]
  if (own) return key === 'bold' ? /^(bold|bolder|[6-9]00)$/u.test(own) : /^(italic|oblique)/u.test(own)
  return FORMAT_TAGS[key].includes(name) ? true : current
}

// 節點裡看得到的每個字都帶這個格式才算「已經是」。
export function isWholeTextFormatted(html, key, base) {
  const stack = [Boolean(base)]
  let seen = false
  for (const token of String(html || '').match(TOKEN) || []) {
    if (!token.startsWith('<')) {
      if (!token.replace(/&nbsp;|\s|\u200b/gu, '')) continue
      if (!stack.at(-1)) return false
      seen = true
      continue
    }
    const tag = readTag(token)
    if (!tag || tag.name === 'br') continue
    if (tag.closing) { if (stack.length > 1) stack.pop() }
    else stack.push(applyTag(stack.at(-1), key, tag.name, readStyle(token)))
  }
  return seen || Boolean(base)
}

function appearanceOf(doc, context) {
  return getNodeAppearance(context.node, context.semanticDepth ?? context.depth, getTheme(doc.themeId))
}

export function allNodesFormatted(doc, ids, key, index = indexNodes(doc.root)) {
  const contexts = ids.map(id => index.get(id)).filter(Boolean)
  return contexts.length > 0 && contexts.every(context => isWholeTextFormatted(context.node.richText, key, appearanceOf(doc, context)[key]))
}

// 浮動列四顆鈕的亮暗：共用同一份索引
export function formatStates(doc, ids) {
  const index = indexNodes(doc.root)
  return Object.fromEntries(TEXT_FORMAT_KEYS.map(key => [key, allNodesFormatted(doc, ids, key, index)]))
}

// patch 的鍵：TEXT_FORMAT_KEYS 與 textColor（undefined＝回到主題預設）。多個節點算一次復原。
// index＝呼叫端剛建好的索引，只有第一次執行用得到
export function formatNodesCommand(doc, ids, patch, index = null) {
  const keys = Object.keys(patch).filter(key => Object.hasOwn(FORMAT_TAGS, key))
  let records = null
  return {
    description: '設定文字格式',
    affectedIds: ids.slice(),
    do() {
      const lookup = index || indexNodes(doc.root)
      index = null
      if (!records) {
        records = ids.map(id => lookup.get(id)).filter(Boolean).map(context => {
          const { node } = context
          const appearance = appearanceOf(doc, context)
          const style = structuredCloneSafe(node.style)
          for (const key of keys) {
            if (key === 'highlight') continue
            if (patch[key] === undefined) delete style[key]
            else if (appearance[key] !== patch[key]) style[key] = patch[key]
          }
          // 沒有局部格式要清就保留原字串，不要因為重組標籤而算成有變更
          const stripped = node.richText ? stripRichFormat(node.richText, keys) : null
          const touched = Boolean(node.richText) && stripped !== stripRichFormat(node.richText, [])
          const next = { style, richText: touched ? stripped : node.richText }
          const color = patch.highlight
          if (HIGHLIGHT_COLOR.test(color || '') && node.text.trim()) next.richText = paintHighlight(next.richText, node.text, color.toLowerCase())
          const previous = { style: structuredCloneSafe(node.style), richText: node.richText }
          return JSON.stringify(next) === JSON.stringify(previous) ? null : { node, previous, next }
        }).filter(Boolean)
      }
      return write('next', lookup)
    },
    undo() { write('previous', indexNodes(doc.root)) }
  }

  function write(which, lookup) {
    for (const record of records) {
      const node = lookup.get(record.node.id)?.node
      if (!node) continue
      node.style = structuredCloneSafe(record[which].style)
      node.richText = record[which].richText
    }
    return records.length > 0
  }
}
