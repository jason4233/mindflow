/**
 * 拖進來或按匯入的其他家格式。多一種格式：加一支讀檔模組，在 READERS 加一行。
 * 讀檔模組回傳 { title?, trees, relations?, summaries? }（節點形狀見 common.js）。
 */
import { ImportError, LIMITS, buildDocument, checkTextSize, toDataUrl } from './common.js'
import { GUESS_NOTICE, guessedBig5 } from '../decode.js'
import { anchored, fieldUrls, readDocx, symbolOf } from './docx.js'
import { readFreemind } from './freemind.js'
import { readOpml } from './opml.js'
import { reconcile } from './reconcile.js'
import { readXmind } from './xmind.js'

export const READERS = Object.freeze({ '.xmind': readXmind, '.mm': readFreemind, '.opml': readOpml, '.docx': readDocx })
export { ImportError, LIMITS }

// 圖太大存不進瀏覽器的儲存空間，長邊超過這個就縮
const MAX_IMAGE_SIDE = 1200
const MAX_SHOWN = 240

export async function importForeignFile(extension, bytes, name) {
  const reader = READERS[extension]
  if (!reader) throw new ImportError(`不支援 ${extension || '沒有副檔名的'} 檔`)
  checkTextSize(extension, bytes.length)
  if (bytes.length > LIMITS.fileBytes) throw new ImportError(`檔案超過 ${LIMITS.fileBytes / 1048576} MB，太大了`)
  if (!bytes.length) throw new ImportError('這個檔案是空的')
  const baseName = String(name || '').replace(/\.[^.]*$/, '')
  const result = await reader(bytes, baseName)
  // 先數節點和層數再解圖：超過上限的檔一張圖都不碰
  const nodes = [...result.trees]
  const depths = nodes.map(() => 0)
  for (let index = 0; index < nodes.length; index += 1) {
    const children = nodes[index].children || []
    if (children.length && depths[index] >= LIMITS.depth) throw new ImportError(`層數超過 ${LIMITS.depth} 層，沒有匯入`)
    nodes.push(...children)
    depths.push(...children.map(() => depths[index] + 1))
    if (nodes.length > LIMITS.nodes) throw new ImportError(`節點超過 ${LIMITS.nodes} 個，太大了，沒有匯入。請拆成幾個檔再匯入`)
  }
  result.dropped = [...(result.dropped || [])]
  for (const node of nodes) {
    if (!node.image) continue
    const { load, label } = node.image
    const image = load ? { ...node.image, bytes: await load() } : node.image
    node.image = await prepareImage(image)
    if (!node.image) result.dropped.push(`圖片：${label || `節點「${String(node.text).slice(0, 20)}」`}（圖檔讀不出來）`)
  }
  // 中心主題本來就沒字（例如只有 Freeplane 內建代號的新檔）：用檔名，免得打開是一顆空白的
  const center = result.trees[0]
  const unnamed = Boolean(center) && !String(center.text ?? '').trim() && !center.image
  if (unnamed) center.text = baseName
  const doc = buildDocument({ ...result, title: result.title || result.trees[0]?.text || baseName })
  // 對帳的字最後列
  const missing = await reconcile(extension, bytes, doc, { symbolOf, fieldUrls, anchored })
  if (missing.length) doc.dropped = [...(doc.dropped || []), ...missing]
  const notices = []
  if ((extension === '.mm' || extension === '.opml') && guessedBig5(bytes, { xml: true })) notices.push(GUESS_NOTICE)
  if (unnamed) notices.push('這個檔的中心主題本來就沒有字，先用檔名當中心主題。')
  if (notices.length) doc.notice = notices.join('\n')
  return doc
}

async function prepareImage({ bytes, mime, src, w, h }) {
  let width = w
  let height = h
  let source = src || toDataUrl(bytes, mime)
  if (bytes && typeof createImageBitmap === 'function' && mime !== 'image/svg+xml') {
    try {
      const bitmap = await createImageBitmap(new Blob([bytes], { type: mime }))
      if (!width || !height) { width = bitmap.width; height = bitmap.height }
      const shrink = MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height)
      if (shrink < 1) {
        const canvas = document.createElement('canvas')
        canvas.width = Math.round(bitmap.width * shrink)
        canvas.height = Math.round(bitmap.height * shrink)
        canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height)
        source = canvas.toDataURL(mime === 'image/jpeg' ? mime : 'image/png', 0.9)
      }
      bitmap.close()
    } catch {
      return null // 讀不出來的圖就不放，其他內容照匯
    }
  } else if (typeof Image === 'function') {
    // SVG 和檔案自帶的 data: 圖也要真的解得開
    try {
      const image = new Image()
      image.src = source
      await image.decode()
      if (!width || !height) { width = image.naturalWidth; height = image.naturalHeight }
    } catch {
      return null
    }
  }
  const fit = width && height ? Math.min(1, MAX_SHOWN / Math.max(width, height)) : 0
  return { src: source, w: fit ? Math.round(width * fit) : 0, h: fit ? Math.round(height * fit) : 0 }
}
