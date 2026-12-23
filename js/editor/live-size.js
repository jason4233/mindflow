/**
 * 打字中節點框跟著長大。只改大小和位置：正在編輯的那個元素一律不重建（組字會斷、游標會跑）。
 * 其他節點的大小沿用進打字時量好的那一份，每打一個字只量正在打的這一顆；大小沒變就不重排。
 */
import { findNode } from './model.js'
import { layout } from './layout.js'
// 整包匯入：有些考題用假的 render.js 開編輯器，少一個名字也要載得起來
import * as renderer from './render.js'

const TOP_CHROME = 64 // 畫布上方浮著的標題列
const MARGIN = 8
const SIDE = 24 // 左右跟收下後帶進畫面的留白一樣，放開才不會再橫移一下
// 大圖整張重排一次要好幾格畫面：打字時只長自己這一格，停手才讓別人讓位
export const BIG_MAP = 300
export const SETTLE_MS = 250
const PENDING_CSS = { fontSize: value => `${value}px`, fontFamily: String, lineHeight: String, align: String }

/** 游標所在那一行的框；空行量不到游標時退回游標所在的元素。 */
export function caretRect(textElement) {
  const selection = window.getSelection()
  if (!selection?.rangeCount || !textElement.contains(selection.focusNode)) return null
  const range = document.createRange()
  range.setStart(selection.focusNode, selection.focusOffset)
  let rect = range.getClientRects()[0]
  if (!rect?.height) {
    const near = selection.focusNode.childNodes?.[selection.focusOffset] ?? selection.focusNode
    if (near.nodeType === 1) rect = near.getBoundingClientRect()
    else { range.selectNodeContents(near); rect = [...range.getClientRects()].at(-1) }
  }
  return rect?.height ? rect : null
}

/**
 * 畫布上沒有被頂列、右邊開著的面板（樣式、備註、歷史版本）蓋住的範圍：上緣和右緣。
 * 手機的面板從下面拉起、跟畫面一樣寬，不算在這裡。
 */
export function clearArea(box) {
  const header = document.querySelector('#editor-toolbar')?.getBoundingClientRect()
  let right = box.right
  for (const panel of document.querySelectorAll('#sidepanel:not(.is-collapsed), .feature-drawer:not([hidden]), .history-panel:not([hidden])')) {
    const { left, width } = panel.getBoundingClientRect()
    if (width && width < box.width / 2) right = Math.min(right, left)
  }
  // 窄視窗的頂列有兩排
  return { top: Math.max(box.top + TOP_CHROME, header?.height ? header.bottom + MARGIN : 0), right }
}

// .world 正在做平移過渡時，「目標 transform」與「目前畫面上的 transform」的差：量到的框要加上它才是最後的位置
export function settledOffset(world) {
  if (!world?.classList.contains('is-revealing')) return { x: 0, y: 0 }
  const target = new DOMMatrix(world.style.transform)
  const current = new DOMMatrix(getComputedStyle(world).transform)
  return { x: target.e - current.e, y: target.f - current.f }
}

// 靠父節點那一邊在畫面上不動，框往外長
const anchor = (position, sameSide) => {
  const side = sameSide ? position.side : null
  return {
    x: side === 'left' ? position.x + position.w : side === 'right' ? position.x : position.x + position.w / 2,
    y: side === 'down' ? position.y : side === 'up' ? position.y + position.h : position.y + position.h / 2
  }
}

/** 只改這一框的大小，靠父節點那一邊不動；別人不讓位。 */
export function growBox(element, position, size) {
  const at = anchor(position, true)
  const side = position.side
  element.style.left = `${side === 'left' ? at.x - size.w : side === 'right' ? at.x : at.x - size.w / 2}px`
  element.style.top = `${side === 'down' ? at.y : side === 'up' ? at.y - size.h : at.y - size.h / 2}px`
  element.style.width = `${size.w}px`
  element.style.height = `${size.h}px`
}

export function initLiveSize({ doc, edit, viewport, measureFn, svgLayer, nodesLayer, canvas, getPositions, setPositions, revealMargin }) {
  let state = null

  // 自己挪過多少要記著：按 Esc 才放得回去（使用者自己拖的不算）
  const pan = (dx, dy) => {
    if (!dx && !dy) return
    const { panX, panY } = viewport.getState()
    viewport.setPan(panX + dx, panY + dy)
    if (state) { state.dx += dx; state.dy += dy }
  }

  const apply = (id, next) => {
    const before = getPositions().get(id)
    const after = next.get(id)
    setPositions(next)
    if (state) state.mine = next
    renderer.reflow(doc, next, { svgLayer, nodesLayer })
    if (!before || !after) return
    const from = anchor(before, before.side === after.side)
    const to = anchor(after, before.side === after.side)
    const { zoom } = viewport.getState()
    pan((from.x - to.x) * zoom, (from.y - to.y) * zoom)
  }

  // 打字途中別處把整張圖重排過（同步收進來之類）：以新的排版為底，進打字時那份丟掉
  const rebase = () => {
    if (!state || getPositions() === state.mine) return
    state.base = state.mine = getPositions()
    state.moved = false
  }

  // 把整張圖排成「這一格是 size」的樣子
  const relayout = () => {
    window.clearTimeout(state?.timer)
    rebase()
    if (!state?.size) return
    const { size, base } = state
    const { id } = state.session
    state.size = null
    state.moved = true
    apply(id, layout(doc, (other, depth) => other.id === id ? size : base.get(other.id) ?? measureFn(other, depth)))
  }

  // 只改自己這一格的大小，靠父節點那一邊不動
  const growOnly = (element, position, size) => {
    // 上一步的滑動還沒走完就先到位，不然框到了新位置、線還沿舊路走
    renderer.finishLayoutAnimation?.()
    growBox(element, position, size)
    state.moved = true
    edit.positionToolbar()
  }

  // 正在打的那一行要看得到：被畫面邊緣、鍵盤或手機底部工具列擋住就把畫布挪過去
  const keepCaretVisible = () => {
    const rect = edit.session && caretRect(edit.session.textElement)
    if (!rect) return
    const box = canvas.getBoundingClientRect()
    const visible = window.visualViewport
    const toolbar = document.body.classList.contains('is-mobile-chrome') && document.querySelector('#text-toolbar:not([hidden])')
    const bottom = Math.min(box.bottom, visible ? visible.offsetTop + visible.height : window.innerHeight, toolbar ? toolbar.getBoundingClientRect().top : Infinity) - MARGIN
    const { top, right } = clearArea(box)
    // 整顆框放得下就以整顆框為準，放不下才只跟著游標那一行
    const frame = edit.session.nodeElement.getBoundingClientRect()
    const tall = frame.height > bottom - top
    const moving = settledOffset(nodesLayer.closest('.world'))
    const settled = r => ({ left: r.left + moving.x, right: r.right + moving.x, top: r.top + moving.y, bottom: r.bottom + moving.y, width: r.width })
    const at = settled(tall ? rect : frame)
    const dy = at.bottom > bottom ? bottom - at.bottom : at.top < top ? top - at.top : 0
    // 整顆框放得下就整顆帶進來，再不行整行字，都放不下才只跟著游標
    const fits = block => block.width <= right - box.left - SIDE * 2
    const line = settled([edit.session.nodeElement.getBoundingClientRect(), edit.session.textElement.getBoundingClientRect()].find(fits) ?? rect)
    const dx = line.right > right - SIDE ? right - SIDE - line.right : line.left < box.left + SIDE ? box.left + SIDE - line.left : 0
    pan(dx, dy)
  }

  // 進打字時節點有一部分在畫面外（或壓在頂列下）就帶進來；整顆本來就看得到的不動
  const begin = () => requestAnimationFrame(() => {
    const session = edit.session
    const position = session && getPositions().get(session.id)
    if (!position) return
    const moving = settledOffset(nodesLayer.closest('.world'))
    const node = session.nodeElement.getBoundingClientRect()
    const box = canvas.getBoundingClientRect()
    const { top, right } = clearArea(box)
    const clipped = node.left + moving.x < box.left || node.right + moving.x > right
      || node.top + moving.y < top - MARGIN || node.bottom + moving.y > Math.min(box.bottom, window.innerHeight)
    if (clipped) viewport.reveal(position, revealMargin())
  })

  const update = () => {
    const session = edit.session
    if (!session?.nodeElement || session.finishing) return
    if (state?.session !== session) state = { session, base: getPositions(), mine: getPositions(), css: session.nodeElement.style.cssText, styled: false, moved: false, size: null, timer: 0, dx: 0, dy: 0 }
    rebase()
    const { id, nodeElement, pendingStyle, pendingMetadata } = session
    const node = findNode(doc.root, id)
    const current = getPositions().get(id)
    const live = edit.getLiveEdit()
    if (!node || !current || !live) return

    const pending = { ...pendingStyle, ...pendingMetadata }
    for (const [key, format] of Object.entries(PENDING_CSS)) {
      if (pending[key] === undefined) continue
      nodeElement.style[key === 'align' ? 'textAlign' : key] = format(pending[key])
      state.styled = true
    }
    // 跟收下時存進去的一樣量：字、格式、工具列剛選的字級行距
    const draft = live.changed || Object.keys(pending).length
      // 結尾的換行要多算一行，游標才在框裡
      ? { ...node, text: live.text.endsWith('\n') ? `${live.text}\u200b` : live.text, richText: live.richText, style: { ...node.style, ...pending } }
      : node
    const size = measureFn(draft, Number(nodeElement.dataset.depth))
    const shown = { w: parseFloat(nodeElement.style.width), h: parseFloat(nodeElement.style.height) }
    if (size.w !== shown.w || size.h !== shown.h || size.w !== current.w || size.h !== current.h) {
      state.size = size
      window.clearTimeout(state.timer)
      if (state.base.size <= BIG_MAP) relayout()
      else {
        growOnly(nodeElement, current, size)
        state.timer = window.setTimeout(relayout, SETTLE_MS)
      }
    }
    keepCaretVisible()
  }

  // 收字沒有改到東西、或按 Esc：畫面沒有整張重畫，把大小和位置放回去
  const finish = () => {
    const ended = state
    if (!ended || edit.session === ended.session) return
    window.clearTimeout(ended.timer)
    state = null
    const { nodeElement } = ended.session
    if (!nodeElement.isConnected) return
    if (ended.styled) nodeElement.style.cssText = ended.css
    // 沒長過，或別處已經重排過：現在畫面上的就是對的，不可以退回舊排版
    if (!ended.moved || getPositions() !== ended.mine) return
    setPositions(ended.base)
    renderer.reflow(doc, ended.base, { svgLayer, nodesLayer })
    pan(-ended.dx, -ended.dy)
  }

  // 字級、行距、粗體這些按鈕不一定會發 input
  for (const type of ['click', 'change']) document.querySelector('#text-toolbar')?.addEventListener(type, update)

  // 收字之前先排好：收下後整張重畫才不會跳
  const settle = () => { if (state?.session === edit.session) relayout() }

  return { begin, update, settle, finish, keepCaretVisible }
}
