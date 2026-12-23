/**
 * 選取節點（沒在打字）時的浮動列：粗體、斜體、底線、刪除線、文字顏色。
 * 滑鼠選取或多選才出現，鍵盤新增、移動時不跳出來；手機由節點旁的「樣式」鈕打開。
 */
import { registerAction, runAction } from './actions.js'
import { LAYOUT_MOVE_MS, registerOverlay } from './render.js'
import { placeNextToNode } from './toolbar-placement.js'
import { readRecentColors, rememberColor } from './recent-colors.js'
import { formatStates } from './textstyle.js'

const BUTTONS = [
  ['bold', 'toggleBold', '粗體（Ctrl+B）', '<strong>B</strong>'],
  ['italic', 'toggleItalic', '斜體（Ctrl+I）', '<em>I</em>'],
  ['underline', 'toggleUnderline', '底線（Ctrl+U）', '<u>U</u>'],
  ['strike', 'toggleStrike', '刪除線', '<s>S</s>']
]
const COMMON_COLORS = ['#111827', '#64748b', '#ffffff', '#ef4444', '#f97316', '#eab308', '#22c55e', '#3b82f6', '#8b5cf6', '#ec4899']

export function initializeNodeBar(ctx) {
  const { canvas, nodesLayer } = ctx.elements
  const bar = element('div', 'text-toolbar node-toolbar')
  bar.id = 'node-toolbar'
  bar.setAttribute('role', 'toolbar')
  bar.setAttribute('aria-label', '節點文字樣式')
  for (const [format, action, label, content] of BUTTONS) {
    const button = barButton(label, content)
    button.dataset.nodeFormat = format
    button.addEventListener('click', () => runAction(action))
    bar.append(button)
  }
  const colorButton = barButton('文字顏色', '<span class="node-toolbar__color-mark">A</span>')
  colorButton.dataset.nodeColorToggle = 'true'
  bar.append(colorButton)

  const colors = element('div', 'text-toolbar node-toolbar node-toolbar--colors')
  colors.setAttribute('aria-label', '文字顏色')
  const common = element('div', 'node-toolbar__swatches')
  common.append(...COMMON_COLORS.map(swatch))
  const caption = element('div', 'color-popover__caption')
  caption.textContent = '最近使用'
  const recent = element('div', 'node-toolbar__swatches')
  recent.dataset.recentColors = 'true'
  const footer = element('div', 'node-toolbar__footer')
  const reset = barButton('回到主題預設顏色', '預設')
  reset.addEventListener('click', () => choose(null))
  const more = element('label', 'node-toolbar__more')
  more.textContent = '更多顏色'
  const native = document.createElement('input')
  native.type = 'color'
  native.value = '#253044'
  native.addEventListener('change', () => choose(native.value))
  more.append(native)
  footer.append(reset, more)
  colors.append(common, caption, recent, footer)
  bar.hidden = true
  colors.hidden = true
  canvas.append(bar, colors)

  let open = false
  let shownKey = ''
  let gesture = false
  let frame = 0

  colorButton.addEventListener('click', () => {
    colors.hidden = !colors.hidden
    if (colors.hidden) return
    renderRecent()
    placeColors()
  })

  function choose(color) {
    colors.hidden = true
    if (color) rememberColor(color)
    runAction('setTextColor', color)
  }

  function swatch(color) {
    const button = barButton(color, '')
    button.className = 'color-swatch'
    button.dataset.color = color
    button.setAttribute('style', `--swatch: ${color}`)
    button.addEventListener('click', () => choose(color))
    return button
  }

  function renderRecent() {
    const list = readRecentColors()
    caption.hidden = list.length === 0
    recent.replaceChildren(...list.map(swatch))
  }

  function placeColors() {
    const barBox = bar.getBoundingClientRect()
    const area = canvas.getBoundingClientRect()
    const left = Math.max(8, Math.min(barBox.right - area.left - colors.offsetWidth, canvas.clientWidth - colors.offsetWidth - 8))
    const below = barBox.bottom - area.top + 6
    const top = below + colors.offsetHeight <= canvas.clientHeight - 8 ? below : barBox.top - area.top - colors.offsetHeight - 6
    colors.style.left = `${left}px`
    colors.style.top = `${Math.max(8, top)}px`
  }

  function hide() {
    open = false
    update()
  }

  function show() {
    open = true
    update()
  }

  // 擺位置要等重繪與畫布平移算完，所以排到下一格。
  function place() {
    if (bar.hidden || frame) return
    frame = window.requestAnimationFrame(() => {
      frame = 0
      const node = nodesLayer.querySelector(`[data-node-id="${CSS.escape(ctx.selection.primaryId || '')}"]`)
      if (!node || bar.hidden) return
      placeNextToNode(bar, node, nodesLayer)
      if (!colors.hidden) placeColors()
    })
  }

  function update() {
    const ids = ctx.selection.getSelectedIds()
    const visible = open && ids.length > 0 && !ctx.edit.isEditing
    bar.hidden = !visible
    canvas.classList.toggle('is-node-bar-open', visible)
    if (!visible) { colors.hidden = true; return }
    const states = formatStates(ctx.doc, ids)
    for (const button of bar.querySelectorAll('[data-node-format]')) {
      const active = states[button.dataset.nodeFormat]
      button.classList.toggle('is-active', active)
      button.setAttribute('aria-pressed', String(active))
    }
    place()
  }

  const inside = target => bar.contains(target) || colors.contains(target)
  // 按下畫布先收起來，拖節點、框選時才不會擋路；放開再出現。
  window.addEventListener('pointerdown', event => {
    if (inside(event.target)) return
    colors.hidden = true
    gesture = false
    if (!canvas.contains(event.target) || event.target.closest('.touch-node-actions, .zoom-controls, .minimap-panel')) return
    gesture = event.button === 0 && event.pointerType !== 'touch'
    hide()
  }, true)
  window.addEventListener('pointerup', () => {
    if (!gesture) return
    gesture = false
    // click／框選在 pointerup 之後才定案
    window.setTimeout(show, 0)
  }, true)
  window.addEventListener('mindflow:selectionchange', event => {
    const ids = event.detail?.ids || []
    const key = ids.slice().sort().join(' ')
    if (key !== shownKey) {
      shownKey = key
      // 鍵盤全選等多選也要有得按
      open = ids.length > 1
      colors.hidden = true
    }
    update()
  })
  ctx.edit.onSessionStart = () => {
    open = false
    bar.hidden = true
    colors.hidden = true
    canvas.classList.remove('is-node-bar-open')
  }
  // 換排法、復原之後節點會滑到別的地方：滑完再擺一次，不然會蓋住它
  let settled = 0
  registerOverlay(() => {
    place()
    window.clearTimeout(settled)
    settled = window.setTimeout(place, LAYOUT_MOVE_MS + 20)
  })
  registerAction('openNodeStyleBar', () => { show(); return true })

  // 平移縮放只需要重擺，按鈕狀態不會變。
  return { update, place }
}

function element(tag, className) {
  const node = document.createElement(tag)
  node.className = className
  return node
}

function barButton(label, content) {
  const button = document.createElement('button')
  button.type = 'button'
  button.title = label
  button.setAttribute('aria-label', label)
  button.innerHTML = content
  return button
}
