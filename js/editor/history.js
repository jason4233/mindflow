/**
 * 文件歷史版本：顯示 localStorage 快照、唯讀預覽，並以 command 可逆還原。
 */
import { isStructures } from './gamma-state.js'
import { isTypingField } from './text-press.js'
import {
  createDocumentSnapshot,
  createDocumentThumbnail,
  listDocumentSnapshots
} from '../store.js'
import { registerAction, runAction } from './actions.js'
import { normalizeDoc, structuredCloneSafe, walkNodes } from './model.js'
import { createPanZoom, createViewerDialog } from './image-viewer.js'
import { diffVersion } from './version-diff.js'
import { NAMED_LIMIT, NAME_LENGTH, listNamedVersions, removeNamedVersion, saveNamedVersion } from './named-versions.mjs'
import { documentToSvg } from '../io/export.js'

// 局部版型不在版本的文件裡：有當時的紀錄就照當時的；沒有（舊版本）照現在的，不能因為版本裡沒有就當成要清掉
function applyStructures(root, structures) {
  if (!isStructures(structures)) return runAction('fillStructures', root)
  walkNodes(root, node => {
    if (structures[node.id]) (node.style ||= {}).structure = structures[node.id]
    else delete node.style?.structure
  })
}

function structuresOf(root) {
  const found = {}
  walkNodes(root, node => { if (node.style?.structure) found[node.id] = node.style.structure })
  return found
}

export function createRestoreSnapshotCommand(doc, snapshotDocument, structures = null) {
  const next = structuredCloneSafe(snapshotDocument)
  next.id = doc.id
  if (next.root) applyStructures(next.root, structures)
  let previous = null
  let restored = null

  // 換的是整份內容的「參照」，不是拷貝：復原還原後，更早的指令手上抓著的節點就是文件裡那一個
  const swap = source => {
    for (const key of Object.keys(doc)) delete doc[key]
    Object.assign(doc, source)
    runAction('persistStructures')
  }

  return {
    description: '還原歷史版本',
    affectedIds: [doc.root.id, next.root?.id].filter(Boolean),
    do: () => {
      if (!restored) {
        if (!next.root || JSON.stringify(doc) === JSON.stringify(next)) return false
        restored = structuredCloneSafe(next)
      }
      previous = { ...doc }
      swap(restored)
      return true
    },
    undo: () => {
      if (!previous) return
      restored = { ...doc }
      swap(previous)
    }
  }
}

export function initHistory(ctx) {
  ensurePhaseCStyles()
  const panel = createHistoryPanel(ctx)
  registerAction('history', () => {
    panel.toggle()
    return true
  })
  return panel
}

function createHistoryPanel(ctx) {
  const panel = document.createElement('section')
  panel.className = 'phasec-drawer history-panel'
  panel.hidden = true
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-modal', 'false')
  panel.setAttribute('aria-labelledby', 'history-panel-title')

  const header = document.createElement('header')
  const heading = document.createElement('div')
  const eyebrow = document.createElement('span')
  eyebrow.className = 'phasec-eyebrow'
  eyebrow.textContent = 'VERSION HISTORY'
  const title = document.createElement('h2')
  title.id = 'history-panel-title'
  title.textContent = '歷史版本'
  heading.append(eyebrow, title)
  const close = iconButton('×', '關閉歷史版本')
  header.append(heading, close)

  const saveBar = document.createElement('div')
  saveBar.className = 'history-save'
  const nameInput = document.createElement('input')
  nameInput.type = 'text'
  nameInput.maxLength = NAME_LENGTH
  nameInput.placeholder = '幫這個版本取名字'
  nameInput.setAttribute('aria-label', '版本名稱')
  const save = document.createElement('button')
  save.type = 'button'
  save.className = 'phasec-primary-button'
  save.textContent = '存一個版本'
  saveBar.append(nameInput, save)

  const body = document.createElement('div')
  body.className = 'history-panel__body'
  const list = document.createElement('div')
  list.className = 'history-list'
  list.setAttribute('role', 'listbox')
  list.setAttribute('aria-label', '版本時間點')

  const preview = document.createElement('div')
  preview.className = 'history-preview'
  const previewImage = document.createElement('img')
  previewImage.alt = '歷史版本唯讀預覽'
  previewImage.width = 360
  previewImage.height = 202
  const previewMeta = document.createElement('p')
  const view = document.createElement('button')
  view.type = 'button'
  view.className = 'history-preview__view'
  view.textContent = '放大看內容'
  const restore = document.createElement('button')
  restore.type = 'button'
  restore.className = 'phasec-primary-button'
  restore.textContent = '還原此版本'
  const remove = document.createElement('button')
  remove.type = 'button'
  remove.className = 'history-preview__remove'
  remove.textContent = '刪掉這個版本'
  remove.hidden = true
  preview.append(previewImage, previewMeta, view, restore, remove)
  body.append(list, preview)
  panel.append(header, saveBar, body)
  document.body.append(panel)

  let snapshots = []
  let selectedId = null

  const select = id => {
    const snapshot = snapshots.find(item => item.id === id)
    if (!snapshot) return
    selectedId = id
    previewImage.hidden = view.hidden = restore.hidden = false
    remove.hidden = !snapshot.name
    remove.textContent = '刪掉這個版本'
    delete remove.dataset.armed
    for (const button of list.querySelectorAll('[data-snapshot-id]')) {
      const selected = button.dataset.snapshotId === id
      button.classList.toggle('is-selected', selected)
      button.setAttribute('aria-selected', String(selected))
    }
    const svg = createDocumentThumbnail(snapshot.document)
    previewImage.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
    previewMeta.textContent = `${snapshot.name ? `${snapshot.name} · ` : ''}${formatDateTime(snapshot.createdAt)} · ${snapshot.nodeCount} 個節點`
    restore.disabled = false
    view.disabled = false
  }

  const refresh = () => {
    snapshots = [...listNamedVersions(ctx.doc.id), ...listDocumentSnapshots(ctx.doc.id)]
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    list.replaceChildren()
    if (snapshots.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'phasec-empty'
      empty.textContent = '尚無歷史快照。文件持續編輯後會自動建立版本。'
      list.append(empty)
      selectedId = null
      previewImage.removeAttribute('src')
      previewImage.hidden = view.hidden = restore.hidden = true
      previewMeta.textContent = '還沒有版本'
      restore.disabled = true
      view.disabled = true
      remove.hidden = true
      return
    }

    const fragment = document.createDocumentFragment()
    for (const snapshot of snapshots) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'history-list__item'
      button.dataset.snapshotId = snapshot.id
      button.setAttribute('role', 'option')
      const time = document.createElement('strong')
      time.textContent = formatDateTime(snapshot.createdAt)
      const count = document.createElement('span')
      count.textContent = `${snapshot.nodeCount} 個節點`
      if (snapshot.name) {
        button.classList.add('is-named')
        const name = document.createElement('b')
        name.textContent = snapshot.name
        const tag = document.createElement('em')
        tag.textContent = '自己存的'
        button.append(tag, name)
      }
      button.append(time, count)
      button.addEventListener('click', () => { select(snapshot.id); openPreview() })
      fragment.append(button)
    }
    list.append(fragment)
    select(snapshots.some(item => item.id === selectedId) ? selectedId : snapshots[0].id)
  }

  const hide = () => {
    panel.hidden = true
    document.querySelector('#more-button')?.focus()
  }

  close.addEventListener('click', hide)

  let saving = false
  const saveNamed = async () => {
    if (saving) return
    saving = true
    try {
      // 打到一半的字先收進目前這份，版本裡才會有
      if (ctx.flushLocal && !(await ctx.flushLocal()).ok) {
        ctx.notify?.('目前的內容還沒存好，先不存版本。請處理上方的提示再試一次。')
        return
      }
      const result = saveNamedVersion(ctx.doc, nameInput.value)
      if (!result.ok) {
        ctx.notify?.(result.reason === 'full'
          ? `自己存的版本最多 ${NAMED_LIMIT} 個，請先刪掉一個再存。`
          : '空間不夠，這個版本沒有存下來。')
        return
      }
      nameInput.value = ''
      selectedId = result.version.id
      refresh()
      ctx.notify?.(`已存版本「${result.version.name}」`)
    } finally {
      saving = false
    }
  }
  save.addEventListener('click', () => void saveNamed())
  nameInput.addEventListener('keydown', event => {
    // 注音選字中的 Enter 是選字，不是存檔
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return
    event.preventDefault()
    void saveNamed()
  })
  // 刪除要按兩下：第一下只改字
  remove.addEventListener('click', () => {
    if (!remove.dataset.armed) {
      remove.dataset.armed = 'true'
      remove.textContent = '再按一次就刪掉'
      return
    }
    removeNamedVersion(ctx.doc.id, selectedId)
    refresh()
  })

  const restoreSnapshot = async snapshot => {
    // 打到一半的字先收進目前這份、存好，才換成舊版。
    if (ctx.flushLocal && !(await ctx.flushLocal()).ok) {
      ctx.notify?.('目前的內容還沒存好，先不還原。請處理上方的提示再試一次。')
      return
    }
    // 還原前再留一份目前狀態；即使命令歷史日後被清掉，仍有保險版本可回復。
    // 留不下來就不還原：確認訊息答應過「目前的內容會先留一份」
    try {
      createDocumentSnapshot(ctx.doc)
    } catch (error) {
      console.warn('MindFlow：還原前的版本沒有留下來', error)
      ctx.notify?.('這台裝置的儲存空間不夠，沒辦法先替目前的內容留一版，所以沒有還原。請先匯出備份、刪掉不需要的文件，再試一次。')
      return
    }
    const restored = ctx.manager.execute(createRestoreSnapshotCommand(ctx.doc, snapshot.document, snapshot.structures || runAction('versionStructures', snapshot.createdAt) || null))
    if (!restored) {
      ctx.notify?.('這個版本和目前的內容一樣，不用還原。')
      return
    }
    ctx.selection.set([ctx.doc.root.id])
    panel.hidden = true
    ctx.elements?.canvas.focus({ preventScroll: true })
    ctx.notify?.('已還原歷史版本，按「復原」可以回到原本')
  }

  let versionPreview = null
  const openPreview = ({ confirm = false } = {}) => {
    const snapshot = snapshots.find(item => item.id === selectedId)
    if (!snapshot) return
    versionPreview ??= createVersionPreview(ctx, restoreSnapshot)
    versionPreview.open(snapshot, { confirm })
  }
  view.addEventListener('click', () => openPreview())
  restore.addEventListener('click', () => openPreview({ confirm: true }))
  document.addEventListener('keydown', event => {
    if (!panel.hidden && event.key === 'Escape' && !event.isComposing && event.keyCode !== 229 && !isTypingField(event.target)) {
      event.preventDefault()
      event.stopPropagation()
      hide()
    }
  }, { capture: true })

  return {
    open() {
      refresh()
      panel.hidden = false
      close.focus({ preventScroll: true })
      window.dispatchEvent(new CustomEvent('mindflow:panelopen'))
    },
    close: hide,
    toggle() {
      if (panel.hidden) this.open()
      else hide()
    },
    refresh
  }
}

/**
 * 唯讀的大畫面。畫的是版本的副本（用匯出那套排版），不動正在編輯的文件、選取、復原紀錄，也不存檔。
 */
function createVersionPreview(ctx, restoreSnapshot) {
  let snapshot = null
  let zoom = null
  const dialog = createViewerDialog('version-preview', `
    <div class="version-preview__head"><strong data-version-title></strong><span data-version-summary></span></div>
    <div class="version-preview__legend">
      <span class="version-legend version-legend--added" data-version-added>＋ 實線綠底：這個版本有、現在沒有</span>
      <span class="version-legend version-legend--changed" data-version-changed>✎ 虛線黃底：和現在不一樣</span>
      <span class="version-legend version-legend--removed" data-version-removed></span>
    </div>
    <div class="version-preview__stage"></div>
    <div class="version-preview__confirm" hidden role="alertdialog" aria-label="確認還原">
      <p data-version-question></p>
      <button type="button" data-version-cancel>取消</button>
      <button type="button" class="phasec-primary-button" data-version-confirm>確定還原</button>
    </div>
    <div class="viewer-bar" role="toolbar" aria-label="版本預覽工具">
      <button type="button" data-version-zoom="0.8" aria-label="縮小">−</button>
      <span data-version-percent></span>
      <button type="button" data-version-zoom="1.25" aria-label="放大">＋</button>
      <button type="button" data-version-fit>看全部</button>
      <button type="button" data-version-actual>100%</button>
      <button type="button" class="phasec-primary-button" data-version-restore>還原此版本</button>
      <button type="button" data-viewer-close aria-label="關閉版本預覽">×</button>
    </div>`, { onClose: () => { zoom.clear(); stage.replaceChildren() } })
  const element = dialog.element
  const part = name => element.querySelector(`[data-version-${name}]`)
  const stage = element.querySelector('.version-preview__stage')
  const confirmBar = element.querySelector('.version-preview__confirm')
  zoom = createPanZoom({ stage, onChange: view => { part('percent').textContent = `${Math.round(view.scale * 100)}%` } })

  element.addEventListener('click', event => {
    const factor = event.target.closest('[data-version-zoom]')
    if (factor) zoom.zoomBy(Number(factor.dataset.versionZoom))
    if (event.target.closest('[data-version-fit]')) zoom.fit()
    if (event.target.closest('[data-version-actual]')) zoom.zoomTo(1)
    if (event.target.closest('[data-version-restore]')) confirmBar.hidden = false
    if (event.target.closest('[data-version-cancel]')) confirmBar.hidden = true
    if (event.target.closest('[data-version-confirm]')) {
      dialog.close()
      void restoreSnapshot(snapshot)
    }
  })

  const draw = (version, diff) => {
    const source = documentToSvg(version, { includeCollapsedChildren: true, margin: 40 })
    const parsed = new DOMParser().parseFromString(source, 'image/svg+xml')
    if (parsed.querySelector('parsererror')) {
      stage.textContent = '這個版本畫不出來，但仍然可以還原。'
      return
    }
    const svg = document.importNode(parsed.documentElement, true)
    stage.replaceChildren(svg)
    markDifferences(svg, diff)
    const width = svg.width.baseVal.value
    const height = svg.height.baseVal.value
    zoom.setContent(svg, width, height)
    // 節點很多時整張塞進畫面字會看不清：至少 75%，並讓中心主題在畫面中間
    const fit = zoom.fitScale()
    if (fit >= 0.75) return zoom.fit()
    const root = svg.querySelector(`g[data-node-id="${CSS.escape(version.root.id)}"]`)?.getBoundingClientRect()
    const box = stage.getBoundingClientRect()
    const x = root ? (box.left + box.width / 2 - (root.left + root.width / 2)) * 0.75 : 0
    const y = root ? (box.top + box.height / 2 - (root.top + root.height / 2)) * 0.75 : 0
    zoom.setView({ scale: 0.75, x, y })
  }

  return {
    open(next, { confirm = false } = {}) {
      snapshot = next
      const version = normalizeDoc(structuredCloneSafe(snapshot.document))
      const current = normalizeDoc(structuredCloneSafe(ctx.doc))
      // 分支排法不在 normalizeDoc 保留的欄位裡：兩份都補回去才比得出來，圖也照那個版本畫
      applyStructures(version.root, snapshot.structures || runAction('versionStructures', snapshot.createdAt) || null)
      applyStructures(current.root, structuresOf(ctx.doc.root))
      const diff = diffVersion(version, current)
      const when = formatDateTime(snapshot.createdAt)
      let count = 0
      walkNodes(version.root, () => { count += 1 })
      part('title').textContent = `${when} · ${count} 個節點`
      const same = !diff.added.length && !diff.removed.length && !diff.changed.length
      part('summary').textContent = same
        ? `節點內容和現在一樣${diff.othersDiffer ? '（版面、主題、順序、關聯線或概要不同）' : ''}`
        : `跟現在比：多了 ${diff.added.length} 個、少了 ${diff.removed.length} 個、改了 ${diff.changed.length} 個節點`
      part('added').hidden = !diff.added.length
      part('changed').hidden = !diff.changed.length
      const names = diff.removed.slice(0, 8).map(item => `「${item.text.slice(0, 20)}」`).join('')
      part('removed').textContent = diff.removed.length
        ? `－ 現在有、這個版本沒有：${names}${diff.removed.length > 8 ? ` 等 ${diff.removed.length} 個` : ''}`
        : ''
      part('question').textContent = `要用 ${when} 的版本取代目前的內容嗎？目前的內容會先自動留一份版本，還原後按一次「復原」就回到現在。`
      confirmBar.hidden = !confirm
      dialog.show()
      draw(version, diff)
    },
    close: dialog.close
  }
}

const DIFF_MARKS = {
  added: { fill: '#bbf7d0', stroke: '#15803d', dash: '', badge: '＋' },
  changed: { fill: '#fde68a', stroke: '#b45309', dash: '7 4', badge: '✎' }
}

/** 不只靠顏色：實線／虛線框加上角落的符號。 */
function markDifferences(svg, diff) {
  const groups = new Map([...svg.querySelectorAll('g[data-node-id]')].map(group => [group.dataset.nodeId, group]))
  const targets = ['added', 'changed'].flatMap(kind => diff[kind].map(id => ({ kind, group: groups.get(id) })))
    .filter(target => target.group)
    // 先全部量完再改，節點多的時候才不會一直重新排版
    .map(target => ({ ...target, box: target.group.firstElementChild.getBBox() }))
  const make = (name, attributes) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', name)
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value)
    return node
  }
  for (const { kind, group, box } of targets) {
    const mark = DIFF_MARKS[kind]
    group.dataset.diff = kind
    const text = group.querySelector(':scope > text')
    const height = Math.max(box.height, 22)
    const outline = make('rect', {
      class: 'version-mark__box', x: box.x - 3, y: box.y + box.height / 2 - height / 2 - 3, width: box.width + 6, height: height + 6, rx: 6,
      fill: mark.fill, stroke: mark.stroke, 'stroke-width': 2.5, ...(mark.dash ? { 'stroke-dasharray': mark.dash } : {})
    })
    group.insertBefore(outline, group.querySelector(':scope > image') ?? text)
    text?.setAttribute('fill', '#111827')
    text?.querySelectorAll('[fill]').forEach(run => run.removeAttribute('fill'))
    const badge = make('text', {
      class: 'version-mark__badge', x: box.x - 3, y: box.y + box.height / 2 - height / 2 - 4, 'font-size': 15, 'font-weight': 700,
      'text-anchor': 'middle', 'dominant-baseline': 'central', fill: '#fff', stroke: mark.stroke, 'stroke-width': 5, 'paint-order': 'stroke'
    })
    badge.textContent = mark.badge
    group.append(badge)
  }
}

function iconButton(label, ariaLabel) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'phasec-icon-button'
  button.textContent = label
  button.setAttribute('aria-label', ariaLabel)
  return button
}

function formatDateTime(value) {
  const date = new Date(value)
  return new Intl.DateTimeFormat('zh-TW', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(date)
}

function ensurePhaseCStyles() {
  if (document.querySelector('link[data-phasec-styles]')) return
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = 'css/phasec.css'
  link.dataset.phasecStyles = 'true'
  document.head.append(link)
}
