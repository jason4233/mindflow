/**
 * 打字中的觸控長按交給系統（選字、複製、貼上、全選照手機本來的樣子），打字中貼上只留文字。
 */
export function isTextPress(event) {
  // 手機長按是 touch；點兩下選詞跳選單那次是 mouse、button -1。真的滑鼠右鍵是 button 2
  if (event.pointerType !== 'touch' && !(event.button === -1 && window.matchMedia('(pointer: coarse)').matches)) return false
  // 打字中的節點整顆都算文字框（手指常壓在字的上下緣）；預備打字（is-armed）語意仍是選取
  const field = event.target.closest?.('.mind-node.is-editing, [contenteditable="true"], input, textarea')
  return Boolean(field && !field.closest('.mind-node.is-armed'))
}

/** 焦點在打字的地方：這時 Esc 先給打字用，開著的面板、選單第二下才輪到。 */
export function isTypingField(element) {
  return Boolean(element?.closest?.('.mind-node.is-editing, .feature-inline-editor, .outline-text[contenteditable]'))
}

export function pasteAsText(event) {
  const text = event.clipboardData?.getData('text/plain')
  if (!text || !window.matchMedia('(pointer: coarse)').matches) return
  event.preventDefault()
  document.execCommand('insertText', false, text.replace(/\r\n?/g, '\n'))
}
