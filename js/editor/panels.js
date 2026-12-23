/** 手機返回鍵：把最上面那個開著的面板關掉。用面板自己的關閉鈕，備註才會先存再關。 */
const PANELS = [
  ['dialog.image-viewer[open], dialog.version-preview[open]', panel => panel.querySelector('[data-viewer-close]').click()],
  ['.context-menu:not([hidden]) .has-submenu.is-open', button => button.classList.remove('is-open')],
  ['.insert-menu:not([hidden]), .more-menu:not([hidden]), .context-menu:not([hidden]), .presentation-start-menu:not([hidden]), .icon-menu:not([hidden])', menu => { menu.hidden = true }],
  ['.mobile-more-sheet:not([hidden])', sheet => { sheet.hidden = true }],
  ['.viewmode-menu:not([hidden])', menu => menu.parentElement.querySelector('.viewmode-button').click()],
  ['.presentation-ui:not([hidden]) .presentation-menu:not([hidden])', menu => { menu.hidden = true }],
  ['.presentation-ui:not([hidden])', panel => panel.querySelector('[data-presentation-action="exit"]').click()],
  ['.focus-exit-button:not([hidden])', button => button.click()],
  ['.find-replace-panel:not([hidden])', panel => panel.querySelector('[data-find-close]').click()],
  ['.history-panel:not([hidden]), .split-screen-panel:not([hidden])', panel => panel.querySelector('.phasec-icon-button').click()],
  ['.feature-drawer:not([hidden])', panel => panel.querySelector('[data-note-close]').click()],
  ['#sidepanel:not(.is-collapsed)', panel => panel.querySelector('#close-sidepanel-button').click()],
  ['.multiselect-hint:not([hidden])', hint => hint.querySelector('[data-multi="done"]').click()],
  ['.relation-hint:not([hidden])', hint => hint.querySelector('[data-relation-cancel]').click()]
]

/** @returns {boolean} 有沒有關掉什麼 */
export function closeTopPanel(documentRef = document) {
  for (const [selector, close] of PANELS) {
    const panel = documentRef.querySelector(selector)
    if (!panel) continue
    close(panel)
    return true
  }
  return false
}
