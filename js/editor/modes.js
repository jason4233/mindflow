/**
 * 手機的兩個「進行中」狀態：多選節點、接關聯線。畫面上方一條說明，做完或取消就收掉。
 */
import { registerAction, runAction } from './actions.js'

const BLANK = '#canvas, #world, #nodes-layer, #connections-layer'
const TAP_SLOP = 10

export function initializeModes(ctx) {
  const canvas = ctx.elements?.canvas
  if (!canvas || !ctx.selection) return () => {}

  const multi = createHint('multiselect-hint', '<span data-multi-count></span><button type="button" data-multi="summary">概要</button><button type="button" data-multi="done">完成</button>')
  const relation = createHint('relation-hint', '<span>點另一個節點接過去，點空白取消</span><button type="button" data-relation-cancel>取消</button>')
  let press = null

  const active = () => !multi.hidden && !document.body.classList.contains('is-presentation-mode')
  const count = () => { multi.querySelector('[data-multi-count]').textContent = `已選 ${ctx.selection.getSelectedIds().length} 個` }
  const setMulti = on => {
    multi.hidden = !on
    document.body.classList.toggle('is-multiselect', on)
    if (on) count()
  }
  registerAction('multiSelect', () => {
    if (ctx.edit?.session) ctx.edit.commit()
    setMulti(true)
    return true
  })
  multi.addEventListener('click', event => {
    const action = event.target.closest('[data-multi]')?.dataset.multi
    if (action === 'done') setMulti(false)
    if (action === 'summary' && runAction('insertSummary') !== false) setMulti(false)
  })
  relation.querySelector('button').addEventListener('click', () => runAction('cancelRelation'))

  let resuming = false
  const resumeAfterPick = () => {
    const ids = ctx.selection.getSelectedIds()
    resuming = true
    window.setTimeout(() => {
      resuming = false
      if (ctx.featureState) ctx.featureState.selectedOverlay = null
      ctx.selection.set(ids)
      ctx.renderAll()
      count()
    }, 0)
  }
  const onSelection = () => {
    if (multi.hidden || resuming) return
    // 已經做出概要／選到線：多選的事做完了
    if (ctx.featureState?.selectedOverlay) setMulti(false)
    else count()
  }
  // 早於 touch.js 掛上：多選時按在節點上只算「加入／拿掉」，不拖、不開選單、不進打字
  const onPointerDown = event => {
    press = { x: event.clientX, y: event.clientY }
    if (!active() || !canvas.contains(event.target) || !event.target.closest('.mind-node')) return
    // 手指交給 touch.js：滑動要能移動畫面、兩指要能縮放（它看到多選就不搬、不開選單）
    if (event.pointerType === 'touch' || event.target.closest('[data-collapse-control]')) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  const onClick = event => {
    const picking = canvas.classList.contains('is-relation-picking') && !relation.hidden
    if (!active() && !picking) return
    if (!canvas.contains(event.target) || event.target.closest('[data-collapse-control]')) return
    const node = event.target.closest('.mind-node')
    const moved = press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > TAP_SLOP
    // 正在挑關聯線的目標：這一下給關聯線，接完回到原本的多選
    if (picking && node) {
      if (active()) resumeAfterPick()
      return
    }
    if (active() && node) {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (!moved) ctx.selection.toggle(node.dataset.nodeId)
      return
    }
    if (node || !event.target.matches(BLANK)) return
    event.stopImmediatePropagation()
    if (picking && !moved) runAction('cancelRelation')
  }
  const onDoubleClick = event => {
    if (!active() || !canvas.contains(event.target)) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  const observer = new MutationObserver(() => {
    relation.hidden = !(canvas.classList.contains('is-relation-picking') && document.body.classList.contains('is-mobile-chrome'))
    // 兩條說明條在同一個位置，挑關聯線時讓給它
    multi.style.visibility = relation.hidden ? '' : 'hidden'
  })
  observer.observe(canvas, { attributes: true, attributeFilter: ['class'] })
  window.addEventListener('mindflow:selectionchange', onSelection)
  window.addEventListener('pointerdown', onPointerDown, true)
  window.addEventListener('click', onClick, true)
  window.addEventListener('dblclick', onDoubleClick, true)

  return () => {
    observer.disconnect()
    window.removeEventListener('mindflow:selectionchange', onSelection)
    window.removeEventListener('pointerdown', onPointerDown, true)
    window.removeEventListener('click', onClick, true)
    window.removeEventListener('dblclick', onDoubleClick, true)
    setMulti(false)
    multi.remove()
    relation.remove()
  }
}

function createHint(name, html) {
  const hint = document.createElement('div')
  hint.className = `mode-hint ${name}`
  hint.setAttribute('role', 'status')
  hint.hidden = true
  hint.innerHTML = html
  document.body.append(hint)
  return hint
}
