/**
 * 看大圖（只看，不改文件），以及看圖和版本預覽共用的縮放平移。
 * 電腦：雙擊節點上的圖片。手機：節點選中後再點一下圖片。雙擊文字仍然是編輯。
 */

const TAP_SLOP = 8
const DOUBLE_TAP_MS = 350
const DOUBLE_TAP_SLOP = 30
const ROW_HEIGHT = 40
const FIT_MARGIN = 16

// ── 純邏輯 ──

/** 縮放到 scale，point（相對舞台中心）底下的那一點留在原地。 */
export function zoomAt(view, point, scale) {
  const ratio = scale / view.scale
  return { scale, x: point.x - (point.x - view.x) * ratio, y: point.y - (point.y - view.y) * ratio }
}

/** 畫面閱讀順序：由上到下，高度差不多的算同一排、由左到右。 */
export function readingOrder(items) {
  const rows = []
  for (const item of items.slice().sort((a, b) => a.y - b.y)) {
    const row = rows.at(-1)
    if (row && item.y - row[0].y < ROW_HEIGHT) row.push(item)
    else rows.push([item])
  }
  return rows.flatMap(row => row.sort((a, b) => a.x - b.x))
}

/** 只顯示內嵌資料和程式自帶的相對路徑；任何外部網址都不載入。 */
export function isViewableImageSource(src) {
  const value = String(src ?? '').trim()
  if (!value || value.includes('\\') || value.startsWith('//')) return false
  if (/^(data:image\/|blob:)/iu.test(value)) return true
  return !/^[a-z][a-z0-9+.-]*:/iu.test(value)
}

// ── 縮放平移 ──

/**
 * content 放在 stage 正中央，之後只靠 transform 移動。滾輪以游標為中心、拖曳平移、雙指縮放。
 * onTap({ inside, point, double })：沒有拖動的點按；inside＝點在內容上。
 */
export function createPanZoom({ stage, onTap = () => {}, onChange = () => {} }) {
  let content = null
  let size = { w: 1, h: 1 }
  let view = { scale: 1, x: 0, y: 0 }
  let rotation = 0
  let maxFit = 1
  let lastTap = null
  let gesture = null
  const pointers = new Map()

  const fitScale = () => {
    const turned = rotation % 180 !== 0
    const width = Math.max(1, stage.clientWidth - FIT_MARGIN * 2)
    const height = Math.max(1, stage.clientHeight - FIT_MARGIN * 2)
    return Math.min(width / (turned ? size.h : size.w), height / (turned ? size.w : size.h), maxFit)
  }
  const clampScale = scale => {
    const fit = fitScale()
    return Math.max(Math.min(fit, 1) * 0.5, Math.min(Math.max(8, fit * 4), scale))
  }
  const apply = () => {
    if (!content) return
    content.style.left = `${(stage.clientWidth - size.w) / 2}px`
    content.style.top = `${(stage.clientHeight - size.h) / 2}px`
    content.style.transform = `translate(${view.x}px, ${view.y}px) rotate(${rotation}deg) scale(${view.scale})`
    onChange({ ...view, rotation })
  }
  const zoomTo = (scale, point = { x: 0, y: 0 }) => {
    view = zoomAt(view, point, clampScale(scale))
    apply()
  }
  const pointOf = event => {
    const box = stage.getBoundingClientRect()
    return { x: event.clientX - box.left - box.width / 2, y: event.clientY - box.top - box.height / 2 }
  }
  const spread = () => {
    const [a, b] = [...pointers.values()]
    return { middle: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, distance: Math.hypot(a.x - b.x, a.y - b.y) || 1 }
  }

  stage.addEventListener('wheel', event => {
    event.preventDefault()
    event.stopPropagation()
    zoomTo(view.scale * Math.exp(-event.deltaY * 0.002), pointOf(event))
  }, { passive: false })

  stage.addEventListener('pointerdown', event => {
    if (event.button !== 0) return
    event.preventDefault()
    stage.setPointerCapture?.(event.pointerId)
    pointers.set(event.pointerId, pointOf(event))
    if (pointers.size === 1) {
      // setPointerCapture 之後事件目標會變成 stage，點在哪裡要在按下時記
      gesture = { start: pointOf(event), moved: false, multi: false, inside: Boolean(content?.contains(event.target)) }
    } else if (gesture) gesture.multi = true
  })
  stage.addEventListener('pointermove', event => {
    const previous = pointers.get(event.pointerId)
    if (!previous || !gesture) return
    const point = pointOf(event)
    if (pointers.size >= 2) {
      const before = spread()
      pointers.set(event.pointerId, point)
      const after = spread()
      view = zoomAt(view, before.middle, clampScale(view.scale * after.distance / before.distance))
      view.x += after.middle.x - before.middle.x
      view.y += after.middle.y - before.middle.y
    } else {
      pointers.set(event.pointerId, point)
      if (Math.hypot(point.x - gesture.start.x, point.y - gesture.start.y) > TAP_SLOP) gesture.moved = true
      view.x += point.x - previous.x
      view.y += point.y - previous.y
    }
    apply()
  })
  const end = event => {
    if (!pointers.delete(event.pointerId) || pointers.size || !gesture) return
    const { moved, multi, inside, start } = gesture
    gesture = null
    if (event.type === 'pointercancel' || moved || multi) return
    const time = event.timeStamp
    const double = Boolean(lastTap) && time - lastTap.time < DOUBLE_TAP_MS && Math.hypot(start.x - lastTap.x, start.y - lastTap.y) < DOUBLE_TAP_SLOP
    lastTap = double ? null : { time, ...start }
    onTap({ inside, point: start, double })
  }
  stage.addEventListener('pointerup', end)
  stage.addEventListener('pointercancel', end)
  window.addEventListener('resize', apply)

  return {
    /** 換一份內容；max＝「符合畫面」最多放大幾倍。 */
    setContent(element, width, height, { max = 1 } = {}) {
      content = element
      size = { w: Math.max(1, width), h: Math.max(1, height) }
      maxFit = max
      rotation = 0
      lastTap = null
      gesture = null
      pointers.clear()
      element.style.position = 'absolute'
      element.style.width = `${size.w}px`
      element.style.height = `${size.h}px`
      element.style.maxWidth = 'none'
      view = { scale: 1, x: 0, y: 0 }
      apply()
    },
    clear() { content = null },
    fit() { view = { scale: fitScale(), x: 0, y: 0 }; apply() },
    setView(next) { view = { ...view, ...next }; apply() },
    getView: () => ({ ...view }),
    fitScale,
    zoomTo,
    zoomBy(factor) { zoomTo(view.scale * factor) },
    rotate() { rotation = (rotation + 90) % 360; view = { scale: fitScale(), x: 0, y: 0 }; apply() }
  }
}

/**
 * 全螢幕的唯讀檢視框。開著的時候鍵盤和貼上都不會漏到底下的心智圖；
 * Esc、返回鍵（panels.js 按 [data-viewer-close]）、關閉鈕都能關。
 */
export function createViewerDialog(className, html, { onKey = () => false, onClose = () => {} } = {}) {
  ensureViewerStyles()
  const dialog = document.createElement('dialog')
  dialog.className = className
  dialog.tabIndex = -1
  dialog.innerHTML = html
  document.body.append(dialog)
  let pressed = false

  const close = () => { if (dialog.open) dialog.close() }
  dialog.addEventListener('close', onClose)
  dialog.addEventListener('cancel', event => { event.preventDefault(); close() })
  dialog.addEventListener('pointerdown', () => { pressed = true }, true)
  // 手機打開檢視的那一下，瀏覽器之後補送的 click 可能落在剛出現的按鈕上：沒在框裡按下過就不算。
  // detail 0＝鍵盤或程式按的。
  dialog.addEventListener('click', event => {
    if (event.detail !== 0 && !pressed) { event.stopImmediatePropagation(); return }
    if (event.target.closest('[data-viewer-close]')) close()
  }, true)
  dialog.addEventListener('contextmenu', event => { event.preventDefault(); event.stopPropagation() })
  window.addEventListener('keydown', event => {
    if (!dialog.open) return
    event.stopImmediatePropagation()
    if (event.key === 'Escape') { event.preventDefault(); close(); return }
    if (onKey(event) || event.ctrlKey || event.metaKey) event.preventDefault()
  }, true)
  window.addEventListener('keyup', event => { if (dialog.open) event.stopImmediatePropagation() }, true)
  window.addEventListener('paste', event => {
    if (!dialog.open) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }, true)

  return {
    element: dialog,
    close,
    show() {
      pressed = false
      if (!dialog.open) dialog.showModal()
      dialog.focus({ preventScroll: true })
    }
  }
}

// ── 看大圖 ──

export function initImageViewer(ctx) {
  const { canvas } = ctx.elements
  // 樣式先載好：等打開才載的話，第一下量到的舞台大小是錯的
  ensureViewerStyles()
  let viewer = null
  let images = []
  let index = 0
  let tap = null

  const show = next => {
    index = (next + images.length) % images.length
    const item = images[index]
    const { stage, element, message, count } = viewer
    element.dataset.nodeId = item.id
    count.textContent = `${index + 1} / ${images.length}`
    element.querySelectorAll('[data-viewer-step]').forEach(button => { button.disabled = images.length < 2 })
    viewer.zoom.clear()
    stage.replaceChildren()
    message.textContent = ''
    viewer.percent.textContent = ''
    if (!isViewableImageSource(item.src)) {
      message.textContent = '這張圖指向外部網址，為了安全不載入。'
      return
    }
    const image = document.createElement('img')
    image.alt = item.alt
    image.draggable = false
    image.style.visibility = 'hidden'
    image.addEventListener('load', () => {
      if (!image.isConnected) return
      const width = image.naturalWidth || item.w
      const height = image.naturalHeight || item.h
      // 很小的圖放大看，最多 8 倍；「原始大小」仍是 1 倍
      viewer.zoom.setContent(image, width, height, { max: 8 })
      image.classList.toggle('is-tiny', Math.max(width, height) <= 64)
      viewer.zoom.fit()
      image.style.visibility = ''
    })
    image.addEventListener('error', () => {
      if (!image.isConnected) return
      image.remove()
      message.textContent = '這張圖打不開（檔案可能壞了）。'
    })
    stage.append(image)
    image.src = item.src
  }

  const build = () => {
    const dialog = createViewerDialog('image-viewer', `
      <div class="image-viewer__stage"></div>
      <p class="image-viewer__message" role="status"></p>
      <div class="viewer-bar image-viewer__bar" role="toolbar" aria-label="看圖工具">
        <button type="button" data-viewer-step="-1" aria-label="上一張">‹</button>
        <span data-viewer-count></span>
        <button type="button" data-viewer-step="1" aria-label="下一張">›</button>
        <button type="button" data-viewer-zoom="0.8" aria-label="縮小">−</button>
        <span data-viewer-percent></span>
        <button type="button" data-viewer-zoom="1.25" aria-label="放大">＋</button>
        <button type="button" data-viewer-fit>符合畫面</button>
        <button type="button" data-viewer-actual>原始大小</button>
        <button type="button" data-viewer-rotate aria-label="旋轉 90 度">旋轉</button>
        <button type="button" data-viewer-close aria-label="關閉">×</button>
      </div>`, {
      onKey: event => {
        if (event.key === 'ArrowLeft') show(index - 1)
        else if (event.key === 'ArrowRight') show(index + 1)
        else if (event.key === '+' || event.key === '=') zoom.zoomBy(1.25)
        else if (event.key === '-') zoom.zoomBy(0.8)
        else if (event.key === '0') zoom.fit()
        else return false
        return true
      },
      onClose: () => { viewer.zoom.clear(); viewer.stage.replaceChildren(); canvas.focus({ preventScroll: true }) }
    })
    const element = dialog.element
    const percent = element.querySelector('[data-viewer-percent]')
    const stage = element.querySelector('.image-viewer__stage')
    const zoom = createPanZoom({
      stage,
      onChange: view => { percent.textContent = `${Math.round(view.scale * 100)}%` },
      onTap: ({ inside, point, double }) => {
        if (!inside) dialog.close()
        // 雙擊在「符合畫面」和「原始大小」之間切換
        else if (double) {
          if (Math.abs(zoom.getView().scale - zoom.fitScale()) < 0.001) zoom.zoomTo(1, point)
          else zoom.fit()
        }
      }
    })
    element.addEventListener('click', event => {
      const step = event.target.closest('[data-viewer-step]')
      if (step) show(index + Number(step.dataset.viewerStep))
      const factor = event.target.closest('[data-viewer-zoom]')
      if (factor) zoom.zoomBy(Number(factor.dataset.viewerZoom))
      if (event.target.closest('[data-viewer-fit]')) zoom.fit()
      if (event.target.closest('[data-viewer-actual]')) zoom.setView({ scale: 1, x: 0, y: 0 })
      if (event.target.closest('[data-viewer-rotate]')) zoom.rotate()
    })
    return { ...dialog, stage, zoom, percent, count: element.querySelector('[data-viewer-count]'), message: element.querySelector('.image-viewer__message') }
  }

  const open = nodeId => {
    // 打到一半的字先照平常的流程收下、存好
    ctx.edit?.commit?.()
    void ctx.flushLocal?.()
    const found = []
    const positions = ctx.getPositions()
    const visit = node => {
      const position = positions.get(node.id)
      if (node.image?.src && position) {
        found.push({
          id: node.id, src: node.image.src, alt: node.image.alt || node.text || '節點圖片', w: node.image.w, h: node.image.h,
          x: position.x, y: position.y + position.h / 2
        })
      }
      node.children.forEach(visit)
    }
    visit(ctx.doc.root)
    images = readingOrder(found)
    const at = images.findIndex(item => item.id === nodeId)
    if (at < 0) return false
    viewer ??= build()
    viewer.show()
    show(at)
    return true
  }

  // 縮放角、刪除鈕不算圖片本身
  const imageNodeId = target => {
    const picture = target?.closest?.('.node-image')
    if (!picture || target.closest('.node-image__resize, .node-image__delete')) return null
    return picture.closest('.mind-node')?.dataset.nodeId ?? null
  }
  const blocked = () => document.body.classList.contains('is-presentation-mode') || ctx.viewport.spacePressed

  // capture：要比節點的雙擊進編輯（edit.js）先拿到
  canvas.addEventListener('dblclick', event => {
    const id = imageNodeId(event.target) ?? imageNodeId(document.elementFromPoint(event.clientX, event.clientY))
    if (!id || blocked()) return
    event.preventDefault()
    event.stopPropagation()
    open(id)
  }, true)

  // 手機：按下時節點就已經選中，點一下圖片＝看圖。要比 touch.js 早掛（它也聽 window capture）。
  window.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'touch') return
    const id = event.isPrimary && !blocked() ? imageNodeId(event.target) : null
    const selected = id && ctx.selection.primaryId === id
    tap = selected ? { id, pointerId: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp } : null
  }, true)
  window.addEventListener('pointerup', event => {
    const candidate = tap
    tap = null
    if (!candidate || candidate.pointerId !== event.pointerId || event.timeStamp - candidate.time > 500) return
    if (Math.hypot(event.clientX - candidate.x, event.clientY - candidate.y) <= TAP_SLOP) open(candidate.id)
  }, true)
  window.addEventListener('pointercancel', () => { tap = null }, true)
}

function ensureViewerStyles() {
  if (document.querySelector('link[data-viewer-styles]')) return
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = 'css/image-viewer.css'
  link.dataset.viewerStyles = 'true'
  document.head.append(link)
}
