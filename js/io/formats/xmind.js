/** XMind：新版 content.json（XMind 2020 起）與舊版 content.xml（XMind 8）。 */
import { ImportError, attr, htmlText, kid, kids, mimeOf, parseXml } from './common.js'
import { openZip } from './zip.js'

export async function readXmind(bytes) {
  const zip = openZip(bytes)
  const links = { relations: [], summaries: [] }
  const images = []
  const dropped = []
  links.dropped = dropped
  links.referenced = new Set()
  let trees
  if (zip.has('content.json')) {
    let sheets
    try {
      sheets = JSON.parse(await zip.text('content.json'))
    } catch (error) {
      if (error instanceof ImportError) throw error
      throw new ImportError('檔案壞掉了：content.json 不是完整的資料')
    }
    if (!Array.isArray(sheets)) throw new ImportError('看不懂這個 XMind 檔：content.json 裡沒有分頁')
    for (const sheet of sheets) for (const item of sheet?.relationships || []) links.referenced.add(item.end1Id).add(item.end2Id)
    trees = sheets.flatMap(sheet => fromJsonSheet(sheet, links, images))
  } else if (zip.has('content.xml')) {
    const root = parseXml(await zip.text('content.xml'), 'content.xml')
    const sheets = kids(root, 'sheet')
    for (const sheet of sheets) for (const item of kids(kid(sheet, 'relationships'), 'relationship')) links.referenced.add(attr(item, 'end1')).add(attr(item, 'end2'))
    trees = sheets.flatMap(sheet => fromXmlSheet(sheet, links, images))
    if (zip.has('comments.xml')) {
      const comments = parseXml(await zip.text('comments.xml'), 'comments.xml').getElementsByTagName('*')
      const total = Array.from(comments).filter(item => item.localName === 'comment').length
      if (total) dropped.push(`註解（comments.xml）${total} 個`)
    }
  } else {
    throw new ImportError('這不是 XMind 檔：裡面找不到 content.json 或 content.xml')
  }
  // 圖片等節點數過關後才解
  for (const { node, path } of images) {
    if (mimeOf(path) && zip.has(path)) Object.assign(node.image, { load: () => zip.read(path), mime: mimeOf(path), label: `節點「${node.text.slice(0, 20)}」` })
    else {
      dropped.push(`圖片：節點「${node.text.slice(0, 20)}」的 ${path || '（沒有路徑）'}（檔案裡找不到或格式不支援）`)
      node.image = null
    }
  }
  return { trees, relations: links.relations, summaries: links.summaries, dropped }
}

const resource = source => String(source || '').replace(/^xap:/, '')

// 概要標籤放得下的長度；超過就另外長一個節點裝備註
const SUMMARY_TEXT_LIMIT = 30

function summaryLinks(parent, ranges, summaryNodes, links) {
  // XMind 的概要是「第幾個到第幾個子主題」＋另一個主題當標籤。先算完範圍才加節點，序號才不會跑掉
  const extras = []
  for (const { range, topicId } of ranges) {
    const [from, to] = String(range).match(/\d+/g)?.map(Number) || []
    const start = parent.children[from]
    const end = parent.children[to]
    const topic = summaryNodes.get(topicId)
    if (!start || !end) {
      links.dropped.push(`概要：「${topic?.text || ''}」涵蓋的主題找不到`)
      if (topic) extras.push(topic)
      continue
    }
    let text = topic?.text || ''
    const joined = topic?.notes ? `${text}（${topic.notes}）` : text
    const needsNode = topic && (topic.children.length || topic.image || topic.link || links.referenced.has(topicId)
      || (topic.notes && (joined.length > SUMMARY_TEXT_LIMIT || joined.includes('\n'))))
    if (needsNode) extras.push(topic)
    else text = joined
    links.summaries.push({ parent: parent.key, start: start.key, end: end.key, text })
  }
  parent.children.push(...extras)
}

function dropAttachment(node, links) {
  if (!node.link?.startsWith('xap:')) return
  links.dropped.push(`附件：節點「${node.text.slice(0, 20)}」的 ${node.link}`)
  node.link = null
}

function noteExtras(node, what, links) {
  for (const [label, count, words] of what) if (count) links.dropped.push(`${label}：節點「${node.text.slice(0, 20)}」有 ${count} 個${words?.length ? `：${words.join('、')}` : ''}`)
}

// 備註：有純文字就用；只有 HTML 就轉成文字。HTML 裡的圖放不進備註，要講
function noteText(plain, html, label, links) {
  const rich = html ? htmlText(html) : null
  for (const source of rich?.images || []) links.dropped.push(`圖片：節點「${label}」備註裡的 ${source}`)
  const text = plain?.trim()
  if (!text) return rich?.text || null
  // 純文字版沒有連結網址：補在後面。要整條一樣才算有
  const written = new Set(text.split(/[\s（）<>"'「」]+/u))
  const missing = (rich?.links || []).filter(url => !written.has(url))
  return [text, ...missing].join('\n')
}

// 註解主題（callout）變成那個節點的備註，一條一行
function withCallouts(node, callouts, links) {
  const lines = callouts.map(item => {
    if (item.children.length || item.image || item.link) links.dropped.push(`註解底下的內容：節點「${node.text.slice(0, 20)}」的「${item.text.slice(0, 20)}」`)
    return item.notes ? `${item.text}：${item.notes}` : item.text
  }).filter(Boolean)
  if (lines.length) node.notes = [node.notes, ...lines].filter(Boolean).join('\n')
}

function fromJsonSheet(sheet, links, images) {
  let serial = 0
  const convert = topic => {
    const label = String(topic.title ?? '').slice(0, 20)
    const html = topic.notes?.realHTML?.content || topic.notes?.html?.content
    const node = {
      key: topic.id || `topic-${links.relations.length}-${serial += 1}`,
      text: String(topic.title ?? ''),
      notes: noteText(topic.notes?.plain?.content, typeof html === 'string' ? new DOMParser().parseFromString(html, 'text/html').body : null, label, links),
      link: topic.href || null,
      collapsed: topic.branch === 'folded',
      image: null,
      children: (topic.children?.attached || []).map(convert)
    }
    if (topic.image?.src) {
      node.image = { w: Number(topic.image.width) || 0, h: Number(topic.image.height) || 0 }
      images.push({ node, path: resource(topic.image.src) })
    }
    withCallouts(node, (topic.children?.callout || []).map(convert), links)
    noteExtras(node, [['標記', topic.markers?.length], ['標籤', topic.labels?.length, topic.labels], ['外框', topic.boundaries?.length]], links)
    dropAttachment(node, links)
    summaryLinks(node, topic.summaries || [], new Map((topic.children?.summary || []).map(item => [item.id, convert(item)])), links)
    return node
  }
  if (!sheet?.rootTopic) return []
  for (const item of sheet.relationships || []) links.relations.push({ from: item.end1Id, to: item.end2Id, label: item.title })
  return [convert(sheet.rootTopic), ...(sheet.rootTopic.children?.detached || []).map(convert)]
}

function fromXmlSheet(sheet, links, images) {
  const group = (topic, type) => kids(kid(topic, 'children'), 'topics').filter(item => attr(item, 'type') === type).flatMap(item => kids(item, 'topic'))
  const convert = topic => {
    const node = {
      key: attr(topic, 'id'),
      text: kid(topic, 'title')?.textContent ?? '',
      notes: noteText(kid(kid(topic, 'notes'), 'plain')?.textContent, kid(kid(topic, 'notes'), 'html'), (kid(topic, 'title')?.textContent ?? '').slice(0, 20), links),
      link: attr(topic, 'href'),
      collapsed: attr(topic, 'branch') === 'folded',
      image: null,
      children: group(topic, 'attached').map(convert)
    }
    const picture = kid(topic, 'img')
    if (picture) {
      node.image = { w: Number(attr(picture, 'width')) || 0, h: Number(attr(picture, 'height')) || 0 }
      images.push({ node, path: resource(attr(picture, 'src')) })
    }
    withCallouts(node, group(topic, 'callout').map(convert), links)
    noteExtras(node, [['標記', kids(kid(topic, 'marker-refs')).length], ['標籤', kids(kid(topic, 'labels')).length, kids(kid(topic, 'labels')).map(item => item.textContent)], ['外框', kids(kid(topic, 'boundaries')).length]], links)
    dropAttachment(node, links)
    summaryLinks(node, kids(kid(topic, 'summaries'), 'summary').map(item => ({ range: attr(item, 'range'), topicId: attr(item, 'topic-id') })),
      new Map(group(topic, 'summary').map(item => [attr(item, 'id'), convert(item)])), links)
    return node
  }
  const main = kid(sheet, 'topic')
  if (!main) return []
  for (const item of kids(kid(sheet, 'relationships'), 'relationship')) {
    links.relations.push({ from: attr(item, 'end1'), to: attr(item, 'end2'), label: kid(item, 'title')?.textContent })
  }
  return [convert(main), ...group(main, 'detached').map(convert)]
}
