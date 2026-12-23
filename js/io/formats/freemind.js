/** FreeMind／Freeplane 的 .mm。 */
import { decodeText } from '../decode.js'
import { ImportError, LIMITS, attr, htmlText, kid, kids, parseXml } from './common.js'

export async function readFreemind(bytes) {
  const map = parseXml(decodeText(bytes, { xml: true }), '.mm')
  if (map.localName !== 'map') throw new ImportError('這不是 FreeMind 檔：最外層不是 <map>')
  const relations = []
  const dropped = []
  let serial = 0
  const rich = (element, type) => kids(element, 'richcontent').find(item => attr(item, 'TYPE') === type)
  const convert = (element, depth) => {
    if (depth > LIMITS.depth) throw new ImportError(`層數超過 ${LIMITS.depth} 層，沒有匯入`)
    serial += 1
    const key = attr(element, 'ID') || `mm-${serial}`
    for (const arrow of kids(element, 'arrowlink')) relations.push({ from: key, to: attr(arrow, 'DESTINATION'), label: ['SOURCE_LABEL', 'MIDDLE_LABEL', 'TARGET_LABEL'].map(name => attr(arrow, name)).filter(Boolean).join(' ') })
    const body = htmlText(rich(element, 'NODE'), { urls: false })
    // 備註、Freeplane 的 DETAILS、舊版的 NodeNote hook 都放進備註
    const extra = [rich(element, 'NOTE'), rich(element, 'DETAILS'),
      ...kids(element, 'hook').filter(hook => /NodeNote/.test(attr(hook, 'NAME') || '')).map(hook => kid(hook, 'text'))].map(part => htmlText(part))
    const note = { text: extra.map(part => part.text).filter(Boolean).join('\n'), images: extra.flatMap(part => part.images) }
    const position = attr(element, 'POSITION')
    // TEXT 空的或只有空白、而標題寫在 richcontent 的檔：用真正的標題
    const own = attr(element, 'TEXT')
    const title = own?.trim() ? own : body.text || own || ''
    const label = title.slice(0, 20)
    // 節點只放得下一張檔案裡自帶的圖；其他的、外部路徑的、備註裡的逐一列出
    const picture = body.images.find(source => /^data:image\//.test(source))
    const rest = [...body.images]
    if (picture) rest.splice(rest.indexOf(picture), 1)
    const shown = source => source.startsWith('data:') ? '（檔案自帶的圖）' : source
    for (const source of rest) dropped.push(`圖片：節點「${label}」的 ${shown(source)}（${source.startsWith('data:') ? '一個節點只放一張' : '不在檔案裡'}）`)
    for (const href of [...body.jumps, ...extra.flatMap(part => part.jumps)]) dropped.push(`連結（跳到圖裡別的主題）：節點「${label}」的 ${href}`)
    for (const source of note.images) dropped.push(`圖片：節點「${label}」備註裡的 ${shown(source)}`)
    const link = attr(element, 'LINK')
    // 節點只有一個連結欄，文字裡其他的網址寫進備註
    const links = [...new Set(link ? body.links : body.links.slice(1))].filter(href => href !== link)
    note.text = [note.text, ...links].filter(Boolean).join('\n')
    for (const icon of kids(element, 'icon')) dropped.push(`圖示：節點「${label}」的 ${attr(icon, 'BUILTIN')}`)
    if (kid(element, 'cloud')) dropped.push(`雲形外框：節點「${label}」`)
    return {
      key,
      text: title,
      notes: note.text || null,
      link: link || body.links[0] || null,
      collapsed: attr(element, 'FOLDED') === 'true',
      side: position === 'left' || position === 'right' ? position : null,
      image: picture ? { src: picture } : null,
      children: kids(element, 'node').map(child => convert(child, depth + 1))
    }
  }
  const trees = kids(map, 'node').map(node => convert(node, 0))
  return { trees, relations, dropped }
}
