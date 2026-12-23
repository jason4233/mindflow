/**
 * 首頁：太早按的那一下不要不見。畫面先出來，按鈕要等程式全部載完才接好（手機約半秒）。
 * 這段時間按的，記住最後一下，接好馬上補做。放在 <head>、不用 type="module"，才會比按鈕早到。
 * 只給首頁用：編輯頁的按鈕會改到圖，補做時選取和內容可能已經不是他按的那時候。
 */
(() => {
  /** 等太久、或打開途中出錯：放手，照原本的樣子按，記住的那一下作廢。 */
  const GIVE_UP_MS = 8000
  let last = null
  const remember = event => {
    const target = event.target.closest?.('button, a[href], [role="button"]')
    last = null
    if (!target) return
    event.preventDefault()
    event.stopImmediatePropagation()
    // 開新分頁那種按法（Ctrl、Shift）補做不出來，就不記
    if (!event.ctrlKey && !event.metaKey && !event.shiftKey) last = target
  }
  // 後來又做了別的事（打字、按 Esc、離開這一頁）：剛剛那一下不算數
  const forget = () => { last = null }
  const stop = () => {
    window.clearTimeout(timer)
    window.removeEventListener('click', remember, true)
    for (const type of ['keydown', 'input', 'pagehide']) window.removeEventListener(type, forget, true)
    for (const type of ['error', 'unhandledrejection']) window.removeEventListener(type, stop)
    window.removeEventListener('mindflow:ready', replay)
  }
  const replay = () => {
    const target = last
    stop()
    // 接好的時候已經換掉、藏起來或關掉的不按
    if (target?.isConnected && !target.disabled && target.getClientRects().length) target.click()
  }
  const timer = window.setTimeout(stop, GIVE_UP_MS)
  window.addEventListener('click', remember, true)
  for (const type of ['keydown', 'input', 'pagehide']) window.addEventListener(type, forget, true)
  for (const type of ['error', 'unhandledrejection']) window.addEventListener(type, stop)
  window.addEventListener('mindflow:ready', replay)
})()
