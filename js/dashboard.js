/** 首頁文件庫：視圖切換、卡片操作、全文搜尋與範本建立。 */
import { installImeGuard } from './ime.js'
import {
  DOC_KEY_PREFIX,
  createDocument,
  createDocumentThumbnail,
  getDocumentMeta,
  listDocuments,
  listTrashedDocuments,
  loadDocument
} from './store.js'
import { batchText, documentActions, failureText, runBatch } from './document-actions.mjs'
import { searchDocuments } from './search.js'
import { blankDocument } from './editor/new-map.mjs'
import {
  createDocumentFromTemplate,
  MIND_FLOW_TEMPLATES,
  TEMPLATE_CATEGORIES
} from './templates.js'
import { createId } from './editor/model.js'
import { documentToSvg } from './io/export.js'
import {
  importNativeFile,
  importDocumentMarkdown,
  importDocumentTxt,
  importTextFile
} from './io/import.js'
import { ImportError, LIMITS, READERS, importForeignFile } from './io/formats/index.js'
import { checkTextSize } from './io/formats/common.js'
import { GUESS_NOTICE } from './io/decode.js'
import { saveImportReport } from './editor/importreport.js'
import { spreadFlagKey } from './editor/spread-maps.js'
import { getMobileSyncApi, initializeSyncSettings } from './settings.js'
import { initializeMobileApp } from './mobile-app.mjs'
import { initMobileChrome } from './editor/mobilechrome.js'

const elements = {
  heading: document.querySelector('#view-heading'),
  eyebrow: document.querySelector('#view-eyebrow'),
  description: document.querySelector('#view-description'),
  count: document.querySelector('#view-count'),
  documentGrid: document.querySelector('#document-grid'),
  documentsView: document.querySelector('#documents-view'),
  templatesView: document.querySelector('#templates-view'),
  templateCategories: document.querySelector('#template-categories'),
  templateGrid: document.querySelector('#template-grid'),
  emptyState: document.querySelector('#empty-state'),
  emptyTitle: document.querySelector('#empty-state-title'),
  emptyText: document.querySelector('#empty-state-text'),
  emptyAction: document.querySelector('#empty-state-action'),
  search: document.querySelector('#global-search-input'),
  clearSearch: document.querySelector('#clear-search'),
  favoritesCount: document.querySelector('#favorites-count'),
  trashCount: document.querySelector('#trash-count'),
  confirmDialog: document.querySelector('#confirm-dialog'),
  confirmMessage: document.querySelector('#confirm-dialog-message'),
  confirmTitle: document.querySelector('#confirm-dialog-title'),
  confirmButton: document.querySelector('#confirm-delete'),
  toast: document.querySelector('#dashboard-toast')
}

const viewCopy = {
  recent: ['你的工作空間', '最近編輯', '快速接續最近的思考。'],
  documents: ['個人文件庫', '我的心智圖', '所有想法都在這裡。'],
  favorites: ['個人文件庫', '我的收藏', '把最常使用的心智圖放在手邊。'],
  trash: ['文件管理', '資源回收筒', '可還原文件，或永久清除不再需要的內容。'],
  templates: ['靈感起點', '範本庫', '8 類原創繁中範本，選一張立即開始。']
}

const state = {
  view: 'recent',
  categoryId: 'all',
  query: '',
  pendingDeleteId: null,
  // 清空回收筒問的那幾份，是當下看到的那幾列
  pendingEmpty: null,
  toastTimer: null,
  searchTimer: null,
  renderedQuery: '',
  activeResult: 0,
  selecting: false,
  selected: new Set(),
  forgetPlace: false
}

// 從文件回來要停在原本的地方：只記在這個分頁，重開 App 還是從最近編輯開始
const PLACE_KEY = 'mindflow.dashboard.place'
const SORT_KEY = 'mindflow.dashboard.sort'
const SORTS = [['newest', '最近更新在前'], ['oldest', '最早更新在前'], ['name', '名稱 A 到 Z'], ['name-desc', '名稱 Z 到 A']]
const byName = new Intl.Collator('zh-Hant', { numeric: true })

const previewCache = new Map()
// 正在處理的文件：連按兩下只做一次
const working = new Set()
const syncSettings = initializeSyncSettings({
  trigger: document.querySelector('#settings-button'),
  statusHost: document.querySelector('.dashboard-sidebar')
})

ensurePhaseCStyles()
initializeImportEntry()
initMobileChrome()
const header = initializeListTools()
bindEvents()
const place = readPlace()
render()
restoreScroll(place)
initializeMobileApp({
  page: 'dashboard',
  getSyncApi: getMobileSyncApi,
  onBack() {
    // 返回鍵先收抽屜、卡片選單、搜尋、其他分類，回到最近編輯後再按才是離開 App
    if (document.body.classList.contains('is-dashboard-drawer-open')) {
      document.querySelector('.dashboard-drawer-backdrop').click()
      return true
    }
    if (document.querySelector('.card-menu[open]')) {
      closeCardMenus()
      return true
    }
    if (state.selecting) {
      stopSelecting()
      return true
    }
    if (!elements.search.value && state.view !== 'recent') {
      state.view = 'recent'
      render()
      return true
    }
    if (!elements.search.value) return false
    state.query = ''
    elements.search.value = ''
    elements.clearSearch.hidden = true
    elements.search.blur()
    render()
    return true
  }
})

function bindEvents() {
  document.querySelector('#create-document').addEventListener('click', createBlankDocument)
  elements.emptyAction.addEventListener('click', createBlankDocument)
  window.addEventListener('mindflow:sync-applied', () => {
    // 同步引擎已原子套用 localStorage；首頁只需重讀 store 並刷新顯示，不保留舊快取。
    previewCache.clear()
    render()
    void syncSettings.refresh()
  })

  document.querySelectorAll('[data-view-target]').forEach(button => {
    button.addEventListener('click', () => {
      state.view = button.dataset.viewTarget
      state.selecting = false
      state.query = ''
      elements.search.value = ''
      elements.clearSearch.hidden = true
      render()
      document.querySelector('#main-content').focus({ preventScroll: true })
    })
  })

  elements.search.addEventListener('input', () => {
    window.clearTimeout(state.searchTimer)
    state.query = elements.search.value.trim()
    state.selecting = false
    elements.clearSearch.hidden = !state.query
    state.searchTimer = window.setTimeout(render, 140)
  })
  installImeGuard(window)
  elements.search.addEventListener('keydown', event => {
    if (event.key === 'Escape' && elements.search.value) clearSearch()
    else if (['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key) && elements.search.value.trim()) {
      event.preventDefault()
      // 打完字馬上按：清單還沒換，先換好才選得對
      window.clearTimeout(state.searchTimer)
      state.query = elements.search.value.trim()
      elements.clearSearch.hidden = false
      if (state.query !== state.renderedQuery) {
        render()
        if (event.key !== 'Enter') return
      }
      const results = elements.documentGrid.querySelectorAll('.search-result__open')
      if (event.key === 'Enter') results[state.activeResult]?.click()
      else markActiveResult(state.activeResult + (event.key === 'ArrowDown' ? 1 : -1))
    }
  })
  elements.clearSearch.addEventListener('click', clearSearch)

  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented) return
    const menu = document.querySelector('.card-menu[open]')
    if (menu) {
      event.preventDefault()
      menu.open = false
      menu.querySelector('summary').focus()
    } else if (state.selecting && !document.querySelector('dialog[open]')) {
      event.preventDefault()
      stopSelecting()
    }
  })
  elements.documentGrid.addEventListener('click', toggleFromClick, true)
  window.addEventListener('pagehide', savePlace)
  document.querySelector('.brand-lockup')?.addEventListener('click', () => {
    state.forgetPlace = true
    try { sessionStorage.removeItem(PLACE_KEY) } catch { /* 記不了就算了 */ }
  })

  document.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault()
      elements.search.focus()
      elements.search.select()
    }
  })
  document.addEventListener('pointerdown', event => {
    if (!event.target.closest('.card-menu')) closeCardMenus()
  })

  elements.confirmDialog.addEventListener('close', () => {
    const { pendingDeleteId: id, pendingEmpty: rows } = state
    state.pendingDeleteId = null
    state.pendingEmpty = null
    if (elements.confirmDialog.returnValue !== 'confirm') return
    if (rows) void emptyTrash(rows)
    else if (id) void deleteForever(id)
  })
}

/** 對一份文件做一件事：真的做了才說做好了（照正式版看回傳值）；寫不進去就說清楚。 */
async function perform(id, name, action, done = null, undo = null) {
  if (working.has(id)) return
  working.add(id)
  try {
    if (await action() && done) showToast(done, undo)
  } catch (error) {
    console.error(`MindFlow：${name}沒有成功`, error)
    showToast(failureText(name, error))
  } finally {
    working.delete(id)
    render()
  }
}

const trashOne = meta => perform(meta.id, '移到回收筒', () => documentActions.trash(meta.id), `「${meta.title}」已移到回收筒。`,
  () => void perform(meta.id, '復原', () => documentActions.restore(meta.id), '文件已還原。'))

/** 一次做好幾份：逐份寫，某一份寫不進去就停，說清楚做了幾份。 */
async function performMany(ids, name, action, done, undo = null) {
  const result = await runBatch(ids, action, { busy: working })
  render()
  showToast(batchText(name, result, done), undo && result.finished.length ? () => undo(result.finished) : null)
}

const deleteForever = id => perform(id, '永久刪除', () => documentActions.deleteForever(id), '文件已永久刪除。')

/** 清空回收筒：一份一份永久刪。按下去之前被同步或別的分頁還原、改過的不刪；寫不進去就停，講清楚刪了幾份。 */
function emptyTrash(rows) {
  const seen = new Map(rows.map(meta => [meta.id, meta]))
  const untouched = ({ id, deletedAt, updatedAt }) => listTrashedDocuments().some(row => row.id === id && row.deletedAt === deletedAt && row.updatedAt === updatedAt)
  return performMany([...seen.keys()], '永久刪除', async id => untouched(seen.get(id)) && documentActions.deleteForever(id), count => `已永久刪除 ${count} 份文件。`)
}

function confirmEmptyTrash() {
  const rows = listTrashedDocuments()
  if (!rows.length) return
  state.pendingDeleteId = null
  state.pendingEmpty = rows
  elements.confirmTitle.textContent = '清空回收筒？'
  elements.confirmMessage.textContent = `回收筒裡的 ${rows.length} 份文件會永久刪除，刪了拿不回來。`
  elements.confirmButton.textContent = `永久刪除 ${rows.length} 份`
  elements.confirmDialog.returnValue = ''
  elements.confirmDialog.showModal()
}

function render() {
  updateNavigationCounts()
  updateActiveNavigation()
  document.body.classList.toggle('is-searching', Boolean(state.query))
  if (state.query !== state.renderedQuery) state.activeResult = 0
  state.renderedQuery = state.query
  header.update()
  if (state.query) {
    renderSearchResults()
    return
  }
  if (state.view === 'templates') {
    renderTemplates()
    return
  }
  renderDocumentView()
}

function renderDocumentView() {
  setViewCopy(state.view)
  elements.documentsView.hidden = false
  elements.templatesView.hidden = true

  const documents = state.view === 'trash'
    ? listTrashedDocuments()
    : sortDocuments(listDocuments({ favoritesOnly: state.view === 'favorites' }))
  const visibleDocuments = state.view === 'recent' ? documents.slice(0, 12) : documents
  const cards = visibleDocuments.map(meta => createDocumentCard(meta, state.view === 'trash'))
  if (state.selecting) {
    state.selected = new Set(visibleDocuments.map(meta => meta.id).filter(id => state.selected.has(id)))
    cards.forEach(makeSelectable)
  } else if (state.view === 'documents' || state.view === 'recent') cards.unshift(createNewDocumentCard())
  elements.documentGrid.className = state.selecting ? 'document-grid is-selecting' : 'document-grid'
  elements.documentGrid.replaceChildren(...cards)
  elements.count.textContent = `${visibleDocuments.length} 份文件`

  const isEmpty = visibleDocuments.length === 0 && state.view !== 'documents' && state.view !== 'recent'
  elements.emptyState.hidden = !isEmpty
  elements.documentGrid.hidden = isEmpty
  if (isEmpty) setEmptyCopy(state.view)
}

function renderSearchResults() {
  const results = searchDocuments(state.query)
  elements.documentsView.hidden = false
  elements.templatesView.hidden = true
  elements.heading.textContent = `「${state.query}」的搜尋結果`
  elements.eyebrow.textContent = '跨文件全文檢索'
  elements.description.textContent = '同時搜尋文件標題與所有節點文字。'
  elements.count.textContent = `${results.length} 份文件`
  elements.documentGrid.className = 'search-results'
  elements.documentGrid.replaceChildren(...results.map(createSearchResult))
  elements.documentGrid.hidden = results.length === 0
  markActiveResult(state.activeResult)
  elements.emptyState.hidden = results.length !== 0
  if (results.length === 0) {
    elements.emptyTitle.textContent = '找不到符合內容'
    elements.emptyText.textContent = '換個關鍵字，或縮短搜尋詞再試一次。'
    elements.emptyAction.hidden = true
  }
}

function renderTemplates() {
  setViewCopy('templates')
  elements.documentsView.hidden = true
  elements.templatesView.hidden = false
  renderTemplateCategories()
  const selected = state.categoryId === 'all'
    ? MIND_FLOW_TEMPLATES
    : MIND_FLOW_TEMPLATES.filter(item => item.categoryId === state.categoryId)
  elements.templateGrid.replaceChildren(...selected.map(createTemplateCard))
  elements.count.textContent = `${selected.length} 個範本`
}

function renderTemplateCategories() {
  const categories = [{ id: 'all', name: '全部範本' }, ...TEMPLATE_CATEGORIES]
  elements.templateCategories.replaceChildren(...categories.map(category => {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = category.name
    button.setAttribute('aria-pressed', String(state.categoryId === category.id))
    button.addEventListener('click', () => {
      state.categoryId = category.id
      renderTemplates()
    })
    return button
  }))
}

function createNewDocumentCard() {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'new-document-card'
  button.setAttribute('aria-label', '新增空白心智圖')
  button.append(createIcon('plus'), document.createTextNode('新增空白心智圖'))
  button.addEventListener('click', createBlankDocument)
  return button
}

function createDocumentCard(meta, inTrash = false) {
  const card = document.createElement('article')
  card.className = 'document-card'
  card.dataset.documentId = meta.id

  const preview = document.createElement('div')
  preview.className = 'document-card__preview'
  preview.append(createThumbnailImage(resolveDocumentThumbnail(meta), `${meta.title} 心智圖縮圖`))

  if (!inTrash) preview.append(createFavoriteButton(meta))

  const body = document.createElement('div')
  body.className = 'document-card__body'
  const titleRow = document.createElement('div')
  titleRow.className = 'document-card__title-row'
  const title = document.createElement('h2')
  title.className = 'document-card__title'
  if (inTrash) {
    // 回收筒只允許還原或永久刪除，避免直接開啟後存檔造成狀態含糊。
    title.textContent = meta.title
    title.title = meta.title
  } else {
    const titleButton = document.createElement('button')
    titleButton.type = 'button'
    titleButton.className = 'document-title-button'
    titleButton.textContent = meta.title
    titleButton.title = `開啟「${meta.title}」`
    titleButton.addEventListener('click', () => openDocument(meta.id))
    title.append(titleButton)
  }
  titleRow.append(title)

  if (inTrash) {
    const spacer = document.createElement('span')
    spacer.setAttribute('aria-hidden', 'true')
    titleRow.append(spacer)
  } else {
    titleRow.append(createCardMenu(meta, card, title))
    openCardOnClick(card, meta.id)
    card.addEventListener('keydown', event => {
      if (state.selecting || event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
      if (event.target.closest('input') || !['Delete', 'F2'].includes(event.key)) return
      event.preventDefault()
      closeCardMenus()
      if (event.key === 'F2') return beginInlineRename(meta, card, title, card.querySelector('.card-menu'))
      const index = [...elements.documentGrid.querySelectorAll('.document-title-button')].indexOf(card.querySelector('.document-title-button'))
      void trashOne(meta).then(() => {
        const rest = elements.documentGrid.querySelectorAll('.document-title-button')
        ;(rest[Math.min(index, rest.length - 1)] || elements.documentGrid.querySelector('.new-document-card'))?.focus()
      })
    })
    card.addEventListener('contextmenu', event => {
      if (event.target.closest('button, input, summary')) return
      event.preventDefault()
      if (state.selecting) return
      closeCardMenus()
      card.querySelector('.card-menu').open = true
    })
  }

  const time = document.createElement('p')
  time.className = 'document-card__time'
  time.textContent = inTrash
    ? `刪除於 ${formatDateTime(meta.deletedAt)}`
    : `更新於 ${formatDateTime(meta.updatedAt)}`
  body.append(titleRow, time)

  if (inTrash) body.append(createTrashActions(meta))
  card.append(preview, body)
  return card
}

// 整張卡片可點開；卡片上的按鈕、選單、改名欄照原本的。開著選單時點卡片只是關選單。
function openCardOnClick(card, documentId) {
  let menuWasOpen = false
  card.addEventListener('pointerdown', () => { menuWasOpen = Boolean(document.querySelector('.card-menu[open]')) }, true)
  card.addEventListener('click', event => {
    const skip = menuWasOpen || event.defaultPrevented
      || event.target.closest('button, a, input, summary, .card-menu, form')
      || String(window.getSelection?.() || '')
    menuWasOpen = false
    if (!skip) openDocument(documentId)
  })
}

function createFavoriteButton(meta) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'favorite-toggle'
  button.setAttribute('aria-pressed', String(meta.favorite))
  button.setAttribute('aria-label', meta.favorite ? `取消收藏「${meta.title}」` : `收藏「${meta.title}」`)
  button.append(createIcon('star'))
  button.addEventListener('click', () => {
    const favorite = !meta.favorite
    void perform(meta.id, favorite ? '加入收藏' : '取消收藏', () => documentActions.favorite(meta.id, favorite), favorite ? '已加入收藏。' : '已從收藏移除。')
  })
  return button
}

function createCardMenu(meta, card, titleContainer) {
  const details = document.createElement('details')
  details.className = 'card-menu'
  const summary = document.createElement('summary')
  summary.setAttribute('aria-label', `${meta.title} 更多操作`)
  summary.append(createIcon('more'))
  const popover = document.createElement('div')
  popover.className = 'card-menu__popover'
  popover.append(
    menuButton('開啟', () => openDocument(meta.id)),
    menuButton('重新命名', () => beginInlineRename(meta, card, titleContainer, details)),
    menuButton('建立副本', () => perform(meta.id, '建立副本', () => documentActions.duplicate(meta.id), '已建立文件副本。')),
    menuButton(meta.favorite ? '取消收藏' : '加入收藏', () => perform(meta.id, meta.favorite ? '取消收藏' : '加入收藏', () => documentActions.favorite(meta.id, !meta.favorite))),
    menuButton('移到回收筒', () => trashOne(meta), 'danger-menu-item')
  )
  details.append(summary, popover)
  details.addEventListener('toggle', () => { if (details.open) placeCardMenu(summary, popover) })
  return details
}

// 下面放不下就往上開；上下都放不下就挑大的那邊、裡面捲
function placeCardMenu(summary, popover) {
  popover.classList.remove('is-up')
  popover.style.maxHeight = ''
  const anchor = summary.getBoundingClientRect()
  const height = popover.offsetHeight
  const below = window.innerHeight - anchor.bottom - 8
  if (height <= below) return
  const above = anchor.top - 8
  if (above > below) popover.classList.add('is-up')
  if (height > Math.max(above, below)) popover.style.maxHeight = `${Math.max(above, below)}px`
}

function createTrashActions(meta) {
  const actions = document.createElement('div')
  actions.className = 'trash-actions'
  const restore = document.createElement('button')
  restore.type = 'button'
  restore.textContent = '還原'
  restore.addEventListener('click', () => perform(meta.id, '還原', () => documentActions.restore(meta.id), '文件已還原。'))
  const remove = document.createElement('button')
  remove.type = 'button'
  remove.className = 'permanent-delete'
  remove.textContent = '永久刪除'
  remove.addEventListener('click', () => confirmPermanentDelete(meta))
  actions.append(restore, remove)
  return actions
}

function createTemplateCard(template) {
  const card = document.createElement('article')
  card.className = 'template-card'
  const preview = document.createElement('button')
  preview.type = 'button'
  preview.className = 'template-card__preview'
  preview.setAttribute('aria-label', `放大預覽「${template.title}」`)
  preview.addEventListener('click', () => openTemplatePreview(template))
  let thumbnail = previewCache.get(template.id)
  if (!thumbnail) {
    thumbnail = createDocumentThumbnail(createDocumentFromTemplate(template.id))
    previewCache.set(template.id, thumbnail)
  }
  preview.append(createThumbnailImage(thumbnail, `${template.title}範本預覽`))

  const body = document.createElement('div')
  body.className = 'template-card__body'
  const category = document.createElement('span')
  category.className = 'template-card__category'
  category.textContent = TEMPLATE_CATEGORIES.find(item => item.id === template.categoryId)?.name || '範本'
  const title = document.createElement('h2')
  title.className = 'template-card__title'
  title.textContent = template.title
  const description = document.createElement('p')
  description.className = 'template-card__description'
  description.textContent = template.description
  const use = document.createElement('button')
  use.type = 'button'
  use.className = 'template-use-button'
  use.textContent = '使用此範本'
  use.addEventListener('click', () => {
    createAndOpen(createDocumentFromTemplate(template.id))
  })
  body.append(category, title, description, use)
  card.append(preview, body)
  return card
}

function createSearchResult(result) {
  const card = document.createElement('article')
  card.className = 'search-result'
  const preview = document.createElement('div')
  preview.className = 'search-result__preview'
  preview.append(createThumbnailImage(resolveDocumentThumbnail({
    id: result.documentId,
    thumbnail: result.thumbnail
  }), `${result.title}縮圖`))
  const body = document.createElement('div')
  const header = document.createElement('div')
  header.className = 'search-result__header'
  const open = document.createElement('button')
  open.type = 'button'
  open.className = 'search-result__open'
  open.textContent = result.title
  open.addEventListener('click', () => openDocument(result.documentId))
  header.append(open)
  if (result.titleMatch) {
    const badge = document.createElement('span')
    badge.className = 'search-result__badge'
    badge.textContent = '標題命中'
    header.append(badge)
  }
  body.append(header)
  if (result.matches.length) {
    const list = document.createElement('ul')
    list.className = 'search-match-list'
    result.matches.forEach(match => {
      const item = document.createElement('li')
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = match.pathText
      button.title = match.pathText
      button.addEventListener('click', () => openDocument(result.documentId, match.nodeId))
      item.append(button)
      list.append(item)
    })
    body.append(list)
  }
  card.append(preview, body)
  return card
}

function menuButton(label, handler, className = '') {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = className
  button.textContent = label
  button.addEventListener('click', handler)
  return button
}

function beginInlineRename(meta, card, titleContainer, details) {
  details.open = false
  const previous = titleContainer.firstElementChild
  const input = document.createElement('input')
  input.className = 'inline-rename'
  input.value = meta.title
  input.setAttribute('aria-label', `重新命名「${meta.title}」`)
  titleContainer.replaceChildren(input)
  input.focus()
  input.select()
  let settled = false
  // byKey：用鍵盤改完，焦點回到這張卡；點別的地方結束就不搶焦點
  const finish = async (commit, byKey = false) => {
    if (settled) return
    settled = true
    const nextTitle = input.value.trim()
    if (commit && nextTitle && nextTitle !== meta.title) await perform(meta.id, '改名', () => documentActions.rename(meta.id, nextTitle))
    else render()
    if (byKey) elements.documentGrid.querySelector(`[data-document-id="${CSS.escape(meta.id)}"] .document-title-button`)?.focus()
  }
  input.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== 'Escape') return
    event.preventDefault()
    void finish(event.key === 'Enter', true)
  })
  input.addEventListener('blur', () => void finish(true))
  card.scrollIntoView({ block: 'nearest' })
  void previous
}

function confirmPermanentDelete(meta) {
  state.pendingDeleteId = meta.id
  state.pendingEmpty = null
  elements.confirmTitle.textContent = '永久刪除文件？'
  elements.confirmButton.textContent = '永久刪除'
  elements.confirmMessage.textContent = `「${meta.title}」與其中所有節點將永久刪除，此操作無法復原。`
  if (typeof elements.confirmDialog.showModal === 'function') {
    // 保險：上一次按的「永久刪除」先清掉，這次按 Esc 關掉才不會被當成確定（目前的 Chromium 自己會清）
    elements.confirmDialog.returnValue = ''
    elements.confirmDialog.showModal()
  } else if (window.confirm(elements.confirmMessage.textContent)) {
    state.pendingDeleteId = null
    void deleteForever(meta.id)
  }
}

function clearSearch() {
  state.query = ''
  elements.search.value = ''
  elements.clearSearch.hidden = true
  elements.search.focus()
  render()
}

/**
 * 建立新文件。有寫不進去的地方會丟例外，但內容和清單可能都已經寫好了（例如只差版本紀錄）：那就是有建立。
 * 清單沒寫成的話把剛放進去的內容拿掉，說「沒有建立」才是真的。
 */
function createStored(source) {
  try {
    return createDocument(source)
  } catch (error) {
    if (getDocumentMeta(source.id)) return source
    localStorage.removeItem(`${DOC_KEY_PREFIX}${source.id}`)
    throw error
  }
}

/** 建好才打開；這台裝置寫不進去就留在首頁說清楚。 */
function createAndOpen(source = blankDocument()) {
  try {
    openDocument(createStored(source).id)
  } catch (error) {
    console.error('MindFlow：新的心智圖沒有建立', error)
    showToast(error?.name === 'QuotaExceededError' ? '這台裝置的空間滿了，新的心智圖沒有建立。' : '這台裝置現在寫不進去，新的心智圖沒有建立。')
    render()
  }
}

function createBlankDocument() { createAndOpen() }

function initializeImportEntry() {
  const createButton = document.querySelector('#create-document')
  if (!createButton || document.querySelector('[data-dashboard-import]')) return

  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'sidebar-import'
  button.dataset.dashboardImport = 'true'
  button.append(createIcon('upload'), document.createTextNode('匯入'))

  const input = document.createElement('input')
  input.type = 'file'
  input.accept = ['.mindflow', '.json', '.txt', '.md', ...Object.keys(READERS), 'application/json', 'text/plain', 'text/markdown'].join(',')
  input.hidden = true
  input.setAttribute('aria-hidden', 'true')
  button.addEventListener('click', () => input.click())
  const importFile = async file => {
    try {
      const imported = await readDashboardImport(file)
      const now = new Date().toISOString()
      // 匯入永遠建立新文件，避免相同 doc id 無提示覆蓋現有內容。
      imported.id = createId('doc')
      imported.createdAt = now
      imported.updatedAt = now
      const { dropped = [], notice, own } = imported
      delete imported.dropped
      delete imported.notice
      delete imported.own
      const doc = createStored(imported)
      // 認不出是自己匯出的檔，一律當成別家的
      // 說明存不進去就跟著網址走
      let carried = null
      if (!own) {
        if (!saveImportReport(doc.id, { dropped, notice })) carried = { imported: String(dropped.length), ...(notice?.includes(GUESS_NOTICE) ? { guessed: '1' } : {}) }
        try {
          localStorage.setItem(spreadFlagKey(doc.id), '1')
        } catch {
          // 空間滿了就不推開，匯入本身照樣成功
        }
      }
      openDocument(doc.id, '', carried)
    } catch (error) {
      console.error('MindFlow 匯入失敗', error)
      const message = importFailureMessage(file.name, error)
      // 長的訊息是要照著做的步驟，多留一下
      showToast(message, null, message.length > 60 ? 12_000 : undefined)
      return message
    }
  }
  // 電腦版雙擊 .mindflow 檔：主程式讀好內容交進來，跟手動匯入走同一條路
  let stuck = 0
  window.__mindflowOpenFile = async ({ name, text }) => {
    if (document.querySelector('dialog[open], .inline-rename')) return { ok: false, message: `「${name}」先沒有打開：首頁有東西還沒弄完。先按完或關掉，再雙擊一次。` }
    // 匯入完就換頁，從這裡開始打的字留不住，先不收
    window.clearTimeout(stuck)
    document.body.inert = true
    document.activeElement?.blur()
    const release = () => { document.body.inert = false }
    window.addEventListener('pagehide', release, { once: true })
    const message = await importFile(new File([text], name))
    if (message) {
      release()
      return { ok: false, message }
    }
    // 匯入好了卻一直沒換成頁：首頁不能一直鎖著。先取消換頁才放開，放開之後就不會再自己換走
    stuck = window.setTimeout(() => { window.stop(); release() }, 15_000)
    return { ok: true }
  }
  input.addEventListener('change', () => {
    const file = input.files?.[0]
    input.value = ''
    if (file) void importFile(file)
  })
  // 拖檔進首頁＝匯入；一律擋掉預設行為，免得瀏覽器直接把檔案打開
  const carriesFiles = event => Array.from(event.dataTransfer?.types || []).includes('Files')
  // 拖檔案進來時看得出可以放；離開、放下、按 Esc 都收掉
  const dropHint = document.createElement('div')
  dropHint.className = 'drop-import-hint'
  dropHint.textContent = '放開就匯入'
  dropHint.hidden = true
  document.body.append(dropHint)
  let hintTimer = 0
  const hideDropHint = () => { window.clearTimeout(hintTimer); dropHint.hidden = true }
  window.addEventListener('dragover', event => {
    if (!carriesFiles(event)) return
    event.preventDefault()
    dropHint.hidden = false
    // 拖著檔案時這個事件一直來；沒再來＝拖走了或取消了（有時收不到 dragleave）
    window.clearTimeout(hintTimer)
    hintTimer = window.setTimeout(hideDropHint, 600)
  })
  // relatedTarget 空的＝離開整個視窗；在頁面裡換元素不算
  window.addEventListener('dragleave', event => { if (!event.relatedTarget) hideDropHint() })
  window.addEventListener('dragend', hideDropHint)
  window.addEventListener('drop', event => {
    hideDropHint()
    if (!carriesFiles(event)) return
    event.preventDefault()
    const file = event.dataTransfer.files[0]
    if (file) void importFile(file)
  })

  createButton.insertAdjacentElement('afterend', button)
  document.body.append(input)
}

async function readDashboardImport(file) {
  if (file.size > LIMITS.fileBytes) throw new ImportError(`檔案超過 ${LIMITS.fileBytes / 1048576} MB，太大了`)
  const extension = file.name.slice(file.name.lastIndexOf('.')).toLowerCase()
  checkTextSize(extension, file.size)
  if (extension === '.txt' || extension === '.md') return importTextFile(extension, new Uint8Array(await file.arrayBuffer()), file.name)
  if (!Object.hasOwn(READERS, extension)) return parseDashboardImport(file.name, await file.text())
  return importForeignFile(extension, new Uint8Array(await file.arrayBuffer()), file.name)
}

function importFailureMessage(name, error) {
  const reason = error?.name === 'QuotaExceededError' ? '儲存空間不夠放這個檔（通常是圖片太多或太大）'
    : error instanceof SyntaxError ? '檔案壞掉了：內容不是完整的資料'
      : error instanceof ImportError || error instanceof TypeError ? error.message
        : `讀檔時出錯（${error?.message || error}）`
  return `「${name}」沒有匯入：${reason}`
}

export function parseDashboardImport(filename, source) {
  const name = String(filename || '').trim()
  const extension = name.includes('.') ? name.slice(name.lastIndexOf('.')).toLowerCase() : ''
  if (extension === '.mindflow' || extension === '.json') return importNativeFile(extension, source)
  if (extension === '.txt') return importDocumentTxt(source)
  if (extension === '.md') return importDocumentMarkdown(source)
  throw new TypeError('只支援 .mindflow、.json、.txt、.md、.xmind、.mm、.opml、.docx')
}

function openDocument(id, nodeId = '', extra = null) {
  savePlace()
  const params = new URLSearchParams({ id, ...extra })
  if (nodeId) params.set('focus', nodeId)
  window.location.href = `editor.html?${params}`
}

function setViewCopy(view) {
  const [eyebrow, heading, description] = viewCopy[view] || viewCopy.recent
  elements.eyebrow.textContent = eyebrow
  elements.heading.textContent = heading
  elements.description.textContent = description
  elements.emptyAction.hidden = false
}

function setEmptyCopy(view) {
  if (view === 'favorites') {
    elements.emptyTitle.textContent = '還沒有收藏'
    elements.emptyText.textContent = '在文件卡片上點擊星號，就能快速收進這裡。'
    elements.emptyAction.hidden = true
  } else if (view === 'trash') {
    elements.emptyTitle.textContent = '回收筒是空的'
    elements.emptyText.textContent = '移除的文件會保留在這裡，直到你永久刪除。'
    elements.emptyAction.hidden = true
  }
}

function updateNavigationCounts() {
  elements.favoritesCount.textContent = String(listDocuments({ favoritesOnly: true }).length)
  elements.trashCount.textContent = String(listTrashedDocuments().length)
}

function updateActiveNavigation() {
  document.querySelectorAll('[data-view-target]').forEach(button => {
    if (button.closest('.sidebar-nav')) {
      if (!state.query && button.dataset.viewTarget === state.view) button.setAttribute('aria-current', 'page')
      else button.removeAttribute('aria-current')
    }
  })
}

function createThumbnailImage(svg, alt) {
  const image = document.createElement('img')
  image.alt = alt
  image.width = 360
  image.height = 202
  const safeSvg = typeof svg === 'string' && svg.trim().startsWith('<svg')
    ? svg
    : '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 202"><rect width="360" height="202" rx="16" fill="#fbfaf8"/><path d="M90 101h180" stroke="#e6ddd6" stroke-width="3"/><circle cx="180" cy="101" r="28" fill="#f17e2e" opacity=".9"/></svg>'
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(safeSvg)}`
  return image
}

function resolveDocumentThumbnail(meta) {
  if (typeof meta.thumbnail === 'string' && meta.thumbnail.trim().startsWith('<svg')) return meta.thumbnail
  const doc = loadDocument(meta.id)
  return doc ? createDocumentThumbnail(doc) : ''
}

function createIcon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  const paths = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9z"/>',
    more: '<circle cx="5" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1" fill="currentColor" stroke="none"/>',
    upload: '<path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5M5 14v5h14v-5"/>'
  }
  svg.innerHTML = paths[name] || paths.plus
  return svg
}

function formatDateTime(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '未知時間'
  const now = new Date()
  const sameDay = date.toDateString() === now.toDateString()
  if (sameDay) return `今天 ${new Intl.DateTimeFormat('zh-TW', { hour: '2-digit', minute: '2-digit' }).format(date)}`
  return new Intl.DateTimeFormat('zh-TW', { year: 'numeric', month: 'short', day: 'numeric' }).format(date)
}

function closeCardMenus() {
  document.querySelectorAll('.card-menu[open]').forEach(menu => { menu.open = false })
}

function showToast(message, undo = null, duration = undo ? 8000 : 3200) {
  window.clearTimeout(state.toastTimer)
  elements.toast.textContent = message
  if (undo) {
    const button = menuButton('復原', () => {
      elements.toast.hidden = true
      undo()
    })
    elements.toast.append(button)
  }
  elements.toast.hidden = false
  state.toastTimer = window.setTimeout(() => { elements.toast.hidden = true }, duration)
}

function markActiveResult(index) {
  const results = [...elements.documentGrid.querySelectorAll('.search-result')]
  state.activeResult = Math.max(0, Math.min(results.length - 1, index))
  results.forEach((result, at) => result.classList.toggle('is-active', at === state.activeResult))
  if (index) results[state.activeResult]?.scrollIntoView({ block: 'nearest' })
}

function savePlace() {
  if (state.forgetPlace) return
  try {
    sessionStorage.setItem(PLACE_KEY, JSON.stringify({ view: state.view, categoryId: state.categoryId, query: state.query, scroll: window.scrollY }))
  } catch { /* 記不了：回來就是最近編輯 */ }
}

function readPlace() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(PLACE_KEY))
    if (!saved || !Object.hasOwn(viewCopy, saved.view)) return null
    state.view = saved.view
    state.categoryId = String(saved.categoryId || 'all')
    state.query = String(saved.query || '')
    elements.search.value = state.query
    elements.clearSearch.hidden = !state.query
    return saved
  } catch {
    return null
  }
}

// 樣式表還沒載完時頁面高度不對，等載完再捲
function restoreScroll(saved) {
  if (!saved?.scroll) return
  const apply = () => window.requestAnimationFrame(() => window.scrollTo({ top: saved.scroll, behavior: 'instant' }))
  if (document.readyState === 'complete') apply()
  else window.addEventListener('load', apply, { once: true })
}

function readSort() {
  try {
    const saved = localStorage.getItem(SORT_KEY)
    return SORTS.some(([value]) => value === saved) ? saved : 'newest'
  } catch {
    return 'newest'
  }
}

/** 進來的清單已經是最近更新在前。 */
function sortDocuments(documents) {
  const sort = state.view === 'recent' ? 'newest' : readSort()
  if (sort === 'oldest') return documents.reverse()
  if (sort === 'name') return documents.sort((a, b) => byName.compare(a.title, b.title))
  if (sort === 'name-desc') return documents.sort((a, b) => byName.compare(b.title, a.title))
  return documents
}

// 清單上方：排序、選取多份
function initializeListTools() {
  const sort = document.createElement('select')
  sort.id = 'document-sort'
  sort.setAttribute('aria-label', '排序')
  for (const [value, label] of SORTS) sort.add(new Option(label, value))
  sort.value = readSort()
  sort.addEventListener('change', () => {
    try { localStorage.setItem(SORT_KEY, sort.value) } catch { /* 存不了就維持原本的順序 */ }
    render()
  })
  const select = menuButton('選取', () => {
    state.selecting = true
    state.selected.clear()
    render()
  })
  select.id = 'select-documents'
  const tools = document.createElement('div')
  tools.className = 'list-tools'
  const empty = menuButton('清空回收筒', confirmEmptyTrash, 'empty-trash')
  empty.id = 'empty-trash'
  tools.append(sort, select, empty)
  elements.count.before(tools)
  tools.append(elements.count)

  const bar = document.createElement('div')
  bar.id = 'selection-bar'
  bar.setAttribute('role', 'toolbar')
  bar.setAttribute('aria-label', '選取的文件')
  const count = document.createElement('span')
  count.setAttribute('aria-live', 'polite')
  const all = menuButton('全選', () => {
    state.selected = new Set([...elements.documentGrid.querySelectorAll('.document-card')].map(card => card.dataset.documentId))
    render()
  })
  const act = menuButton('', () => {
    const ids = [...state.selected]
    const trash = state.view === 'trash'
    state.selecting = false
    if (trash) void performMany(ids, '還原', documentActions.restore, n => `已還原 ${n} 份文件。`)
    else void performMany(ids, '移到回收筒', documentActions.trash, n => `已把 ${n} 份文件移到回收筒。`,
      done => void performMany(done, '還原', documentActions.restore, n => `已還原 ${n} 份文件。`))
  }, 'selection-bar__act')
  bar.append(count, all, act, menuButton('取消', stopSelecting))
  elements.documentsView.before(bar)

  const update = () => {
    const listing = !state.query && state.view !== 'templates'
    sort.hidden = !listing || (state.view !== 'documents' && state.view !== 'favorites') || state.selecting
    const total = state.view === 'trash' ? listTrashedDocuments().length : listDocuments({ favoritesOnly: state.view === 'favorites' }).length
    select.hidden = !listing || state.selecting || total === 0
    empty.hidden = !listing || state.view !== 'trash' || state.selecting || total === 0
    bar.hidden = !listing || !state.selecting
    count.textContent = `已選 ${state.selected.size} 份`
    act.textContent = state.view === 'trash' ? '還原' : '移到回收筒'
    act.disabled = state.selected.size === 0
  }
  return { update }
}

function stopSelecting() {
  state.selecting = false
  state.selected.clear()
  render()
}

function makeSelectable(card) {
  const box = document.createElement('input')
  box.type = 'checkbox'
  box.className = 'select-box'
  box.checked = state.selected.has(card.dataset.documentId)
  box.setAttribute('aria-label', `選取「${card.querySelector('.document-card__title').textContent}」`)
  card.classList.toggle('is-selected', box.checked)
  card.append(box)
}

// 選取中：點卡片任何地方都是勾選，不開文件
function toggleFromClick(event) {
  const card = state.selecting && event.target.closest('.document-card')
  if (!card) return
  event.stopPropagation()
  const box = card.querySelector('.select-box')
  if (event.target !== box) {
    event.preventDefault()
    box.checked = !box.checked
  }
  if (box.checked) state.selected.add(card.dataset.documentId)
  else state.selected.delete(card.dataset.documentId)
  card.classList.toggle('is-selected', box.checked)
  header.update()
}

let templatePreview = null
function openTemplatePreview(template) {
  if (!templatePreview) {
    const dialog = document.createElement('dialog')
    dialog.className = 'template-preview'
    dialog.setAttribute('aria-labelledby', 'template-preview-title')
    const title = document.createElement('h2')
    title.id = 'template-preview-title'
    const stage = document.createElement('div')
    stage.className = 'template-preview__stage'
    const image = document.createElement('img')
    stage.append(image)
    image.addEventListener('click', () => stage.classList.toggle('is-actual'))
    const use = menuButton('使用此範本', () => {
      dialog.close()
      createAndOpen(createDocumentFromTemplate(templatePreview.id))
    }, 'primary-button')
    const actions = document.createElement('div')
    actions.className = 'template-preview__actions'
    actions.append(menuButton('關閉', () => dialog.close(), 'secondary-button'), use)
    dialog.append(title, stage, actions)
    // 點框外面也關掉
    dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close() })
    document.body.append(dialog)
    templatePreview = { dialog, title, stage, image, id: null }
  }
  const { dialog, title, stage, image } = templatePreview
  templatePreview.id = template.id
  title.textContent = template.title
  image.alt = `${template.title}範本的放大預覽`
  const svg = documentToSvg(createDocumentFromTemplate(template.id), { includeCollapsedChildren: true, margin: 40 })
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  stage.classList.remove('is-actual')
  dialog.showModal()
}

function ensurePhaseCStyles() {
  if (document.querySelector('link[data-phasec-styles]')) return
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = 'css/phasec.css'
  link.dataset.phasecStyles = 'true'
  document.head.append(link)
}

// 按鈕都接好了：剛剛太早按的那一下（early-taps.js）現在補做。
window.dispatchEvent(new Event('mindflow:ready'))
