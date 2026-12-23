/**
 * 大綱檢視：與心智圖共用同一份 Doc，文字與層級異動全部走 command。
 */
import { caretRect as caretLine } from './live-size.js'
import { addChild, addSiblingAfter, moveNode, toggleCollapse, updateRichText, updateText } from './commands.js'
import { isImeKey } from '../ime.js'
import { findNode, findNodeContext, getFloatingMeta, isBlank } from './model.js'
import { canRemoveRow, collapseCommand, collapseTargets, extrasLabel, outlineRecords, siblingMoveIndex } from './outline-model.js'
import { deleteNodesWithOverlaysCommand } from './relations.js'
import { registerOverlay } from './render.js'
import { shownSide } from './summary-geometry.js'

const LATE_IME_MS = 100

export function initializeOutline(options = {}) {
  if (!options.container || !options.doc || !options.manager) return { open() {}, close() {}, refresh() {} }
  return new OutlineController(options)
}

class OutlineController {
  constructor({ container, doc, manager, selection, viewport, getPositions, settlers, onJump = () => {} }) {
    this.container = container
    this.doc = doc
    this.manager = manager
    this.selection = selection
    this.viewport = viewport
    this.getPositions = getPositions
    this.onJump = onJump
    this.suspendRefresh = false
    this.composition = null // 輸入法正在組字的那一格
    this.finalizing = false
    this.late = null // 離開時還在組字、等輸入法送完才收的那一列
    this.patching = false // 正在整理列：這時的失焦不是使用者離開，不能把畫面上的字寫回去
    this.opened = false
    this.build()
    this.bindEvents()
    // 要離開、要鎖住文件時不能再等輸入法：框裡現在有什麼就先收什麼
    settlers?.add(() => this.commitLate())
    this.unregisterOverlay = registerOverlay(() => this.refresh())
    this.refresh(true)
  }

  build() {
    this.container.innerHTML = `
      <header class="outline-header">
        <div><strong>大綱</strong><span data-outline-count></span></div>
        <div class="outline-tools">
          <button type="button" data-outline-all="expand">全部展開</button>
          <button type="button" data-outline-all="collapse">全部收起</button>
        </div>
        <span class="key-hint">Tab 縮排 · Enter 同級 · Shift+Tab 提一層 · Alt+↑↓ 搬移</span>
      </header>
      <div class="outline-list" data-outline-list role="tree" aria-label="文件大綱"></div>`
    this.list = this.container.querySelector('[data-outline-list]')
    this.count = this.container.querySelector('[data-outline-count]')
  }

  bindEvents() {
    // 三角和上方按鈕不拿焦點：游標和手機鍵盤才留得住
    for (const type of ['pointerdown', 'mousedown']) {
      this.container.addEventListener(type, event => {
        if (event.target.closest('[data-outline-toggle], [data-outline-all]')) event.preventDefault()
      })
    }
    this.container.addEventListener('click', event => {
      const all = event.target.closest('[data-outline-all]')
      if (all) this.collapseAll(all.dataset.outlineAll === 'collapse')
    })
    this.list.addEventListener('input', event => {
      const row = event.target.closest('[data-outline-row]')
      if (row) row.classList.toggle('is-blank', isEmptyEditor(event.target))
    })
    this.list.addEventListener('focusin', event => {
      const row = event.target.closest('[data-outline-row]')
      if (row) this.selection?.set([row.dataset.nodeId])
    })
    this.list.addEventListener('click', event => {
      const row = event.target.closest('[data-outline-row]')
      if (row && event.target.closest('[data-outline-toggle]')) this.toggleRow(row.dataset.nodeId, event.altKey)
      else if (row) this.selection?.set([row.dataset.nodeId])
    })
    this.list.addEventListener('dblclick', event => {
      const row = event.target.closest('[data-outline-row]')
      if (!row || event.target.closest('[data-outline-toggle]')) return
      this.commitRow(row)
      this.jumpTo(row.dataset.nodeId)
    })
    this.list.addEventListener('blur', event => {
      const row = event.target.closest('[data-outline-row]')
      if (!row || this.finalizing || this.patching) return
      // 有些手機輸入法先離開這一列、才送出最後選好的字（或取消）：等它送完再收
      if (this.composition && row.contains(this.composition.editor)) this.late = { row, timer: setTimeout(() => this.commitLate(), LATE_IME_MS) }
      else this.commitRow(row)
    }, true)
    this.list.addEventListener('compositionstart', event => {
      this.commitLate()
      // 這時畫面還沒被輸入法改過：選取的原文等一下會被取代，先記下整列和選取位置
      const editor = event.target.closest('[data-outline-text]')
      this.composition = { editor, data: event.data || '', before: editor?.innerText || '', end: editor ? readCaret(editor, true) : null, replacing: !window.getSelection().isCollapsed }
    })
    this.list.addEventListener('compositionupdate', event => {
      if (this.composition) this.composition.data = event.data || ''
    })
    this.list.addEventListener('compositionend', event => {
      if (this.composition) this.composition.data = event.data || ''
      if (this.finalizing || !this.composition) return
      const { editor, data, before, end, replacing } = this.composition
      this.composition = null
      // 選取一段再組字、又取消：被取代掉的原文放回來
      if (editor && !data && replacing) {
        editor.textContent = before
        if (!this.late) placeCaretAt(editor, end)
      }
      this.commitLate()
    })
    this.list.addEventListener('keydown', event => this.handleKeydown(event))
    // 手機軟鍵盤的退格常常認不出是哪個鍵，只有這個事件說得清楚
    this.list.addEventListener('beforeinput', event => {
      const row = event.target.closest('[data-outline-row]')
      if (event.inputType !== 'deleteContentBackward' || !row || this.composition || !isEmptyEditor(event.target)) return
      event.preventDefault()
      this.removeRow(row)
    })
    if (window.matchMedia?.('(pointer: coarse)').matches) this.buildIndentBar()
    window.addEventListener('mindflow:selectionchange', event => this.applySelection(event.detail?.ids || []))
  }

  handleKeydown(event) {
    const row = event.target.closest('[data-outline-row]')
    if (!row) return
    const editor = row.querySelector('[data-outline-text]')
    // 輸入法的鍵（選字的 Enter、Tab、退格、方向鍵）不能動到列
    if (isImeKey(event) || (editor && this.composition?.editor === editor)) return
    const id = row.dataset.nodeId
    const command = event.ctrlKey || event.metaKey
    // 處理掉的鍵不再往外傳：列一搬走或刪掉，外層會把它當成畫布上的快捷鍵
    const take = () => { event.preventDefault(); event.stopPropagation() }

    if (event.key === 'Escape') {
      event.preventDefault()
      editor?.blur()
      return
    }
    if (command && !event.altKey && (event.code === 'KeyZ' || event.code === 'KeyY')) {
      // 這一列有還沒寫回的字：交給瀏覽器退字
      const node = findNode(this.doc.root, id)
      if (!node || readEditableText(editor, node.text) !== node.text) return
      take()
      this.history(row, event.code === 'KeyY' || event.shiftKey)
      return
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      const delta = event.key === 'ArrowUp' ? -1 : 1
      if (command || event.shiftKey) return
      if (event.altKey) {
        take()
        this.moveRow(row, delta)
        return
      }
      const target = visibleSibling(row, delta)
      if (!target || !onEdgeLine(editor, delta)) return
      take()
      this.stepTo(editor, target.querySelector('[data-outline-text]'), delta)
      return
    }
    if (event.key === 'Backspace') {
      if (command || event.altKey || !isEmptyEditor(editor)) return
      take()
      // 按住退格把字刪完，不能接著把列也刪掉
      if (!event.repeat) this.removeRow(row)
      return
    }
    if (event.key === 'Enter' && event.shiftKey) return
    if (event.key === 'Enter') {
      take()
      this.commitRow(row)
      this.insertSibling(id)
      return
    }
    if (event.key !== 'Tab') return
    take()
    this.shiftLevel(row, event.shiftKey)
  }

  // 清空的列再按一次退格：刪掉，游標到上一列最後。節點原本的字不動，復原就整個回來。
  removeRow(row) {
    const id = row.dataset.nodeId
    const previous = visibleSibling(row, -1)
    if (!previous || !canRemoveRow(this.doc.root, id)) return false
    const editor = previous.querySelector('[data-outline-text]')
    this.patching = true
    editor.focus()
    this.patching = false
    if (!this.manager.execute(deleteNodesWithOverlaysCommand(this.doc, [id]))) return false
    this.restoreRow(previous.dataset.nodeId, null)
    return true
  }

  moveRow(row, delta) {
    const id = row.dataset.nodeId
    const caret = readCaret(row.querySelector('[data-outline-text]'))
    this.commitRow(row)
    const index = siblingMoveIndex(this.doc.root, id, delta)
    if (index === null) return false
    const context = findNodeContext(this.doc.root, id)
    if (!this.manager.execute(moveNode(this.doc, id, context.parent.id, index, context.node.side))) return false
    this.restoreRow(id, caret)
    return true
  }

  // 三角：收合或展開這一列；按著 Alt 是整枝
  toggleRow(id, branch) {
    const node = findNode(this.doc.root, id)
    if (!node?.children.length) return
    const ids = branch ? collapseTargets(this.doc.root, id) : [id]
    this.applyCollapse(collapseCommand(this.doc, ids, !node.collapsed))
  }

  // 全部收起不收中心主題（含獨立心智圖的）：收了之後心智圖上沒有按鈕可以展開。全部展開連它們一起
  collapseAll(collapsed) {
    const centers = new Set(outlineRecords(this.doc.root).filter(record => record.depth === 0).map(record => record.node.id))
    const ids = collapseTargets(this.doc.root).filter(id => !collapsed || !centers.has(id))
    this.applyCollapse(collapseCommand(this.doc, ids, collapsed, collapsed ? '全部收起' : '全部展開'))
  }

  // 正在打的字先收下，再收合；游標那一列被收起來就移到上層（restoreRow 處理）
  applyCollapse(command) {
    const row = document.activeElement?.closest?.('[data-outline-row]')
    const focused = row && this.list.contains(row) ? row : null
    const editor = focused?.querySelector('[data-outline-text]')
    let caret = editor ? readCaret(editor) : null
    if (editor && this.composition?.editor === editor) caret = this.finishComposition(editor, caret)
    if (focused) this.commitRow(focused)
    this.manager.execute(command)
    this.refresh(true)
    // 游標那一列沒受影響就什麼都不做：重新對焦會把畫面捲回去
    if (focused && (focused.hidden || document.activeElement !== editor)) this.restoreRow(focused.dataset.nodeId, caret)
  }

  // 大綱裡的復原／重做：游標跟到回來的那一列，沒有就留在原地或上一列
  history(row, redo) {
    const before = Array.from(this.list.children)
    const index = before.indexOf(row)
    const known = new Set(before.map(item => item.dataset.nodeId))
    if (!(redo ? this.manager.redo() : this.manager.undo())) return
    this.refresh(true)
    const rows = Array.from(this.list.children)
    const next = rows.find(item => !known.has(item.dataset.nodeId))
      || (row.isConnected ? row : rows[Math.max(0, Math.min(index, rows.length) - 1)])
    if (next) this.restoreRow(next.dataset.nodeId, null)
  }

  stepTo(from, editor, delta) {
    const x = (caretRect(from) || from.getBoundingClientRect()).left
    editor.focus()
    editor.scrollIntoView?.({ block: 'nearest' })
    const lines = lineRects(editor)
    const line = delta > 0 ? lines[0] : lines.at(-1)
    const range = line && document.caretRangeFromPoint?.(x, line.top + line.height / 2)
    if (range && editor.contains(range.startContainer)) window.getSelection().collapse(range.startContainer, range.startOffset)
    else placeCaretAt(editor, delta > 0 ? 0 : null)
  }

  shiftLevel(row, out) {
    const id = row.dataset.nodeId
    const editor = row.querySelector('[data-outline-text]')
    const composing = Boolean(editor) && this.composition?.editor === editor
    // 字留著、游標留在原本的字後面
    const caret = composing ? this.finishComposition(editor) : readCaret(editor)
    this.commitRow(row)
    const moved = out ? this.outdent(id) : this.indent(id)
    // 結束組字時拿掉過焦點，沒搬成也要放回去
    if (moved || composing) this.restoreRow(id, caret)
  }

  // 手機按鈕不像 Tab 有輸入法擋著：先拿掉焦點讓組字定下來，留在框裡的照收（注音也算，「ㄏㄏ」是他要打的）。
  // 只有組字被取消、最後什麼都沒給，才整列換回組字前的樣子，被選取取代掉的原文才回得來。
  finishComposition(editor) {
    this.finalizing = true
    editor.blur()
    this.finalizing = false
    const { data, before, end } = this.composition
    this.composition = null
    if (!data) editor.textContent = before
    if (end === null) return null
    // 選取範圍後面的字沒變，從後面數回來（空列裡瀏覽器自己放的換行會不見，那就是最後面）
    const text = editor.innerText
    const tail = before.slice(end)
    return text.endsWith(tail) ? text.length - tail.length : text.length
  }

  // 手機軟鍵盤沒有 Tab：正在打某一列時，鍵盤上方放兩顆縮排鈕。
  buildIndentBar() {
    const bar = document.createElement('div')
    bar.className = 'outline-indent-bar'
    bar.hidden = true
    for (const [name, label, out] of [['indent', '縮排', false], ['outdent', '提一層', true]]) {
      const button = document.createElement('button')
      button.type = 'button'
      button.dataset.outlineShift = name
      button.textContent = label
      button.addEventListener('click', () => {
        const row = document.activeElement?.closest?.('[data-outline-row]')
        if (row && this.list.contains(row)) this.shiftLevel(row, out)
      })
      bar.append(button)
    }
    // 按鈕不拿焦點，游標和鍵盤才留得住。
    for (const type of ['pointerdown', 'mousedown']) bar.addEventListener(type, event => event.preventDefault())
    document.body.append(bar)
    this.list.addEventListener('focusin', () => { bar.hidden = false })
    const keep = () => requestAnimationFrame(() => keepCaretAboveBars(this.list))
    for (const type of ['focusin', 'input']) this.list.addEventListener(type, keep)
    window.visualViewport?.addEventListener('resize', keep)
    this.list.addEventListener('focusout', event => {
      if (!this.list.contains(event.relatedTarget)) bar.hidden = true
    })
  }

  commitLate() {
    if (!this.late) return
    const { row, timer } = this.late
    clearTimeout(timer)
    this.late = null
    this.composition = null
    this.commitRow(row)
  }

  commitRow(row) {
    const id = row?.dataset.nodeId
    const node = findNode(this.doc.root, id)
    const editor = row?.querySelector('[data-outline-text]')
    if (!node || !editor) return false
    // 沒改過的列不寫回：讀畫面再整理會吃掉原本的空行和尾端空格
    if (!editor.firstElementChild && editor.textContent === node.text) return false
    const nextText = readEditableText(editor, node.text)
    if (nextText === node.text) return false

    this.suspendRefresh = true
    try {
      // 大綱是純文字編輯；文字真的變更時清掉舊 richText，避免圖與大綱顯示兩份內容。
      return this.manager.batch('編輯大綱文字', [
        updateText(this.doc, id, nextText),
        updateRichText(this.doc, id, null)
      ])
    } finally {
      this.suspendRefresh = false
    }
  }

  insertChild(parentId) {
    const command = addChild(this.doc, parentId, undefined, { text: '新主題' })
    // 收著的上層要一起展開，新列才看得到
    const done = findNode(this.doc.root, parentId)?.collapsed && findNode(this.doc.root, parentId).children.length
      ? this.manager.batch(command.description, [command, toggleCollapse(this.doc, parentId)])
      : this.manager.execute(command)
    if (!done) return false
    this.focusNode(command.nodeId)
    return true
  }

  insertSibling(id) {
    // 中心主題（含獨立心智圖的）沒有同級：加成它的下級，收著的要展開
    const context = findNodeContext(this.doc.root, id)
    if (id === this.doc.root.id || (context?.parent === this.doc.root && getFloatingMeta(context.node))) return this.insertChild(id)
    const command = addSiblingAfter(this.doc, id, { text: '新主題' })
    if (!this.manager.execute(command)) return false
    this.focusNode(command.nodeId)
    return true
  }

  // 縮進上一個同級底下；沒有上一個同級就不動。懸浮節點是另一張圖，不算同級。
  indent(id) {
    const context = findNodeContext(this.doc.root, id)
    if (!context?.parent) return false
    const floating = node => context.parent === this.doc.root && Boolean(getFloatingMeta(node))
    if (floating(context.node)) return false
    const previous = context.parent.children.slice(0, context.index).reverse().find(node => !floating(node))
    if (!previous) return false
    const move = moveNode(this.doc, id, previous.id, previous.children.length)
    // 收合中的目標要展開，否則這一列會消失；先搬再展開，原本沒下級的收合節點才展得開
    return previous.collapsed
      ? this.manager.batch(move.description, [move, toggleCollapse(this.doc, previous.id)])
      : this.manager.execute(move)
  }

  outdent(id) {
    const context = findNodeContext(this.doc.root, id)
    if (!context?.parent || context.parent === this.doc.root) return false
    const parentContext = findNodeContext(this.doc.root, context.parent.id)
    if (!parentContext?.parent) return false
    // 懸浮圖的第一層已經是最外層
    if (parentContext.parent === this.doc.root && getFloatingMeta(context.parent)) return false
    return this.manager.execute(moveNode(this.doc, id, parentContext.parent.id, parentContext.index + 1, shownSide(this.doc, context.parent)))
  }

  restoreRow(id, caret) {
    this.selection?.set([id])
    this.refresh(true)
    let row = this.list.querySelector(`[data-outline-row][data-node-id="${cssEscape(id)}"]`)
    if (row?.hidden) {
      row = visibleSibling(row, -1)
      caret = null
      if (row) this.selection?.set([row.dataset.nodeId])
    }
    const editor = row?.querySelector('[data-outline-text]')
    if (!editor) return
    editor.focus()
    placeCaretAt(editor, caret)
  }

  jumpTo(id) {
    const position = this.getPositions?.().get(id)
    this.selection?.set([id])
    if (position) this.viewport?.centerOn(position)
    this.onJump(id)
  }

  focusNode(id, selectText = true) {
    this.selection?.set([id])
    this.refresh(true)
    const editor = this.list.querySelector(`[data-outline-row][data-node-id="${cssEscape(id)}"] [data-outline-text]`)
    if (!editor) return
    editor.focus()
    if (selectText) selectContents(editor)
  }

  refresh(force = false) {
    if (this.suspendRefresh) return
    // 面板關閉時不重建（open() 會補一次 refresh(true)），避免大圖每次重繪都白建整份大綱
    if (!force && !this.opened) return
    const active = document.activeElement
    // 游標在大綱裡時不重寫字，但心智圖那邊收合了，這邊要跟著
    if (!force && active?.closest?.('[data-outline-list]') === this.list) return this.syncCollapse(active.closest('[data-outline-row]'))
    const records = outlineRecords(this.doc.root)
    // 用節點編號沿用原本的列，只動有變的：上千列也不整份重建，捲動位置不跳
    const rows = new Map(Array.from(this.list.children, row => [row.dataset.nodeId, row]))
    const wanted = new Set(records.map(record => record.node.id))
    this.patching = true
    for (const [id, row] of rows) if (!wanted.has(id)) row.remove()
    let cursor = this.list.firstElementChild
    for (const record of records) {
      const row = rows.get(record.node.id) || createRow(record.node.id)
      // 正在等輸入法送完最後的字，先不要用文件裡的舊字蓋掉
      if (row !== this.late?.row) updateRow(row, record)
      if (row === cursor) cursor = cursor.nextElementSibling
      else this.list.insertBefore(row, cursor)
    }
    this.patching = false
    this.count.textContent = `${records.length} 個節點`
    this.applySelection(this.selection?.getSelectedIds?.() || [])
  }

  syncCollapse(focused) {
    const rows = new Map(Array.from(this.list.children, row => [row.dataset.nodeId, row]))
    for (const record of outlineRecords(this.doc.root)) {
      const row = rows.get(record.node.id)
      if (row) updateFold(row, record)
    }
    if (!focused?.hidden) return
    this.commitRow(focused)
    this.restoreRow(focused.dataset.nodeId, null)
  }

  applySelection(ids) {
    const selected = new Set(ids)
    this.list.querySelectorAll('[data-outline-row]').forEach(row => {
      row.classList.toggle('is-selected', selected.has(row.dataset.nodeId))
    })
  }

  open() {
    this.opened = true
    this.container.hidden = false
    this.refresh(true)
  }

  close() {
    this.opened = false
    this.container.hidden = true
  }
}

// 手機打字的那一行要在浮在下面的工具列上方
function keepCaretAboveBars(list) {
  if (!document.body.classList.contains('is-mobile-chrome')) return
  const editor = document.activeElement?.closest?.('[data-outline-text]')
  if (!editor || !list.contains(editor)) return
  const line = caretLine(editor)
  if (!line) return
  const visible = window.visualViewport
  const tops = [...document.querySelectorAll('.mobile-bottom-toolbar, .outline-indent-bar:not([hidden])')]
    .map(bar => bar.getBoundingClientRect()).filter(box => box.height).map(box => box.top)
  const under = line.bottom - (Math.min(visible ? visible.offsetTop + visible.height : window.innerHeight, ...tops) - 8)
  if (under <= 0) return
  for (let box = editor.parentElement; box; box = box.parentElement) {
    if (box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY)) { box.scrollTop += under; return }
  }
}

function createRow(id) {
  const row = document.createElement('div')
  row.className = 'outline-row'
  row.dataset.outlineRow = 'true'
  row.dataset.nodeId = id
  row.setAttribute('role', 'treeitem')
  const marker = document.createElement('span')
  marker.className = 'outline-marker'
  const extras = document.createElement('span')
  extras.className = 'outline-extras'
  extras.setAttribute('aria-hidden', 'true')
  const text = document.createElement('div')
  text.className = 'outline-text'
  text.dataset.outlineText = 'true'
  text.contentEditable = 'true'
  text.spellcheck = false
  row.append(marker, extras, text)
  return row
}

// 三角跟看不看得到
function updateFold(row, { node, depth, hidden }) {
  row.hidden = hidden
  // 中心主題平常不給三角，只有已經收著時給一個讓人展開
  const state = !node.children.length ? '' : node.collapsed ? 'closed' : depth > 0 ? 'open' : ''
  if ((row.dataset.branch || '') === state) return
  const marker = row.firstElementChild
  if (state) {
    row.dataset.branch = state
    marker.dataset.outlineToggle = 'true'
    marker.setAttribute('role', 'button')
    marker.setAttribute('aria-label', state === 'open' ? '收合' : '展開')
    marker.setAttribute('aria-expanded', String(state === 'open'))
    marker.title = 'Alt＋點：整枝'
  } else {
    delete row.dataset.branch
    delete marker.dataset.outlineToggle
    for (const name of ['role', 'aria-label', 'aria-expanded', 'title']) marker.removeAttribute(name)
  }
}

function updateRow(row, record) {
  const { node, depth } = record
  updateFold(row, record)
  if (row.dataset.depth !== String(depth)) {
    row.dataset.depth = String(depth)
    row.setAttribute('aria-level', String(depth + 1))
    row.style.setProperty('--outline-depth', String(depth))
  }
  const editor = row.lastElementChild
  const text = node.text || ''
  if (editor.childNodes.length > 1 || editor.firstElementChild || editor.textContent !== text) editor.textContent = text
  row.children[1].textContent = extrasLabel(node)
  row.classList.toggle('is-blank', isBlank(text))
}

// 收起來的列跳過
function visibleSibling(row, delta) {
  let next = row
  do next = delta < 0 ? next.previousElementSibling : next.nextElementSibling
  while (next?.hidden)
  return next
}

// 一個字都沒有（瀏覽器刪完字常留一個 <br>）
function isEmptyEditor(editor) {
  return Boolean(editor) && editor.textContent === '' && editor.querySelectorAll('br, div').length <= 1
}

function lineRects(editor) {
  const range = document.createRange()
  range.selectNodeContents(editor)
  return Array.from(range.getClientRects()).filter(rect => rect.height > 0)
}

function caretRect(editor) {
  const selection = window.getSelection()
  if (!selection?.rangeCount || !editor.contains(selection.focusNode)) return null
  const range = document.createRange()
  range.setStart(selection.focusNode, selection.focusOffset)
  return Array.from(range.getClientRects()).at(-1) || null
}

// 游標是不是在這一列最上（-1）或最下（1）那一行；長文字要先走完行才換列
function onEdgeLine(editor, delta) {
  const selection = window.getSelection()
  if (!selection?.isCollapsed) return false
  const lines = lineRects(editor)
  const caret = caretRect(editor)
  if (!lines.length) return true
  if (!caret) {
    const offset = readCaret(editor) ?? 0
    const text = editor.textContent
    return !(delta < 0 ? text.slice(0, offset) : text.slice(offset)).includes('\n')
  }
  const edge = delta < 0 ? lines[0] : lines.at(-1)
  return Math.abs(caret.top - edge.top) < edge.height / 2
}

// 打的字原樣存。瀏覽器在最後面自己多放的那一個換行不算（原文本來就用換行結尾時照留）。
function readEditableText(editor, previous) {
  const text = String(editor.innerText || '').replace(/\r\n?/g, '\n')
  return String(previous).endsWith('\n') ? text : text.replace(/\n$/u, '')
}

// 游標位置用「前面有幾個字（換行算一個）」記，重建列之後仍對得上。
// selectionEnd＝取選取範圍的尾端（反向選取時游標在前面）
function readCaret(editor, selectionEnd = false) {
  const selection = window.getSelection()
  if (!selection?.rangeCount || !editor.contains(selection.focusNode)) return null
  const range = document.createRange()
  range.selectNodeContents(editor)
  if (selectionEnd) range.setEnd(selection.getRangeAt(0).endContainer, selection.getRangeAt(0).endOffset)
  else range.setEnd(selection.focusNode, selection.focusOffset)
  const count = parent => Array.from(parent.childNodes).reduce((total, child) => {
    if (child.nodeType === Node.TEXT_NODE) return total + child.length
    if (child.nodeName === 'BR') return total + 1
    return total + count(child) + (child.nodeName === 'DIV' ? 1 : 0)
  }, 0)
  return count(range.cloneContents())
}

function placeCaretAt(editor, offset) {
  const text = editor.firstChild
  const length = text?.length || 0
  window.getSelection().collapse(text || editor, offset === null ? length : Math.min(offset, length))
}

function selectContents(element) {
  const selection = window.getSelection()
  const range = document.createRange()
  range.selectNodeContents(element)
  selection.removeAllRanges()
  selection.addRange(range)
}

function cssEscape(value) {
  return globalThis.CSS?.escape ? CSS.escape(value) : String(value).replace(/["\\]/g, '\\$&')
}
