/**
 * C2 行動版 chrome：只重組既有操作入口，不複製 editor command 邏輯。
 */
import { runAction } from './actions.js'
import { initializeModes } from './modes.js'
import { showNotice } from '../notice-bar.mjs'
import { mountTextSection } from './mobiletext.js'

const MOBILE_BREAKPOINT = 768
const MOBILE_QUERY = `(max-width: ${MOBILE_BREAKPOINT - 1}px), (pointer: coarse)`

export function shouldUseMobileChrome({ width, coarsePointer = false } = {}) {
  const viewportWidth = Number.isFinite(Number(width)) ? Number(width) : Infinity
  return viewportWidth < MOBILE_BREAKPOINT || Boolean(coarsePointer)
}

export function getKeyboardInset({ layoutHeight, viewportHeight, viewportOffsetTop = 0 } = {}) {
  const layout = Math.max(0, Number(layoutHeight) || 0)
  const viewport = Math.max(0, Number(viewportHeight) || 0)
  const offset = Math.max(0, Number(viewportOffsetTop) || 0)
  return Math.max(0, Math.round(layout - viewport - offset))
}

export function initMobileChrome(ctx = {}) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {}

  ensureMobileStyles()
  const media = window.matchMedia(MOBILE_QUERY)
  const editorChrome = mountEditorChrome(ctx)
  const dashboardChrome = mountDashboardChrome()
  const visualViewport = window.visualViewport

  const updateKeyboardInset = () => {
    const root = document.documentElement
    if (!visualViewport) {
      root.style.setProperty('--mobile-keyboard-inset', '0px')
      return
    }
    const layoutHeight = root.clientHeight || window.innerHeight
    const inset = getKeyboardInset({
      layoutHeight,
      viewportHeight: visualViewport.height,
      viewportOffsetTop: visualViewport.offsetTop
    })
    root.style.setProperty('--mobile-keyboard-inset', `${inset}px`)
  }

  const applyMode = () => {
    const enabled = media.matches || shouldUseMobileChrome({
      width: window.innerWidth,
      coarsePointer: window.matchMedia('(pointer: coarse)').matches
    })
    document.documentElement.classList.toggle('is-mobile-chrome', enabled)
    document.body?.classList.toggle('is-mobile-chrome', enabled)
    // 手機沒有 Ctrl 鍵
    const search = document.querySelector('#global-search-input')
    if (search?.placeholder) search.placeholder = search.placeholder.replace('（Ctrl+K）', '') + (enabled ? '' : '（Ctrl+K）')
    editorChrome?.setEnabled(enabled)
    dashboardChrome?.setEnabled(enabled)
    updateKeyboardInset()
  }

  media.addEventListener?.('change', applyMode)
  window.addEventListener('resize', applyMode)
  visualViewport?.addEventListener('resize', updateKeyboardInset)
  visualViewport?.addEventListener('scroll', updateKeyboardInset)
  applyMode()

  return () => {
    media.removeEventListener?.('change', applyMode)
    window.removeEventListener('resize', applyMode)
    visualViewport?.removeEventListener('resize', updateKeyboardInset)
    visualViewport?.removeEventListener('scroll', updateKeyboardInset)
    editorChrome?.destroy()
    dashboardChrome?.destroy()
    document.documentElement.classList.remove('is-mobile-chrome')
    document.body?.classList.remove('is-mobile-chrome')
    document.documentElement.style.removeProperty('--mobile-keyboard-inset')
  }
}

function ensureMobileStyles() {
  if (document.querySelector('link[data-mobile-styles]')) return
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = 'css/mobile.css'
  link.dataset.mobileStyles = 'true'
  document.head.append(link)
}

function mountEditorChrome(ctx) {
  if (!document.querySelector('.editor-page')) return null
  let wasEnabled = false
  let toolbar = document.querySelector('.mobile-bottom-toolbar')
  const created = !toolbar
  if (!toolbar) {
    toolbar = document.createElement('nav')
    toolbar.className = 'mobile-bottom-toolbar'
    toolbar.setAttribute('aria-label', '行動版編輯工具列')
    toolbar.append(
      createProxyButton({ key: 'add', icon: '＋', label: '節點', invoke: () => addAndType(ctx, 'insertChild') }),
      createProxyButton({ key: 'undo', icon: '↶', label: '復原', target: '#undo-button', mirrorDisabled: true }),
      createProxyButton({ key: 'redo', icon: '↷', label: '重做', target: '#redo-button', mirrorDisabled: true }),
      createProxyButton({ key: 'insert', icon: '⊕', label: '插入', target: '#insert-button' }),
      createProxyButton({ key: 'layout', icon: '▦', label: '佈局', invoke: () => ctx.sidepanel?.showTab?.('layout') }),
      createProxyButton({ key: 'theme', icon: '✦', label: '主題', invoke: () => ctx.sidepanel?.showTab?.('theme') })
    )
    document.body.append(toolbar)
  }

  const syncDisabled = () => {
    toolbar.querySelectorAll('[data-mobile-target]').forEach(button => {
      const source = document.querySelector(button.dataset.mobileTarget)
      button.disabled = Boolean(source?.disabled)
    })
  }
  const observer = new MutationObserver(syncDisabled)
  document.querySelectorAll('#undo-button, #redo-button').forEach(source => {
    observer.observe(source, { attributes: true, attributeFilter: ['disabled'] })
  })
  syncDisabled()
  const extras = addMenuEntries()
  const destroyModes = initializeModes(ctx)
  // 第一次進到手機版面才建，電腦版的畫面上不多任何東西
  let node = null

  return {
    setEnabled(enabled) {
      // 行動 drawer 若沿用桌面初始開啟狀態會整頁遮住畫布；只在進入行動模式時收合一次。
      if (enabled && !wasEnabled) ctx.sidepanel?.setOpen?.(false)
      wasEnabled = enabled
      toolbar.setAttribute('aria-hidden', String(!enabled))
      if ('inert' in toolbar) toolbar.inert = !enabled
      if (enabled && !node && ctx.selection) node = mountNodeChrome(ctx)
      node?.setEnabled(enabled)
    },
    destroy() {
      observer.disconnect()
      extras.forEach(button => button.remove())
      destroyModes()
      node?.destroy()
      if (created) toolbar.remove()
    }
  }
}

// 電腦版頂列有、手機藏起來的功能，放進插入與更多選單（選單自己的點擊處理會照 action 名稱執行）
function addMenuEntries() {
  const create = (kind, action, icon, label) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset[`${kind}Action`] = action
    button.dataset.mobileExtra = 'true'
    const glyph = document.createElement('span')
    glyph.textContent = icon
    const text = document.createElement(kind === 'insert' ? 'strong' : 'span')
    text.textContent = label
    if (kind === 'insert') button.append(glyph, text)
    else button.append(text)
    return button
  }
  const insert = [['insertSummary', '}', '概要'], ['insertRelation', '⌁', '關聯線'], ['presentation', '▷', '演示'], ['expandAll', '⊞', '全部展開'], ['collapseAll', '⊟', '全部收起']]
    .map(([action, icon, label]) => create('insert', action, icon, label))
  const more = [['presentation', '', '演示'], ['multiSelect', '', '多選'], ['expandAll', '', '全部展開'], ['collapseAll', '', '全部收起']]
    .map(([action, icon, label]) => create('more', action, icon, label))
  document.querySelector('.insert-menu')?.append(...insert)
  document.querySelector('.more-menu')?.prepend(...more)
  return [...insert, ...more]
}

/** 加一個節點並直接打字。整段要在同一次點按裡做完，手機鍵盤才不會收掉。 */
function addAndType(ctx, action) {
  const { edit, selection } = ctx
  if (edit.isEditing) {
    const { id } = edit.session
    edit.commit()
    selection.set([id])
  }
  // 純大綱時畫布藏著：新節點要在大綱那一列打字（先離開原本那列，字才收得下、清單才會重排）
  const inOutline = Boolean(ctx.elements?.canvas?.hidden)
  if (inOutline) document.activeElement?.blur?.()
  const before = selection.primaryId
  runAction(action)
  if (selection.primaryId && selection.primaryId !== before) {
    if (inOutline) typeInOutline(selection.primaryId)
    else edit.start(selection.primaryId)
  }
  ctx.revealSelected?.()
}

// 組字中直接換行，瀏覽器會把還沒選的字整段換掉：離開焦點再回來，讓輸入法先把字定下來
function endComposition() {
  const editor = document.activeElement
  const selection = window.getSelection()
  if (!editor?.isContentEditable || !selection.rangeCount) return
  const range = selection.getRangeAt(0).cloneRange()
  editor.blur()
  editor.focus({ preventScroll: true })
  selection.removeAllRanges()
  selection.addRange(range)
}

function typeInOutline(id) {
  const editor = document.querySelector(`[data-outline-row][data-node-id="${CSS.escape(id)}"] [data-outline-text]`)
  if (!editor) return
  editor.focus()
  window.getSelection().selectAllChildren(editor)
}

/** 選到節點時的底部動作列、「更多」，以及打字時鍵盤上方的四顆。 */
function mountNodeChrome(ctx) {
  const { selection, edit, manager } = ctx
  const button = (label, run, data = {}) => {
    const item = document.createElement('button')
    item.type = 'button'
    item.textContent = label
    Object.assign(item.dataset, data)
    item.addEventListener('click', run)
    return item
  }
  let closeDeleted = null
  let composing = false
  document.addEventListener('compositionstart', () => { composing = true }, true)
  document.addEventListener('compositionend', () => { composing = false }, true)

  const remove = () => {
    if (!runAction('remove')) return
    const command = manager.undoStack.at(-1)
    closeDeleted?.()
    closeDeleted = showNotice('已刪除', {
      // 之後又改過別的就不能拿這顆復原，不然退掉的是別的事
      actions: [{ label: '復原', run: () => { if (manager.undoStack.at(-1) === command) runAction('undo') } }]
    })
  }

  const bar = document.createElement('nav')
  bar.className = 'mobile-node-toolbar touch-node-actions'
  bar.dataset.touchNodeActions = 'true'
  bar.setAttribute('role', 'toolbar')
  bar.setAttribute('aria-label', '節點快捷操作')

  const sheet = document.createElement('div')
  sheet.className = 'mobile-more-sheet'
  sheet.setAttribute('role', 'menu')
  sheet.hidden = true
  const closeSheet = () => { sheet.hidden = true }
  const more = (key, label, run) => button(label, () => { closeSheet(); run() }, { mobileMore: key })
  sheet.append(
    more('undo', '復原', () => runAction('undo')),
    more('redo', '重做', () => runAction('redo')),
    more('parent', '上級節點', () => addAndType(ctx, 'insertParent')),
    more('cut', '剪下', () => runAction('cut')),
    more('collapse', '收合／展開', () => runAction('toggleCollapse')),
    more('text', '文字樣式', () => runAction('openNodeStyleBar')),
    more('style', '樣式面板', () => { runAction('openStylePanel'); ctx.revealSelected?.() }),
    more('summary', '概要', () => runAction('insertSummary')),
    more('relation', '關聯線', () => runAction('insertRelation')),
    more('multi', '多選', () => runAction('multiSelect')),
    more('present', '演示', () => runAction('presentation')),
    more('insert', '插入', () => document.querySelector('#insert-button')?.click()),
    more('layout', '佈局', () => ctx.sidepanel?.showTab?.('layout')),
    more('theme', '主題', () => ctx.sidepanel?.showTab?.('theme'))
  )

  bar.append(
    button('編輯', () => { edit.start(selection.primaryId); ctx.revealSelected?.() }, { touchAction: 'edit' }),
    button('同級', () => addAndType(ctx, 'insertAfter'), { touchAction: 'insertAfter' }),
    button('下級', () => addAndType(ctx, 'insertChild'), { touchAction: 'insertChild' }),
    button('刪除', remove, { touchAction: 'remove' }),
    button('複製', () => { if (runAction('copy')) showNotice('已複製') }, { touchAction: 'copy' }),
    button('貼上', () => runAction('paste'), { touchAction: 'paste' }),
    button('更多', () => { sheet.hidden = !sheet.hidden }, { touchAction: 'more' })
  )
  // 「插入」選單點外面就收：這一下不能被它當成外面
  sheet.addEventListener('pointerdown', event => event.stopPropagation())
  document.body.append(bar, sheet)

  const keys = document.createElement('div')
  keys.className = 'mobile-typing-keys'
  keys.append(
    button('同級', () => addAndType(ctx, 'insertAfter'), { typingKey: 'sibling' }),
    button('下級', () => addAndType(ctx, 'insertChild'), { typingKey: 'child' }),
    button('換行', () => {
      if (composing) endComposition()
      document.execCommand('insertLineBreak')
    }, { typingKey: 'newline' }),
    button('收鍵盤', () => { edit.commit(); document.activeElement?.blur?.() }, { typingKey: 'done' })
  )
  // 按這幾顆不能讓焦點離開正在打的字，鍵盤才不會收
  for (const type of ['pointerdown', 'mousedown']) keys.addEventListener(type, event => event.preventDefault())
  document.querySelector('#text-toolbar')?.prepend(keys)

  const sync = () => {
    const ids = selection.getSelectedIds()
    const hasRoot = ids.includes(ctx.doc.root.id)
    document.body.classList.toggle('has-node-selection', ids.length > 0)
    const disable = (action, off) => { bar.querySelector(`[data-touch-action="${action}"]`).disabled = off }
    disable('edit', ids.length !== 1)
    disable('insertAfter', selection.primaryId === ctx.doc.root.id)
    disable('remove', hasRoot)
    if (!ids.length) closeSheet()
  }
  const outside = event => { if (!sheet.hidden && !sheet.contains(event.target) && !bar.contains(event.target)) closeSheet() }
  window.addEventListener('mindflow:selectionchange', sync)
  window.addEventListener('pointerdown', outside, true)
  const removeText = mountTextSection(ctx)
  sync()

  return {
    setEnabled(enabled) {
      bar.inert = !enabled
      keys.hidden = !enabled
      if (!enabled) closeSheet()
    },
    destroy() {
      window.removeEventListener('mindflow:selectionchange', sync)
      window.removeEventListener('pointerdown', outside, true)
      closeSheet()
      removeText?.()
      for (const element of [bar, sheet, keys]) element.remove()
      document.body.classList.remove('has-node-selection')
    }
  }
}

function createProxyButton({ key, icon, label, target, invoke, mirrorDisabled = false }) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'mobile-bottom-toolbar__button'
  button.dataset.mobileAction = key
  if (mirrorDisabled && target) button.dataset.mobileTarget = target
  button.setAttribute('aria-label', label)

  const glyph = document.createElement('span')
  glyph.className = 'mobile-bottom-toolbar__icon'
  glyph.textContent = icon
  const text = document.createElement('span')
  text.className = 'mobile-bottom-toolbar__label'
  text.textContent = label
  button.append(glyph, text)

  button.addEventListener('click', () => {
    if (invoke) invoke()
    else document.querySelector(target)?.click()
  })
  return button
}

function mountDashboardChrome() {
  const topbar = document.querySelector('.dashboard-topbar')
  const sidebar = document.querySelector('.dashboard-sidebar')
  if (!topbar || !sidebar) return null

  if (!sidebar.id) sidebar.id = 'dashboard-mobile-drawer'
  let toggle = topbar.querySelector('.dashboard-hamburger')
  let backdrop = document.querySelector('.dashboard-drawer-backdrop')
  const createdToggle = !toggle
  const createdBackdrop = !backdrop

  if (!toggle) {
    toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.className = 'dashboard-hamburger'
    toggle.setAttribute('aria-label', '開啟導覽選單')
    toggle.setAttribute('aria-controls', sidebar.id)
    toggle.innerHTML = '<span></span><span></span><span></span>'
    topbar.prepend(toggle)
  }
  if (!backdrop) {
    backdrop = document.createElement('button')
    backdrop.type = 'button'
    backdrop.className = 'dashboard-drawer-backdrop'
    backdrop.setAttribute('aria-label', '關閉導覽選單')
    document.body.append(backdrop)
  }

  const setOpen = open => {
    document.body.classList.toggle('is-dashboard-drawer-open', open)
    toggle.setAttribute('aria-expanded', String(open))
    toggle.setAttribute('aria-label', open ? '關閉導覽選單' : '開啟導覽選單')
  }
  const onToggle = () => setOpen(toggle.getAttribute('aria-expanded') !== 'true')
  const onSidebarClick = event => {
    if (event.target.closest('button, a')) setOpen(false)
  }
  // 往左滑關抽屜
  let swipeFrom = null
  const onTouchStart = event => { swipeFrom = event.touches[0] ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null }
  const onTouchEnd = event => {
    const end = event.changedTouches[0]
    if (!swipeFrom || !end) return
    const dx = end.clientX - swipeFrom.x
    if (dx < -60 && Math.abs(dx) > Math.abs(end.clientY - swipeFrom.y)) setOpen(false)
    swipeFrom = null
  }
  // 橫向滑不能交給瀏覽器當捲動：抽屜收走之後，下一下點按會被吃掉
  const onTouchMove = event => {
    const move = event.touches[0]
    if (swipeFrom && move && event.cancelable && Math.abs(move.clientX - swipeFrom.x) > Math.abs(move.clientY - swipeFrom.y)) event.preventDefault()
  }
  for (const surface of [sidebar, backdrop]) {
    surface.addEventListener('touchmove', onTouchMove, { passive: false })
    surface.addEventListener('touchstart', onTouchStart, { passive: true })
    surface.addEventListener('touchend', onTouchEnd, { passive: true })
  }
  toggle.addEventListener('click', onToggle)
  backdrop.addEventListener('click', () => setOpen(false))
  sidebar.addEventListener('click', onSidebarClick)
  setOpen(false)

  return {
    setEnabled(enabled) {
      toggle.setAttribute('aria-hidden', String(!enabled))
      if (!enabled) setOpen(false)
    },
    destroy() {
      setOpen(false)
      toggle.removeEventListener('click', onToggle)
      sidebar.removeEventListener('click', onSidebarClick)
      if (createdToggle) toggle.remove()
      if (createdBackdrop) backdrop.remove()
    }
  }
}
