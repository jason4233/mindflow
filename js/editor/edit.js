/**
 * contenteditable 編輯生命週期與文字浮動工具列：Enter 確認、Esc 還原、Shift+Enter 換行。
 */
import { runAction } from './actions.js'
import { isImeKey } from '../ime.js'
import { pasteAsText } from './text-press.js'
import { dispatchGlobalShortcut, findShortcutBinding } from './keyboard.js'
import { placeNextToNode } from './toolbar-placement.js'

const COMMIT_BEFORE_GLOBAL_ACTIONS = new Set([
  'duplicate',
  'findReplace',
  'nextTheme',
  ...Array.from({ length: 9 }, (_, index) => `priority${index + 1}`)
])

export function shouldCommitBeforeGlobalAction(action) {
  return action === 'save' || COMMIT_BEFORE_GLOBAL_ACTIONS.has(action)
}

export class EditController {
  constructor({ nodesLayer, onCommit, onLiveChange = null, onSessionEnd = null }) {
    this.onSessionStart = null
    this.nodesLayer = nodesLayer
    this.onCommit = onCommit
    // 輸入時通知外層排存檔：改成「存檔不結束編輯」之後，
    // 若沒有這條通知，使用者可以一直打字但只有第一次快照被存下來。
    this.onLiveChange = onLiveChange
    this.onSessionEnd = onSessionEnd
    this.session = null
    this.toolbar = document.querySelector('#text-toolbar')
    this.bindToolbar()
  }

  bindEvents() {
    this.nodesLayer.addEventListener('dblclick', event => {
      const node = event.target.closest('.mind-node')
      if (!node || event.target.closest('[data-collapse-control]')) return
      // 打字中點兩下是系統的選詞，重新開始編輯會變成全選
      if (this.session?.id === node.dataset.nodeId) {
        // Windows 選詞會連後面的空格一起選，打字只該換掉那個詞
        const selection = window.getSelection()
        if (/\S\s+$/u.test(String(selection))) for (let n = String(selection).length - String(selection).trimEnd().length; n > 0; n -= 1) selection.modify('extend', 'backward', 'character')
        this.keepSoFar()
        return
      }
      event.preventDefault()
      this.start(node.dataset.nodeId)
    })
  }

  // 預備輸入：節點一被選取就把它的文字元素變成可輸入（焦點就緒、原文全選、游標與反白透明），
  // 這樣中文輸入法從**第一個鍵**就能組字。之前焦點停在不可編輯的畫布，第一個鍵會以普通英文
  // 字母送達（瀏覽器不會把它交給輸入法），app 再拿那個字母當種子 → 第一個字變英文。
  // 第一個真正的輸入（compositionstart／beforeinput）才升格成正式 session；快捷鍵仍照常派發。
  arm(id) {
    if (this.session) return false
    if (this.armed?.id === id && this.armed.textElement.isConnected) return true
    this.disarm()
    const nodeElement = this.nodesLayer.querySelector(`[data-node-id="${CSS.escape(id)}"]`)
    const textElement = nodeElement?.querySelector('.mind-node__text')
    if (!textElement) return false
    const padded = isPadded(textElement)
    const original = padded ? '' : readText(textElement)
    const armed = { id, nodeElement, textElement, original, originalHtml: textElement.innerHTML, padded }
    armed.compositionStart = () => this.promoteArmed()
    armed.beforeInput = event => this.handleArmedBeforeInput(event)
    armed.blur = () => queueMicrotask(() => {
      if (this.armed === armed && document.activeElement !== textElement) this.disarm()
    })
    this.armed = armed
    nodeElement.classList.add('is-armed')
    textElement.contentEditable = 'true'
    textElement.spellcheck = false
    textElement.addEventListener('compositionstart', armed.compositionStart)
    textElement.addEventListener('beforeinput', armed.beforeInput)
    textElement.addEventListener('blur', armed.blur)
    textElement.focus({ preventScroll: true })
    // 全選：第一個輸入（含輸入法組字）直接取代原文＝官方「選中後直接輸入會清空原文」語意
    placeCaret(textElement, true)
    return true
  }

  disarm() {
    const armed = this.armed
    if (!armed) return false
    this.armed = null
    armed.textElement.removeEventListener('compositionstart', armed.compositionStart)
    armed.textElement.removeEventListener('beforeinput', armed.beforeInput)
    armed.textElement.removeEventListener('blur', armed.blur)
    armed.nodeElement.classList.remove('is-armed')
    // 沒升格就結束：把 DOM 還原成非編輯（元素可能已被重繪拔掉，操作是安全的）
    armed.textElement.contentEditable = 'false'
    if (document.activeElement === armed.textElement) armed.textElement.blur()
    return true
  }

  isArmedTarget(target) {
    return Boolean(this.armed && target instanceof Node && this.armed.textElement.contains(target))
  }

  handleArmedBeforeInput(event) {
    const type = event.inputType || ''
    // 貼上／拖放／刪除／undo／換行／格式 在「選取」語意下都不是打字：維持既有的節點級行為，不進入編輯
    // （Shift+Enter 若放行會以換行取代全選的原文＝清空節點；Ctrl+B/I/U 在選取狀態原本就是 no-op）
    if (/^(insertFromPaste|insertFromDrop|delete|history|insertLineBreak|insertParagraph|format)/u.test(type)) {
      event.preventDefault()
      return
    }
    // 空白鍵（含 Shift+Space）＝「進入編輯、游標放尾端」，不能拿一個空白取代原文
    if (type === 'insertText' && (event.data === ' ' || event.data === '\u3000')) {
      event.preventDefault()
      this.promoteArmed()
      if (this.session) this.takePadOff()
      if (this.session?.pad) this.session.pad = 'before'
      if (this.session) placeCaret(this.session.textElement, false)
      return
    }
    this.promoteArmed()
  }

  // 預備 → 正式 session：不動 DOM、不動焦點、不動全選範圍，瀏覽器接著把輸入插進去取代原文。
  promoteArmed() {
    const armed = this.armed
    if (!armed) return false
    this.armed = null
    armed.textElement.removeEventListener('compositionstart', armed.compositionStart)
    armed.textElement.removeEventListener('beforeinput', armed.beforeInput)
    armed.textElement.removeEventListener('blur', armed.blur)
    armed.nodeElement.classList.remove('is-armed')
    this.session = {
      id: armed.id,
      nodeElement: armed.nodeElement,
      textElement: armed.textElement,
      original: armed.original,
      originalHtml: armed.originalHtml,
      padded: armed.padded,
      finishing: false,
      lastRange: null,
      pendingStyle: {},
      pendingMetadata: {}
    }
    armed.nodeElement.classList.add('is-editing')
    this.captureRange()
    this.showToolbar(armed.nodeElement)
    this.attachSessionListeners()
    return true
  }

  attachSessionListeners() {
    const { session } = this
    const { textElement } = session
    const keydown = event => this.handleEditingKeydown(event)
    const blur = event => {
      if (this.toolbar?.contains(event.relatedTarget)) return
      queueMicrotask(() => {
        // 焦點馬上又回到同一格（打字中換行時為了收掉組字）不算離開
        if (this.session && document.activeElement !== this.session.textElement && !this.toolbar?.contains(document.activeElement)) this.commit()
      })
    }
    const selectionChange = () => this.captureRange()
    const liveChange = () => {
      // 選到節點直接打的：整個選著，第一次輸入就把墊的那個換掉了
      if (session.padded) Object.assign(session, { padded: false, originalHtml: '' })
      session.touched = true
      if (typeof this.onLiveChange === 'function') this.onLiveChange()
    }
    this.session.keydown = keydown
    this.session.blur = blur
    this.session.selectionChange = selectionChange
    this.session.liveChange = liveChange
    // 手機貼上自己算一步復原：先記下貼上前打好的字，收下時分兩步寫
    const paste = event => {
      if (window.matchMedia('(pointer: coarse)').matches && event.clipboardData?.getData('text/plain')) {
        const before = readSession(session)
        if (before.changed) (session.checkpoints ||= []).push(before)
      }
      pasteAsText(event)
    }
    this.session.paste = paste
    textElement.addEventListener('keydown', keydown)
    textElement.addEventListener('paste', paste)
    textElement.addEventListener('blur', blur)
    const padInput = () => this.padInput()
    this.session.padInput = padInput
    textElement.addEventListener('beforeinput', padInput)
    textElement.addEventListener('input', liveChange)
    textElement.addEventListener('compositionend', liveChange)
    document.addEventListener('selectionchange', selectionChange)
  }

  start(id, initialText = null) {
    // 正在看大圖：手機快速點兩下圖片，第一下已經打開看圖，第二下不能再進編輯
    if (document.querySelector('dialog.image-viewer[open]')) return false
    if (this.session) this.commit()
    this.disarm()
    const nodeElement = this.nodesLayer.querySelector(`[data-node-id="${CSS.escape(id)}"]`)
    const textElement = nodeElement?.querySelector('.mind-node__text')
    if (!textElement) return false

    const padded = isPadded(textElement)
    const original = padded ? '' : readText(textElement)
    this.session = {
      id,
      nodeElement,
      textElement,
      original,
      originalHtml: textElement.innerHTML,
      padded,
      finishing: false,
      lastRange: null,
      pendingStyle: {},
      pendingMetadata: {}
    }
    nodeElement.classList.add('is-editing')
    textElement.contentEditable = 'true'
    textElement.spellcheck = false
    this.takePadOff()
    if (initialText !== null) {
      textElement.textContent = initialText
      this.session.pad = ''
    }
    // 手機上讓畫布平移帶過去就好，瀏覽器自己捲動會把整個畫面推歪
    textElement.focus({ preventScroll: document.body.classList.contains('is-mobile-chrome') })
    placeCaret(textElement, initialText === null)
    this.captureRange()
    this.showToolbar(nodeElement)
    this.attachSessionListeners()
    return true
  }

  // 打字中點兩下：到這裡為止打的先收下，再接著打（存檔的時間、按 Esc 會退到哪裡，都從這裡重新算），選到的詞照樣選著。
  keepSoFar() {
    const { id, textElement } = this.session
    const picked = selectedLetters(textElement)
    if (!this.start(id)) return
    if (!picked || !selectLetters(this.session.textElement, picked)) placeCaret(this.session.textElement, false)
    this.captureRange()
  }

  // 鍵盤進編輯（空白鍵、T 鈕）：保留原文，游標放最後。雙擊仍走 start()＝全選。
  startAtEnd(id) {
    // 預備中的節點直接升格：不重新聚焦，緊接著的輸入法組字才不會被打斷
    if (this.armed?.id === id && this.armed.textElement.isConnected) this.promoteArmed()
    else if (!this.start(id)) return false
    this.takePadOff()
    if (this.session.pad) this.session.pad = 'before'
    placeCaret(this.session.textElement, false)
    this.captureRange()
    return true
  }

  // 空節點畫面上墊著一個看不見的字元：開始打字就先拿掉，之後框裡有什麼都是他自己的。
  // 選到節點、還沒打的時候不能動（輸入法正要接手），那時候整個選著，第一個字自己會換掉它。
  takePadOff() {
    if (!this.session.padded) return
    this.session.textElement.textContent = ''
    // 以前墊的那個字會一直留著，刪掉它、把它設粗體也算一次輸入，存檔會重新計時。字不留了，計時照舊：
    // pad 記著它「還在」的話是整個選著（picked）還是在游標前面（before）
    Object.assign(this.session, { padded: false, originalHtml: '', pad: 'picked' })
  }

  padKey(key) {
    const { session } = this
    if (!session?.pad) return
    if (/^(?:Arrow|Home|End)/u.test(key)) session.pad = 'before'
    if (session.textElement.textContent || !(key === 'Backspace' || (session.pad === 'picked' && (key === 'Delete' || key === 'format')))) return
    if (key !== 'format') session.pad = ''
    this.onLiveChange?.()
  }

  // 打進去的字換掉了整格：墊的那個也一起被換掉
  padInput() {
    const { session } = this
    if (!session.pad) return
    const text = session.textElement.textContent
    if (text ? letters(String(window.getSelection())).length === letters(text).length : session.pad === 'picked') session.pad = ''
  }

  handleEditingKeydown(event) {
    if (isImeKey(event)) {
      event.stopPropagation()
      return
    }
    this.padKey(event.key)
    const shortcut = findShortcutBinding(event)
    // 這些 action 會重繪節點層；先結束編輯，避免 renderAll 拔掉 contenteditable
    // 後留下 detached session，造成文字延遲回寫與鍵盤失效。
    if (shouldCommitBeforeGlobalAction(shortcut?.action)) this.commit()
    if (dispatchGlobalShortcut(event, { formMode: true })) {
      event.stopPropagation()
      return
    }
    event.stopPropagation()
    if ((event.key === 'Tab' || event.key === 'Insert') && !event.ctrlKey && !event.metaKey && !event.altKey) {
      // 收下這段字再建節點；不攔的話焦點會跳到字型下拉，接著打的字全部不見
      event.preventDefault()
      const { id } = this.session
      this.commit()
      runAction('insertFromEdit', event.shiftKey ? 'insertParent' : 'insertChild', id)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      this.cancel()
    } else if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      this.commit()
    } else if ((event.ctrlKey || event.metaKey) && ['b', 'i', 'u'].includes(event.key.toLowerCase())) {
      event.preventDefault()
      this.executeTextCommand(({ b: 'bold', i: 'italic', u: 'underline' })[event.key.toLowerCase()])
    }
  }

  // 週期性存檔用：讀出進行中編輯的即時文字，但**不結束 session**。
  // commit() 會 cleanup（contenteditable=false + blur），等於把使用者踢出輸入狀態；
  // 自動存檔不該有這種副作用（雙擊空白畫布新建節點時會在 500ms 後失去游標）。
  getLiveEdit() {
    if (!this.session || this.session.finishing) return null
    return readSession(this.session)
  }

  commit() {
    if (!this.session || this.session.finishing) return false
    this.onBeforeCommit?.()
    this.session.finishing = true
    const { id, textElement, original, originalHtml, pendingStyle, pendingMetadata, checkpoints = [] } = this.session
    // 畫面上一個字都沒動：不讀回來再寫（空節點的佔位字元、結尾的換行都會走樣），也不多一步復原
    if (textElement.innerHTML === originalHtml && !Object.keys(pendingStyle).length && !Object.keys(pendingMetadata).length) {
      const text = this.session.pad ? '\u200b' : normalizeEditableText(readText(textElement))
      const html = normalizeRichHtml(textElement.innerHTML)
      this.cleanup()
      runAction('touchTextEdit', { id, text, richText: hasRichFormatting(html) ? html : null })
      return true
    }
    const next = normalizeEditableText(readText(textElement))
    const richHtml = normalizeRichHtml(textElement.innerHTML)
    const richChanged = richHtml !== normalizeRichHtml(originalHtml)
    this.cleanup()
    const richText = hasRichFormatting(richHtml) ? richHtml : null
    // 分步寫的只要有一步改到文件就算收下：最後一步可能跟前一步一樣（貼上又刪掉）
    let stepped = false
    for (const step of checkpoints) stepped = runAction('commitTextEdit', { id, text: step.text, richText: step.richText }) !== false || stepped
    const committed = runAction('commitTextEdit', {
      id,
      text: next,
      richText,
      richChanged,
      pendingStyle,
      pendingMetadata
    })
    // 保留舊注入點供獨立使用 EditController 的呼叫端；主編輯器由 batch action 接管。
    if (committed === false && !stepped && next !== original && typeof this.onCommit === 'function') this.onCommit(id, next)
    return true
  }

  cancel() {
    if (!this.session || this.session.finishing) return false
    this.session.finishing = true
    this.session.textElement.innerHTML = this.session.originalHtml || '\u200b'
    this.cleanup()
    // 取消後 canonical 回到原值，但 storage 可能還留著中途的 live 快照：
    // 主動排一次存檔把 canonical 寫回去，否則被取消的文字會在重載後復活。
    if (typeof this.onLiveChange === 'function') this.onLiveChange()
    return true
  }

  cleanup() {
    const session = this.session
    if (!session) return
    session.textElement.removeEventListener('keydown', session.keydown)
    session.textElement.removeEventListener('paste', session.paste)
    session.textElement.removeEventListener('blur', session.blur)
    if (session.liveChange) {
      session.textElement.removeEventListener('beforeinput', session.padInput)
      session.textElement.removeEventListener('input', session.liveChange)
      session.textElement.removeEventListener('compositionend', session.liveChange)
    }
    document.removeEventListener('selectionchange', session.selectionChange)
    session.textElement.contentEditable = 'false'
    if (!session.textElement.textContent && session.textElement.hasAttribute?.('data-padded')) session.textElement.textContent = '\u200b'
    session.nodeElement.classList.remove('is-editing')
    if (this.toolbar) this.toolbar.hidden = true
    this.session = null
    // 編輯結束（提交或取消）都通知外層：文字沒變時不會有 render／selectionchange，
    // 若不通知，節點會停在「選取但未預備」，下一個字又走回舊的 keydown 種字路徑（第一個字變英文）。
    if (typeof this.onSessionEnd === 'function') queueMicrotask(() => this.onSessionEnd())
  }

  bindToolbar() {
    if (!this.toolbar) return
    this.toolbar.addEventListener('pointerdown', () => this.captureRange(), true)
    this.toolbar.querySelectorAll('[data-text-command]').forEach(button => button.addEventListener('click', () => this.executeTextCommand(button.dataset.textCommand)))
    this.toolbar.querySelectorAll('[data-text-align]').forEach(button => button.addEventListener('click', () => {
      const alignment = button.dataset.textAlign
      this.restoreRange()
      document.execCommand(({ left: 'justifyLeft', center: 'justifyCenter', right: 'justifyRight' })[alignment], false)
      if (this.session) this.session.pendingMetadata.align = alignment
      this.refocus()
    }))

    this.toolbar.querySelector('#text-font-family')?.addEventListener('change', event => {
      this.restoreRange()
      document.execCommand('fontName', false, event.target.value)
      if (this.session) this.session.pendingStyle.fontFamily = event.target.value
      this.refocus()
    })
    this.toolbar.querySelector('#text-font-size')?.addEventListener('change', event => {
      const size = Number(event.target.value)
      this.restoreRange()
      document.execCommand('fontSize', false, fontSizeCommandValue(size))
      if (this.session) this.session.pendingStyle.fontSize = size
      this.refocus()
    })
    this.bindNativeColor('#text-color', 'foreColor')
    this.bindNativeColor('#text-highlight', 'hiliteColor')
    this.toolbar.querySelector('#text-line-height')?.addEventListener('change', event => {
      if (this.session) this.session.pendingMetadata.lineHeight = event.target.value
      this.refocus()
    })
    this.toolbar.querySelector('#text-format-painter')?.addEventListener('click', () => {
      runAction('formatPainter')
      this.refocus()
    })
  }

  bindNativeColor(selector, command) {
    const input = this.toolbar?.querySelector(selector)
    if (!input) return
    let appliedDuringGesture = false

    input.addEventListener('pointerdown', () => {
      // 原生 picker 取得焦點後 Selection 會消失；必須在預設行為前保存 Range。
      this.captureRange()
      appliedDuringGesture = false
    }, { capture: true })

    const apply = event => {
      if (!this.session) return false
      this.restoreRange()
      document.execCommand(command, false, event.target.value)
      this.captureRange()
      this.refocus()
      return true
    }

    input.addEventListener('input', event => {
      appliedDuringGesture = apply(event)
    })
    input.addEventListener('change', event => {
      // 部分 Chromium / Electron 只在關閉 OS picker 時可靠送 change。
      if (!appliedDuringGesture) apply(event)
      else this.refocus()
      appliedDuringGesture = false
    })
  }

  executeTextCommand(command) {
    if (!this.session) return false
    this.restoreRange()
    document.execCommand(command, false)
    this.padKey('format')
    this.captureRange()
    this.updateToolbarState()
    this.refocus()
    return true
  }

  captureRange() {
    if (!this.session) return
    const selection = window.getSelection()
    if (!selection?.rangeCount) return
    const range = selection.getRangeAt(0)
    if (this.session.textElement.contains(range.commonAncestorContainer)) this.session.lastRange = range.cloneRange()
  }

  restoreRange() {
    if (!this.session?.lastRange) return
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(this.session.lastRange)
  }

  refocus() {
    if (!this.session) return
    this.session.textElement.focus({ preventScroll: true })
    this.restoreRange()
  }

  showToolbar(nodeElement) {
    this.onSessionStart?.()
    this.onShown?.()
    if (!this.toolbar) return
    this.toolbar.hidden = false
    this.updateToolbarState()
    this.toolbarNode = nodeElement
    this.positionToolbar()
  }

  // 工具列不可蓋住正在編輯的節點、中心主題與旁邊的節點；平移縮放或打字後重新擺。
  // 同一畫格內叫幾次都只算一次。
  positionToolbar() {
    if (this.toolbarFrame) return
    this.toolbarFrame = requestAnimationFrame(() => {
      this.toolbarFrame = 0
      const nodeElement = this.toolbarNode
      if (!this.toolbar || this.toolbar.hidden || !this.session || !nodeElement?.isConnected) return
      placeNextToNode(this.toolbar, nodeElement, this.nodesLayer)
    })
  }

  updateToolbarState() {
    if (!this.toolbar || !this.session) return
    this.toolbar.querySelectorAll('[data-text-command]').forEach(button => button.classList.toggle('is-active', document.queryCommandState(button.dataset.textCommand)))
  }

  get isEditing() {
    return Boolean(this.session)
  }

  get isArmed() {
    return Boolean(this.armed)
  }
}

/** 真的是空的、畫面上墊著一個看不見的字元（render.js 標的；他自己貼的同一種字元不算）。 */
const isPadded = element => Boolean(element.hasAttribute?.('data-padded')) && element.textContent === '\u200b'

/** 進行中那次編輯畫面上的字。 */
function readSession(session) {
  const { id, textElement, original, originalHtml } = session
  // 畫面一個字都沒動：回原文，不重新解析（結尾的換行一解析就少一個，存檔會把它寫回去）
  if (originalHtml !== undefined && textElement.innerHTML === originalHtml) {
    const html = typeof document === 'undefined' ? '' : normalizeRichHtml(originalHtml)
    return { id, text: original, richText: hasRichFormatting(html) ? html : null, changed: false }
  }
  const text = normalizeEditableText(readText(textElement))
  // richText 必須跟著走：render 只要 richText 非空就優先畫它，
  // 只存 plain text 會讓重載後看到「舊 HTML 蓋住新文字」。
  // 無 DOM 環境（純函數單元測試）只回 plain text。
  if (typeof document === 'undefined' || typeof textElement.innerHTML !== 'string') {
    return { id, text, richText: null, changed: text !== original }
  }
  const richHtml = normalizeRichHtml(textElement.innerHTML)
  const richText = hasRichFormatting(richHtml) ? richHtml : null
  const richChanged = richHtml !== normalizeRichHtml(originalHtml)
  return { id, text, richText, changed: text !== original || richChanged }
}

// 公式是一整塊畫好的內容：讀文字時換回它的代碼，不然會散成一行一個字
function readText(element) {
  if (!element.querySelector?.('[data-formula-token]')) return element.innerText
  const copy = tokenized(element.cloneNode(true))
  // innerText 要在畫面上才分得出換行
  copy.style.cssText += ';position:absolute;opacity:0;pointer-events:none'
  element.parentElement.append(copy)
  const text = copy.innerText
  copy.remove()
  return text
}

function tokenized(root) {
  for (const host of root.querySelectorAll('[data-formula-token]')) host.replaceWith(host.dataset.formulaToken)
  return root
}

function normalizeEditableText(text) {
  return String(text).replace(/\r/g, '').replace(/\n$/, '')
}

function normalizeRichHtml(html) {
  const template = document.createElement('template')
  template.innerHTML = String(html || '')
  tokenized(template.content)
  for (const font of Array.from(template.content.querySelectorAll('font'))) {
    const span = document.createElement('span')
    if (font.color) span.style.color = font.color
    if (font.face) span.style.fontFamily = font.face
    if (font.size) span.style.fontSize = commandSizeToPixels(font.size)
    span.append(...font.childNodes)
    font.replaceWith(span)
  }
  return template.innerHTML
}

function hasRichFormatting(html) {
  return /<(b|strong|i|em|u|s|strike|span)\b/i.test(html)
}

function fontSizeCommandValue(size) {
  if (size <= 10) return 1
  if (size <= 12) return 2
  if (size <= 14) return 3
  if (size <= 18) return 4
  if (size <= 24) return 5
  if (size <= 32) return 6
  return 7
}

function commandSizeToPixels(value) {
  return `${({ 1: 10, 2: 12, 3: 14, 4: 18, 5: 24, 6: 32, 7: 48 })[Number(value)] || 14}px`
}

// 選到第幾個字到第幾個字。換行和看不見的字元不算：收下再畫出來，那兩種的寫法會變。
const letters = text => text.replace(/[\n\u200b]/gu, '')

function selectedLetters(element) {
  const selection = window.getSelection()
  if (!selection.rangeCount || !element.contains(selection.anchorNode) || !element.contains(selection.focusNode)) return null
  const range = selection.getRangeAt(0)
  const around = edge => {
    const side = document.createRange()
    side.selectNodeContents(element)
    if (edge === 'before') side.setEnd(range.startContainer, range.startOffset)
    else side.setStart(range.endContainer, range.endOffset)
    return letters(side.toString()).length
  }
  return { before: around('before'), after: around('after'), text: letters(range.toString()) }
}

// 從頭數到那裡；前面有剛畫成公式的，字數對不上，就從尾巴往回數。兩邊都對不上回 false（游標放最後）。
function selectLetters(element, { before, after, text }) {
  const spots = []
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (let offset = 0; offset < node.data.length; offset += 1) if (letters(node.data[offset])) spots.push([node, offset])
  }
  const start = [before, spots.length - after - text.length].find(at => at >= 0 && spots.slice(at, at + text.length).map(([node, offset]) => node.data[offset]).join('') === text)
  const range = document.createRange()
  if (start === undefined || (!text && !spots[start - 1])) return false
  // 點在空白的地方只有游標：放回同一個字後面
  const [last, offset] = spots[start + text.length - 1]
  if (text) range.setStart(...spots[start])
  else range.setStart(last, offset + 1)
  range.setEnd(last, offset + 1)
  const selection = window.getSelection()
  selection.removeAllRanges()
  selection.addRange(range)
  return true
}

function placeCaret(element, selectAll) {
  const selection = window.getSelection()
  const range = document.createRange()
  range.selectNodeContents(element)
  if (!selectAll) range.collapse(false)
  selection.removeAllRanges()
  selection.addRange(range)
}
