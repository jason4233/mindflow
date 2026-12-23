/**
 * 手機 App 的匯出出口：WebView 沒有接下載事件，檔案要自己寫。兩條路：
 * 「存到手機」寫進下載／MindFlow；「分享」寫進 App 暫存區再開系統分享選單。
 * 網頁版與電腦版不會走到這裡。
 */
import { getCapacitorPlugin } from '../capacitor-plugins.mjs'

const DIRECTORY = 'CACHE'
// 跟備份匯出的 exports/ 分開，清舊檔時才不會動到別人的檔
const FOLDER = 'shared-exports'
// 分享選單關掉後，接收的 App（例如上傳中的通訊軟體）可能還在讀檔，太新的先不清
export const KEEP_SHARED_MS = 10 * 60_000
// 分段寫入的每段大小（每段各自解碼後接在一起）
const CHUNK_BYTES = 768 * 1024
// 畫布 1600 萬像素約佔 64 MB 記憶體
export const MAX_RASTER_PIXELS = 16_000_000
export const MAX_RASTER_SIDE = 16384
// Android 的檔名上限是 255「位元組」，中文一個字佔 3 個
const MAX_NAME_BYTES = 180
// PDF 頁面邊長上限（單位：點）
const MAX_PDF_POINTS = 14400

// Android 11 以上，App 在下載資料夾寫自己建的檔不需要任何權限
const PHONE_DIRECTORY = 'EXTERNAL_STORAGE'
const PHONE_FOLDER = 'Download/MindFlow'
const MAX_SAME_NAME = 999

const sharing = new Set()
let sequence = 0

export function planRasterScale(width, height, requested, { pixels = MAX_RASTER_PIXELS, side = MAX_RASTER_SIDE } = {}) {
  const limit = Math.min(Math.sqrt(pixels / (width * height)), side / Math.max(width, height))
  if (requested <= limit) return requested
  return Math.max(0.01, Math.floor(limit * 100) / 100)
}

export function nativeFilename(name, extension) {
  const encoder = new TextEncoder()
  // # 和 % 在 file:// 網址裡有特殊意義；開頭的點會變成隱藏檔
  const cleaned = String(name).replace(/[#%]/gu, '_').replace(/^[.\s]+/u, '')
  let kept = ''
  let bytes = 0
  for (const character of cleaned) {
    bytes += encoder.encode(character).length
    if (bytes > MAX_NAME_BYTES) break
    kept += character
  }
  return `${kept.trim() || 'MindFlow'}.${extension}`
}

/** 回傳 { cancelled }；onReady 在檔案寫好、分享選單打開前呼叫。 */
export async function shareExportedFile(blob, filename, { onReady, onHandoff, signal, windowRef = globalThis.window } = {}) {
  const filesystem = getCapacitorPlugin('Filesystem', ['writeFile', 'appendFile', 'getUri', 'readdir', 'rmdir'], windowRef)
  const share = getCapacitorPlugin('Share', ['share'], windowRef)
  if (!filesystem || !share) throw new Error('這個版本的 App 不支援分享檔案，請更新後再試')

  await removeOldExports(filesystem)
  signal?.throwIfAborted()
  sequence += 1
  const folder = `${Date.now()}-${sequence}`
  const path = `${FOLDER}/${folder}/${filename}`
  sharing.add(folder)
  let shared = false
  try {
    await writeBlob(filesystem, { path, directory: DIRECTORY }, blob)
    signal?.throwIfAborted()
    const { uri } = await filesystem.getUri({ path, directory: DIRECTORY })
    signal?.throwIfAborted()
    onReady?.()
    onHandoff?.()
    try {
      await share.share({ title: filename, files: [uri], dialogTitle: '匯出 MindFlow' })
    } catch (error) {
      // 使用者在分享選單按取消不算錯誤
      if (/cancel/iu.test(String(error?.message || error))) return { cancelled: true }
      throw error
    }
    shared = true
    return { cancelled: false }
  } finally {
    sharing.delete(folder)
    // 沒分享出去（寫到一半失敗、分享失敗、取消）的暫存檔沒有人會讀，當場清掉
    if (!shared) await removeExportFolder(filesystem, folder)
  }
}

async function removeOldExports(filesystem) {
  let entries
  try {
    ;({ files: entries } = await filesystem.readdir({ path: FOLDER, directory: DIRECTORY }))
  } catch {
    return // 第一次匯出還沒有這個資料夾
  }
  for (const { name } of entries) {
    if (sharing.has(name) || Date.now() - Number.parseInt(name, 10) < KEEP_SHARED_MS) continue
    await removeExportFolder(filesystem, name)
  }
}

async function removeExportFolder(filesystem, name) {
  try {
    await filesystem.rmdir({ path: `${FOLDER}/${name}`, directory: DIRECTORY, recursive: true })
  } catch (error) {
    console.warn('匯出暫存檔清不掉', error) // 不擋這次匯出
  }
}

/** 存進下載／MindFlow，回傳實際檔名（同名會加 (2)、(3)）。寫完核對大小才算成功。 */
// 占住的檔名（查詢中、寫入中）；別的匯出不能拿同一個
const saving = new Set()

export async function saveExportedFile(blob, filename, { signal, onHandoff, windowRef = globalThis.window } = {}) {
  const filesystem = getCapacitorPlugin('Filesystem', ['writeFile', 'appendFile', 'stat', 'deleteFile'], windowRef)
  if (!filesystem) throw new Error('這個版本的 App 不支援存檔，請更新後再試')
  try {
    const name = await freeName(filesystem, filename)
    const target = { path: `${PHONE_FOLDER}/${name}`, directory: PHONE_DIRECTORY }
    try {
      // 第一段資料備好、要叫 writeFile 之前都還能取消；之後就算交出去了
      await writeBlob(filesystem, target, blob, () => {
        signal?.throwIfAborted()
        onHandoff?.()
      })
      const { size } = await filesystem.stat(target)
      if (size !== blob.size) throw new Error(`寫進去的大小不對（${size}／${blob.size} 位元組）`)
    } catch (error) {
      // 這個檔名寫之前不存在，留下的只會是我們自己的半截檔
      if (!signal?.aborted) await filesystem.deleteFile(target).catch(() => {})
      throw error
    } finally {
      saving.delete(name)
    }
    return name
  } catch (error) {
    if (signal?.aborted) throw error
    throw new Error(`存不進手機的下載資料夾（${error?.message || error}）。可以改按「分享」`)
  }
}

async function freeName(filesystem, filename) {
  const dot = filename.lastIndexOf('.')
  for (let number = 1; number <= MAX_SAME_NAME; number += 1) {
    const name = number === 1 ? filename : `${filename.slice(0, dot)} (${number})${filename.slice(dot)}`
    if (saving.has(name)) continue
    // 查詢前就占住，兩件同時查也不會拿到同一個
    saving.add(name)
    try {
      await filesystem.stat({ path: `${PHONE_FOLDER}/${name}`, directory: PHONE_DIRECTORY })
      saving.delete(name)
    } catch (error) {
      // 只有「確定不存在」才能用這個名字；其他錯誤往上丟，免得蓋掉舊檔
      if (error?.code === 'OS-PLUG-FILE-0008') return name
      saving.delete(name)
      throw error
    }
  }
  throw new Error('同名的檔案太多了')
}

/** 分段寫入：整個大檔一次轉成 base64 丟過原生橋接，容易把 App 撐爆。 */
async function writeBlob(filesystem, { path, directory }, blob, beforeWrite) {
  for (let offset = 0; offset === 0 || offset < blob.size; offset += CHUNK_BYTES) {
    const data = toBase64(new Uint8Array(await blob.slice(offset, offset + CHUNK_BYTES).arrayBuffer()))
    if (offset === 0) beforeWrite?.()
    if (offset === 0) await filesystem.writeFile({ path, data, directory, recursive: true })
    else await filesystem.appendFile({ path, data, directory })
  }
}

function toBase64(bytes) {
  let binary = ''
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  }
  return btoa(binary)
}

const A4 = [595.28, 841.89]
const A4_MARGIN = 28.35 // 10 mm

/** page：'a4'＝依圖的比例選直橫、滿版留 10 mm；'fit'＝頁面剛好等於整張圖。單位是點。 */
export function planPdfPage(pageWidth, pageHeight, page = 'fit') {
  const round = value => Number(value.toFixed(2))
  if (page !== 'a4') {
    const shrink = Math.min(0.75, MAX_PDF_POINTS / Math.max(pageWidth, pageHeight))
    const width = round(pageWidth * shrink)
    const height = round(pageHeight * shrink)
    return { width, height, draw: { x: 0, y: 0, w: width, h: height } }
  }
  const [width, height] = pageWidth > pageHeight ? [A4[1], A4[0]] : A4
  const fit = Math.min((width - A4_MARGIN * 2) / pageWidth, (height - A4_MARGIN * 2) / pageHeight)
  const w = round(pageWidth * fit)
  const h = round(pageHeight * fit)
  return { width, height, draw: { x: round((width - w) / 2), y: round((height - h) / 2), w, h } }
}

// 14 px 的字要有 28 像素高，放大到 300% 才看得清楚
const CLEAR_SCALE = 2
// 整張縮在一張 A4 上，字小於這個比例（點／CSS px）就改分頁
const MIN_PAGE_FIT = 0.375

// 把一段長度切成不超過 size 的幾段；切點避開 boxes（節點的上下緣），最多往前退三成
function cuts(total, size, boxes = []) {
  // 放得進一頁的東西，保證至少在某一頁是完整的
  const hit = at => boxes.filter(([a, b]) => a < at && b > at && b - a <= size)
  const parts = []
  let from = 0
  while (total - from > size) {
    let end = from + size
    const cut = hit(end)
    // 下一頁從被切到的那些東西的最前緣開始；停在那裡不會切到別的就停在那裡，否則兩頁重疊
    const next = cut.length ? Math.min(...cut.map(([a]) => a)) : end
    if (!hit(next).length) end = next
    parts.push([from, end - from])
    from = next
  }
  parts.push([from, total - from])
  return parts
}

/**
 * 規劃 PDF 的頁與圖塊。回傳 { scale, pages: [{ width, height, tiles: [{ sx, sy, sw, sh, x, y, w, h }] }] }：
 * s* 是圖上的 CSS px 範圍，x/y/w/h 是頁面上的點（原點在左下）。每個圖塊不超過畫布上限，可以一次畫一張。
 */
// boxes：分頁時不切過去的東西（節點、標籤）；bottom：整張圖畫到最低的位置，之下只剩邊距
export function planPdf(width, height, mode, { boxes = [], bottom = boxes.length ? Math.max(...boxes.map(box => box[1])) : height, requested = 1 } = {}) {
  const single = planPdfPage(width, height, mode)
  const factor = single.draw.w / width
  const block = Math.floor(Math.sqrt(MAX_RASTER_PIXELS) / CLEAR_SCALE)
  if (mode !== 'a4' || factor >= MIN_PAGE_FIT) {
    const fits = width * height * CLEAR_SCALE ** 2 <= MAX_RASTER_PIXELS && Math.max(width, height) * CLEAR_SCALE <= MAX_RASTER_SIDE
    const scale = fits ? planRasterScale(width, height, Math.max(CLEAR_SCALE, requested, 3 * factor / 0.75)) : CLEAR_SCALE
    const tiles = []
    // 這些圖塊拼回同一頁，切在哪裡都一樣
    for (const [sy, sh] of cuts(height, fits ? height : block)) {
      for (const [sx, sw] of cuts(width, fits ? width : block)) {
        tiles.push({ sx, sy, sw, sh, x: single.draw.x + sx * factor, y: single.draw.y + single.draw.h - (sy + sh) * factor, w: sw * factor, h: sh * factor })
      }
    }
    return { scale, pages: [{ width: single.width, height: single.height, tiles }] }
  }
  // 分頁：直式放得下（字不小於一半）就直式
  const [pageWidth, pageHeight] = width * 0.5 <= A4[0] - A4_MARGIN * 2 ? A4 : [A4[1], A4[0]]
  const fit = Math.min(0.75, Math.max(0.5, (pageWidth - A4_MARGIN * 2) / width))
  const pages = []
  const rows = cuts(height, (pageHeight - A4_MARGIN * 2) / fit, boxes)
  // 左右分頁也不切穿節點和標籤（box 的第 3、4 個值是左右範圍）
  const columns = boxes.filter(box => box.length === 4).map(box => [box[2], box[3]])
  // 最後一段只剩邊距就不另外開一張白頁
  if (rows.length > 1 && rows.at(-1)[0] >= bottom) rows.pop()
  for (const [sy, sh] of rows) {
    for (const [sx, sw] of cuts(width, (pageWidth - A4_MARGIN * 2) / fit, columns)) {
      pages.push({ width: pageWidth, height: pageHeight, tiles: [{ sx, sy, sw, sh, x: A4_MARGIN, y: pageHeight - A4_MARGIN - sh * fit, w: sw * fit, h: sh * fit }] })
    }
  }
  return { scale: CLEAR_SCALE, pages }
}

/**
 * pages：[{ width, height, images: [{ jpeg, pixelWidth, pixelHeight, x, y, w, h }] }]。
 * 文字已經畫在圖裡，中文不需要另外嵌字型。
 */
export function buildPdf(pages) {
  const round = value => Number(value.toFixed(2))
  const objects = [['<< /Type /Catalog /Pages 2 0 R >>'], null]
  const kids = []
  for (const page of pages) {
    const number = objects.length + 1
    const images = page.images.map((image, index) => ({ ...image, object: number + 2 + index }))
    const content = images.map((image, index) => `q ${round(image.w)} 0 0 ${round(image.h)} ${round(image.x)} ${round(image.y)} cm /Im${index} Do Q`).join('\n')
    kids.push(`${number} 0 R`)
    objects.push([`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${round(page.width)} ${round(page.height)}] /Resources << /XObject << ${images.map((image, index) => `/Im${index} ${image.object} 0 R`).join(' ')} >> >> /Contents ${number + 1} 0 R >>`])
    objects.push([`<< /Length ${content.length} >>\nstream\n${content}\nendstream`])
    for (const image of images) objects.push([`<< /Type /XObject /Subtype /Image /Width ${image.pixelWidth} /Height ${image.pixelHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.jpeg.length} >>\nstream\n`, image.jpeg, '\nendstream'])
  }
  objects[1] = [`<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`]
  // 檔案內容除了圖以外全是 ASCII，字串長度就是位元組數
  const parts = ['%PDF-1.4\n']
  let length = parts[0].length
  const push = part => { parts.push(part); length += part.length }
  const offsets = objects.map((body, index) => {
    const offset = length
    push(`${index + 1} 0 obj\n`)
    body.forEach(push)
    push('\nendobj\n')
    return offset
  })
  const xref = length
  push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`)
  offsets.forEach(offset => push(`${String(offset).padStart(10, '0')} 00000 n \n`))
  push(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
  return new Blob(parts, { type: 'application/pdf' })
}
