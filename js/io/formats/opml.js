/** OPML 大綱。 */
import { decodeText } from '../decode.js'
import { ImportError, LIMITS, attr, kid, kids, parseXml } from './common.js'

export async function readOpml(bytes, name) {
  const opml = parseXml(decodeText(bytes, { xml: true }), 'OPML')
  const body = kid(opml, 'body')
  if (opml.localName !== 'opml' || !body) throw new ImportError('這不是 OPML 檔：找不到 <opml> 與 <body>')
  const convert = (element, depth) => {
    if (depth > LIMITS.depth) throw new ImportError(`層數超過 ${LIMITS.depth} 層，沒有匯入`)
    return {
      text: attr(element, 'text') ?? attr(element, 'title') ?? '',
      notes: [attr(element, '_note'), attr(element, 'description'), attr(element, 'xmlUrl')].filter(Boolean).join('\n') || null,
      link: attr(element, 'url') || attr(element, 'htmlUrl') || attr(element, 'xmlUrl'),
      collapsed: attr(element, '_collapsed') === 'true',
      children: kids(element, 'outline').map(child => convert(child, depth + 1))
    }
  }
  const items = kids(body, 'outline').map(element => convert(element, 1))
  if (!items.length) return { trees: [] }
  const title = kid(kid(opml, 'head'), 'title')?.textContent.trim()
  return { title, trees: items.length === 1 ? items : [{ text: title || name, children: items }] }
}
