/**
 * 拖東西靠近畫布邊緣時自動平移畫布（拖節點、框選共用）。
 */
const MOUSE = { speed: 800, zone: 40 }
const TOUCH = { speed: 400, zone: 30 }

// 回傳 -1～1：靠左／上緣是負、靠右／下緣是正，越靠邊越快；不在邊緣區是 0。
export function edgeRatio(value, min, max, zone) {
  if (value < min + zone) return -Math.min(1, (min + zone - value) / zone)
  if (value > max - zone) return Math.min(1, (value - (max - zone)) / zone)
  return 0
}

export function createEdgeScroll({ canvas, viewport }) {
  let frame = 0
  let state = null

  const stop = () => {
    window.cancelAnimationFrame(frame)
    frame = 0
    state = null
  }

  const tick = now => {
    frame = 0
    if (!state) return
    const rect = canvas.getBoundingClientRect()
    const { speed, zone } = state.touch ? TOUCH : MOUSE
    const rx = edgeRatio(state.x, rect.left, rect.right, zone)
    const ry = edgeRatio(state.y, rect.top, rect.bottom, zone)
    if (!rx && !ry) { state.last = 0; state.since = 0; return }
    // 只是路過邊緣不捲：停一下才開始
    state.since ||= now
    if (now - state.since >= 150) {
      const seconds = Math.min(0.05, state.last ? (now - state.last) / 1000 : 0.016)
      state.last = now
      const dx = -rx * speed * seconds
      const dy = -ry * speed * seconds
      viewport.setPan(viewport.panX + dx, viewport.panY + dy)
      state.onScroll?.(dx, dy)
    }
    if (state) frame = window.requestAnimationFrame(tick)
  }

  return {
    update(x, y, pointerType, onScroll) {
      state = { since: 0, last: 0, ...state, x, y, touch: pointerType === 'touch', onScroll }
      if (!frame) frame = window.requestAnimationFrame(tick)
    },
    stop
  }
}
