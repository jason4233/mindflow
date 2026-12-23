/**
 * 拖曳類手勢共用：按 Esc 取消，以及吃掉放開滑鼠後瀏覽器合成的那一下 click。
 */

// 回傳解除函式；手勢正常結束時一定要呼叫。
export function cancelOnEscape(cancel) {
  const handle = event => {
    if (event.key !== 'Escape') return
    // Esc 只用來取消這次拖曳，不能再傳下去清掉選取。
    event.preventDefault()
    event.stopImmediatePropagation()
    dispose()
    cancel()
  }
  const dispose = () => window.removeEventListener('keydown', handle, true)
  window.addEventListener('keydown', handle, true)
  return dispose
}

// released=false 代表滑鼠還按著（Esc 取消時），要等到放開之後那一下 click。
export function swallowNextClick({ released = true } = {}) {
  const swallow = event => {
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  window.addEventListener('click', swallow, true)
  const remove = () => window.setTimeout(() => window.removeEventListener('click', swallow, true), 0)
  if (released) remove()
  else window.addEventListener('pointerup', remove, { capture: true, once: true })
}
