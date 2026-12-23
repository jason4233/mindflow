/**
 * 節點／畫布兩式右鍵選單；只負責選單與 action 分派，不直接修改文件。
 */
import { runAction } from './actions.js'
import { RELATION_CAPS } from './relation-geometry.js'
import { consumeContextMenuSuppression } from './selection.js'
import { isTextPress } from './text-press.js'

const NODE_MENU = [
  { label: '新增上級節點', action: 'insertParent', shortcut: 'Shift+Tab' },
  { label: '新增同級節點', action: 'insertAfter', shortcut: 'Enter' },
  { label: '新增下級節點', action: 'insertChild', shortcut: 'Tab' },
  { label: '從這裡開始演示', action: 'presentFromContext', passEvent: true },
  { label: '多選', action: 'multiSelect', mobileOnly: true },
  { label: '概要', action: 'insertSummary', mobileOnly: true },
  { label: '插入關聯線', action: 'insertRelation', shortcut: 'F4' },
  { separator: true },
  { label: '編輯文字', action: 'edit', shortcut: 'Space' },
  { label: '收合', action: 'toggleCollapse', shortcut: 'Ctrl+/', collapse: true },
  { label: '選擇', children: [
    { label: '選擇目前節點', action: 'selectContextNode' },
    { label: '選擇同級', action: 'selectSiblings', sibling: true },
    { label: '全選', action: 'selectAll', shortcut: 'Ctrl+A' }
  ] },
  { label: '插入', children: [
    { label: '圖片', action: 'insertImage', shortcut: 'Alt+P' },
    { label: '連結', action: 'insertLink', shortcut: 'Ctrl+Alt+K' },
    { label: '備註', action: 'insertNote', shortcut: 'Ctrl+Alt+M' },
    { label: '貼紙', action: 'openStickerPanel' }
  ] },
  { separator: true },
  { label: '分解（保留子節點）', action: 'dissolve', shortcut: 'Ctrl+Delete' },
  { label: '剪下', action: 'cut', shortcut: 'Ctrl+X' },
  { label: '複製', action: 'copy', shortcut: 'Ctrl+C' },
  { label: '貼上', action: 'paste', shortcut: 'Ctrl+V' },
  { label: '僅貼上文字', action: 'pasteTextOnly' },
  { label: '樣式套用到同級', action: 'applyStyleToSiblings', sibling: true },
  { label: '移除連結', action: 'removeLink' },
  { label: '刪除', action: 'remove', shortcut: 'Delete', danger: true }
]

// 目前用的那一個前面打勾
function relationMenu(caps = {}) {
  const choices = side => RELATION_CAPS.map(([type, label]) => ({ label: `${caps[side] === type ? '✓ ' : ''}${label}`, action: `relationCap:${side}:${type}` }))
  return [
    { label: '起點樣式', children: choices('start') },
    { label: '終點樣式', children: choices('end') },
    ...RELATION_MENU
  ]
}

const RELATION_MENU = [
  { label: '編輯說明文字', action: 'relationEditLabel' },
  { label: '清除樣式', action: 'relationClearStyle' },
  { separator: true },
  { label: '刪除關聯線', action: 'relationRemove', shortcut: 'Delete', danger: true }
]

// 依右鍵點到的節點調整：沒下級就沒有收合、中心主題沒有同級
function nodeMenu(element) {
  const control = element?.querySelector('[data-collapse-control]')
  const hasSiblings = element?.dataset.depth !== '0'
  const fit = items => items
    .filter(item => (!item.collapse || control) && (!item.sibling || hasSiblings))
    .map(item => item.collapse ? { ...item, label: control.classList.contains('is-collapsed') ? '展開' : '收合' }
      : item.children ? { ...item, children: fit(item.children) } : item)
  return fit(NODE_MENU)
}

const CANVAS_MENU = [
  { label: '一鍵整理', action: 'tidyLayout', shortcut: 'Ctrl+Shift+L' },
  { label: '展開／收起', children: [
    { label: '全部展開', action: 'expandAll' },
    { label: '全部收起', action: 'collapseAll' }
  ] },
  { label: '全選', action: 'selectAll', shortcut: 'Ctrl+A' },
  { separator: true },
  { label: '懸浮節點', action: 'floatingNode', shortcut: 'Shift+Alt+F', passEvent: true },
  { label: '歷史版本', action: 'history', shortcut: 'Shift+Alt+H' },
  { label: '尋找與取代', action: 'findReplace', shortcut: 'Ctrl+F' },
  { label: '更多', children: [
    { label: '專注模式', action: 'focusMode' },
    { label: '快速鍵', action: 'shortcutHelp' },
    { label: '更多選項', action: 'moreMenu' }
  ] }
]

// 手機上點外面只用來關掉這些選單，那一下不做別的事
const POPUPS = '.context-menu, .icon-menu, .insert-menu, .more-menu, .mobile-more-sheet, .viewmode-menu, .presentation-start-menu'
const BLANK = '#canvas, #world, #nodes-layer, #connections-layer'
const LONG_PRESS_MS = 520
const PRESS_SLOP = 10

const isPhone = () => document.body.classList.contains('is-mobile-chrome')

export function initializeContextMenu() {
  const menu = document.createElement('div')
  menu.className = 'context-menu'
  menu.hidden = true
  menu.setAttribute('role', 'menu')
  document.body.append(menu)
  let contextEvent = null
  let contextNodeId = null
  let contextRelationId = null

  const close = () => { menu.hidden = true; menu.replaceChildren() }
  // 目前按著畫面的手指
  const touches = new Set()

  const open = (items, event) => {
    // 長按開出來的選單會蓋到手指底下：放開那一下不能變成點了某一項
    if (touches.size) swallowTap()
    contextEvent = event
    renderItems(menu, items)
    menu.hidden = false
    menu.style.left = '0px'
    menu.style.top = '0px'
    menu.scrollTop = 0
    keepInside(event.clientX, event.clientY)
    menu.querySelector('button:not([disabled])')?.focus({ preventScroll: true })
  }

  const keepInside = (x, y) => {
    const rect = menu.getBoundingClientRect()
    menu.style.left = `${Math.max(8, Math.min(window.innerWidth - rect.width - 8, x))}px`
    menu.style.top = `${Math.max(8, Math.min(window.innerHeight - rect.height - 8, y))}px`
  }

  // 要掛在 window capture、而且早於 touch.js：觸控手勢在畫布上的按下不會傳到 document
  let press = null
  const cancelPress = () => {
    window.clearTimeout(press?.timer)
    press = null
  }
  const dismissByTouch = event => {
    if (event.pointerType !== 'touch') return
    const popups = Array.from(document.querySelectorAll(POPUPS)).filter(popup => !popup.hidden)
    if (popups.length && !popups.some(popup => popup.contains(event.target))) {
      popups.forEach(popup => { popup.hidden = true })
      document.querySelector('.viewmode-button')?.setAttribute('aria-expanded', 'false')
      event.preventDefault()
      event.stopImmediatePropagation()
      swallowTap()
      return
    }
    touches.add(event.pointerId)
    cancelPress()
    const canvas = document.querySelector('#canvas')
    if (touches.size !== 1 || !event.target.matches?.(BLANK) || !canvas?.contains(event.target)) return
    if (canvas.classList.contains('is-relation-picking') || document.body.matches('.is-presentation-mode, .is-multiselect')) return
    const at = { clientX: event.clientX, clientY: event.clientY, target: canvas }
    press = {
      id: event.pointerId,
      at,
      timer: window.setTimeout(() => {
        press = null
        contextNodeId = null
        open(CANVAS_MENU, at)
      }, LONG_PRESS_MS)
    }
  }
  const trackPress = event => {
    if (press?.id === event.pointerId && Math.hypot(event.clientX - press.at.clientX, event.clientY - press.at.clientY) > PRESS_SLOP) cancelPress()
  }
  const releaseTouch = event => {
    // touch.js 開選單前補送的假 pointercancel 不算放開
    if (!event.isTrusted) return
    touches.delete(event.pointerId)
    if (press?.id === event.pointerId) cancelPress()
  }
  window.addEventListener('pointerdown', dismissByTouch, true)
  window.addEventListener('pointermove', trackPress, true)
  window.addEventListener('pointerup', releaseTouch, true)
  window.addEventListener('pointercancel', releaseTouch, true)

  // 手機：子選單在原地往下展開。電腦：滑過去時放不下就換邊、往上推。
  const openSubmenu = button => {
    const wasOpen = button.classList.contains('is-open')
    menu.querySelectorAll('.has-submenu.is-open').forEach(other => other.classList.remove('is-open'))
    button.classList.toggle('is-open', !wasOpen)
    keepInside(parseFloat(menu.style.left), parseFloat(menu.style.top))
    button.scrollIntoView({ block: 'nearest' })
  }
  const placeSubmenu = event => {
    const button = event.target.closest?.('.has-submenu')
    const submenu = button?.querySelector(':scope > .context-submenu')
    if (!submenu || isPhone()) return
    Object.assign(submenu.style, { left: '', right: '', top: '' })
    let rect = submenu.getBoundingClientRect()
    if (!rect.width) return
    if (rect.right > window.innerWidth - 8) Object.assign(submenu.style, { left: 'auto', right: 'calc(100% - 2px)' })
    else if (rect.left < 8) Object.assign(submenu.style, { left: 'calc(100% - 2px)', right: 'auto' })
    rect = submenu.getBoundingClientRect()
    const over = rect.bottom - (window.innerHeight - 8)
    if (over > 0) submenu.style.top = `${-6 - over}px`
  }
  menu.addEventListener('pointerover', placeSubmenu)
  menu.addEventListener('focusin', placeSubmenu)

  const handleContextMenu = event => {
    // 右鍵框選剛結束：吃掉這個 contextmenu，也擋掉瀏覽器原生選單（放開點可能在畫布外，例如側欄）
    if (consumeContextMenuSuppression()) { event.preventDefault(); return }
    const canvas = event.target.closest('#canvas')
    if (!canvas || isTextPress(event)) return
    event.preventDefault()
    const node = event.target.closest('.mind-node')
    contextNodeId = node?.dataset.nodeId || null
    if (contextNodeId) {
      window.dispatchEvent(new CustomEvent('mindflow:contexttarget', { detail: { nodeId: contextNodeId } }))
      open(nodeMenu(node), event)
      return
    }
    const relationId = event.target.closest('[data-relation-id]')?.dataset.relationId
    contextRelationId = relationId || null
    open(relationId ? relationMenu(runAction('getRelationCaps', relationId)) : CANVAS_MENU, event)
  }

  menu.addEventListener('click', event => {
    const button = event.target.closest('[data-context-action]')
    if (!button) {
      const parent = event.target.closest('.has-submenu')
      if (parent && isPhone()) openSubmenu(parent)
      return
    }
    const action = button.dataset.contextAction
    close()
    if (action === 'selectContextNode') {
      if (contextNodeId) window.dispatchEvent(new CustomEvent('mindflow:contexttarget', { detail: { nodeId: contextNodeId } }))
      return
    }
    if (action.startsWith('relationCap:')) runAction('relationCap', contextRelationId, ...action.split(':').slice(1))
    else if (action.startsWith('relation')) runAction(action, contextRelationId)
    else runAction(action, button.dataset.passEvent === 'true' ? contextEvent : undefined)
  })
  document.addEventListener('contextmenu', handleContextMenu)
  document.addEventListener('pointerdown', event => { if (!menu.hidden && !menu.contains(event.target)) close() })
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') close()
    if (menu.hidden) return
    const buttons = Array.from(menu.querySelectorAll(':scope > button:not([hidden])'))
    const index = buttons.indexOf(document.activeElement)
    if (event.key === 'ArrowDown') { event.preventDefault(); buttons[(index + 1 + buttons.length) % buttons.length]?.focus() }
    if (event.key === 'ArrowUp') { event.preventDefault(); buttons[(index - 1 + buttons.length) % buttons.length]?.focus() }
  })

  return {
    destroy() {
      close()
      menu.remove()
      document.removeEventListener('contextmenu', handleContextMenu)
      window.removeEventListener('pointerdown', dismissByTouch, true)
      window.removeEventListener('pointermove', trackPress, true)
      window.removeEventListener('pointerup', releaseTouch, true)
      window.removeEventListener('pointercancel', releaseTouch, true)
    }
  }
}

// 關掉選單那一下放開後合成的 click 一併吃掉；手指滑走或被系統取消就不會有 click
function swallowTap() {
  // 放開之後 click 會晚一點才到（手機忙的時候更晚），所以等到真的收到、或下一次按下為止
  const stop = () => {
    window.removeEventListener('click', swallow, true)
    window.removeEventListener('pointerdown', next, true)
    window.removeEventListener('pointercancel', next, true)
    window.removeEventListener('keydown', next, true)
  }
  const swallow = event => {
    if (!event.isTrusted) return
    event.preventDefault()
    event.stopImmediatePropagation()
    stop()
  }
  const next = event => { if (event.isTrusted) stop() }
  window.addEventListener('click', swallow, true)
  // 手勢被系統取消就不會有 click；鍵盤按出來的 click 也不能吃掉
  window.addEventListener('pointercancel', next, true)
  window.addEventListener('keydown', next, true)
  // 正在處理的這次按下不算下一次
  window.setTimeout(() => window.addEventListener('pointerdown', next, true), 0)
}

function renderItems(mount, items) {
  mount.replaceChildren()
  items.filter(item => !item.mobileOnly || isPhone()).forEach(item => {
    if (item.separator) {
      const separator = document.createElement('hr')
      separator.setAttribute('role', 'separator')
      mount.append(separator)
      return
    }
    const button = document.createElement('button')
    button.type = 'button'
    button.setAttribute('role', 'menuitem')
    button.classList.toggle('is-danger', Boolean(item.danger))
    const label = document.createElement('span')
    label.textContent = item.label
    const shortcut = document.createElement('kbd')
    shortcut.textContent = item.children ? '›' : (item.shortcut || '')
    button.append(label, shortcut)
    if (item.action) {
      button.dataset.contextAction = item.action
      if (item.passEvent) button.dataset.passEvent = 'true'
    }
    if (item.children) {
      button.classList.add('has-submenu')
      const submenu = document.createElement('div')
      submenu.className = 'context-submenu'
      submenu.setAttribute('role', 'menu')
      renderItems(submenu, item.children)
      button.append(submenu)
    }
    mount.append(button)
  })
}
