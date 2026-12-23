/**
 * Icon 分頁、原創 SVG 圖示、emoji/符號與 manifest 貼紙插入。
 */
import { registerAction } from './actions.js'
import { findNode, indexNodes, structuredCloneSafe } from './model.js'
import { registerOverlay } from './render.js'
import { iconStripSize } from './icon-strip.js'

const PRIORITY_COLORS = ['#ef4444', '#f97316', '#f59e0b', '#84cc16', '#22c55e', '#14b8a6', '#3b82f6', '#8b5cf6', '#ec4899']
const PROGRESS_VALUES = [0, 12.5, 25, 37.5, 50, 62.5, 75, 100]
const FLAGS = [
  ['red', '#ef4444'], ['orange', '#f97316'], ['yellow', '#eab308'],
  ['green', '#22c55e'], ['blue', '#3b82f6'], ['purple', '#8b5cf6']
]
const EMOJIS = ['😀', '😍', '🤔', '😮', '😴', '😎', '🥳', '😢', '😡', '👍', '👏', '🙏', '💡', '🔥', '⭐', '❤️', '✅', '❌']
const SYMBOLS = ['★', '◆', '●', '▲', '■', '✓', '!', '?', '→', '∞', '§', '※']
const STICKER_CATEGORY_LABELS = Object.freeze({
  business: '商務',
  education: '教育',
  technology: '科技',
  expressions: '表情',
  travel: '旅行',
  weather: '天氣',
  animals: '動物',
  food: '食物',
  festivals: '節慶',
  'symbols-arrows': '符號箭頭'
})

export function toggleNodeIconCommand(doc, nodeId, category, value) {
  const token = `${category}:${value}`
  let previous = null
  return {
    description: '切換節點圖示',
    token,
    do: () => {
      const node = findNode(doc.root, nodeId)
      if (!node) return false
      if (!previous) previous = structuredCloneSafe(node.icons || [])
      const current = Array.isArray(node.icons) ? node.icons : []
      node.icons = current.includes(token)
        ? current.filter(item => item !== token)
        : [...current.filter(item => !item.startsWith(`${category}:`)), token]
      return JSON.stringify(node.icons) !== JSON.stringify(previous)
    },
    undo: () => {
      const node = findNode(doc.root, nodeId)
      if (node && previous) node.icons = structuredCloneSafe(previous)
    }
  }
}

// 多選：全部都有才一起拿掉，否則全部換成這個；一次復原。
export function setNodesIconCommand(doc, nodeIds, category, value) {
  const token = `${category}:${value}`
  let records = null
  return {
    description: '切換節點圖示',
    affectedIds: nodeIds.slice(),
    do: () => {
      const index = indexNodes(doc.root)
      if (!records) {
        const nodes = nodeIds.map(id => index.get(id)?.node).filter(Boolean)
        const remove = nodes.length > 0 && nodes.every(node => node.icons?.includes(token))
        records = nodes.map(node => {
          const previous = structuredCloneSafe(node.icons || [])
          const next = remove
            ? previous.filter(item => item !== token)
            : previous.includes(token) ? previous : [...previous.filter(item => !item.startsWith(`${category}:`)), token]
          return { id: node.id, previous, next }
        }).filter(record => JSON.stringify(record.previous) !== JSON.stringify(record.next))
      }
      for (const record of records) {
        const node = index.get(record.id)?.node
        if (node) node.icons = structuredCloneSafe(record.next)
      }
      return records.length > 0
    },
    undo: () => {
      const index = indexNodes(doc.root)
      for (const record of records) {
        const node = index.get(record.id)?.node
        if (node) node.icons = structuredCloneSafe(record.previous)
      }
    }
  }
}

export function createPrioritySvg(priority, size = 24) {
  const number = Math.max(1, Math.min(9, Number(priority) || 1))
  const color = PRIORITY_COLORS[number - 1]
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="${color}"/><circle cx="12" cy="12" r="9" fill="none" stroke="#fff" stroke-opacity=".42"/><text x="12" y="12.7" text-anchor="middle" dominant-baseline="middle" fill="#fff" font-family="Segoe UI,sans-serif" font-size="12" font-weight="800">${number}</text></svg>`
}

export function createProgressSvg(value, size = 24) {
  const progress = Math.max(0, Math.min(100, Number(value) || 0))
  const radius = 8
  let fill = ''
  if (progress >= 100) fill = '<circle cx="12" cy="12" r="8" fill="#22c55e"/>'
  else if (progress > 0) {
    const angle = progress / 100 * Math.PI * 2 - Math.PI / 2
    const x = 12 + radius * Math.cos(angle)
    const y = 12 + radius * Math.sin(angle)
    const largeArc = progress > 50 ? 1 : 0
    fill = `<path d="M12 12 L12 4 A8 8 0 ${largeArc} 1 ${x.toFixed(3)} ${y.toFixed(3)} Z" fill="#22c55e"/>`
  }
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="#fff" stroke="#94a3b8"/>${fill}<circle cx="12" cy="12" r="8" fill="none" stroke="#22c55e" stroke-opacity=".34"/></svg>`
}

export function createFlagSvg(color, size = 24) {
  const safeColor = FLAGS.find(([id]) => id === color)?.[1] || FLAGS[0][1]
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true"><path d="M6 21V3" fill="none" stroke="#475569" stroke-width="2" stroke-linecap="round"/><path d="M7 4.5C11 2.5 14 6.4 19 4.2V14c-5 2.2-8-1.7-12 .3Z" fill="${safeColor}" stroke="#fff" stroke-opacity=".5"/></svg>`
}

export function flattenStickerManifest(manifest) {
  return Object.entries(manifest || {}).flatMap(([category, items]) => (Array.isArray(items) ? items : []).map(item => ({ ...item, category })))
}

export function filterStickerManifest(manifest, { category = 'all', query = '' } = {}) {
  const needle = normalizeStickerSearch(query)
  return flattenStickerManifest(manifest).filter(item => {
    if (category !== 'all' && item.category !== category) return false
    if (!needle) return true
    const haystack = [item.name, item.id, item.category, STICKER_CATEGORY_LABELS[item.category]]
      .map(normalizeStickerSearch)
      .join(' ')
    return haystack.includes(needle)
  })
}

export function attachNodeStickerCommand(doc, nodeId, sticker) {
  let previous = null
  return {
    description: '附加節點貼紙',
    do: index => {
      const node = index ? index.get(nodeId)?.node : findNode(doc.root, nodeId)
      if (!node || !sticker?.id || !sticker?.file) return false
      if (!previous) {
        previous = {
          hasImage: Object.prototype.hasOwnProperty.call(node, 'image'),
          image: cloneOptional(node.image),
          icons: cloneOptional(node.icons)
        }
      }
      const keepStickerSize = isStickerImage(node.image)
      const image = {
        src: sticker.file,
        w: keepStickerSize ? clampStickerSize(node.image.w, 48, 360, 96) : 96,
        h: keepStickerSize ? clampStickerSize(node.image.h, 36, 260, 96) : 96,
        alt: sticker.name || '',
        kind: 'sticker',
        stickerId: sticker.id
      }
      const icons = Array.isArray(node.icons) ? node.icons.filter(token => !String(token).startsWith('sticker:')) : []
      const changed = JSON.stringify(node.image) !== JSON.stringify(image) || JSON.stringify(node.icons || []) !== JSON.stringify(icons)
      node.image = image
      node.icons = icons
      return changed
    },
    undo: index => {
      const node = index ? index.get(nodeId)?.node : findNode(doc.root, nodeId)
      if (!node || !previous) return
      if (previous.hasImage) node.image = cloneOptional(previous.image)
      else delete node.image
      if (previous.icons === undefined) delete node.icons
      else node.icons = cloneOptional(previous.icons)
    }
  }
}

// 多個節點套同一張貼紙：一次走訪、一次復原
function attachStickersCommand(doc, nodeIds, sticker) {
  const commands = nodeIds.map(id => attachNodeStickerCommand(doc, id, sticker))
  let changed = []
  return {
    description: '附加節點貼紙',
    affectedIds: nodeIds.slice(),
    do: () => {
      const index = indexNodes(doc.root)
      changed = commands.filter(command => command.do(index) !== false)
      return changed.length > 0
    },
    undo: () => {
      const index = indexNodes(doc.root)
      changed.forEach(command => command.undo(index))
    }
  }
}

export function initializeIconPanel(ctx) {
  const view = document.querySelector('[data-panel-view="icon"]')
  if (!view) return
  const stickerMap = new Map()
  buildIconPanel(view, ctx, stickerMap)
  registerOverlay(overlayCtx => decorateNodeIcons(overlayCtx, stickerMap))
  initializeIconMenu(ctx)

  const showSection = section => {
    ctx.sidepanel.showTab('icon')
    view.querySelectorAll('[data-icon-section]').forEach(element => { element.hidden = element.dataset.iconSection !== section })
    view.querySelectorAll('[data-icon-subtab]').forEach(button => button.classList.toggle('is-active', button.dataset.iconSubtab === section))
  }
  registerAction('openIcons', () => { showSection('icons'); return true })
  registerAction('openStickerPanel', () => { showSection('stickers'); return true })
  for (let value = 1; value <= 9; value += 1) registerAction(`priority${value}`, () => applyIcon(ctx, 'priority', String(value)))

  view.addEventListener('click', event => {
    const subtab = event.target.closest('[data-icon-subtab]')
    if (subtab) { showSection(subtab.dataset.iconSubtab); return }
    const button = event.target.closest('[data-icon-value]')
    if (!button) return
    applyIcon(ctx, button.dataset.iconCategory, button.dataset.iconValue, stickerMap)
  })
  window.addEventListener('mindflow:selectionchange', () => refreshActiveIcons(view, ctx))
  refreshActiveIcons(view, ctx)

  loadStickers(view, stickerMap, ctx)
}

function buildIconPanel(view, ctx, stickerMap) {
  view.innerHTML = `
    <div class="subtabs icon-subtabs"><button type="button" class="is-active" data-icon-subtab="icons">圖示</button><button type="button" data-icon-subtab="stickers">貼紙</button></div>
    <div data-icon-section="icons">
      <section class="panel-section"><h3>優先順序 <small class="key-hint">Ctrl+1…9</small></h3><div class="feature-icon-grid" data-priority-grid></div></section>
      <section class="panel-section"><h3>進度</h3><div class="feature-icon-grid" data-progress-grid></div></section>
      <section class="panel-section"><h3>旗幟</h3><div class="feature-icon-grid" data-flag-grid></div></section>
      <section class="panel-section"><h3>表情</h3><div class="feature-icon-grid feature-icon-grid--emoji" data-emoji-grid></div></section>
      <section class="panel-section"><h3>符號</h3><div class="feature-icon-grid feature-icon-grid--emoji" data-symbol-grid></div></section>
    </div>
    <div data-icon-section="stickers" hidden>
      <label class="sticker-search"><span aria-hidden="true">⌕</span><input type="search" data-sticker-search placeholder="搜尋貼紙" autocomplete="off" aria-label="搜尋貼紙"></label>
      <div class="sticker-category-tabs" data-sticker-tabs role="tablist" aria-label="貼紙分類"></div>
      <div class="sticker-status" role="status">載入貼紙中…</div>
      <div class="sticker-browser" data-sticker-browser>
        <div class="sticker-grid" data-sticker-grid></div>
        <div class="sticker-empty" data-sticker-empty hidden>找不到符合的貼紙</div>
      </div>
    </div>`

  const addButton = (mount, category, value, label, content, useHtml = true) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'feature-icon-button'
    button.dataset.iconCategory = category
    button.dataset.iconValue = value
    button.title = label
    button.setAttribute('aria-label', label)
    if (useHtml) button.innerHTML = content
    else button.textContent = content
    mount.append(button)
  }
  PRIORITY_COLORS.forEach((_, index) => addButton(view.querySelector('[data-priority-grid]'), 'priority', String(index + 1), `優先順序 ${index + 1}`, createPrioritySvg(index + 1, 28)))
  PROGRESS_VALUES.forEach(value => addButton(view.querySelector('[data-progress-grid]'), 'progress', String(value), `進度 ${value}%`, createProgressSvg(value, 28)))
  FLAGS.forEach(([id]) => addButton(view.querySelector('[data-flag-grid]'), 'flag', id, `${id} 旗幟`, createFlagSvg(id, 28)))
  EMOJIS.forEach(value => addButton(view.querySelector('[data-emoji-grid]'), 'emoji', value, value, value, false))
  SYMBOLS.forEach(value => addButton(view.querySelector('[data-symbol-grid]'), 'symbol', value, value, value, false))
}

async function loadStickers(view, stickerMap, ctx) {
  const status = view.querySelector('.sticker-status')
  const tabs = view.querySelector('[data-sticker-tabs]')
  const grid = view.querySelector('[data-sticker-grid]')
  const empty = view.querySelector('[data-sticker-empty]')
  const search = view.querySelector('[data-sticker-search]')
  try {
    const response = await fetch('assets/stickers/manifest.json')
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const manifest = await response.json()
    const items = flattenStickerManifest(manifest)
    items.forEach(item => stickerMap.set(item.id, item))
    let activeCategory = 'all'

    const categoryButtons = [['all', '全部'], ...Object.keys(manifest).map(category => [category, STICKER_CATEGORY_LABELS[category] || category])]
    tabs.replaceChildren(...categoryButtons.map(([category, label]) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'sticker-category-tab'
      button.dataset.stickerCategory = category
      button.textContent = label
      button.setAttribute('role', 'tab')
      button.setAttribute('aria-selected', String(category === activeCategory))
      button.classList.toggle('is-active', category === activeCategory)
      return button
    }))

    const renderStickers = () => {
      const filtered = filterStickerManifest(manifest, { category: activeCategory, query: search.value })
      grid.replaceChildren(...filtered.map(item => {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'sticker-button'
        button.dataset.iconCategory = 'sticker'
        button.dataset.iconValue = item.id
        button.title = item.name
        const image = document.createElement('img')
        image.src = item.file
        image.alt = item.name
        const label = document.createElement('span')
        label.textContent = item.name
        button.append(image, label)
        return button
      }))
      empty.hidden = filtered.length > 0
      status.textContent = `顯示 ${filtered.length} / ${items.length} 張原創貼紙`
      refreshActiveIcons(view, ctx)
    }

    tabs.addEventListener('click', event => {
      const button = event.target.closest('[data-sticker-category]')
      if (!button) return
      activeCategory = button.dataset.stickerCategory
      tabs.querySelectorAll('[data-sticker-category]').forEach(tab => {
        const active = tab === button
        tab.classList.toggle('is-active', active)
        tab.setAttribute('aria-selected', String(active))
      })
      renderStickers()
    })
    search.addEventListener('input', renderStickers)
    renderStickers()
  } catch (error) {
    console.error('貼紙 manifest 載入失敗', error)
    status.textContent = '貼紙載入失敗'
    ctx.notify('貼紙清單載入失敗')
  }
}

export function applyIcon(ctx, category, value, stickerMap = new Map()) {
  const ids = ctx.selection.getSelectedIds()
  if (ids.length === 0) { ctx.notify('請先選取節點'); return false }
  if (category === 'sticker') {
    const sticker = stickerMap.get(value)
    if (!sticker) { ctx.notify('找不到這張貼紙'); return false }
    // 多選時不蓋掉照片（貼紙換貼紙照舊）；單選是指名要換，照舊
    const index = indexNodes(ctx.doc.root)
    const hasPhoto = id => {
      const image = index.get(id)?.node.image
      return Boolean(image?.src) && !isStickerImage(image)
    }
    const targets = ids.length > 1 ? ids.filter(id => !hasPhoto(id)) : ids
    const skipped = ids.length - targets.length
    const kept = skipped ? `${skipped} 個節點已有照片，沒有蓋掉` : ''
    const changed = ctx.manager.execute(attachStickersCommand(ctx.doc, targets, sticker))
    const done = changed ? `已附加「${sticker.name}」貼紙` : ''
    if (done || kept) ctx.notify([done, kept].filter(Boolean).join('，'))
    return changed
  }
  return ctx.manager.execute(setNodesIconCommand(ctx.doc, ids, category, value))
}

function refreshActiveIcons(view, ctx) {
  const node = findNode(ctx.doc.root, ctx.selection.primaryId)
  const icons = new Set(node?.icons || [])
  view.querySelectorAll('[data-icon-value]').forEach(button => {
    const active = button.dataset.iconCategory === 'sticker'
      ? node?.image?.stickerId === button.dataset.iconValue || node?.image?.src === button.querySelector('img')?.getAttribute('src')
      : icons.has(`${button.dataset.iconCategory}:${button.dataset.iconValue}`)
    button.classList.toggle('is-active', active)
    button.setAttribute('aria-pressed', String(active))
  })
}

// 換成同類的另一個（value），或拿掉（value 是 null）
export function replaceNodeIconCommand(doc, nodeId, token, value) {
  let previous = null
  return {
    description: value === null ? '移除圖示' : '更換圖示',
    affectedIds: [nodeId],
    do: () => {
      const node = findNode(doc.root, nodeId)
      if (!node?.icons?.includes(token)) return false
      const next = value === null ? null : `${token.split(':')[0]}:${value}`
      if (next === token) return false
      previous = structuredCloneSafe(node.icons)
      node.icons = node.icons.flatMap(item => item !== token ? (item === next ? [] : [item]) : next ? [next] : [])
      return true
    },
    undo: () => { findNode(doc.root, nodeId).icons = structuredCloneSafe(previous) }
  }
}

const ICON_CHOICES = {
  priority: () => PRIORITY_COLORS.map((_, index) => [String(index + 1), createPrioritySvg(index + 1, 22)]),
  progress: () => PROGRESS_VALUES.map(value => [String(value), createProgressSvg(value, 22)]),
  flag: () => FLAGS.map(([id]) => [id, createFlagSvg(id, 22)]),
  emoji: () => EMOJIS.map(value => [value, value]),
  symbol: () => SYMBOLS.map(value => [value, value])
}

// 點節點上的圖示：跳出更換／移除的小選單
function initializeIconMenu(ctx) {
  const menu = document.createElement('div')
  menu.className = 'icon-menu'
  menu.hidden = true
  menu.setAttribute('role', 'menu')
  menu.setAttribute('aria-label', '更換或移除圖示')
  document.body.append(menu)
  let target = null
  const close = () => { menu.hidden = true }

  const open = (icon, nodeId) => {
    const token = icon.dataset.iconToken
    const category = token.split(':')[0]
    target = { nodeId, token }
    const grid = document.createElement('div')
    grid.className = 'icon-menu__grid'
    grid.append(...ICON_CHOICES[category]().map(([value, content]) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.dataset.iconChoice = value
      button.innerHTML = content
      button.setAttribute('aria-label', `換成 ${value}`)
      button.classList.toggle('is-active', token === `${category}:${value}`)
      return button
    }))
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.className = 'icon-menu__remove is-danger'
    remove.textContent = '移除圖示'
    menu.replaceChildren(grid, remove)
    const at = icon.getBoundingClientRect()
    menu.hidden = false
    menu.style.left = '0px'
    menu.style.top = '0px'
    const rect = menu.getBoundingClientRect()
    menu.style.left = `${Math.max(8, Math.min(window.innerWidth - rect.width - 8, at.left))}px`
    const below = at.bottom + 6
    menu.style.top = `${Math.max(8, below + rect.height > window.innerHeight - 8 ? at.top - rect.height - 6 : below)}px`
  }

  ctx.elements.nodesLayer.addEventListener('click', event => {
    const icon = event.target.closest('[data-icon-token]')
    if (!icon || event.ctrlKey || event.metaKey || event.shiftKey) return
    // 正在指定關聯線目標、套格式刷、演示中：照原本的點節點
    if (ctx.elements.canvas.matches('.is-relation-picking, .is-format-painting') || document.body.matches('.is-presentation-mode, .is-multiselect')) return
    const nodeId = icon.closest('.mind-node').dataset.nodeId
    event.stopPropagation()
    ctx.selection.set([nodeId])
    open(ctx.elements.nodesLayer.querySelector(`[data-node-id="${cssEscape(nodeId)}"] [data-icon-token="${cssEscape(icon.dataset.iconToken)}"]`) || icon, nodeId)
  }, true)
  ctx.elements.nodesLayer.addEventListener('dblclick', event => {
    if (event.target.closest('[data-icon-token]')) event.stopPropagation()
  }, true)
  menu.addEventListener('click', event => {
    const button = event.target.closest('button')
    if (!button) return
    close()
    ctx.manager.execute(replaceNodeIconCommand(ctx.doc, target.nodeId, target.token, button.dataset.iconChoice ?? null))
  })
  window.addEventListener('pointerdown', event => { if (!menu.hidden && !menu.contains(event.target)) close() }, true)
  ctx.featureHandlers.escape.push(close)
  document.addEventListener('keydown', event => { if (event.key === 'Escape') close() })
}

function decorateNodeIcons({ doc, positions, nodesLayer, nodeLookup }, stickerMap) {
  for (const id of positions.keys()) {
    const node = nodeLookup?.get(id)?.node || findNode(doc.root, id)
    const element = nodesLayer.querySelector(`[data-node-id="${cssEscape(id)}"]`)
    if (!node || !element || !node.icons?.length) continue
    const strip = document.createElement('span')
    strip.className = 'node-icon-strip'
    for (const token of node.icons) {
      const separator = token.indexOf(':')
      if (separator < 1) continue
      const category = token.slice(0, separator)
      const value = token.slice(separator + 1)
      if (category === 'sticker') {
        const sticker = stickerMap.get(value)
        if (!sticker) continue
        const image = document.createElement('img')
        image.className = 'node-sticker'
        image.src = sticker.file
        image.alt = sticker.name
        image.title = sticker.name
        strip.append(image)
        continue
      }
      const icon = document.createElement('span')
      icon.className = 'node-inline-icon'
      if (category === 'priority') icon.innerHTML = createPrioritySvg(value, 20)
      else if (category === 'progress') icon.innerHTML = createProgressSvg(value, 20)
      else if (category === 'flag') icon.innerHTML = createFlagSvg(value, 20)
      else if (category === 'emoji' || category === 'symbol') icon.textContent = value
      else continue
      icon.dataset.iconToken = token
      icon.title = '點一下更換或移除'
      strip.append(icon)
    }
    if (!strip.childElementCount) continue
    // 圖示排在文字左邊：左邊讓出位置
    const padding = parseFloat(element.style.paddingLeft) || 0
    strip.style.left = `${padding}px`
    element.style.paddingLeft = `${padding + iconStripSize(node).w}px`
    element.append(strip)
  }
}

function cssEscape(value) { return globalThis.CSS?.escape ? CSS.escape(value) : String(value).replace(/[^\w-]/g, '\\$&') }
function normalizeStickerSearch(value) { return String(value || '').normalize('NFKC').trim().toLocaleLowerCase('zh-TW') }
function cloneOptional(value) { return value === undefined ? undefined : structuredCloneSafe(value) }
function isStickerImage(image) { return /^assets\/stickers\/[a-z0-9-]+\/[a-z0-9-]+\.svg(?:[?#].*)?$/iu.test(String(image?.src || '')) }
function clampStickerSize(value, min, max, fallback) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback
}
