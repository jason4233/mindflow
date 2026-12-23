/**
 * DELTA 組裝入口，以及節點備註、連結、圖片的 command 與 DOM overlay。
 */
import { registerAction, runAction } from './actions.js'
import { CLIPBOARD_LIMITS, tooLargeError } from './clipboard.js'
import { findNode, normalizeUrl, structuredCloneSafe, walkNodes } from './model.js'
import { imageBox } from './image-box.js'
import { cancelOnEscape, swallowNextClick } from './dragcancel.js'
import { registerOverlay } from './render.js'
import { initializeRelations } from './relations.js'
import { initializeSummaries } from './summary.js'
import { initializeFloatingFeatures } from './floating.js'
import { initializeFindReplace } from './findreplace.js'
import { initializeIconPanel } from './iconpanel.js'
import { initializeShortcutHelp } from './shortcuthelp.js'
import { initImageViewer } from './image-viewer.js'

const ATTACHMENT_FIELDS = new Set(['notes', 'link', 'image', 'text', 'icons'])
const URL_PATTERN = /^(https?:\/\/|www\.)[^\s]+$/iu
const NOTE_HOVER_DELAY = 180

export function updateNodeFieldsCommand(doc, nodeId, patch, description = '更新節點附加物') {
  const safePatch = Object.fromEntries(Object.entries(patch || {}).filter(([key]) => ATTACHMENT_FIELDS.has(key)))
  let previous = null
  return {
    description,
    do: () => {
      const node = findNode(doc.root, nodeId)
      if (!node || Object.keys(safePatch).length === 0) return false
      if (!previous) previous = Object.fromEntries(Object.keys(safePatch).map(key => [key, structuredCloneSafe(node[key])]))
      let changed = false
      for (const [key, value] of Object.entries(safePatch)) {
        const next = structuredCloneSafe(value)
        if (JSON.stringify(node[key]) !== JSON.stringify(next)) changed = true
        node[key] = next
      }
      return changed
    },
    undo: () => {
      const node = findNode(doc.root, nodeId)
      if (!node || !previous) return
      Object.entries(previous).forEach(([key, value]) => { node[key] = structuredCloneSafe(value) })
    }
  }
}

// normalizeUrl 移居 model.js（反序列化也要用同一套白名單），此處轉出口維持既有 import 路徑
export { normalizeUrl }

export function isLikelyUrl(value) {
  return URL_PATTERN.test(String(value || '').trim()) && Boolean(normalizeUrl(value))
}

// 圖片入庫上限：重新編碼到有限像素與位元組。原本直接存原檔 base64，一張手機照片（數 MB）
// 就能打爆 localStorage 配額，且 30 份版本快照會把佔用再放大 30 倍。
const IMAGE_MAX_EDGE = 1280
const IMAGE_BYTE_CAP = 512 * 1024

export function readImageFile(file) {
  if (!file || !String(file.type || '').startsWith('image/')) return Promise.reject(new TypeError('只接受圖片檔案'))
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error || new Error('圖片讀取失敗'))
    reader.onload = () => {
      const image = new Image()
      image.onerror = () => reject(new Error('圖片格式無法解析'))
      image.onload = () => {
        const scale = Math.min(1, 240 / Math.max(1, image.naturalWidth), 160 / Math.max(1, image.naturalHeight))
        try {
          resolve({
            src: reencodeImage(image, file.type),
            w: Math.max(48, Math.round(image.naturalWidth * scale)),
            h: Math.max(36, Math.round(image.naturalHeight * scale))
          })
        } catch (error) {
          reject(error instanceof Error ? error : new Error('圖片壓縮失敗'))
        }
      }
      image.src = String(reader.result)
    }
    reader.readAsDataURL(file)
  })
}

// 重新編碼：壓像素並剝除 metadata（EXIF 方向在瀏覽器解碼時已套用，不會轉錯邊）。
// 透明格式（PNG/WebP/GIF/SVG）保留 alpha 走 PNG；不透明走 JPEG 逐級降質；還是太大就逐半縮邊長。
function reencodeImage(image, mimeType) {
  const keepAlpha = /png|webp|gif|svg/iu.test(mimeType)
  let edgeCap = IMAGE_MAX_EDGE
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const ratio = Math.min(1, edgeCap / Math.max(1, image.naturalWidth, image.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio))
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
    if (keepAlpha) {
      const encoded = canvas.toDataURL('image/png')
      if (encoded.length <= IMAGE_BYTE_CAP) return encoded
    } else {
      for (const quality of [0.85, 0.7, 0.55]) {
        const encoded = canvas.toDataURL('image/jpeg', quality)
        if (encoded.length <= IMAGE_BYTE_CAP) return encoded
      }
    }
    edgeCap = Math.round(edgeCap / 2)
  }
  throw new Error('圖片太大，壓縮後仍超過 512KB，請先縮小圖片再插入')
}

export function initializeDelta(ctx) {
  ensureFeatureStyles()
  ctx.featureState = { selectedOverlay: null, formatPainter: null }
  ctx.featureHandlers = { escape: [] }
  ctx.notify = createNotifier()

  // 懸浮 overlay 必須先修正 positions，後續關聯線與概要才會使用自由座標。
  initializeFloatingFeatures(ctx)
  initializeRelations(ctx)
  initializeSummaries(ctx)
  initializeAttachments(ctx)
  initializeFindReplace(ctx)
  initializeIconPanel(ctx)
  initializeShortcutHelp(ctx)
}

export function initializeAttachments(ctx) {
  initImageViewer(ctx)
  const noteDrawer = createNoteDrawer(ctx)
  const noteHover = createNoteHoverPreview({
    canvas: ctx.elements.canvas,
    viewport: ctx.viewport,
    getBackground: () => ctx.doc.canvas?.background
  })
  const linkDialog = createLinkDialog(ctx)
  const insertMenu = createInsertMenu(ctx)
  const fileInput = createImageInput(ctx)

  registerOverlay(overlayCtx => decorateNodeAttachments(overlayCtx, ctx, noteDrawer, noteHover, linkDialog))
  // 換選取不會整張重畫，控制點自己跟著走
  window.addEventListener('mindflow:selectionchange', () => syncImageControls(ctx))

  // 右鍵「貼上」讀到圖片／網址時走這裡
  registerAction('notify', message => ctx.notify(message))
  registerAction('attachImage', (blob, id = ctx.selection.primaryId) => {
    if (!id) { ctx.notify('請先選取節點'); return false }
    attachImageFile(ctx, id, blob)
    return true
  })
  registerAction('attachLink', (url, id = ctx.selection.primaryId) => {
    if (!id) { ctx.notify('請先選取節點'); return false }
    ctx.manager.execute(updateNodeFieldsCommand(ctx.doc, id, { link: normalizeUrl(url) }, '貼上網址連結'))
    ctx.notify('已把網址附加到節點')
    return true
  })
  registerAction('insertNote', () => {
    const id = ctx.selection.primaryId
    if (!id) { ctx.notify('請先選取節點'); return false }
    noteDrawer.open(id)
    return true
  })
  registerAction('insertLink', () => {
    const id = ctx.selection.primaryId
    if (!id) { ctx.notify('請先選取節點'); return false }
    linkDialog.open(id)
    return true
  })
  registerAction('insertImage', () => {
    if (!ctx.selection.primaryId) { ctx.notify('請先選取節點'); return false }
    fileInput.click()
    return true
  })
  registerAction('removeLink', () => {
    const id = ctx.selection.primaryId
    const node = findNode(ctx.doc.root, id)
    return node?.link ? ctx.manager.execute(updateNodeFieldsCommand(ctx.doc, id, { link: null }, '移除節點連結')) : false
  })
  registerAction('openInsertMenu', () => { insertMenu.toggle(); return true })
  registerAction('expandAll', () => ctx.manager.execute(setAllCollapsedCommand(ctx.doc, false)))
  registerAction('collapseAll', () => ctx.manager.execute(setAllCollapsedCommand(ctx.doc, true)))

  const insertButton = document.querySelector('#insert-button')
  insertButton?.addEventListener('click', event => {
    // 工具列原先直連圖片；capture 階段改成完整插入選單，避免同一次 click 又開檔案框。
    event.preventDefault()
    event.stopImmediatePropagation()
    insertMenu.toggle()
  }, { capture: true })

  ctx.elements.canvas.addEventListener('dragover', event => {
    if (Array.from(event.dataTransfer?.items || []).some(item => item.kind === 'file' && item.type.startsWith('image/'))) {
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
    }
  })
  ctx.elements.canvas.addEventListener('drop', event => {
    const file = Array.from(event.dataTransfer?.files || []).find(item => item.type.startsWith('image/'))
    if (!file) return
    event.preventDefault()
    event.stopImmediatePropagation()
    const id = event.target.closest('.mind-node')?.dataset.nodeId || ctx.selection.primaryId
    if (id) attachImageFile(ctx, id, file)
  }, { capture: true })

  window.addEventListener('paste', event => {
    if (isEditableTarget(event.target)) return
    // 內部節點剪貼簿優先；成功後不再把系統剪貼簿文字誤當成節點連結。
    if (runAction('paste', event)) {
      event.preventDefault()
      return
    }
    const imageFile = Array.from(event.clipboardData?.files || []).find(file => file.type.startsWith('image/'))
    const id = ctx.selection.primaryId
    if (imageFile && id) {
      event.preventDefault()
      // 先擋大小：解碼超大圖片會把畫面卡住
      if (imageFile.size > CLIPBOARD_LIMITS.size) ctx.notify(tooLargeError().message)
      else attachImageFile(ctx, id, imageFile)
      return
    }
    if (!id) return
    const text = event.clipboardData?.getData('text/plain')?.trim() || ''
    if (!isLikelyUrl(text)) return
    event.preventDefault()
    ctx.manager.execute(updateNodeFieldsCommand(ctx.doc, id, { link: normalizeUrl(text) }, '貼上網址連結'))
    ctx.notify('已把網址附加到節點')
  })

  window.addEventListener('mindflow:contexttarget', event => {
    const id = event.detail?.nodeId
    if (id && findNode(ctx.doc.root, id)) ctx.selection.set([id])
  })

  ctx.featureHandlers.escape.push(() => {
    insertMenu.close()
    noteDrawer.close()
    noteHover.hide()
    linkDialog.close()
  })
}

export function setAllCollapsedCommand(doc, collapsed) {
  let records = null
  return {
    description: collapsed ? '全部收起' : '全部展開',
    do: () => {
      if (!records) {
        records = []
        walkNodes(doc.root, node => {
          // 全部收起不收中心主題；全部展開連它一起（手機收得掉中心）
          if ((node !== doc.root || !collapsed) && node.children.length > 0 && node.collapsed !== collapsed) records.push({ id: node.id, previous: node.collapsed })
        })
      }
      if (records.length === 0) return false
      records.forEach(record => {
        const node = findNode(doc.root, record.id)
        if (node) node.collapsed = collapsed
      })
      return true
    },
    undo: () => records?.forEach(record => {
      const node = findNode(doc.root, record.id)
      if (node) node.collapsed = record.previous
    })
  }
}

function syncImageControls(ctx) {
  const selected = new Set(ctx.selection.getSelectedIds())
  for (const wrapper of ctx.elements.nodesLayer.querySelectorAll('.node-image')) {
    const id = wrapper.closest('.mind-node')?.dataset.nodeId
    const controls = wrapper.querySelectorAll('.node-image__resize, .node-image__delete')
    if (!selected.has(id)) controls.forEach(control => control.remove())
    else if (!controls.length) {
      const image = findNode(ctx.doc.root, id)?.image
      if (image?.src) addImageControls(ctx, id, image, wrapper)
    }
  }
}

const DOUBLE_CLICK_MS = 500 // Windows 預設的點兩下間隔

function addImageControls(ctx, id, image, wrapper) {
  const label = isStickerImage(image) ? '刪除貼紙' : '刪除圖片'
  for (const corner of ['nw', 'ne', 'sw', 'se']) {
    const handle = document.createElement('span')
    handle.className = `node-image__resize node-image__resize--${corner}`
    handle.dataset.resizeCorner = corner
    handle.title = '拖曳角落調整圖片大小'
    handle.setAttribute('aria-hidden', 'true')
    handle.addEventListener('pointerdown', event => beginImageResize(event, ctx, id, image, wrapper, corner))
    wrapper.append(handle)
  }
  const remove = document.createElement('button')
  remove.type = 'button'
  remove.className = 'node-image__delete'
  remove.textContent = '×'
  remove.title = label
  remove.setAttribute('aria-label', label)
  remove.addEventListener('pointerdown', event => { event.preventDefault(); event.stopPropagation() })
  const shownAt = performance.now()
  remove.addEventListener('click', event => {
    event.preventDefault()
    event.stopPropagation()
    // 點兩下圖片的角：第一下選到，按鈕這時才出現在滑鼠底下，第二下不是要刪。鍵盤按的（detail 0）照做
    if (event.detail && performance.now() - shownAt < DOUBLE_CLICK_MS) return
    if (ctx.manager.execute(updateNodeFieldsCommand(ctx.doc, id, { image: null }, label))) ctx.notify(`${label}完成`)
  })
  wrapper.append(remove)
}

function decorateNodeAttachments({ doc, positions, nodesLayer, nodeLookup }, ctx, noteDrawer, noteHover, linkDialog) {
  // Overlay render 會替換圖標節點；先關閉共用預覽，避免浮卡錨定已離開 DOM 的舊按鈕。
  noteHover.hide()
  const selected = new Set(ctx.selection.getSelectedIds())
  for (const [id, position] of positions) {
    const node = nodeLookup?.get(id)?.node || findNode(doc.root, id)
    const element = nodesLayer.querySelector(`[data-node-id="${cssEscape(id)}"]`)
    if (!node || !element) continue

    if (node.image?.src) {
      element.classList.add('mind-node--has-image')
      // 節點框的大小在排版時就把圖片算進去了（image-box.withImageSize），這裡不再另外撐大。
      const { width, height } = imageBox(node.image)
      const wrapper = document.createElement('span')
      wrapper.className = 'node-image'
      const stickerImage = isStickerImage(node.image)
      wrapper.classList.toggle('node-image--sticker', stickerImage)
      wrapper.style.width = `${width}px`
      wrapper.style.height = `${height}px`
      const image = document.createElement('img')
      image.src = node.image.src
      image.alt = node.image.alt || (stickerImage ? '節點貼紙' : '')
      image.draggable = false
      wrapper.append(image)
      if (selected.has(id)) addImageControls(ctx, id, node.image, wrapper)
      element.insertBefore(wrapper, element.querySelector('.mind-node__text'))
    }

    if (!node.notes && !node.link) continue
    const badges = document.createElement('span')
    badges.className = 'node-attachment-badges'
    if (node.notes) {
      const note = document.createElement('button')
      note.type = 'button'
      note.className = 'node-attachment-button'
      note.textContent = '📄'
      note.title = '編輯備註'
      note.setAttribute('aria-label', '編輯備註')
      noteHover.bind(note, {
        text: node.notes,
        open: () => { ctx.selection.set([id]); noteDrawer.open(id) }
      })
      badges.append(note)
    }
    if (node.link) {
      const link = document.createElement('a')
      link.className = 'node-attachment-button node-link'
      link.href = node.link
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      link.textContent = '↗'
      link.dataset.tooltip = node.link
      link.setAttribute('aria-label', `開啟連結 ${node.link}`)
      link.addEventListener('pointerdown', event => event.stopPropagation())
      link.addEventListener('dblclick', event => { event.preventDefault(); event.stopPropagation(); ctx.selection.set([id]); linkDialog.open(id) })
      badges.append(link)
    }
    element.append(badges)
  }
}

/**
 * 管理所有備註圖標共用的 hover 預覽，避免每次 overlay render 都在 body 留下一張浮卡。
 */
export function createNoteHoverPreview({
  canvas,
  viewport = null,
  documentRef = globalThis.document,
  windowRef = documentRef?.defaultView || globalThis.window,
  hoverDelay = NOTE_HOVER_DELAY,
  getBackground = null
} = {}) {
  if (!documentRef?.body || !windowRef) throw new TypeError('備註預覽需要 document 與 window')

  const popover = documentRef.createElement('div')
  popover.id = 'note-hover-preview'
  popover.className = 'note-hover-popover'
  popover.hidden = true
  popover.setAttribute('role', 'tooltip')
  const content = documentRef.createElement('div')
  content.className = 'note-hover-popover__content'
  popover.append(content)
  documentRef.body.append(popover)

  let showTimer = null
  let currentButton = null

  const clearShowTimer = () => {
    if (showTimer === null) return
    windowRef.clearTimeout(showTimer)
    showTimer = null
  }
  const hide = () => {
    clearShowTimer()
    currentButton?.removeAttribute('aria-describedby')
    currentButton = null
    popover.hidden = true
  }
  const show = (button, text) => {
    if (currentButton !== button) return
    showTimer = null
    content.textContent = String(text || '')
    popover.classList.toggle('is-dark', isDarkBackground([
      typeof getBackground === 'function' ? getBackground() : '',
      canvas?.style?.backgroundColor,
      canvas?.style?.background,
      readComputedBackground(windowRef, canvas),
      readComputedBackground(windowRef, documentRef.body)
    ]))
    popover.hidden = false
    button.setAttribute('aria-describedby', popover.id)
    positionNotePopover(popover, button, windowRef)
  }
  const scheduleShow = (button, text) => {
    hide()
    currentButton = button
    showTimer = windowRef.setTimeout(() => show(button, text), Math.max(0, Number(hoverDelay) || 0))
  }

  popover.addEventListener('pointerleave', event => {
    if (containsEventTarget(currentButton, event.relatedTarget)) return
    hide()
  })
  windowRef.addEventListener('keydown', event => {
    if (event.key === 'Escape') hide()
  })
  // capture 在 viewport / DND 開始處理前關閉，確保縮放、平移、節點拖曳一開始就沒有殘留浮卡。
  canvas?.addEventListener('wheel', hide, { capture: true, passive: true })
  canvas?.addEventListener('pointerdown', hide, { capture: true })
  viewport?.subscribe?.(hide)

  return {
    bind(button, { text, open }) {
      button.addEventListener('pointerenter', () => scheduleShow(button, text))
      button.addEventListener('pointerleave', event => {
        if (containsEventTarget(popover, event.relatedTarget)) return
        hide()
      })
      button.addEventListener('pointerdown', event => {
        hide()
        event.stopPropagation()
      })
      button.addEventListener('click', event => {
        hide()
        event.stopPropagation()
        open?.()
      })
    },
    hide,
    element: popover
  }
}

function positionNotePopover(popover, button, windowRef) {
  const margin = 8
  const gap = 8
  const anchor = button.getBoundingClientRect()
  const card = popover.getBoundingClientRect()
  const viewportWidth = Math.max(1, Number(windowRef.innerWidth) || 1)
  const viewportHeight = Math.max(1, Number(windowRef.innerHeight) || 1)
  let left = anchor.right + gap
  if (left + card.width > viewportWidth - margin) left = anchor.left - gap - card.width
  left = Math.max(margin, Math.min(left, viewportWidth - card.width - margin))
  let top = anchor.top + (anchor.height - card.height) / 2
  top = Math.max(margin, Math.min(top, viewportHeight - card.height - margin))
  popover.style.left = `${Math.round(left)}px`
  popover.style.top = `${Math.round(top)}px`
  popover.classList.toggle('is-flipped', left < anchor.left)
}

function containsEventTarget(container, target) {
  if (!container || !target) return false
  try { return container.contains(target) } catch { return false }
}

function readComputedBackground(windowRef, element) {
  if (!element || typeof windowRef.getComputedStyle !== 'function') return ''
  const style = windowRef.getComputedStyle(element)
  return style.backgroundColor || style.background || ''
}

function isDarkBackground(candidates) {
  for (const candidate of candidates) {
    const rgb = parseCssColor(candidate)
    if (!rgb) continue
    const [red, green, blue, alpha = 1] = rgb
    if (alpha < 0.08) continue
    const luminance = [red, green, blue]
      .map(channel => channel / 255)
      .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
      .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0)
    return luminance < 0.32
  }
  return false
}

function parseCssColor(value) {
  const text = String(value || '').trim()
  const hex = text.match(/#([0-9a-f]{3,8})\b/iu)?.[1]
  if (hex) {
    const expanded = hex.length <= 4 ? Array.from(hex, digit => digit + digit).join('') : hex
    if (expanded.length === 6 || expanded.length === 8) {
      return [0, 2, 4, 6].slice(0, expanded.length / 2).map(index => Number.parseInt(expanded.slice(index, index + 2), 16) / (index === 6 ? 255 : 1))
    }
  }
  const rgb = text.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+)%?)?/iu)
  if (!rgb) return null
  return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] === undefined ? 1 : Number(rgb[4])]
}

function createNoteDrawer(ctx) {
  const drawer = document.createElement('aside')
  drawer.className = 'feature-drawer'
  drawer.hidden = true
  drawer.innerHTML = `
    <header><div><small>節點附加物</small><h2>備註</h2></div><button type="button" data-note-close aria-label="關閉">×</button></header>
    <textarea data-note-editor maxlength="10000" placeholder="輸入這個節點的備註…"></textarea>
    <footer><span data-note-count>0 / 10000</span><button type="button" data-note-save>儲存備註</button></footer>`
  document.body.append(drawer)
  const textarea = drawer.querySelector('[data-note-editor]')
  const count = drawer.querySelector('[data-note-count]')
  let nodeId = null
  // 有打過字才需要收：節點可能剛被還原成舊版，不能拿框裡留著的字蓋回去
  let typed = false
  const updateCount = () => { count.textContent = `${textarea.value.length} / 10000` }
  const save = () => {
    // 演示中文件鎖著，收不進去：記著還沒收，解開之後再收
    if (ctx.manager.isLocked()) return false
    // 節點被刪掉了也還沒收：復原回來之後關掉備註，再收一次
    const node = findNode(ctx.doc.root, nodeId)
    if (!node) return false
    typed = false
    const value = textarea.value.trim() || null
    if (value === node.notes) return false
    return ctx.manager.execute(updateNodeFieldsCommand(ctx.doc, nodeId, { notes: value }, '編輯節點備註'))
  }
  const saveNow = () => { save(); ctx.notify(typed ? '演示中先不存，離開演示、關掉備註就會存' : '備註已儲存') }
  const settle = () => { if (typed && !drawer.hidden) save() }
  const close = () => { settle(); drawer.hidden = true }
  ctx.settlers?.add(settle)
  drawer.querySelector('[data-note-close]').addEventListener('click', close)
  drawer.querySelector('[data-note-save]').addEventListener('click', saveNow)
  textarea.addEventListener('input', () => { typed = true; updateCount() })
  textarea.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); saveNow() }
    if (event.key === 'Escape') { event.preventDefault(); close() }
  })
  return {
    open(id) {
      const node = findNode(ctx.doc.root, id)
      if (!node) return
      settle()
      nodeId = id
      textarea.value = node.notes || ''
      updateCount()
      drawer.hidden = false
      textarea.focus({ preventScroll: true })
      window.dispatchEvent(new CustomEvent('mindflow:panelopen', { detail: { id } }))
    },
    close
  }
}

function createLinkDialog(ctx) {
  const dialog = document.createElement('dialog')
  dialog.className = 'feature-dialog'
  dialog.innerHTML = `
    <form method="dialog" data-link-form>
      <header><div><small>節點附加物</small><h2>插入連結</h2></div><button type="button" data-link-close aria-label="關閉">×</button></header>
      <label>網址<input name="url" type="text" inputmode="url" placeholder="https://example.com" required></label>
      <label>顯示文字<input name="label" type="text" maxlength="200" placeholder="保留空白則不改節點文字"></label>
      <p class="feature-form-error" data-link-error aria-live="polite"></p>
      <footer><button type="button" data-link-remove>移除連結</button><span></span><button type="button" data-link-cancel>取消</button><button type="submit" class="is-primary">套用</button></footer>
    </form>`
  document.body.append(dialog)
  const form = dialog.querySelector('[data-link-form]')
  const urlInput = form.elements.url
  const labelInput = form.elements.label
  const error = dialog.querySelector('[data-link-error]')
  let nodeId = null
  const close = () => { if (dialog.open) dialog.close() }
  dialog.querySelector('[data-link-close]').addEventListener('click', close)
  dialog.querySelector('[data-link-cancel]').addEventListener('click', close)
  dialog.querySelector('[data-link-remove]').addEventListener('click', () => {
    const node = findNode(ctx.doc.root, nodeId)
    if (node?.link) ctx.manager.execute(updateNodeFieldsCommand(ctx.doc, nodeId, { link: null }, '移除節點連結'))
    close()
  })
  form.addEventListener('submit', event => {
    event.preventDefault()
    const url = normalizeUrl(urlInput.value)
    if (!url) { error.textContent = '請輸入 http 或 https 網址'; urlInput.focus(); return }
    const node = findNode(ctx.doc.root, nodeId)
    if (!node) { close(); return }
    const label = labelInput.value.trim()
    const patch = { link: url }
    if (label) patch.text = label
    if (ctx.manager.execute(updateNodeFieldsCommand(ctx.doc, nodeId, patch, '插入節點連結'))) ctx.notify('連結已套用')
    close()
  })
  return {
    open(id) {
      const node = findNode(ctx.doc.root, id)
      if (!node) return
      nodeId = id
      urlInput.value = node.link || ''
      labelInput.value = ''
      error.textContent = ''
      if (!dialog.open) dialog.showModal()
      queueMicrotask(() => urlInput.focus())
    },
    close
  }
}

function createInsertMenu(ctx) {
  const menu = document.createElement('div')
  menu.className = 'feature-popover insert-menu'
  menu.hidden = true
  const items = [
    ['insertImage', '▧', '圖片', 'Alt+P'],
    ['insertLink', '↗', '連結', 'Ctrl+Alt+K'],
    ['insertNote', '📄', '備註', 'Ctrl+Alt+M'],
    ['formula', '∑', '公式', ''],
    ['openStickerPanel', '✿', '貼紙', '']
  ]
  menu.innerHTML = items.map(([action, icon, label, key]) => `<button type="button" data-insert-action="${action}"><span>${icon}</span><strong>${label}</strong><kbd>${key}</kbd></button>`).join('')
  document.body.append(menu)
  menu.addEventListener('click', event => {
    const button = event.target.closest('[data-insert-action]')
    if (!button) return
    const action = button.dataset.insertAction
    menu.hidden = true
    if (action === 'formula') ctx.notify('公式將在後續版本接入')
    else runAction(action)
  })
  document.addEventListener('pointerdown', event => {
    const insertButton = document.querySelector('#insert-button')
    if (!menu.hidden && !menu.contains(event.target) && event.target !== insertButton) menu.hidden = true
  })
  return {
    toggle() {
      const anchor = document.querySelector('#insert-button')?.getBoundingClientRect()
      if (!anchor) return
      menu.style.left = `${Math.max(8, anchor.left - 54)}px`
      menu.style.top = `${anchor.bottom + 8}px`
      menu.hidden = !menu.hidden
    },
    close() { menu.hidden = true }
  }
}

function createImageInput(ctx) {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = 'image/*'
  input.hidden = true
  input.addEventListener('change', () => {
    const file = input.files?.[0]
    const id = ctx.selection.primaryId
    if (file && id) attachImageFile(ctx, id, file)
    input.value = ''
  })
  document.body.append(input)
  return input
}

async function attachImageFile(ctx, nodeId, file) {
  try {
    const image = await readImageFile(file)
    if (ctx.manager.execute(updateNodeFieldsCommand(ctx.doc, nodeId, { image }, '插入節點圖片'))) ctx.notify('圖片已嵌入節點')
  } catch (error) {
    console.error(error)
    ctx.notify(error?.message || '圖片讀取失敗')
  }
}

export function calculateImageResize(original, delta, corner = 'se') {
  const originalWidth = clamp(original?.w, 48, 360, 180)
  const originalHeight = clamp(original?.h, 36, 260, 110)
  const xDirection = corner.includes('e') ? 1 : -1
  const yDirection = corner.includes('s') ? 1 : -1
  const scaleX = (originalWidth + (Number(delta?.x) || 0) * xDirection) / originalWidth
  const scaleY = (originalHeight + (Number(delta?.y) || 0) * yDirection) / originalHeight
  // 取游標位移較明顯的軸，避免非正方形圖片拖角時比例在兩軸間跳動。
  const scale = Math.abs(scaleX - 1) >= Math.abs(scaleY - 1) ? scaleX : scaleY
  const minScale = Math.max(48 / originalWidth, 36 / originalHeight)
  const maxScale = Math.min(360 / originalWidth, 260 / originalHeight)
  const safeScale = Math.max(minScale, Math.min(maxScale, scale))
  return { w: Math.round(originalWidth * safeScale), h: Math.round(originalHeight * safeScale) }
}

function beginImageResize(event, ctx, nodeId, original, wrapper, corner = 'se') {
  if (event.button !== 0) return
  event.preventDefault()
  event.stopPropagation()
  const pointerId = event.pointerId
  const start = ctx.viewport.screenToWorld(event.clientX, event.clientY)
  let width = clamp(original.w, 48, 360, 180)
  let height = clamp(original.h, 36, 260, 110)
  const move = moveEvent => {
    if (moveEvent.pointerId !== pointerId) return
    const point = ctx.viewport.screenToWorld(moveEvent.clientX, moveEvent.clientY)
    const next = calculateImageResize(original, { x: point.x - start.x, y: point.y - start.y }, corner)
    width = next.w
    height = next.h
    wrapper.style.width = `${width}px`
    wrapper.style.height = `${height}px`
    // 照放開後的樣子整張排一次：外框、鄰居、連線當場讓位
    preview.update([nodeId], () => {
      const node = findNode(ctx.doc.root, nodeId)
      const kept = node?.image
      if (!kept) return () => {}
      node.image = { ...kept, w: width, h: height }
      return () => { node.image = kept }
    })
  }
  const preview = ctx.previewSize()
  const detach = () => {
    disposeEscape()
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', end)
    window.removeEventListener('pointercancel', end)
  }
  // 排隊中的預覽畫格要一起丟掉，不然重畫完又被套回去
  const revert = () => { preview.cancel(); ctx.renderAll() }
  const disposeEscape = cancelOnEscape(() => {
    detach()
    swallowNextClick({ released: false })
    revert()
  })
  const end = endEvent => {
    if (endEvent.pointerId !== pointerId) return
    detach()
    // 拖到一半把這張圖復原掉或換掉了，放開不能寫回去
    const image = findNode(ctx.doc.root, nodeId)?.image
    if (endEvent.type === 'pointercancel' || image?.src !== original.src) { revert(); return }
    preview.finish()
    ctx.manager.execute(updateNodeFieldsCommand(ctx.doc, nodeId, { image: { ...image, w: Math.round(width), h: Math.round(height) } }, '調整節點圖片大小'))
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', end)
}

function createNotifier() {
  let timer = null
  let toast = document.querySelector('#feature-toast')
  if (!toast) {
    toast = document.createElement('div')
    toast.id = 'feature-toast'
    toast.className = 'feature-toast'
    toast.hidden = true
    document.body.append(toast)
  }
  const notify = message => {
    window.clearTimeout(timer)
    toast.textContent = String(message || '')
    toast.hidden = false
    timer = window.setTimeout(() => { toast.hidden = true }, 2200)
  }
  // 事情做完了就收掉那一句；換成別的訊息了就不動它
  notify.dismiss = message => { if (toast.textContent === message) toast.hidden = true }
  return notify
}

function ensureFeatureStyles() {
  if (document.querySelector('link[data-delta-features]')) return
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = 'css/features.css'
  link.dataset.deltaFeatures = 'true'
  document.head.append(link)
}

function isEditableTarget(target) {
  if (!(target instanceof HTMLElement)) return false
  // 預備輸入（is-armed）的節點文字雖是 contenteditable，語意仍是「選取」：Ctrl+V 仍貼節點／圖片／連結
  if (target.closest('.mind-node.is-armed') && !target.closest('.mind-node.is-editing')) return false
  if (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/u.test(target.tagName)) return true
  // Chromium 在非文字焦點下可能把 native paste 的 target 指向 canvas 內最後一次文字選取
  // 所在的 button（例如概要標籤）；這種情況仍應貼到目前節點。畫布外按鈕則保持原生行為。
  return /^(BUTTON)$/u.test(target.tagName) && !target.closest('#canvas')
}
function clamp(value, min, max, fallback) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback
}
function isStickerImage(image) { return /^assets\/stickers\/[a-z0-9-]+\/[a-z0-9-]+\.svg(?:[?#].*)?$/iu.test(String(image?.src || '')) }
function cssEscape(value) { return globalThis.CSS?.escape ? CSS.escape(value) : String(value).replace(/[^\w-]/g, '\\$&') }
