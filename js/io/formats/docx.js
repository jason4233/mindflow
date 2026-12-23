/** Word .docx：標題階層與清單階層變成節點，一般段落收進上一個節點的備註。 */
import { ImportError, attr, kid, kids, mimeOf, parseXml } from './common.js'
import { openZip } from './zip.js'

const all = (element, tag) => Array.from(element.getElementsByTagName('*')).filter(item => item.localName === tag)
const UNSUPPORTED = { chart: '圖表', relIds: 'SmartArt 圖形', oMath: '方程式', footnoteReference: '註腳', commentReference: '註解', OLEObject: '內嵌物件' }
// 這一段自己的內容：跳過相容用的重複（Fallback）、搬走的舊位置，文字方塊裡的段落自己算一段
const SKIP = /^(p|Fallback|moveFrom)$/
function ownNodes(element, out = []) {
  for (const child of element.children) {
    if (SKIP.test(child.localName)) continue
    out.push(child)
    ownNodes(child, out)
  }
  return out
}

// Wingdings 這類字型的字元碼對到一般文字；勾選框最常見
const SYMBOLS = {
  wingdings: { '6c': '●', '6e': '■', '6f': '☐', 71: '❑', a8: '☐', fb: '✗', fc: '✓', fd: '☒', fe: '☑' },
  'wingdings 2': { '4f': '✗', 50: '✓', 52: '☑', 53: '☒', a3: '☐' }
}
export function symbolOf(element) {
  const code = parseInt(attr(element, 'char'), 16)
  if (!code) return ''
  const mapped = SYMBOLS[String(attr(element, 'font')).toLowerCase()]?.[(code % 0x100).toString(16)]
  // 私有區的字元碼只有原字型看得懂
  return mapped || (code < 0xe000 || code > 0xf8ff ? String.fromCodePoint(code) : '')
}
export const anchored = (url, anchor) => url && anchor && !url.includes('#') ? `${url}#${anchor}` : url
const HYPERLINK = /HYPERLINK\s+(?:"([^"]+)"|([^\s\\"]+))/
function hyperlinkOf(code) {
  const found = String(code || '').match(HYPERLINK)
  if (!found) return ''
  const anchor = String(code).match(/\\l\s+(?:"([^"]+)"|(\S+))/)
  const url = found[1] || found[2]
  return anchor ? `${url}#${anchor[1] || anchor[2]}` : url
}
// 同一個欄位的代碼常被切成好幾段，先接起來再認
export function fieldUrls(paragraph) {
  const codes = ['']
  for (const item of ownNodes(paragraph)) {
    if (item.localName === 'instrText') codes[codes.length - 1] += item.textContent
    else if (item.localName === 'fldChar') codes.push('')
    else if (item.localName === 'fldSimple') codes.push(attr(item, 'instr'), '')
  }
  return codes.map(hyperlinkOf).filter(Boolean)
}

function numbering(properties) {
  const list = kid(properties, 'numPr')
  if (!list) return null
  const level = attr(kid(list, 'ilvl'), 'val')
  return { none: attr(kid(list, 'numId'), 'val') === '0', level: level === null ? null : Number(level) }
}

/** 樣式 → { heading } 或 { list }；自訂樣式沿 basedOn 往上找。 */
async function readStyles(zip) {
  const xml = await zip.text('word/styles.xml')
  const styles = new Map()
  for (const style of xml ? kids(parseXml(xml, '樣式表'), 'style') : []) {
    styles.set(attr(style, 'styleId'), { name: attr(kid(style, 'name'), 'val') || '', properties: kid(style, 'pPr'), base: attr(kid(style, 'basedOn'), 'val') })
  }
  const resolve = (id, seen = new Set()) => {
    const style = styles.get(id)
    if (!style || seen.has(id)) return {}
    seen.add(id)
    const outline = attr(kid(style.properties, 'outlineLvl'), 'val')
    const heading = style.name.match(/^heading (\d)$/i)?.[1]
    if (/^title$/i.test(style.name)) return { heading: 0 }
    if (heading) return { heading: Number(heading) }
    if (outline !== null && Number(outline) < 9) return { heading: Number(outline) + 1 }
    const number = numbering(style.properties)
    const named = style.name.match(/^list(?: bullet| number| continue)?(?: (\d))?$/i)
    if (number?.none) return {}
    if (number || named || /^list paragraph$/i.test(style.name)) return { list: number?.level ?? (Number(named?.[1] || 1) - 1) }
    return resolve(style.base, seen)
  }
  return resolve
}

export async function readDocx(bytes, name) {
  const zip = openZip(bytes)
  const xml = await zip.text('word/document.xml')
  if (xml === null) throw new ImportError('這不是 Word 的 .docx 檔：找不到內文')
  const styleOf = await readStyles(zip)
  const targets = new Map()
  const rels = await zip.text('word/_rels/document.xml.rels')
  if (rels) for (const item of kids(parseXml(rels, '關聯表'), 'Relationship')) targets.set(attr(item, 'Id'), attr(item, 'Target'))

  const body = parseXml(xml, 'document.xml')
  const dropped = []
  for (const [tag, label] of Object.entries(UNSUPPORTED)) {
    const count = all(body, tag).length
    if (count) dropped.push(`${label} ${count} 個（目前不支援）`)
  }

  const strange = all(body, 'sym').filter(item => attr(item, 'char') && !symbolOf(item)).length
  if (strange) dropped.push(`符號 ${strange} 個（特殊字型的符號轉不成文字）`)
  const imageOf = blip => {
    // 舊式（VML）圖片用 r:id 指到檔案
    const target = targets.get(attr(blip, blip.localName === 'imagedata' ? 'id' : 'embed'))
    const path = target && (target.startsWith('/') ? target.slice(1) : `word/${target}`)
    if (!path || !mimeOf(path) || !zip.has(path)) {
      dropped.push(`圖片：${target || '沒有內嵌在檔案裡（外部連結）'}${path && !mimeOf(path) ? '（格式不支援）' : ''}`)
      return null
    }
    let holder = blip
    while (holder && holder.localName !== 'inline' && holder.localName !== 'anchor') holder = holder.parentElement
    const extent = holder && kid(holder, 'extent')
    return { load: () => zip.read(path), mime: mimeOf(path), label: path, w: Math.round(Number(attr(extent, 'cx')) / 9525) || 0, h: Math.round(Number(attr(extent, 'cy')) / 9525) || 0 }
  }
  const textOf = element => ownNodes(element)
    .map(item => item.localName === 't' ? item.textContent : item.localName === 'sym' && attr(item, 'char') ? symbolOf(item) : item.localName === 'tab' && item.parentElement.localName === 'r' ? '\t' : item.localName === 'br' || item.localName === 'cr' ? '\n' : '')
    .join('')

  const top = { children: [] }
  const stack = [{ kind: 'root', level: -1, node: top }]
  let last = null
  let pictures = 1
  const addPictures = (node, images) => {
    for (const image of images) {
      if (!node.image) node.image = image
      else node.children.push({ text: `圖片 ${pictures += 1}`, image, children: [] })
    }
  }

  const inFallback = element => { for (let at = element.parentElement; at; at = at.parentElement) if (at.localName === 'Fallback') return true; return false }
  for (const paragraph of all(body, 'p')) {
    if (inFallback(paragraph)) continue
    const properties = kid(paragraph, 'pPr')
    const text = textOf(paragraph).trim()
    const inner = ownNodes(paragraph)
    const found = name => inner.filter(item => item.localName === name)
    const images = [...found('blip'), ...found('imagedata')].map(imageOf).filter(Boolean)
    const links = found('hyperlink').map(item => ({ text: textOf(item).trim(), url: anchored(targets.get(attr(item, 'id')), attr(item, 'anchor')) })).filter(item => item.url)
    // 欄位代碼寫法的連結
    for (const field of found('fldSimple')) {
      const url = hyperlinkOf(attr(field, 'instr'))
      if (url) links.push({ text: textOf(field).trim(), url })
    }
    const simple = new Set(links.map(item => item.url))
    for (const url of fieldUrls(paragraph)) if (!simple.has(url)) links.push({ text: '', url })
    // 掛在圖片上的超連結
    const pictureLinks = found('hlinkClick').map(item => targets.get(attr(item, 'id'))).filter(Boolean)
    const linkPicture = node => {
      for (const url of pictureLinks) {
        if (!node.link) node.link = url
        else if (node.link !== url) node.notes = [node.notes, url].filter(Boolean).join('\n')
      }
    }
    if (!text && !images.length && !links.length && !pictureLinks.length) continue

    const style = styleOf(attr(kid(properties, 'pStyle'), 'val'))
    const outline = attr(kid(properties, 'outlineLvl'), 'val')
    const own = numbering(properties)
    const heading = style.heading ?? (outline !== null && Number(outline) < 9 ? Number(outline) + 1 : null)
    const list = own?.none ? null : own ? own.level ?? style.list ?? 0 : style.list ?? null
    const whole = links.length === 1 && links[0].text === text
    const written = links.map(item => `${item.text || item.url}：${item.url}`)

    if (heading === null && list === null && last) {
      // 一般段落：收進上一個節點
      const lines = whole ? written : [text, ...written].filter(Boolean)
      // 整段只有一個連結、節點還沒有：順便放成節點連結
      if (whole && !last.link) last.link = links[0].url
      if (lines.length) last.notes = [last.notes, ...lines].filter(Boolean).join('\n')
      addPictures(last, images)
      linkPicture(last)
      continue
    }

    const node = { text, image: null, children: [] }
    if (whole) node.link = links[0].url
    else if (written.length) node.notes = written.join('\n')
    const entry = heading === null && list !== null ? { kind: 'l', level: list, node } : { kind: 'h', level: heading ?? 0, node }
    // 清單掛在最近的標題或上一層清單；標題永遠往上找比它高的標題，不掛在清單底下
    while (stack.length > 1) {
      const above = stack.at(-1)
      if (entry.kind === 'l' ? above.kind === 'l' && above.level >= entry.level : above.kind === 'l' || above.level >= entry.level) stack.pop()
      else break
    }
    stack.at(-1).node.children.push(node)
    stack.push(entry)
    pictures = 1
    addPictures(node, images)
    linkPicture(node)
    last = node
  }
  const trees = top.children.length > 1 ? [{ text: name, children: top.children }] : top.children
  return { trees, dropped }
}
