/**
 * 滑鼠／手指用完按鈕、下拉、滑桿後把焦點還給畫布，快捷鍵才不會失效。
 * 界線：只有指標操作才收回焦點；用鍵盤走到控制項上操作（click 的 detail 為 0）一律不動；
 * 文字框、焦點所在的對話框／抽屜、文字格式工具列不搶。另外 Esc 關掉插入／更多／右鍵選單。
 */
import { isTypingField } from './text-press.js'
import { isImeKey } from '../ime.js'

const RELEASABLE = 'button, [role="button"], [role^="menuitem"], a[href], input[type="checkbox"], input[type="radio"], input[type="range"]'
const PANELS = '[role="dialog"], .phasec-drawer, .feature-drawer, .find-replace-panel, dialog[open]'
const FOCUSABLE = 'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])'
const POPOVERS = '.insert-menu, .more-menu, .context-menu'
// 打字中的文字工具列要把游標留在字上；選取節點用的浮動列跟一般按鈕一樣把焦點還給畫布。
const TYPING_TOOLBAR = '.text-toolbar:not(.node-toolbar)'

export function initializeKeyboardFocus({ canvas, windowRef = window, documentRef = document }) {
  let pointerTarget = null
  let dialogOpenedByPointer = false
  let pressedPanel = null
  const later = run => windowRef.setTimeout(run, 0)
  const toCanvas = () => canvas.focus({ preventScroll: true })
  const release = control => later(() => {
    if (documentRef.querySelector('dialog[open]')) dialogOpenedByPointer = true
    const active = documentRef.activeElement
    if (active && active !== documentRef.body && !active.closest('[hidden]')) {
      // 焦點在開著的面板裡：搶回畫布的話，Delete／Tab／打字會改到面板底下的心智圖
      if (active.closest(PANELS)) return
      // 延遲期間焦點已經移到別的地方就不動它
      if (active !== control || !active.matches(RELEASABLE)) return
    }
    toCanvas()
  })

  windowRef.addEventListener('pointerdown', event => {
    pointerTarget = event.target
    pressedPanel = event.target.closest?.(PANELS) || null
  }, true)
  windowRef.addEventListener('click', event => {
    if (event.detail === 0 || event.target.closest?.(TYPING_TOOLBAR)) return
    const control = event.target.closest?.(RELEASABLE)
    if (control) release(control)
  }, true)
  // 拖滑桿放開在元件外不一定有 click
  windowRef.addEventListener('pointerup', () => {
    if (pointerTarget?.matches?.('input[type="range"]')) release(pointerTarget)
  }, true)
  // 下拉、色票：選完才收回；選之前保持焦點
  documentRef.addEventListener('change', event => {
    const target = event.target
    if (pointerTarget !== target || !target.matches?.('select, input[type="color"]')) return
    if (target.closest(`${TYPING_TOOLBAR}, dialog`)) return
    later(toCanvas)
  }, true)
  documentRef.addEventListener('close', () => {
    if (!dialogOpenedByPointer) return
    dialogOpenedByPointer = false
    // 原生 dialog 關閉會把焦點還給開它的按鈕
    release(documentRef.activeElement)
  }, true)

  // 目前「人在哪個面板裡」。點面板空白處時焦點會掉到 body（或 dialog 本身），一樣算在裡面。
  const currentPanel = () => {
    const active = documentRef.activeElement
    const panel = active && active !== documentRef.body ? active.closest(PANELS) : pressedPanel
    if (!panel?.isConnected || panel.closest('[hidden]') || (panel.tagName === 'DIALOG' && !panel.open)) return null
    return panel
  }
  // 面板開著時這些鍵不能漏到底下的心智圖
  const guardPanel = event => {
    const panel = currentPanel()
    if (!panel) return false
    const active = documentRef.activeElement
    if (event.key === 'Tab') {
      // 組字中的 Tab 是給輸入法選字的：不換焦點，瀏覽器預設的跳格也擋掉
      if (isImeKey(event)) {
        event.preventDefault()
        event.stopPropagation()
        return true
      }
      // Tab 只在面板裡輪，走出去會落到畫布、接著打字就改到節點
      const items = Array.from(panel.querySelectorAll(FOCUSABLE)).filter(item => !item.disabled && item.getClientRects().length > 0)
      if (items.length === 0) event.preventDefault()
      else {
        const index = items.indexOf(active)
        const next = index < 0 ? 0 : (index + (event.shiftKey ? -1 : 1) + items.length) % items.length
        event.preventDefault()
        items[next].focus()
      }
      event.stopPropagation()
      return true
    }
    if (active !== documentRef.body && active !== panel) return false
    event.stopPropagation()
    return true
  }
  windowRef.addEventListener('paste', event => {
    const active = documentRef.activeElement
    // 焦點在面板的按鈕上時，原生 paste 會落到 body 再貼進畫布
    if (currentPanel() && !active?.matches?.('input, textarea, [contenteditable="true"]')) event.stopImmediatePropagation()
  }, true)

  windowRef.addEventListener('keydown', event => {
    pointerTarget = null
    if (event.key !== 'Escape' && guardPanel(event)) return
    if (event.key !== 'Escape' || isImeKey(event) || isTypingField(documentRef.activeElement)) return
    const open = Array.from(documentRef.querySelectorAll(POPOVERS)).filter(menu => !menu.hidden)
    if (!open.length) return
    open.forEach(menu => { menu.hidden = true })
    event.preventDefault()
    event.stopPropagation()
    toCanvas()
  }, true)
}
