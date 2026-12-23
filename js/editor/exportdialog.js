/**
 * 六格式匯出彈窗；純資料產生交給 io/export，這裡只處理交出檔案的管道
 * （瀏覽器下載與列印；手機 App 改成「存到手機」或系統分享，見 native-export.js）。
 */
import { isNativeCapacitor } from '../capacitor-plugins.mjs'
import { registerAction, runAction } from './actions.js'
import { snapshotNodes } from './dom-snapshot.js'
import { buildPdf, nativeFilename, planPdf, planRasterScale, saveExportedFile, shareExportedFile } from './native-export.js'
import {
  documentToSvg,
  exportDocumentJson,
  exportDocumentTxt,
  exportDocumentWord
} from '../io/export.js'

export const EXPORT_FORMATS = Object.freeze([
  { id: 'jpg', label: 'JPG', detail: '通用圖片', icon: 'JPG' },
  { id: 'png', label: 'PNG', detail: '支援透明背景', icon: 'PNG' },
  { id: 'pdf', label: 'PDF', detail: '列印與簡報', icon: 'PDF' },
  { id: 'word', label: 'WORD', detail: '大綱文件', icon: 'W' },
  { id: 'txt', label: 'TXT', detail: '縮排大綱', icon: 'TXT' },
  { id: 'mindflow', label: 'MINDFLOW', detail: '原生可編輯檔', icon: 'MF' }
])

export function initializeExportDialog({ doc, getPositions, prepareExport }) {
  const existing = document.querySelector('[data-export-dialog]')
  if (existing) {
    registerAction('openExport', () => openDialog(existing))
    registerAction('share', () => openDialog(existing))
    return existing
  }

  const dialog = document.createElement('dialog')
  dialog.className = 'export-dialog'
  dialog.dataset.exportDialog = 'true'
  dialog.innerHTML = `
    <form method="dialog" class="export-dialog__surface">
      <header>
        <div><small>匯出文件</small><h2>選擇匯出格式</h2></div>
        <button type="button" class="export-dialog__close" data-export-close aria-label="關閉">×</button>
      </header>
      <div class="export-format-grid" role="radiogroup" aria-label="匯出格式">
        ${EXPORT_FORMATS.map((format, index) => `
          <button type="button" class="export-format-card${index === 0 ? ' is-active' : ''}"
            data-export-format="${format.id}" role="radio" aria-checked="${index === 0}">
            <span class="export-format-card__icon">${format.icon}</span>
            <strong>${format.label}</strong><small>${format.detail}</small>
          </button>`).join('')}
      </div>
      <section class="export-options" aria-label="匯出設定">
        <label class="export-toggle"><input type="checkbox" data-export-hd checked><span>HD 高畫質</span></label>
        <label><span>邊距</span><input type="number" data-export-margin min="0" max="2000" step="10" value="80"><small>px</small></label>
        <label><span>渲染比例</span><input type="number" data-export-scale min="100" max="400" step="25" value="200"><small>%</small></label>
        <label class="export-toggle"><input type="checkbox" data-export-transparent disabled><span>PNG 透明背景</span></label>
        <label data-export-pdf-row hidden><span>PDF 紙張</span><select data-export-pdf-page><option value="a4">A4 滿版</option><option value="fit">一頁剛好放得下整張圖</option></select></label>
      </section>
      <p class="export-dialog__status" data-export-status aria-live="polite"></p>
      <footer>
        <button type="button" data-export-close>取消</button>
        <button type="button" class="is-primary" data-export-submit>匯出</button>
      </footer>
    </form>`
  document.body.append(dialog)

  let format = 'jpg'
  const cards = Array.from(dialog.querySelectorAll('[data-export-format]'))
  const transparent = dialog.querySelector('[data-export-transparent]')
  const submit = dialog.querySelector('[data-export-submit]')
  let shareButton = null
  if (isNativeCapacitor(globalThis.window)) {
    submit.textContent = '存到手機'
    shareButton = document.createElement('button')
    shareButton.type = 'button'
    shareButton.dataset.exportShare = 'true'
    shareButton.textContent = '分享'
    submit.before(shareButton)
  }
  const actions = [submit, shareButton].filter(Boolean)
  const status = dialog.querySelector('[data-export-status]')

  const selectFormat = next => {
    format = next
    cards.forEach(card => {
      const active = card.dataset.exportFormat === format
      card.classList.toggle('is-active', active)
      card.setAttribute('aria-checked', String(active))
    })
    transparent.disabled = format !== 'png'
    if (transparent.disabled) transparent.checked = false
    dialog.querySelector('[data-export-pdf-row]').hidden = format !== 'pdf'
  }
  cards.forEach(card => card.addEventListener('click', () => selectFormat(card.dataset.exportFormat)))
  // 一次只有一件匯出：按下去到「真的存完、失敗、或交出去後 60 秒沒消息」才算結束
  let job = null
  const release = current => {
    if (job !== current) return
    clearTimeout(current.timer)
    job = null
    current.prepared?.restore()
    actions.forEach(button => { button.disabled = false })
    if (status.textContent === STILL_SAVING) status.textContent = ''
  }
  // 交給系統存之前才能取消；交出去之後關視窗就只是關視窗
  const cancel = () => {
    if (!job || job.handed) return
    job.controller.abort()
    release(job)
    status.textContent = ''
  }
  // 切換檢視模式的函式直接叫這個
  registerAction('cancelExport', cancel)
  const close = () => {
    cancel()
    dialog.close()
  }
  window.addEventListener('pagehide', cancel)
  dialog.querySelectorAll('[data-export-close]').forEach(button => button.addEventListener('click', close))
  // 掛在 window 的 capture：匯出中按鈕停用、焦點掉到 body 時，Esc 仍要關得掉，也不能被全域快捷鍵吃掉
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !dialog.open) return
    event.preventDefault()
    event.stopImmediatePropagation()
    close()
  }, { capture: true })
  dialog.addEventListener('close', () => {
    cancel()
    dialog.returnFocus?.focus?.({ preventScroll: true })
  })
  dialog.addEventListener('cancel', event => {
    event.preventDefault()
    close()
  })
  dialog.querySelector('[data-export-hd]').addEventListener('change', event => {
    dialog.querySelector('[data-export-margin]').disabled = !event.target.checked
    dialog.querySelector('[data-export-scale]').disabled = !event.target.checked
  })
  const run = async target => {
    if (job) return
    const current = job = { controller: new AbortController(), prepared: null, handed: false, timer: 0 }
    const { signal } = current.controller
    const handOff = () => {
      current.handed = true
      // 畫面已經用完了，先還原
      current.prepared?.restore()
      current.prepared = null
      // 系統的分享選單叫出來就算結束
      if (target === 'share') return release(current)
      current.timer = setTimeout(() => {
        release(current)
        const message = target === 'phone' ? STILL_WRITING : NO_NEWS
        status.textContent = message
        runAction('notify', message)
      }, SAVE_WAIT_MS)
    }
    actions.forEach(button => { button.disabled = true })
    status.textContent = '正在產生檔案…'
    try {
      // 先讓「正在產生」畫出來，再開始吃主執行緒
      await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve)))
      signal.throwIfAborted()
      let saved = ''
      const notes = []
      current.prepared = prepareExport?.() || null
      const result = await exportSelectedFormat(doc, format, {
        target,
        signal,
        onHandoff: handOff,
        onSaved: message => { saved = message },
        onNote: note => notes.push(note),
        pdfPage: dialog.querySelector('[data-export-pdf-page]').value,
        onReady: () => { status.textContent = '已準備好，選要傳到哪裡' },
        hd: dialog.querySelector('[data-export-hd]').checked,
        margin: Number(dialog.querySelector('[data-export-margin]').value),
        scale: Number(dialog.querySelector('[data-export-scale]').value) / 100,
        transparent: transparent.checked,
        positions: current.prepared?.positions || getPositions?.()
      })
      if (signal.aborted) return
      const message = (result === true ? saved : nativeStatus(result)) + notes.join('')
      // 等太久已經放行的，只用提示告訴他，不碰下一件的視窗
      const late = job !== current
      if (!late) status.textContent = message
      // 分享被取消或還沒選目的地時留在原處
      if (result === true || result.saved) {
        release(current)
        if (!late) dialog.close()
        runAction('notify', message)
      }
    } catch (error) {
      if (signal.aborted) return
      console.error(error)
      const message = `匯出失敗：${error?.message || '無法產生檔案'}`
      const late = job !== current
      if (!late) status.textContent = message
      if (late || !dialog.open) runAction('notify', message)
    } finally {
      release(current)
      // 手機畫面矮，結果那行可能在捲動範圍外
      if (shareButton) status.scrollIntoView?.({ block: 'nearest' })
    }
  }
  submit.addEventListener('click', () => run(shareButton ? 'phone' : 'download'))
  shareButton?.addEventListener('click', () => run('share'))

  // 分享和匯出是同一個視窗、同一套產生檔案的流程。手機 App 的「分享」只留能傳給別人的格式和分享鈕。
  const heading = dialog.querySelector('h2')
  const eyebrow = dialog.querySelector('header small')
  const open = sharing => {
    const only = sharing && Boolean(shareButton)
    heading.textContent = only ? '分享這張心智圖' : '選擇匯出格式'
    eyebrow.textContent = only ? '分享' : '匯出文件'
    for (const card of cards) card.hidden = only && !SHARE_FORMATS.includes(card.dataset.exportFormat)
    submit.hidden = only
    shareButton?.classList.toggle('is-primary', only)
    if (only && !SHARE_FORMATS.includes(format)) selectFormat('png')
    openDialog(dialog)
    if (job) status.textContent = STILL_SAVING
    return true
  }
  registerAction('openExport', () => open(false))
  registerAction('share', () => open(true))
  return dialog
}

const SHARE_FORMATS = ['png', 'jpg', 'mindflow']
const SAVE_WAIT_MS = 60_000
const STILL_SAVING = '上一份還在存…'
const NO_NEWS = '還沒收到存檔結果，請到下載資料夾看看'
const STILL_WRITING = '還在寫進手機，先不要打開那個檔；寫好會再通知你'

export function nativeStatus({ saved, cancelled, scale, requestedScale }) {
  const message = saved ? `已存到手機：下載／MindFlow／${saved}` : cancelled ? '已取消分享' : '已準備好，選要傳到哪裡'
  return scale < requestedScale ? `${message}（圖太大，已自動降成 ${scale} 倍）` : message
}

/**
 * 網頁版／電腦版回傳 true；手機 App 依 options.target：'phone' 回傳 { saved }、否則分享回傳 { cancelled }，
 * 圖片與 PDF 另帶 scale、requestedScale。
 */
export async function exportSelectedFormat(doc, format, options = {}) {
  const native = isNativeCapacitor(globalThis.window)
  const deliver = async (blob, name, extension) => {
    if (native) {
      const filename = nativeFilename(name, extension)
      if (options.target === 'phone') return { saved: await saveExportedFile(blob, filename, { signal: options.signal, onHandoff: options.onHandoff }) }
      return shareExportedFile(blob, filename, { onReady: options.onReady, onHandoff: options.onHandoff, signal: options.signal })
    }
    options.signal?.throwIfAborted()
    if (globalThis.location?.protocol === 'mindflow:') {
      // 電腦版：主行程回報寫完才算數
      const written = await downloadAndWait(blob, `${name}.${extension}`, { signal: options.signal, onHandoff: options.onHandoff })
      if (!written.ok) throw new Error(written.reason)
      options.onSaved?.(written.reason ? `「下載」寫不進去（${written.reason}），已存到：${written.path}` : `已存到下載：${written.name}`)
      return true
    }
    downloadBlob(blob, `${name}.${extension}`)
    // 瀏覽器不會告訴網頁有沒有寫成功
    options.onSaved?.(`已交給瀏覽器下載：${name}.${extension}`)
    return true
  }
  const filename = safeFilename(doc?.title || doc?.root?.text || 'MindFlow')
  const margin = options.hd === false ? 24 : clamp(options.margin, 0, 2000, 80)
  const scale = options.hd === false ? 1 : clamp(options.scale, 1, 4, 2)
  let boxes = []
  // 畫面上有畫布才拍得到節點內容（照片、貼紙、圖示、公式、記號）
  const render = async transparent => {
    const painted = options.positions?.size && globalThis.document?.querySelectorAll
      ? await snapshotNodes(options.positions, { signal: options.signal })
      : null
    options.signal?.throwIfAborted()
    boxes = []
    return documentToSvg(doc, { margin, positions: options.positions, painted, transparent, boxes })
  }
  if (format === 'word') {
    let html = exportDocumentWord(doc)
    let type = 'application/msword;charset=utf-8'
    if (options.positions?.size) {
      const svg = await render(false)
      const size = readSvgDimensions(svg)
      const png = await svgToRasterBlob(svg, { scale: planRasterScale(size.width, size.height, scale), background: '#ffffff' })
      html = await wordWithPicture(html, png, size)
    }
    // MHTML 開頭不能有 BOM
    return deliver(new Blob([html.startsWith('MIME-Version') ? html : `\ufeff${html}`], { type }), filename, 'doc')
  }
  if (format === 'txt') {
    return deliver(new Blob([`\ufeff${exportDocumentTxt(doc, { own: true })}`], { type: 'text/plain;charset=utf-8' }), filename, 'txt')
  }
  if (format === 'mindflow') {
    return deliver(new Blob([exportDocumentJson(doc, { space: 2 })], { type: 'application/json;charset=utf-8' }), filename, 'mindflow')
  }

  const svg = await render(format === 'png' && Boolean(options.transparent))
  if (format !== 'png' && format !== 'jpg' && format !== 'pdf') throw new TypeError(`不支援的匯出格式：${format}`)
  // 手機記憶體有限，太大的圖先降倍率，免得 App 整個被系統關掉
  const size = readSvgDimensions(svg)
  if (format === 'pdf') {
    const plan = planPdf(size.width, size.height, options.pdfPage === 'fit' ? 'fit' : 'a4', { boxes, bottom: size.height - margin, requested: scale })
    const { file, scale: used } = await renderPdf(svg, plan, options)
    if (!native) return deliver(file, filename, format)
    return { ...await deliver(file, filename, format), scale: used, requestedScale: Math.min(plan.scale, scale) }
  }
  // 電腦存圖只守瀏覽器畫布的上限
  const usedScale = planRasterScale(size.width, size.height, scale, native ? undefined : { pixels: 64_000_000, side: 32000 })
  if (!native && usedScale < scale) options.onNote?.(`（圖太大，已自動降成 ${usedScale} 倍）`)
  const blob = await svgToRasterBlob(svg, {
    type: format === 'png' ? 'image/png' : 'image/jpeg',
    scale: usedScale,
    background: format === 'png' ? null : '#ffffff'
  })
  options.signal?.throwIfAborted()
  if (!native) return deliver(blob, filename, format)
  return { ...await deliver(blob, filename, format), scale: usedScale, requestedScale: scale }
}

const MAX_PDF_BYTES = 15 * 1048576

/** 照規劃一次畫一個圖塊；超過 15 MB 就降一級重畫。 */
export async function renderPdf(svg, plan, { signal, onNote, maxBytes = MAX_PDF_BYTES } = {}) {
  const levels = [[plan.scale, 0.92], [Math.min(plan.scale, 2), 0.8], [1.5, 0.75], [1, 0.65]]
  const raster = await openRaster(svg)
  try {
    for (const [index, [scale, quality]] of levels.entries()) {
      const pages = []
      let total = 0
      for (const page of plan.pages) {
        const images = []
        for (const tile of page.tiles) {
          const blob = await raster.draw({ ...tile, scale, type: 'image/jpeg', quality, background: '#ffffff' })
          signal?.throwIfAborted()
          total += blob.size
          if (total > maxBytes) break
          images.push({ ...tile, jpeg: new Uint8Array(await blob.arrayBuffer()), pixelWidth: Math.max(1, Math.round(tile.sw * scale)), pixelHeight: Math.max(1, Math.round(tile.sh * scale)) })
        }
        if (total > maxBytes) break
        pages.push({ width: page.width, height: page.height, images })
      }
      const file = total <= maxBytes ? buildPdf(pages) : null
      if (file && file.size <= maxBytes) {
        if (index) onNote?.(`（檔案超過 15 MB，清晰度降成 ${scale} 倍）`)
        return { file, scale }
      }
    }
  } finally {
    raster.close()
  }
  throw new Error('這張圖太大，降到最低清晰度還是超過 15 MB，請改匯出 PNG 或分成幾張圖')
}

/** SVG 只解一次，之後要畫哪一塊就畫哪一塊。 */
async function openRaster(svg) {
  const dimensions = readSvgDimensions(svg)
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }))
  let image
  try {
    image = await loadImage(url)
  } catch (error) {
    URL.revokeObjectURL(url)
    throw error
  }
  return {
    close: () => URL.revokeObjectURL(url),
    async draw({ sx = 0, sy = 0, sw = dimensions.width, sh = dimensions.height, scale, type, quality, background }) {
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(sw * scale))
      canvas.height = Math.max(1, Math.round(sh * scale))
      const context = canvas.getContext('2d')
      if (!context) throw new Error('瀏覽器不支援 Canvas 2D')
      context.scale(scale, scale)
      if (background) {
        context.fillStyle = background
        context.fillRect(0, 0, sw, sh)
      }
      context.drawImage(image, -sx, -sy, dimensions.width, dimensions.height)
      const blob = await canvasToBlob(canvas, type, quality)
      // 立刻放掉畫布記憶體，不等垃圾回收
      canvas.width = 0
      canvas.height = 0
      return blob
    }
  }
}

export async function svgToRasterBlob(svg, { type = 'image/png', scale = 2, background = null } = {}) {
  const raster = await openRaster(svg)
  try {
    return await raster.draw({ scale, type, quality: type === 'image/jpeg' ? 0.94 : undefined, background })
  } finally {
    raster.close()
  }
}

function openDialog(dialog) {
  dialog.querySelector('[data-export-status]').textContent = ''
  if (!dialog.open) {
    dialog.returnFocus = document.activeElement
    dialog.showModal()
  }
  queueMicrotask(() => dialog.querySelector('[data-export-format].is-active')?.focus())
  return true
}

/** 電腦版下載：用這次的 blob 網址認自己的回報。 */
export function downloadAndWait(blob, filename, { signal, onHandoff } = {}) {
  signal?.throwIfAborted()
  return new Promise(resolve => {
    let url = ''
    const done = event => {
      if (event.detail.url !== url) return
      window.removeEventListener('mindflow:download-done', done)
      resolve(event.detail)
    }
    window.addEventListener('mindflow:download-done', done)
    // 主行程還在讀這個網址，晚一點再收
    url = downloadBlob(blob, filename, 10 * 60_000)
    onHandoff?.()
  })
}

function downloadBlob(blob, filename, keep = 1000) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.hidden = true
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), keep)
  return url
}

function toBase64(bytes) {
  let binary = ''
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  return btoa(binary)
}

// Word 不認 HTML 裡的 data: 圖片，要包成單一檔的網頁封存（MHTML）
export async function wordWithPicture(html, png, { width, height }) {
  const bytes = new Uint8Array(await png.arrayBuffer())
  const shown = Math.min(620, width)
  const picture = `<p><img width="${Math.round(shown)}" height="${Math.round(height * shown / width)}" src="file:///C:/mindflow/map.png" alt="心智圖"></p>`
  const boundary = '----=_MindFlow_Part'
  const encoded = toBase64(new TextEncoder().encode(html.replace('<body>', `<body>${picture}`)))
  const wrap = value => value.replace(/.{76}/g, '$&\r\n')
  return [
    'MIME-Version: 1.0', `Content-Type: multipart/related; boundary="${boundary}"; type="text/html"`, '',
    `--${boundary}`, 'Content-Type: text/html; charset="utf-8"', 'Content-Transfer-Encoding: base64', 'Content-Location: file:///C:/mindflow/map.htm', '', wrap(encoded),
    `--${boundary}`, 'Content-Type: image/png', 'Content-Transfer-Encoding: base64', 'Content-Location: file:///C:/mindflow/map.png', '', wrap(toBase64(bytes)),
    `--${boundary}--`, ''
  ].join('\r\n')
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('SVG 無法轉成圖片'))
    image.src = url
  })
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) resolve(blob)
      else reject(new Error('Canvas 無法產生圖檔'))
    }, type, quality)
  })
}

function readSvgDimensions(svg) {
  const match = String(svg).match(/<svg\b[^>]*\bwidth="([\d.]+)"[^>]*\bheight="([\d.]+)"/iu)
  if (!match) throw new Error('SVG 缺少尺寸')
  return { width: Math.max(1, Number(match[1])), height: Math.max(1, Number(match[2])) }
}

function safeFilename(value) {
  const cleaned = String(value || 'MindFlow').replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_').trim()
  return (cleaned || 'MindFlow').slice(0, 100)
}

function clamp(value, min, max, fallback) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback
}
