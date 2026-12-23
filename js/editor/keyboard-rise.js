/** 手機軟鍵盤往上擠的判斷；不碰 DOM。 */

// 回傳的函式在每次高度變化時呼叫；回 true＝鍵盤又往上擠了，正在打字的節點要重新擺。
// 鍵盤可能分好幾段彈出，每段都不到 80px，所以跟「沒在打字、停穩時」的高度比；打字中基準一律不動。
export function createKeyboardDropDetector(initial, isTyping, settleMs = 300) {
  let resting = initial
  let seen = initial
  let timer = 0
  return height => {
    const dropped = height < seen
    seen = height
    clearTimeout(timer)
    timer = setTimeout(() => { if (!isTyping()) resting = seen }, settleMs)
    return dropped && height < resting - 80
  }
}
