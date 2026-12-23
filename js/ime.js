/**
 * 「這個按鍵是不是輸入法的」唯一判斷處。
 * Windows Chromium 在組字中送出的 keydown 是 key:'Process'、keyCode:229，code 仍是實體鍵，
 * 只看 code 的比對會把選字用的 Tab／Enter／Delete 當成快捷鍵。
 * 帶 Ctrl／Alt／Meta 的 Process（沒在組字）是中文模式下按快捷鍵，不算輸入法的鍵。
 */
export function isImeKey(event) {
  if (event.isComposing) return true
  if (event.key !== 'Process' && event.keyCode !== 229) return false
  return !(event.ctrlKey || event.metaKey || event.altKey)
}

// 文字欄位裡的輸入法按鍵在最外層就攔下：各面板、對話框、編輯器自己的 Enter／Esc／Tab 都收不到。
// 只 stopPropagation：同在 window capture 的紀錄／診斷 listener 仍看得到。
export function installImeGuard(target) {
  target.addEventListener('keydown', event => {
    const element = event.target
    const isText = element?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/u.test(element?.tagName || '')
    if (!isText || !isImeKey(event)) return
    // 組字中不讓 Tab 把焦點跳走、Ctrl+S 之類叫出瀏覽器對話框
    if (event.code === 'Tab' || event.ctrlKey || event.metaKey) event.preventDefault()
    event.stopPropagation()
  }, true)
}
