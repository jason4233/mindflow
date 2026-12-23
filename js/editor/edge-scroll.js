/**
 * 拖東西靠近畫布邊緣時自動平移畫布（拖節點、框選共用）。
 */
// speed＝貼到最邊緣時每秒捲多少畫面像素
const MOUSE = { speed: 520, zone: 60 }
const TOUCH = { speed: 320, zone: 44 }
// 捲到最後，畫面中間這圈以內一定還留著節點
const KEEP = 160

// 回傳 -1～1：靠左／上緣是負、靠右／下緣是正，越靠邊越快；不在邊緣區是 0。
export function edgeRatio(value, min, max, zone) {
  if (value < min + zone) return -Math.min(1, (min + zone - value) / zone)
  if (value > max - zone) return Math.min(1, (value - (max - zone)) / zone)
  return 0
}

export function createEdgeScroll({ canvas, viewport, getPositions }) {
  let frame = 0
  let state = null

  const stop = () => {
    window.cancelAnimationFrame(frame)
    frame = 0
    state = null
  }

  // 這樣平移之後中間還看不看得到節點；看不到時離整張圖多遠
  const look = (panX, panY, rect) => {
    const { zoom } = viewport
    const marginX = Math.min(KEEP, rect.width / 4)
    const marginY = Math.min(KEEP, rect.height / 4)
    let far = Infinity
    for (const box of getPositions().values()) {
      const x = panX + box.x * zoom
      const y = panY + box.y * zoom
      const dx = Math.max(marginX - x - box.w * zoom, 0, x - (rect.width - marginX))
      const dy = Math.max(marginY - y - box.h * zoom, 0, y - (rect.height - marginY))
      if (!dx && !dy) return 0
      far = Math.min(far, Math.hypot(dx, dy))
    }
    return far
  }

  // 只准走到「還看得到圖」的地方；本來就看不到時，只准往圖的方向走
  const allowed = (dx, dy, rect) => {
    if (!getPositions) return true
    const next = look(viewport.panX + dx, viewport.panY + dy, rect)
    return !next || next < look(viewport.panX, viewport.panY, rect)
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
      // 平方：剛進邊緣區慢慢捲，貼到邊才到全速
      let dx = -rx * Math.abs(rx) * speed * seconds
      let dy = -ry * Math.abs(ry) * speed * seconds
      // 兩個方向分開擋，一邊到底了另一邊照樣能捲
      if (dx && !allowed(dx, 0, rect)) dx = 0
      if (dy && !allowed(dx, dy, rect)) dy = 0
      if (dx || dy) {
        viewport.setPan(viewport.panX + dx, viewport.panY + dy)
        state.onScroll?.(dx, dy)
      }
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
