/** 畫面下方的一句話，可以帶幾顆按鈕。好幾則就往上疊。 */
const TOAST_MS = 10_000

/**
 * 沒有按鈕的按一下就關，有按鈕的要按 × 才關。
 * @param {{ label: string, run: () => unknown }[]} [options.actions]  按了就做，做完關掉；run 回傳 false 就留著
 * @param {boolean} [options.sticky]  不自己消失
 * @returns {() => void} 關掉它
 */
export function showNotice(text, { actions = [], sticky = false, tone = '#1f2937', windowRef = globalThis.window, documentRef = windowRef?.document } = {}) {
  if (!documentRef?.body) return () => {}
  const bar = documentRef.createElement('div')
  bar.dataset.storageNotice = 'true'
  bar.setAttribute('role', 'status')
  Object.assign(bar.style, {
    position: 'fixed', left: '50%', transform: 'translateX(-50%)', zIndex: '9999', width: 'max-content', maxWidth: 'min(560px, calc(100vw - 32px))', maxHeight: '40vh', overflowY: 'auto',
    background: tone, color: '#fff', padding: '10px 14px', borderRadius: '10px', fontSize: '14px', lineHeight: '1.5'
  })
  const close = () => { bar.remove(); stack(documentRef) }
  if (actions.length) {
    const words = documentRef.createElement('span')
    words.textContent = text
    const button = (label, run) => {
      const item = documentRef.createElement('button')
      item.type = 'button'
      item.textContent = label
      Object.assign(item.style, {
        margin: '2px 0 2px 10px', minHeight: '32px', padding: '4px 10px', borderRadius: '6px', cursor: 'pointer', font: 'inherit',
        color: '#fff', background: 'rgba(255,255,255,.2)', border: '1px solid rgba(255,255,255,.6)'
      })
      item.addEventListener('click', run)
      return item
    }
    const dismiss = button('×', close)
    dismiss.setAttribute('aria-label', '關閉')
    bar.append(words, ...actions.map(({ label, run }) => button(label, async () => { if (await run() !== false) close() })), dismiss)
  } else {
    bar.textContent = text
    bar.title = '按一下關閉'
    bar.style.cursor = 'pointer'
    bar.addEventListener('click', close)
  }
  documentRef.body.append(bar)
  stack(documentRef)
  if (!sticky) windowRef.setTimeout(close, TOAST_MS)
  return close
}

function stack({ body }) {
  // 手機最下面有一排工具列，不能蓋住。
  let bottom = body.classList?.contains('is-mobile-chrome') ? 76 : 16
  for (const bar of [...body.children].filter(item => item.dataset?.storageNotice)) {
    bar.style.bottom = `${bottom}px`
    bottom += bar.getBoundingClientRect().height + 8
  }
}
