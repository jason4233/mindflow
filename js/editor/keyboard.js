/**
 * 唯一快捷鍵入口：只維護 SPEC 的「按鍵 → action 名」表，功能由 registry 解耦實作。
 */
import {
  addChild,
  addSiblingAfter,
  insertSubtrees,
  moveNode,
  setStyle,
  toggleCollapse,
  updateRichText,
  updateText
} from './commands.js'
import {
  createId,
  createNode,
  findNode,
  findNodeContext,
  getFloatingMeta,
  getTopLevelIds,
  indexNodes,
  structuredCloneSafe,
  walkNodes
} from './model.js'
import { isImeKey } from '../ime.js'
import {
  collectPayload,
  instantiatePayload,
  lastClipTooLarge,
  outlinePayload,
  parsePayload,
  tooLargeError,
  validatePayload,
  writeSystemClipboard,
  readClipId,
  readStoredClip,
  subtreesToText,
  ClipboardLimitError,
  CLIPBOARD_LIMITS,
  CLIPBOARD_MIME,
  CLIPBOARD_WEB_MIME
} from './clipboard.js'

// 新節點沿用同一層第一個節點手動改過的外觀；連接線、寬度、局部版型不帶
const INHERITED_STYLE = ['fill', 'textColor', 'borderColor', 'borderWidth', 'borderStyle', 'shape', 'radius',
  'fontSize', 'fontFamily', 'bold', 'italic', 'underline', 'strike', 'align', 'lineHeight']

export function siblingLikeNode(parent, text) {
  const source = parent?.children.find(child => !getFloatingMeta(child))?.style || {}
  const style = Object.fromEntries(INHERITED_STYLE.filter(key => source[key] !== undefined).map(key => [key, structuredCloneSafe(source[key])]))
  return createNode(text, { style })
}

const UNREADABLE = '讀不到剪貼簿，請再按一次 Ctrl+V'
const TEXT_ONLY = '只貼上文字，備註、圖片、概要、關聯線、連結和樣式沒有跟過來。要完整搬，請在原本那個視窗打開這張圖再貼'
const OWN_COPY = '讀不到系統的剪貼簿，貼上的是剛才在 MindFlow 複製的節點'
// 手機 App 裡的網頁一律讀不到系統剪貼簿；打字中用鍵盤上的剪貼簿貼得進去（模擬器走過）。長按跳的是我們自己的選單，不能叫人長按
const PHONE_UNREADABLE = '這裡讀不到從別的 App 複製的內容。請點兩下節點開始打字，再用鍵盤上的剪貼簿貼上'
const TOO_LARGE_TO_MOVE = '剛才複製的節點帶的圖太大，只能貼在原本那張心智圖'
class ClipboardReadError extends Error {}
const unreadableFormat = cause => { throw new ClipboardReadError('讀不到這個格式', { cause }) }
import { hasAction, registerAction, runAction } from './actions.js'
import {
  getNextThemeId,
  getLineAppearance,
  getNodeAppearance,
  getTheme,
  withLineAppearance
} from './themes.js'
import { sanitizeFloatingClone } from './floating.js'
import { allNodesFormatted, formatNodesCommand } from './textstyle.js'
import { createRelationCommand, deleteNodesWithOverlaysCommand, withOverlayCleanupCommand } from './relations.js'
import { getVisualSiblings as getScreenSiblings, shownSide } from './summary-geometry.js'
import { strings } from '../strings.js'

const KEY_CODE_MAP = Object.freeze({
  ...Object.fromEntries(Array.from('abcdefghijklmnopqrstuvwxyz', key => [key, Object.freeze([`Key${key.toUpperCase()}`])])),
  ...Object.fromEntries(Array.from('0123456789', key => [key, Object.freeze([`Digit${key}`, `Numpad${key}`])])),
  ' ': Object.freeze(['Space']),
  '/': Object.freeze(['Slash']),
  '>': Object.freeze(['Period']),
  '<': Object.freeze(['Comma']),
  Tab: Object.freeze(['Tab']),
  Enter: Object.freeze(['Enter']),
  Delete: Object.freeze(['Delete']),
  Insert: Object.freeze(['Insert']),
  Backspace: Object.freeze(['Backspace']),
  '=': Object.freeze(['Equal', 'NumpadAdd']),
  '-': Object.freeze(['Minus', 'NumpadSubtract']),
  ArrowUp: Object.freeze(['ArrowUp']),
  ArrowDown: Object.freeze(['ArrowDown']),
  ArrowLeft: Object.freeze(['ArrowLeft']),
  ArrowRight: Object.freeze(['ArrowRight']),
  F4: Object.freeze(['F4']),
  F6: Object.freeze(['F6']),
  F11: Object.freeze(['F11']),
  Escape: Object.freeze(['Escape'])
})
const KNOWN_BINDING_CODES = new Set(Object.values(KEY_CODE_MAP).flat())

export const ACTION_BINDINGS = Object.freeze([
  { action: 'undo', key: 'z', ctrl: true },
  { action: 'redo', key: 'y', ctrl: true },
  { action: 'redo', key: 'z', ctrl: true, shift: true },
  { action: 'copy', key: 'c', ctrl: true },
  { action: 'cut', key: 'x', ctrl: true },
  { action: 'paste', key: 'v', ctrl: true },
  { action: 'selectAll', key: 'a', ctrl: true },
  { action: 'save', key: 's', ctrl: true },
  { action: 'insertParent', key: 'Tab', shift: true },
  { action: 'insertChild', key: 'Tab' },
  { action: 'insertAfter', key: 'Enter' },
  { action: 'insertParent', key: 'Insert', shift: true },
  { action: 'insertChild', key: 'Insert' },
  { action: 'insertAfter', key: 'Enter', shift: true },
  { action: 'toggleCollapse', key: '/', ctrl: true },
  { action: 'dissolve', key: 'Delete', ctrl: true },
  { action: 'remove', key: 'Delete' },
  { action: 'dissolve', key: 'Backspace', ctrl: true },
  { action: 'remove', key: 'Backspace' },
  { action: 'zoomIn', key: '=', ctrl: true },
  { action: 'zoomIn', key: '=', ctrl: true, shift: true },
  { action: 'zoomOut', key: '-', ctrl: true },
  { action: 'navigateUp', key: 'ArrowUp' },
  { action: 'navigateDown', key: 'ArrowDown' },
  { action: 'navigateLeft', key: 'ArrowLeft' },
  { action: 'navigateRight', key: 'ArrowRight' },
  { action: 'moveUp', key: 'ArrowUp', alt: true },
  { action: 'moveDown', key: 'ArrowDown', alt: true },
  { action: 'selectPreviousSibling', key: 'ArrowUp', shift: true },
  { action: 'selectNextSibling', key: 'ArrowDown', shift: true },
  { action: 'copyStyle', key: 'c', ctrl: true, alt: true },
  { action: 'pasteStyle', key: 'v', ctrl: true, alt: true },
  { action: 'duplicate', key: 'd', ctrl: true },
  { action: 'nextTheme', key: 'F6' },
  { action: 'openThemePanel', key: 'p', ctrl: true },
  { action: 'openStylePanel', key: 'y', alt: true },
  { action: 'edit', key: ' ' },
  { action: 'formatPainter', key: 'g', ctrl: true },
  { action: 'clearStyle', key: '0', ctrl: true, alt: true },
  { action: 'priority1', key: '1', ctrl: true },
  { action: 'priority2', key: '2', ctrl: true },
  { action: 'priority3', key: '3', ctrl: true },
  { action: 'priority4', key: '4', ctrl: true },
  { action: 'priority5', key: '5', ctrl: true },
  { action: 'priority6', key: '6', ctrl: true },
  { action: 'priority7', key: '7', ctrl: true },
  { action: 'priority8', key: '8', ctrl: true },
  { action: 'priority9', key: '9', ctrl: true },
  { action: 'increaseFontSize', key: '>', ctrl: true, shift: true },
  { action: 'decreaseFontSize', key: '<', ctrl: true, shift: true },
  { action: 'toggleBold', key: 'b', ctrl: true },
  { action: 'toggleItalic', key: 'i', ctrl: true },
  { action: 'toggleUnderline', key: 'u', ctrl: true },
  { action: 'insertLink', key: 'k', ctrl: true, alt: true },
  { action: 'insertNote', key: 'm', ctrl: true, alt: true },
  { action: 'insertSummary', key: 't', ctrl: true, alt: true },
  { action: 'insertImage', key: 'p', alt: true },
  { action: 'openIcons', key: 'i', alt: true },
  { action: 'insertRelation', key: 'F4' },
  { action: 'insertComment', key: 'r', ctrl: true, alt: true },
  { action: 'zoomReset', key: '0', ctrl: true },
  { action: 'tidyLayout', key: 'l', ctrl: true, shift: true },
  { action: 'toggleOutline', key: 'o', ctrl: true },
  { action: 'toggleFullscreen', key: 'F11' },
  { action: 'fit', key: 'f', ctrl: true, alt: true },
  { action: 'centerRoot', key: 'r', ctrl: true, shift: true },
  { action: 'findReplace', key: 'f', ctrl: true },
  { action: 'escape', key: 'Escape' },
  { action: 'history', key: 'h', shift: true, alt: true },
  { action: 'floatingNode', key: 'f', shift: true, alt: true }
].map(binding => Object.freeze({ ...binding, codes: KEY_CODE_MAP[binding.key] || Object.freeze([]) })))

const FORM_GLOBAL_ACTIONS = new Set([
  'save', 'zoomIn', 'zoomOut', 'openThemePanel', 'toggleOutline', 'duplicate', 'findReplace', 'nextTheme',
  ...Array.from({ length: 9 }, (_, index) => `priority${index + 1}`)
])

const TOOLBAR_ACTIONS = Object.freeze([
  'insertParent', 'formatPainter', 'edit', 'insertImage', 'insertSummary',
  'insertRelation', 'openThemePanel', 'presentation', 'aiMenu', 'share',
  'openExport', 'moreMenu', 'toggleFullscreen'
])

const DELETE_KEYS = new Set(['Delete', 'Backspace'])

export class KeyboardController {
  constructor({ doc, manager, selection, viewport, edit, save, getPositions }) {
    this.doc = doc
    this.manager = manager
    this.selection = selection
    this.viewport = viewport
    this.edit = edit
    this.save = save
    this.getPositions = getPositions
    this.clipboard = null
    this.clipboardId = ''
    this.clipboardSynced = null // null＝本頁還沒複製過；false＝寫不進系統剪貼簿
    this.clipboardFresh = false // 複製之後這個視窗還沒失去過焦點
    this.clipboardPasted = false // 本頁那份貼過了沒
    this.readingClipboard = false // 同一時間只有一個貼上在等剪貼簿，不分 Ctrl+V 或右鍵
    this.spaceHold = null
    this.backspacedAt = -Infinity // 上一次按退格鍵的時間，打字中按的也算
    this.isQuickBackspace = false
    this.styleClipboard = null
    this.previewSessions = new Map()
    this.pendingImeChord = null
    this.seenKeydownCodes = new Set()
    this.heldModifiers = new Set()
    this.registerCoreActions()
    this.actions = createActionFacade()
    this.handleKeydown = this.handleKeydown.bind(this)
    this.handleKeyup = this.handleKeyup.bind(this)
    this.trackKeydown = this.trackKeydown.bind(this)
    this.resetKeyState = this.resetKeyState.bind(this)
    this.handlePointerDown = this.handlePointerDown.bind(this)
    this.handleVisibilityChange = this.handleVisibilityChange.bind(this)
    // 在本頁別處複製文字（打字框裡的 Ctrl+C）也算換了內容
    for (const type of ['blur', 'copy', 'cut']) globalThis.window?.addEventListener?.(type, () => this.forgetLocalClipboard(type))
  }

  // 離開過這個視窗、或另外複製過別的東西：沒寫進系統剪貼簿的那份不能再拿出來貼。
  // 剪下還沒貼的例外：切到別的視窗也留著，那些節點只剩這一份。
  forgetLocalClipboard(type) {
    this.clipboardFresh = false
    if (this.clipboardSynced !== false || (type === 'blur' && this.clipboard?.cut && !this.clipboardPasted)) return
    this.clipboard = null
    this.clipboardSynced = null
  }

  // capture 階段記錄本視窗真的收到過的 keydown。Windows 全域熱鍵（RegisterHotKey，例如常駐程式
  // 搶註 Ctrl+Alt+M）只吞字母鍵的 keydown，修飾鍵 keydown 與所有 keyup 照常送達；
  // handleKeyup 靠「修飾鍵已武裝 + 字母鍵沒見過 keydown」辨識孤兒 keyup，改由 keyup 派發。
  trackKeydown(event) {
    if (event.key === 'Backspace' || event.code === 'Backspace') {
      this.isQuickBackspace = event.timeStamp - this.backspacedAt < 1000
      this.backspacedAt = event.timeStamp
    }
    const modifier = modifierFromCode(event.code)
    if (modifier) {
      this.heldModifiers.add(modifier)
      return
    }
    // 按著空白鍵就接著打下一個字（手快）：先進編輯，這個字才會接在原文後面而不是蓋掉它
    if (event.code !== 'Space') this.enterSpaceEdit()
    if (event.code) this.seenKeydownCodes.add(event.code)
    // code 缺失或非標準（IME、Intl* 鍵）時 keydown 是以 key 命中 binding；把該 binding 的標準碼
    // 一併記下，否則帶標準碼的 keyup 會被誤判為孤兒而雙重派發。已知標準碼只記觀測值：
    // 否則 Ctrl+Digit1 會順手記下 Numpad1，之後真正的 Ctrl+Numpad1 孤兒 keyup 會被漏救。
    if (KNOWN_BINDING_CODES.has(event.code)) return
    const binding = findShortcutBinding(event)
    if (binding) binding.codes.forEach(code => this.seenKeydownCodes.add(code))
  }

  // 失焦／隱藏後 keyup 可能落到別的視窗：清掉武裝與記錄，回焦後必須重新按修飾鍵才可救援。
  resetKeyState() {
    this.seenKeydownCodes.clear()
    this.heldModifiers.clear()
    this.pendingImeChord = null
    this.spaceHold = null
  }

  // 按住空白鍵拖曳＝平移（viewport 處理），放開時就不該再進編輯
  handlePointerDown() {
    if (this.spaceHold) this.spaceHold.dragged = true
  }

  enterSpaceEdit() {
    const hold = this.spaceHold
    this.spaceHold = null
    if (hold && !hold.dragged && hold.id === this.selection.primaryId) this.edit.startAtEnd(hold.id)
  }

  handleVisibilityChange() {
    if (!document.hidden) return
    this.resetKeyState()
    // 手機按 Home 切出去不一定會收到 blur：切到背景也算離開過
    this.forgetLocalClipboard('blur')
  }

  handleKeyup(event) {
    if (event.code === 'Space') this.enterSpaceEdit()
    const modifier = modifierFromCode(event.code)
    if (modifier) this.heldModifiers.delete(modifier)
    const seen = event.code ? this.seenKeydownCodes.delete(event.code) : false
    const pending = this.pendingImeChord
    let binding = null
    if (pending) {
      binding = resolveImeFallbackBinding(pending, event)
      if (binding === undefined) return // 修飾鍵自身的 keyup，繼續等待實體鍵
      this.pendingImeChord = null
    } else if (!seen && !modifier) {
      binding = resolveOrphanKeyupBinding(event, this.heldModifiers)
    }
    if (!binding) return
    if (event.defaultPrevented || event.isComposing) return
    const formMode = this.edit.isEditing || (isFormTarget(event.target) && !this.edit.isArmedTarget?.(event.target))
    if (formMode && !FORM_GLOBAL_ACTIONS.has(binding.action)) return
    if (!hasAction(binding.action)) return
    // 不 preventDefault：keyup 沒有需要抑制的瀏覽器預設行為，而 Electron 只會收到頁面未處理的
    // 鍵盤事件——若吞掉這個 keyup，Alt↑ 會被當成「單獨按 Alt」而翻出自動隱藏的選單列。
    // 派發事實改以旗標標記，供鍵盤診斷面板顯示。
    event.mindflowDispatched = true
    runAction(binding.action, event)
  }

  bind() {
    assertRegisteredActions([...ACTION_BINDINGS.map(binding => binding.action), ...TOOLBAR_ACTIONS])
    window.addEventListener('keydown', this.trackKeydown, true)
    window.addEventListener('keydown', this.handleKeydown)
    window.addEventListener('keyup', this.handleKeyup)
    window.addEventListener('pointerdown', this.handlePointerDown, true)
    window.addEventListener('blur', this.resetKeyState)
    window.addEventListener('pagehide', this.resetKeyState)
    document.addEventListener('visibilitychange', this.handleVisibilityChange)
  }

  handleKeydown(event) {
    // 預備輸入中的節點文字是 contenteditable，但語意上仍是「選取狀態」：快捷鍵照常派發。
    const armedTarget = Boolean(this.edit.isArmedTarget?.(event.target))
    const formMode = this.edit.isEditing || (isFormTarget(event.target) && !armedTarget)
    // 純大綱模式沒有 map 導覽語意；保留方向鍵給大綱本身，避免改到隱藏畫布的 selection。
    if (this.selection.canvas?.hidden && event.key.startsWith('Arrow')) return
    // 輸入法的鍵一律不當快捷鍵。唯一例外：焦點還在畫布上時，把焦點交給空白的節點讓它組字。
    // 不可 preventDefault，否則後續 composition 可能被瀏覽器取消。
    if (isImeKey(event)) {
      if (!formMode && !armedTarget && !event.shiftKey && !event.isComposing
        && /^(Key[A-Z]|Digit\d|Semicolon|Slash|Comma|Period|Minus)$/u.test(event.code || '')) {
        const id = this.selection.primaryId
        if (id) this.edit.start(id, '')
      }
      return
    }
    // 空白鍵放開才進編輯：按住期間可能是要拖曳平移
    if (event.code === 'Space' && !formMode && this.selection.primaryId && !event.defaultPrevented
      && findShortcutBinding(event)?.action === 'edit' && !(hasAction('getSelectedOverlay') && runAction('getSelectedOverlay'))) {
      event.preventDefault()
      if (!event.repeat) this.spaceHold = { id: this.selection.primaryId, dragged: false }
      return
    }
    if (this.repeatsDelete(event) && !formMode) { event.preventDefault(); return }
    const lastCommand = this.manager.undoStack.at(-1)
    if (dispatchGlobalShortcut(event, { formMode })) {
      this.pendingImeChord = null
      if (!formMode && DELETE_KEYS.has(event.key) && this.manager.undoStack.at(-1) !== lastCommand) this.notify('已刪除，按 Ctrl+Z 可以復原')
      return
    }

    // 部分 Windows IME 環境的修飾鍵組合 keydown 只給 key='Process' 且 code 缺失/異常，
    // keydown 無從辨識實體鍵；記下修飾鍵狀態，改由緊接的 keyup（通常帶真實 code）補償派發。
    if (event.key === 'Process' && (event.ctrlKey || event.metaKey || event.altKey)) {
      this.pendingImeChord = {
        ctrl: event.ctrlKey || event.metaKey,
        alt: event.altKey,
        shift: event.shiftKey,
        time: Date.now()
      }
      return
    }
    if (formMode) return
    // 預備輸入中：一般字元與輸入法組字由瀏覽器原生插入（全選範圍會被取代），
    // 第一個輸入才由 EditController 升格成正式編輯；這裡不得 preventDefault、不得再種字。
    if (armedTarget) {
      // 但「選取」語意下游標鍵不得偷偷改掉隱形的全選範圍（Home/End/PageUp/PageDown、帶修飾鍵的方向鍵），
      // 否則之後打字會變成插在原文前後而不是取代原文
      const cursorKey = /^(Home|End|PageUp|PageDown)$/u.test(event.key)
        || (event.key.startsWith('Arrow') && (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey))
      if (cursorKey) event.preventDefault()
      return
    }

    const hasCommandModifier = event.ctrlKey || event.metaKey || event.altKey
    // 官方行為：選中節點後直接輸入可列印字元，清空原文並從該字元開始編輯。
    if (event.key.length === 1 && event.key !== ' ' && !hasCommandModifier) {
      const id = this.selection.primaryId
      if (!id) return
      event.preventDefault()
      this.edit.start(id, event.key)
    }
  }

  registerCoreActions() {
    const actions = {
      undo: () => this.manager.undo(),
      redo: () => this.manager.redo(),
      copy: () => this.copy(),
      cut: () => this.cut(),
      paste: event => this.paste(event),
      selectAll: () => this.selection.selectAll(),
      save: () => this.save(),
      zoomIn: () => this.viewport.zoomBy(1.2),
      zoomOut: () => this.viewport.zoomBy(1 / 1.2),
      zoomReset: () => this.viewport.resetZoom(),
      fit: () => this.viewport.fit(this.getPositions()),
      centerRoot: () => this.viewport.centerOn(this.getPositions().get(this.doc.root.id)),
      insertChild: () => this.insertChild(),
      insertAfter: () => this.insertSibling(),
      insertParent: () => this.insertParent(),
      insertFromEdit: (action, id) => {
        this.selection.set([id])
        return runAction(action)
      },
      selectionAfterRemove: ids => this.selectionAfterRemove(ids),
      remove: () => this.removeSelected(),
      dissolve: () => this.dissolveSelected(),
      toggleCollapse: () => this.toggleSelectedCollapse(),
      navigateUp: () => this.selection.navigate('up'),
      navigateDown: () => this.selection.navigate('down'),
      navigateLeft: () => this.selection.navigate('left'),
      navigateRight: () => this.selection.navigate('right'),
      moveUp: () => this.moveSelected(-1),
      moveDown: () => this.moveSelected(1),
      selectPreviousSibling: () => this.extendSelection(-1),
      selectNextSibling: () => this.extendSelection(1),
      selectSiblings: () => this.selectAllSiblings(),
      applyStyleToSiblings: () => this.applyStyleToSiblings(),
      pasteTextOnly: () => this.pasteTextOnly(),
      duplicate: () => this.duplicateSelected(),
      edit: () => this.selection.primaryId ? this.edit.startAtEnd(this.selection.primaryId) : false,
      escape: () => this.selection.clear(),
      copyStyle: () => this.copyStyle(),
      pasteStyle: () => this.pasteStyle(),
      formatPainter: () => this.copyStyle(),
      toggleBold: () => this.toggleTextFormat('bold'),
      toggleItalic: () => this.toggleTextFormat('italic'),
      toggleUnderline: () => this.toggleTextFormat('underline'),
      toggleStrike: () => this.toggleTextFormat('strike'),
      setTextColor: color => this.formatSelected({ textColor: color || undefined }),
      increaseFontSize: () => this.changeFontSize(2),
      decreaseFontSize: () => this.changeFontSize(-2),
      nextTheme: () => this.applyTheme(getNextThemeId(this.doc.themeId)),
      applyTheme: themeId => this.applyTheme(themeId),
      applyStyle: patch => this.applyStyle(patch),
      setShape: shape => this.applyShape(shape),
      setStyleMetadata: patch => this.applyStyleMetadata(patch),
      setDocumentSpacing: patch => this.setDocumentSpacing(patch),
      setLineStyle: config => this.applyLineStyle(config),
      setRichText: (html, id = this.selection.primaryId) => id ? this.manager.execute(updateRichText(this.doc, id, html)) : false,
      commitTextEdit: payload => this.commitTextEdit(payload),
      previewStyle: (key, patch) => this.previewStyle(key, patch),
      commitStylePreview: (key, patch) => this.commitStylePreview(key, patch),
      previewDocumentSpacing: (key, patch) => this.previewDocumentSpacing(key, patch),
      commitDocumentSpacingPreview: (key, patch) => this.commitDocumentSpacingPreview(key, patch),
      previewWatermark: (key, config) => this.previewWatermark(key, config),
      commitWatermarkPreview: (key, config) => this.commitWatermarkPreview(key, config),
      previewCanvasBackground: background => this.previewCanvasBackground(background),
      commitCanvasBackgroundPreview: background => this.commitCanvasBackgroundPreview(background),
      setCanvasBackground: background => this.setCanvasBackground(background),
      setWatermark: config => this.setWatermark(config),
      setLayout: layoutName => this.setLayout(layoutName),
      getEditorSnapshot: () => this.getEditorSnapshot(),
      toggleFullscreen: () => toggleFullscreen()
    }
    for (const [name, action] of Object.entries(actions)) registerAction(name, action)
    const required = new Set([...ACTION_BINDINGS.map(binding => binding.action), ...TOOLBAR_ACTIONS])
    for (const name of required) {
      if (!hasAction(name)) registerAction(name, () => showComingSoon(name))
    }
  }

  insertChild() {
    const parentId = this.selection.primaryId || this.doc.root.id
    const command = addChild(this.doc, parentId, undefined, { node: siblingLikeNode(findNode(this.doc.root, parentId), strings.editor.newTopic) })
    if (this.executeInside(parentId, command)) this.selection.set([command.nodeId])
  }

  // 目標和它上面收合的每一層都要展開，新節點才看得到；跟放進去算一次復原。
  // 先放進去再展開：剪到一個下級都不剩的收合節點，放之前沒有東西可以展開。
  executeInside(parentId, command) {
    const expand = []
    for (let context = findNodeContext(this.doc.root, parentId); context; context = context.parent && findNodeContext(this.doc.root, context.parent.id)) {
      if (context.node.collapsed) expand.push(toggleCollapse(this.doc, context.node.id))
    }
    return expand.length
      ? this.manager.batch(command.description, [command, ...expand])
      : this.manager.execute(command)
  }

  insertSibling() {
    const id = this.selection.primaryId
    if (!id) return false
    // 中心主題沒有同級：改成建下級
    if (id === this.doc.root.id || getFloatingMeta(findNode(this.doc.root, id))) {
      this.insertChild()
      return true
    }
    const command = addSiblingAfter(this.doc, id, { node: siblingLikeNode(findNodeContext(this.doc.root, id)?.parent, strings.editor.newTopic) })
    if (!this.manager.execute(command)) return false
    this.selection.set([command.nodeId])
    return true
  }

  insertParent() {
    const id = this.selection.primaryId
    const context = findNodeContext(this.doc.root, id)
    if (!context?.parent || getFloatingMeta(context.node)) return false
    const parentNode = createNode(strings.editor.newTopic)
    const originalParent = context.parent
    const originalIndex = context.index
    const originalSide = context.node.side
    const shown = shownSide(this.doc, context.node)
    // 概要的頭或尾是這個節點：改框新的上級，不然概要會看不到
    const anchored = (this.doc.summaries || []).filter(item => item.parentId === originalParent.id)
      .flatMap(item => ['startNodeId', 'endNodeId'].filter(key => item[key] === id).map(key => [item.id, key]))
    const anchorTo = nodeId => anchored.forEach(([summaryId, key]) => {
      const summary = this.doc.summaries.find(item => item.id === summaryId)
      if (summary) summary[key] = nodeId
    })
    const command = {
      description: '插入上級節點',
      affectedIds: [parentNode.id, id, originalParent.id],
      do: () => {
        const current = findNodeContext(this.doc.root, id)
        if (!current?.parent || findNode(this.doc.root, parentNode.id)) return false
        current.parent.children.splice(current.index, 1, parentNode)
        parentNode.side = current.parent === this.doc.root ? shown : null
        current.node.side = null
        parentNode.children = [current.node]
        anchorTo(parentNode.id)
        return true
      },
      undo: () => {
        const current = findNodeContext(this.doc.root, parentNode.id)
        if (!current?.parent) return
        current.parent.children.splice(current.index, 1, context.node)
        context.node.side = originalSide
        parentNode.children = []
        if (current.parent !== originalParent) originalParent.children.splice(originalIndex, 0, context.node)
        anchorTo(id)
      }
    }
    if (!this.manager.execute(command)) return false
    this.selection.set([parentNode.id])
    return true
  }

  cut() {
    // 中心主題剪不了：只剪另外選到的節點（全選就是全部的分支）
    const ids = this.selection.getSelectedIds()
    if (ids.length === 1 && ids[0] === this.doc.root.id) {
      this.notify('中心主題不能剪下')
      return false
    }
    return this.copy({ cut: true }) ? this.removeSelected() : false
  }

  // 刪除鍵按住、退格鍵連按（打字中按的也算）都只刪第一下：多半是想改剛打的錯字，不能一路刪到別的分支
  repeatsDelete(event) {
    return DELETE_KEYS.has(event.key) && (event.repeat || (event.key === 'Backspace' && this.isQuickBackspace))
  }

  // 剪下用的刪除：中心主題留著，選取回到還存在的最近上級（貼回去就是原位）。
  // Delete 鍵的相鄰同級邏輯在 selectionAfterRemove。
  removeSelected() {
    const root = this.doc.root
    const ids = this.selection.getSelectedIds().filter(id => id !== root.id)
    if (ids.length === 0) return false
    const ancestors = []
    for (let context = findNodeContext(root, this.selection.primaryId); context?.parent; context = findNodeContext(root, context.parent.id)) {
      ancestors.push(context.parent.id)
    }
    if (!this.manager.execute(deleteNodesWithOverlaysCommand(this.doc, ids))) return false
    this.selection.set([ancestors.find(id => findNode(root, id)) || root.id])
    return true
  }

  // 刪除後選哪個：下一個同級 → 上一個同級 → 上級（在刪除「之前」呼叫）
  selectionAfterRemove(ids) {
    const root = this.doc.root
    const removed = new Set(getTopLevelIds(root, ids.filter(id => id !== root.id)))
    let context = findNodeContext(root, this.selection.primaryId)
    while (context && !removed.has(context.node.id)) context = context.parent ? findNodeContext(root, context.parent.id) : null
    context ||= findNodeContext(root, removed.values().next().value)
    if (!context?.parent) return root.id
    // 「下一個」照畫面排列方向：時間軸、組織圖看左右
    const siblings = getScreenSiblings(context.parent, context.node, this.doc.layout, this.getPositions())
      .filter(node => node.id === context.node.id || !getFloatingMeta(node))
    const index = siblings.findIndex(node => node.id === context.node.id)
    const kept = node => !removed.has(node.id)
    return (siblings.slice(index + 1).find(kept) || siblings.slice(0, index).reverse().find(kept) || context.parent).id
  }

  dissolveSelected() {
    const ids = getTopLevelIds(this.doc.root, this.selection.getSelectedIds()).filter(id => id !== this.doc.root.id)
    if (ids.length === 0) return false
    const fallback = findNodeContext(this.doc.root, ids[0])?.parent?.id || this.doc.root.id
    let records = null
    const treeCommand = {
      description: '刪除節點並保留子節點',
      affectedIds: [...ids, fallback],
      do: () => {
        if (!records) {
          records = ids.map(id => findNodeContext(this.doc.root, id)).filter(context => context?.parent).map(context => ({
            node: context.node,
            parentId: context.parent.id,
            index: context.index,
            childSides: context.node.children.map(child => child.side)
          }))
        }
        let changed = false
        for (const record of records.slice().sort((a, b) => b.index - a.index)) {
          const current = findNodeContext(this.doc.root, record.node.id)
          if (!current?.parent) continue
          const promoted = current.node.children.slice()
          if (current.parent === this.doc.root) {
            promoted.forEach(child => { child.side = current.node.side })
          }
          current.parent.children.splice(current.index, 1, ...promoted)
          changed = true
        }
        return changed
      },
      undo: () => {
        for (const record of records.slice().sort((a, b) => a.index - b.index)) {
          const parent = findNode(this.doc.root, record.parentId)
          if (!parent) continue
          const childIds = new Set(record.node.children.map(child => child.id))
          parent.children = parent.children.filter(child => !childIds.has(child.id))
          record.node.children.forEach((child, index) => { child.side = record.childSides[index] })
          parent.children.splice(Math.min(record.index, parent.children.length), 0, record.node)
        }
      }
    }
    const command = withOverlayCleanupCommand(this.doc, ids, treeCommand)
    if (!this.manager.execute(command)) return false
    this.selection.set([fallback])
    return true
  }

  toggleSelectedCollapse() {
    const id = this.selection.primaryId
    return id ? this.manager.execute(toggleCollapse(this.doc, id)) : false
  }

  moveSelected(delta) {
    const context = findNodeContext(this.doc.root, this.selection.primaryId)
    if (!context?.parent) return false
    const siblings = this.getVisualSiblings(context)
    const currentIndex = siblings.findIndex(node => node.id === context.node.id)
    const target = siblings[currentIndex + delta]
    if (!target) return false
    const targetContext = findNodeContext(this.doc.root, target.id)
    if (!targetContext) return false
    return this.manager.execute(moveNode(this.doc, context.node.id, context.parent.id, targetContext.index, context.node.side))
  }

  // Shift+↑／↓：一路累加多選；往回按就收掉剛才那一個
  extendSelection(delta) {
    const context = findNodeContext(this.doc.root, this.selection.primaryId)
    if (!context?.parent) return false
    const siblings = this.getVisualSiblings(context)
    const sibling = siblings[siblings.findIndex(node => node.id === context.node.id) + delta]
    if (!sibling) return false
    const ids = this.selection.getSelectedIds()
    const next = ids.includes(sibling.id) ? ids.filter(id => id !== context.node.id) : [...ids, sibling.id]
    this.selection.set(next, sibling.id)
    return true
  }

  selectAllSiblings() {
    const context = findNodeContext(this.doc.root, this.selection.primaryId)
    if (!context?.parent) return false
    const ids = context.parent.children.filter(node => !getFloatingMeta(node) && this.getPositions().has(node.id)).map(node => node.id)
    this.selection.set(ids, context.node.id)
    return true
  }

  // 目前節點的樣式一次套到同級；各自的局部版型留著
  applyStyleToSiblings() {
    const context = findNodeContext(this.doc.root, this.selection.primaryId)
    if (!context?.parent) return false
    const source = context.node.style
    const ids = context.parent.children.filter(node => node.id !== context.node.id && !getFloatingMeta(node)).map(node => node.id)
    const changed = this.mutateSelectedStyles('樣式套用到同級', node => {
      const structure = node.style.structure
      node.style = structuredCloneSafe(source)
      delete node.style.structure
      if (structure !== undefined) node.style.structure = structure
    }, ids)
    this.notify(changed ? '已套用到同級' : '沒有需要改的同級節點')
    return changed
  }

  // 只貼文字：不帶樣式、圖片、備註
  pasteTextOnly() {
    const targetId = this.selection.primaryId || this.doc.root.id
    const put = text => this.limited(() => {
      if (!this.targetExists(targetId)) return false
      if (!text.trim()) return this.notify('剪貼簿沒有可以貼的文字')
      const payload = outlinePayload(text)
      return payload ? this.insertPayload(payload, targetId) : this.notify('剪貼簿沒有可以貼的文字')
    })
    if (this.clipboardSynced === false && this.clipboard) return put(subtreesToText(this.clipboard.nodes))
    const clipboard = globalThis.navigator?.clipboard
    const own = () => {
      const payload = this.ownCopy()
      if (!payload) return this.notifyUnreadable()
      const before = this.manager.undoStack.at(-1)
      const result = put(subtreesToText(payload.nodes))
      if (!this.clipboardFresh && this.manager.undoStack.at(-1) !== before) this.notify(OWN_COPY)
      return result
    }
    if (!clipboard?.readText) return own()
    clipboard.readText().then(put, own)
    return true
  }

  selectSibling(delta) {
    const context = findNodeContext(this.doc.root, this.selection.primaryId)
    if (!context?.parent) return false
    const siblings = this.getVisualSiblings(context)
    const currentIndex = siblings.findIndex(node => node.id === context.node.id)
    const sibling = siblings[currentIndex + delta]
    if (!sibling) return false
    this.selection.set([sibling.id])
    return true
  }

  getVisualSiblings(context) {
    const positions = this.getPositions()
    const currentPosition = positions.get(context.node.id)
    if (!currentPosition) return context.parent.children.slice()
    return context.parent.children
      .filter(node => positions.get(node.id)?.side === currentPosition.side)
      .sort((left, right) => {
        const a = positions.get(left.id)
        const b = positions.get(right.id)
        return (a.y + a.h / 2) - (b.y + b.h / 2)
      })
  }

  duplicateSelected() {
    const ids = getTopLevelIds(this.doc.root, this.selection.getSelectedIds())
    const records = ids.map(id => findNodeContext(this.doc.root, id)).filter(context => context?.parent)
    if (records.length === 0) return false
    const anchor = records.at(-1)
    const payload = collectPayload(this.doc, records.map(record => record.node))
    const { nodes, map } = instantiatePayload(payload)
    nodes.forEach(node => sanitizeFloatingClone(node, { asRootChild: anchor.parent === this.doc.root }))
    const command = this.withAttachments(
      insertSubtrees(this.doc, anchor.parent.id, nodes, anchor.index + 1), payload, map, anchor.parent.id
    )
    if (!this.manager.execute(command)) return false
    this.selection.set(command.nodeIds)
    return true
  }

  // 剪下時中心主題只當容器（帶走底下的分支）；單純複製中心主題是整棵帶走。
  copy({ cut = false } = {}) {
    const root = this.doc.root
    const selected = this.selection.getSelectedIds()
    const containerId = cut && selected.includes(root.id) ? root.id : null
    const ids = getTopLevelIds(root, selected.filter(id => id !== containerId))
    const sources = ids.map(id => findNode(root, id)).filter(Boolean)
    if (sources.length === 0) return false
    const payload = { ...structuredCloneSafe(collectPayload(this.doc, sources, containerId)), cut }
    // 剪下之後貼不回來等於掉資料：超過貼上上限就不剪
    if (cut) {
      try {
        validatePayload(payload)
        if (JSON.stringify(payload).length > CLIPBOARD_LIMITS.size) throw tooLargeError()
      } catch (error) {
        if (!(error instanceof ClipboardLimitError)) throw error
        this.notify(error.message)
        return false
      }
    }
    // 寫的時候瀏覽器也會發 copy 事件：寫完才記下這一份
    const id = createId('clip')
    const synced = writeSystemClipboard(payload, id)
    this.clipboard = payload
    this.clipboardId = id
    this.clipboardSynced = synced
    this.clipboardFresh = true
    this.clipboardPasted = false
    if (!this.clipboardSynced) this.notify(`這個環境不讓寫剪貼簿，只能在這一頁貼上${cut ? '；沒貼就離開的話，按 Ctrl+Z 拿回來' : ''}`)
    return true
  }

  // 有原生 paste 事件（Ctrl+V）用事件裡的資料；右鍵選單要自己非同步讀。
  paste(event) {
    if (this.readingClipboard) return true
    if (event?.type === 'paste' || event?.clipboardData) return this.limited(() => this.pasteData(event.clipboardData))
    return this.pasteFromMenu()
  }

  limited(run) {
    try {
      return run()
    } catch (error) {
      if (!(error instanceof ClipboardLimitError)) throw error
      this.notify(error.message)
      return true
    }
  }

  notify(message) {
    if (hasAction('notify')) runAction('notify', message)
  }

  // Ctrl+V 和右鍵黏貼共用：只認剪貼簿裡的編號（本頁 → sessionStorage），不比文字
  clipById(id) {
    if (!id) return null
    if (id === this.clipboardId && this.clipboard) return this.clipboard
    return parsePayload(readStoredClip(id))
  }

  // 回傳 false＝這次不是節點內容，交給附件流程（圖片、網址連結）
  pasteData(data) {
    // 寫不進系統剪貼簿：系統裡的是更早的東西，貼本頁這份（正式版也是一律貼本頁的）
    if (this.clipboardSynced === false && this.clipboard) return this.insertPayload(this.clipboard)
    const read = type => data?.getData?.(type) || ''
    const id = readClipId(read('text/html'))
    const payload = this.clipById(id) || parsePayload(read(CLIPBOARD_MIME))
    if (payload) return this.insertPayload(payload)
    const text = read('text/plain')
    // 是 MindFlow 複製的、但本頁和 sessionStorage 都沒有（太大）：讀 web 自訂格式，讀不到就當文字貼
    if (id && globalThis.navigator?.clipboard?.read) {
      return this.pasteLater(targetId => {
        const asText = () => text.trim()
          ? this.limited(() => this.pasteOwnText(text, targetId))
          : this.targetExists(targetId) && this.notify(UNREADABLE)
        return globalThis.navigator.clipboard.read().then(items => this.pasteItems(items, { targetId, id, text }), asText)
      })
    }
    const hasImage = Array.from(data?.files || []).some(file => file.type.startsWith('image/'))
    // Word／Excel 複製文字時也會附一張圖：有文字就貼文字
    if (hasImage && (!text.trim() || isUrlText(text))) return false
    if (text.trim()) return id && !isUrlText(text) && this.selection.primaryId ? this.pasteOwnText(text, this.selection.primaryId) : this.pasteText(text)
    // 剪貼簿整個是空的（沒有任何格式）才用本頁那份；有圖片或別的內容就不拿舊節點頂替
    return this.clipboard && this.clipboardFresh && !data?.types?.length ? this.insertPayload(this.clipboard) : false
  }

  // 讀剪貼簿要等：目標在按下的當時就定好；等的時候再按一律忽略
  pasteLater(run) {
    const targetId = this.selection.primaryId || this.doc.root.id
    this.readingClipboard = true
    // run 要在按鍵／點擊的同一個動作裡呼叫，所以放在 executor 裡直接跑
    new Promise(resolve => resolve(run(targetId)))
      .catch(error => {
        console.error('MindFlow 貼上失敗', error)
        this.notify(UNREADABLE)
      })
      .finally(() => { this.readingClipboard = false })
    return true
  }

  targetExists(targetId) {
    if (findNode(this.doc.root, targetId)) return true
    this.notify('要貼上的節點已經不在，沒有貼')
    return false
  }

  pasteText(text, targetId = this.selection.primaryId) {
    if (isUrlText(text) || !targetId) return false
    const payload = outlinePayload(text)
    return payload ? this.insertPayload(payload, targetId) : false
  }

  pasteFromMenu() {
    if (this.clipboardSynced === false && this.clipboard) return this.insertPayload(this.clipboard)
    const clipboard = globalThis.navigator?.clipboard
    if (!clipboard?.read && !clipboard?.readText) return this.pasteOwnCopy(this.selection.primaryId || this.doc.root.id)
    return this.pasteLater(targetId => {
      const unreadable = () => this.pasteOwnCopy(targetId)
      // 瀏覽器不支援 read() 或讀不到時先退回貼文字；連文字都讀不到才貼 MindFlow 自己最後複製的那份
      const textOnly = () => clipboard.readText().then(text => this.limited(() => this.pasteExternalText(text, targetId)), unreadable)
      return clipboard.read ? clipboard.read().then(items => this.pasteItems(items, { targetId }), textOnly).catch(() => this.notifyUnreadable()) : textOnly()
    })
  }

  // 自訂內容 → 文字 → 圖片（和 Ctrl+V 同順序）。
  // id／text＝按下 Ctrl+V 那一刻事件裡的編號與純文字：讀回來的已經不是那一份，就只貼當時的文字。
  async pasteItems(items, { targetId, id: expected = '', text: eventText = '' }) {
    if (!this.targetExists(targetId)) return false
    const blobOf = async (match, limit) => {
      for (const item of items) {
        const type = item.types.find(match)
        if (!type) continue
        const blob = await item.getType(type).catch(unreadableFormat)
        if (blob.size > limit) throw tooLargeError()
        return blob
      }
      return null
    }
    let id = ''
    const textOf = async (wanted, limit) => (await blobOf(type => type === wanted, limit))?.text().catch(unreadableFormat) || ''
    try {
      // HTML 只拿來找編號，別的程式的 HTML 再大也不擋
      id = readClipId(await textOf('text/html', Infinity))
      if (expected && id !== expected) return this.targetExists(targetId) && this.pasteOwnText(eventText, targetId)
      const payload = id && (this.clipById(id) || parsePayload(await textOf(CLIPBOARD_WEB_MIME, CLIPBOARD_LIMITS.size)))
      if (payload) return this.targetExists(targetId) && this.insertPayload(payload, targetId)
      const text = await textOf('text/plain', CLIPBOARD_LIMITS.size)
      // Word／Excel 複製文字時也會附一張圖：有文字就貼文字
      if (!text.trim() || isUrlText(text)) {
        const image = await blobOf(type => type.startsWith('image/'), CLIPBOARD_LIMITS.size)
        if (image) return this.targetExists(targetId) && runAction('attachImage', image, targetId)
      }
      return this.targetExists(targetId) && (id ? this.pasteOwnText(text, targetId) : this.pasteExternalText(text, targetId))
    } catch (error) {
      if (error instanceof ClipboardLimitError) {
        this.notify(error.message)
        return false
      }
      if (!(error instanceof ClipboardReadError)) throw error
      // 某個格式讀不出來：有純文字就貼純文字。按下當時有編號卻沒有文字的，現在讀到的可能已經是另一份，不貼
      const text = eventText || (expected ? '' : await textOf('text/plain', CLIPBOARD_LIMITS.size).catch(() => ''))
      if (!this.targetExists(targetId)) return false
      if (!text.trim()) return this.notify(UNREADABLE)
      return this.limited(() => (expected || id ? this.pasteOwnText(text, targetId) : this.pasteExternalText(text, targetId)))
    }
  }

  // 是 MindFlow 複製的，但完整那份拿不到，只剩文字：真的貼上了才講
  pasteOwnText(text, targetId) {
    if (isUrlText(text)) return this.pasteExternalText(text, targetId) // 附加網址有自己的說明
    const before = this.manager.undoStack.at(-1)
    const result = this.pasteExternalText(text, targetId)
    if (this.manager.undoStack.at(-1) !== before) this.notify(TEXT_ONLY)
    return result
  }

  // MindFlow 自己最後複製的那份：本頁的，或這個視窗上一張圖留下的
  ownCopy() {
    return this.clipboard || parsePayload(readStoredClip())
  }

  notifyUnreadable() {
    if (lastClipTooLarge()) this.notify(TOO_LARGE_TO_MOVE)
    else this.notify(globalThis.document?.body?.classList?.contains('is-mobile-chrome') ? PHONE_UNREADABLE : UNREADABLE)
    return true
  }

  // 完全讀不到系統剪貼簿（手機 App 一律這樣）：貼 MindFlow 自己最後複製的那份，正式版也是。
  // 複製之後離開過這個畫面，系統剪貼簿可能已經換了別的，所以要講貼的是哪一份。
  pasteOwnCopy(targetId) {
    if (!this.targetExists(targetId)) return false
    return this.limited(() => {
      const payload = this.ownCopy()
      if (!payload) return this.notifyUnreadable()
      const before = this.manager.undoStack.at(-1)
      const result = this.insertPayload(payload, targetId)
      if (!this.clipboardFresh && this.manager.undoStack.at(-1) !== before) this.notify(OWN_COPY)
      return result
    })
  }

  pasteExternalText(text, targetId) {
    if (!this.targetExists(targetId)) return false
    if (!text.trim()) return this.notify('剪貼簿沒有可以貼的內容')
    if (isUrlText(text)) return runAction('attachLink', text.trim(), targetId)
    return this.pasteText(text, targetId)
  }

  insertPayload(payload, parentId = this.selection.primaryId || this.doc.root.id) {
    // 本頁自己複製的那份也要過同一道上限（外面進來的在解析時就擋了）
    try {
      validatePayload(payload)
      if (JSON.stringify(payload).length > CLIPBOARD_LIMITS.size) throw tooLargeError()
    } catch (error) {
      if (!(error instanceof ClipboardLimitError)) throw error
      this.notify(error.message)
      return true
    }
    const { nodes, map } = instantiatePayload(payload)
    nodes.forEach(node => sanitizeFloatingClone(node, {
      asRootChild: parentId === this.doc.root.id,
      // 剪下貼回放原位；複製才錯開，避免疊在原件上
      offset: payload.cut ? { x: 0, y: 0 } : undefined
    }))
    const command = this.withAttachments(insertSubtrees(this.doc, parentId, nodes), payload, map, parentId)
    if (!this.executeInside(parentId, command)) return false
    if (payload === this.clipboard) this.clipboardPasted = true
    this.selection.set(command.nodeIds)
    // 多選不會自動平移：請外層把新貼的內容帶進畫面
    if (typeof globalThis.window?.dispatchEvent === 'function') {
      const ids = []
      nodes.forEach(node => walkNodes(node, child => ids.push(child.id)))
      window.dispatchEvent(new CustomEvent('mindflow:pasted', { detail: { ids } }))
    }
    return true
  }

  // 插入節點之外，把關聯線、概要、局部版型在同一步重建（一次復原）
  withAttachments(base, payload, map, parentId) {
    const doc = this.doc
    const end = id => map.get(id) || (id && id === payload.containerId ? parentId : null)
    const relations = (payload.relations || [])
      .filter(item => end(item.fromId) && end(item.toId))
      .map(item => createRelationCommand(doc, end(item.fromId), end(item.toId), {
        label: String(item.label || '').slice(0, CLIPBOARD_LIMITS.text), cp1: item.cp1, cp2: item.cp2, style: item.style,
        outer: item.outer === 'left' || item.outer === 'right' ? item.outer : undefined
      }))
    const summaries = (payload.summaries || [])
      .filter(item => map.has(item.startNodeId) && map.has(item.endNodeId))
      .map(item => ({
        id: createId('summary'),
        parentId: map.get(item.parentId) || parentId,
        startNodeId: map.get(item.startNodeId),
        endNodeId: map.get(item.endNodeId),
        text: String(item.text || '概要').slice(0, CLIPBOARD_LIMITS.text),
        style: item.style && typeof item.style === 'object' ? structuredCloneSafe(item.style) : {}
      }))
    // 局部版型另存在本機的 gamma 記錄，不跟文件一起存
    const persist = () => { if (hasAction('persistStructures')) runAction('persistStructures') }
    return {
      description: base.description,
      affectedIds: base.affectedIds,
      nodeIds: base.nodeIds,
      do: () => {
        if (base.do() === false) return false
        relations.forEach(command => command.do())
        if (summaries.length) (doc.summaries ||= []).push(...structuredCloneSafe(summaries))
        persist()
        return true
      },
      undo: () => {
        const added = new Set(summaries.map(item => item.id))
        if (added.size) doc.summaries = doc.summaries.filter(item => !added.has(item.id))
        relations.slice().reverse().forEach(command => command.undo())
        base.undo()
        persist()
      }
    }
  }

  copyStyle() {
    const node = findNode(this.doc.root, this.selection.primaryId)
    if (!node) return false
    this.styleClipboard = structuredCloneSafe(node.style)
    return true
  }

  pasteStyle() {
    if (!this.styleClipboard) return false
    return this.applyStyle(this.styleClipboard)
  }

  // 全部已經是就取消，否則全部套上
  toggleTextFormat(key) {
    const ids = this.selection.getSelectedIds()
    if (ids.length === 0) return false
    const index = indexNodes(this.doc.root)
    return this.formatSelected({ [key]: !allNodesFormatted(this.doc, ids, key, index) }, index)
  }

  formatSelected(patch, index = null) {
    const ids = this.selection.getSelectedIds()
    return ids.length > 0 && this.manager.execute(formatNodesCommand(this.doc, ids, patch, index))
  }

  applyStyle(patch) {
    const ids = this.selection.getSelectedIds()
    return this.applyStyleToIds(patch, ids)
  }

  applyStyleToIds(patch, ids) {
    if (!patch || typeof patch !== 'object' || ids.length === 0) return false
    const theme = getTheme(this.doc.themeId)
    const index = indexNodes(this.doc.root)
    const changedIds = ids.filter(id => {
      const context = index.get(id)
      if (!context) return false
      const appearance = getNodeAppearance(context.node, context.semanticDepth ?? context.depth, theme)
      return Object.entries(patch).some(([key, value]) => {
        const effective = key === 'align' ? appearance.textAlign : appearance[key]
        return Number.isFinite(Number(effective)) && Number.isFinite(Number(value))
          ? Number(effective) !== Number(value)
          : effective !== value
      })
    })
    return changedIds.length > 0 ? this.manager.execute(setStyle(this.doc, changedIds, patch)) : false
  }

  applyShape(shape) {
    return this.applyStyle({ shape: String(shape || 'rounded') })
  }

  applyStyleMetadata(patch, explicitIds = null) {
    const ids = (explicitIds || this.selection.getSelectedIds()).filter(Boolean)
    const allowed = {}
    if (Object.hasOwn(patch || {}, 'radius')) allowed.radius = Math.max(0, Number(patch.radius) || 0)
    if (['left', 'center', 'right'].includes(patch?.align)) allowed.align = patch.align
    if (Object.hasOwn(patch || {}, 'lineHeight')) allowed.lineHeight = Math.max(0.5, Number(patch.lineHeight) || 1.35)
    return this.applyStyleToIds(allowed, ids)
  }

  applyLineStyle(config = {}) {
    return this.mutateSelectedStyles('設定連接線樣式', (node, context) => {
      const activeTheme = getTheme(this.doc.themeId)
      const current = getLineAppearance(node, context.semanticDepth ?? context.depth, activeTheme)
      const styleExplicit = Object.hasOwn(config, 'style') && Boolean(config.style)
      const shapeExplicit = Object.hasOwn(config, 'shape') && Boolean(config.shape)
      const nextStyle = config.style || current.style
      const nextShape = config.shape || current.shape
      if (current.style === nextStyle && current.shape === nextShape) return
      // 只有使用者明確改 shape 才寫 override；單改線型必須繼續跟隨後續主題。
      node.style.lineStyle = withLineAppearance(node.style.lineStyle, {
        lineStyle: nextStyle,
        lineShape: nextShape,
        themeShape: activeTheme.lineShape,
        styleExplicit,
        shapeExplicit
      })
    })
  }

  mutateSelectedStyles(description, mutate, ids = this.selection.getSelectedIds()) {
    const targetIds = ids.filter(Boolean)
    if (targetIds.length === 0) return false
    let previous = null
    const command = {
      description,
      affectedIds: targetIds.slice(),
      do: () => {
        const index = indexNodes(this.doc.root)
        const records = targetIds.map(id => index.get(id)).filter(Boolean)
        if (records.length === 0) return false
        if (!previous) previous = records.map(record => ({ id: record.node.id, style: structuredCloneSafe(record.node.style) }))
        const before = records.map(record => JSON.stringify(record.node.style))
        records.forEach(record => mutate(record.node, record))
        return records.some((record, index) => JSON.stringify(record.node.style) !== before[index])
      },
      undo: () => {
        const index = indexNodes(this.doc.root)
        for (const record of previous || []) {
          const node = index.get(record.id)?.node
          if (node) node.style = structuredCloneSafe(record.style)
        }
      }
    }
    return this.manager.execute(command)
  }

  changeFontSize(delta) {
    const snapshot = this.getEditorSnapshot()
    const current = Number(snapshot.primaryAppearance?.fontSize) || 14
    return this.applyStyle({ fontSize: Math.max(8, Math.min(72, current + delta)) })
  }

  applyTheme(themeId) {
    const nextTheme = getTheme(themeId)
    if (this.doc.themeId === nextTheme.id && this.doc.canvas.background === nextTheme.canvasBg) return false
    const previous = { themeId: this.doc.themeId, background: this.doc.canvas.background }
    const command = {
      description: '套用主題',
      do: () => {
        this.doc.themeId = nextTheme.id
        this.doc.canvas.background = nextTheme.canvasBg
        return true
      },
      undo: () => Object.assign(this.doc, { themeId: previous.themeId, canvas: { ...this.doc.canvas, background: previous.background } })
    }
    return this.manager.execute(command)
  }

  setCanvasBackground(background) {
    const next = String(background || '').trim()
    if (!next || next === this.doc.canvas.background) return false
    const previous = this.doc.canvas.background
    return this.manager.execute({
      description: '設定畫布背景',
      do: () => { this.doc.canvas.background = next; return true },
      undo: () => { this.doc.canvas.background = previous }
    })
  }

  previewCanvasBackground(background) {
    const next = String(background || '').trim()
    if (!next) return false
    const sessionKey = 'canvas:background'
    if (!this.previewSessions.has(sessionKey)) this.previewSessions.set(sessionKey, { previous: this.doc.canvas.background })
    this.doc.canvas.background = next
    this.manager.preview()
    return true
  }

  commitCanvasBackgroundPreview(background) {
    const sessionKey = 'canvas:background'
    const session = this.previewSessions.get(sessionKey)
    if (!session) return this.setCanvasBackground(background)
    this.doc.canvas.background = session.previous
    this.previewSessions.delete(sessionKey)
    return this.setCanvasBackground(background)
  }

  setWatermark(config = {}) {
    const previous = structuredCloneSafe(this.doc.canvas.watermark)
    const next = normalizeWatermark(config, previous)
    if (sameObject(previous, next)) return false
    return this.manager.execute({
      description: '設定浮水印',
      affectedIds: [this.doc.root.id],
      do: () => {
        if (sameObject(this.doc.canvas.watermark, next)) return false
        this.doc.canvas.watermark = structuredCloneSafe(next)
        return true
      },
      undo: () => { this.doc.canvas.watermark = structuredCloneSafe(previous) }
    })
  }

  setDocumentSpacing(patch = {}) {
    const previous = { spacingH: this.doc.canvas.spacingH, spacingV: this.doc.canvas.spacingV }
    const next = normalizeSpacing(patch, previous)
    if (sameObject(previous, next)) return false
    return this.manager.execute({
      description: '設定節點間距',
      affectedIds: [this.doc.root.id],
      do: () => {
        if (this.doc.canvas.spacingH === next.spacingH && this.doc.canvas.spacingV === next.spacingV) return false
        Object.assign(this.doc.canvas, next)
        return true
      },
      undo: () => Object.assign(this.doc.canvas, previous)
    })
  }

  commitTextEdit(payload = {}) {
    const id = payload.id
    if (!id || !findNode(this.doc.root, id)) return false
    const stylePatch = { ...(payload.pendingStyle || {}), ...(payload.pendingMetadata || {}) }
    const commands = [
      updateText(this.doc, id, payload.text ?? ''),
      updateRichText(this.doc, id, payload.richText || null)
    ]
    if (Object.keys(stylePatch).length > 0) {
      const context = findNodeContext(this.doc.root, id)
      const appearance = getNodeAppearance(context.node, context.semanticDepth ?? context.depth, getTheme(this.doc.themeId))
      const effectivePatch = Object.fromEntries(Object.entries(stylePatch).filter(([key, value]) => {
        const effective = key === 'align' ? appearance.textAlign : appearance[key]
        return Number.isFinite(Number(effective)) && Number.isFinite(Number(value))
          ? Number(effective) !== Number(value)
          : effective !== value
      }))
      if (Object.keys(effectivePatch).length > 0) commands.push(setStyle(this.doc, [id], effectivePatch))
    }
    return this.manager.batch('編輯節點文字', commands)
  }

  previewStyle(key, patch = {}) {
    const ids = this.selection.getSelectedIds()
    if (ids.length === 0) return false
    const sessionKey = `style:${key}`
    if (!this.previewSessions.has(sessionKey)) {
      this.previewSessions.set(sessionKey, {
        ids: ids.slice(),
        previous: ids.map(id => ({ id, style: structuredCloneSafe(findNode(this.doc.root, id)?.style || {}) }))
      })
    }
    const session = this.previewSessions.get(sessionKey)
    for (const id of session.ids) {
      const node = findNode(this.doc.root, id)
      if (node) Object.assign(node.style, patch)
    }
    this.manager.preview()
    return true
  }

  commitStylePreview(key, patch = {}) {
    const sessionKey = `style:${key}`
    const session = this.previewSessions.get(sessionKey)
    if (!session) return this.applyStyle(patch)
    for (const record of session.previous) {
      const node = findNode(this.doc.root, record.id)
      if (node) node.style = structuredCloneSafe(record.style)
    }
    this.previewSessions.delete(sessionKey)
    return this.applyStyleToIds(patch, session.ids)
  }

  previewDocumentSpacing(key, patch = {}) {
    const sessionKey = `spacing:${key}`
    if (!this.previewSessions.has(sessionKey)) {
      this.previewSessions.set(sessionKey, { previous: { spacingH: this.doc.canvas.spacingH, spacingV: this.doc.canvas.spacingV } })
    }
    Object.assign(this.doc.canvas, normalizeSpacing(patch, this.doc.canvas))
    this.manager.preview()
    return true
  }

  commitDocumentSpacingPreview(key, patch = {}) {
    const sessionKey = `spacing:${key}`
    const session = this.previewSessions.get(sessionKey)
    if (!session) return this.setDocumentSpacing(patch)
    Object.assign(this.doc.canvas, session.previous)
    this.previewSessions.delete(sessionKey)
    return this.setDocumentSpacing(patch)
  }

  previewWatermark(key, config = {}) {
    const sessionKey = `watermark:${key}`
    if (!this.previewSessions.has(sessionKey)) {
      this.previewSessions.set(sessionKey, { previous: structuredCloneSafe(this.doc.canvas.watermark) })
    }
    this.doc.canvas.watermark = normalizeWatermark(config, this.doc.canvas.watermark)
    this.manager.preview()
    return true
  }

  commitWatermarkPreview(key, config = {}) {
    const sessionKey = `watermark:${key}`
    const session = this.previewSessions.get(sessionKey)
    if (!session) return this.setWatermark(config)
    this.doc.canvas.watermark = structuredCloneSafe(session.previous)
    this.previewSessions.delete(sessionKey)
    return this.setWatermark(config)
  }

  setLayout(layoutName) {
    const allowed = ['mindmap-both', 'mindmap-right', 'mindmap-left', 'org', 'tree-right', 'fishbone', 'timeline-h', 'timeline-v']
    const next = allowed.includes(layoutName) ? layoutName : 'mindmap-right'
    if (this.doc.layout === next) return false
    const previous = this.doc.layout
    return this.manager.execute({
      description: '切換結構',
      do: () => { this.doc.layout = next; return true },
      undo: () => { this.doc.layout = previous }
    })
  }

  getEditorSnapshot() {
    const context = findNodeContext(this.doc.root, this.selection.primaryId)
    const watermark = this.doc.canvas.watermark
    return {
      doc: this.doc,
      selectedIds: this.selection.getSelectedIds(),
      primaryNode: context?.node || null,
      primaryAppearance: context ? getNodeAppearance(context.node, context.semanticDepth ?? context.depth, getTheme(this.doc.themeId)) : null,
      rootAppearance: {
        ...getNodeAppearance(this.doc.root, 0, getTheme(this.doc.themeId)),
        spacingH: this.doc.canvas.spacingH,
        spacingV: this.doc.canvas.spacingV,
        watermarkText: watermark.text,
        watermarkColor: watermark.color,
        watermarkRotation: watermark.rotation,
        watermarkOpacity: watermark.opacity,
        watermarkSize: watermark.size
      }
    }
  }
}

function isUrlText(text) {
  return /^(https?:\/\/|www\.)\S+$/iu.test(text.trim())
}

function createActionFacade() {
  const names = new Set(ACTION_BINDINGS.map(binding => binding.action))
  ;['zoomIn', 'zoomOut', 'fit', 'insertChild', 'insertAfter', 'undo', 'redo'].forEach(name => names.add(name))
  return Object.fromEntries(Array.from(names, name => [name, (...args) => runAction(name, ...args)]))
}

export function matchesBinding(event, binding) {
  const ctrl = event.ctrlKey || event.metaKey
  // 已知實體碼具有決定權；Intl* 等未納入對照的非標準碼才交給 event.key fallback。
  const hasKnownCode = KNOWN_BINDING_CODES.has(event.code)
  const codeMatches = binding.codes?.includes(event.code) || false
  const keyMatches = typeof event.key === 'string' && event.key.toLowerCase() === binding.key.toLowerCase()
  return (hasKnownCode ? codeMatches : keyMatches)
    && ctrl === Boolean(binding.ctrl)
    && event.shiftKey === Boolean(binding.shift)
    && event.altKey === Boolean(binding.alt)
}

export function isFormTarget(target) {
  if (!target) return false
  if (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(target.tagName || '')) return true
  return typeof target.closest === 'function' && Boolean(target.closest('[role="button"], [role="menuitem"], [role^="menuitem"]'))
}

export function findShortcutBinding(event) {
  return ACTION_BINDINGS.find(item => matchesBinding(event, item)) || null
}

// IME keyup 補償：keydown 只給 key='Process' 且 code 無法辨識時，改用緊接 keyup 的實體碼判定。
// 回傳 undefined＝修飾鍵自身的 keyup（保留等待）；null＝清除補償狀態且不派發；binding＝補償命中。
export function resolveImeFallbackBinding(pending, event, now = Date.now()) {
  if (!pending) return null
  const code = event.code || ''
  if (/^(Control|Alt|Shift|Meta)/.test(event.key || '') || /^(Control|Alt|Shift|Meta)/.test(code)) return undefined
  if (now - pending.time > 800) return null
  if (!/^(Key[A-Z]|Digit\d|Numpad\d)$/u.test(code)) return null
  // keyup 當下的修飾鍵需與 keydown 記錄一致（使用者慣性是先放開字母鍵、修飾鍵仍按著）。
  const ctrl = event.ctrlKey || event.metaKey
  if (ctrl !== pending.ctrl || event.altKey !== pending.alt || event.shiftKey !== pending.shift) return null
  const binding = findShortcutBinding({ key: 'Process', code, ctrlKey: pending.ctrl, metaKey: false, altKey: pending.alt, shiftKey: pending.shift })
  // Ctrl+V 有原生 paste 事件，keyup 再派發一次會貼兩份
  return binding?.action === 'paste' ? null : binding
}

// 由實體碼判定修飾鍵種類（ControlLeft/Right → control 等），非修飾鍵回 null。
export function modifierFromCode(code) {
  const match = /^(Control|Alt|Shift|Meta)(Left|Right)$/u.exec(code || '')
  return match ? match[1].toLowerCase() : null
}

// 孤兒 keyup 救援：keydown 被系統全域熱鍵吞掉、只剩 keyup 時，以 keyup 派發修飾鍵和弦。
// 武裝條件：keyup 帶的每個 Ctrl／Alt 都必須在本 focus 世代內收到過 keydown（heldModifiers），
// 否則按著修飾鍵從別的視窗／原生對話框回焦後放開字母鍵，會被當成 app 快捷鍵。
// 只救 Ctrl／Alt 和弦（全域熱鍵必帶修飾鍵）；Win 鍵組合屬 OS、AltGr 是打字、單鍵與純 Shift
// 和弦不會被搶，一律不救——否則 Alt+Tab 切回視窗時落下的 Tab keyup 會誤插節點。
export function resolveOrphanKeyupBinding(event, heldModifiers = new Set()) {
  if (event.metaKey || heldModifiers.has('meta')) return null
  if (!event.ctrlKey && !event.altKey) return null
  if (event.ctrlKey && !heldModifiers.has('control')) return null
  if (event.altKey && !heldModifiers.has('alt')) return null
  if (event.shiftKey && !heldModifiers.has('shift')) return null
  if (typeof event.getModifierState === 'function' && event.getModifierState('AltGraph')) return null
  if (!/^(Key[A-Z]|Digit\d|Numpad\d)$/u.test(event.code || '')) return null
  const binding = findShortcutBinding({ key: event.key, code: event.code, ctrlKey: event.ctrlKey, metaKey: false, altKey: event.altKey, shiftKey: event.shiftKey })
  if (!binding || binding.action === 'paste') return null
  return binding
}

export function dispatchGlobalShortcut(event, { formMode = false } = {}) {
  if (event.defaultPrevented || isImeKey(event)) return false
  const binding = findShortcutBinding(event)
  if (!binding || (formMode && !FORM_GLOBAL_ACTIONS.has(binding.action))) return false
  if (!hasAction(binding.action)) throw new Error(`快捷鍵 action「${binding.action}」尚未註冊`)
  // Ctrl+V 必須保留瀏覽器原生 paste 事件；attachments 會先嘗試內部節點剪貼簿，
  // 沒有內部資料時才接手 URL / 圖片，避免 keydown 與 paste 雙重處理。
  if (binding.action === 'paste') return false
  event.preventDefault()
  runAction(binding.action, event)
  return true
}

export function assertRegisteredActions(names) {
  const missing = Array.from(new Set(names)).filter(name => !hasAction(name))
  if (missing.length > 0) throw new Error(`未註冊 action：${missing.join(', ')}`)
  return true
}

function normalizeWatermark(config, current) {
  return {
    enabled: Object.hasOwn(config, 'enabled') ? Boolean(config.enabled) : Boolean(current.enabled),
    text: Object.hasOwn(config, 'text') ? String(config.text).slice(0, 30) : String(current.text ?? 'MindFlow').slice(0, 30),
    color: typeof config.color === 'string' && config.color ? config.color : current.color || '#64748b',
    rotation: ['left', 'right', 'horizontal'].includes(config.rotation) ? config.rotation : current.rotation || 'left',
    opacity: Object.hasOwn(config, 'opacity') ? clamp(config.opacity, 0, 100, 12) : clamp(current.opacity, 0, 100, 12),
    size: Object.hasOwn(config, 'size') ? clamp(config.size, 10, 48, 18) : clamp(current.size, 10, 48, 18)
  }
}

function normalizeSpacing(patch, current) {
  return {
    spacingH: Object.hasOwn(patch, 'spacingH') ? clamp(patch.spacingH, 10, 80, 30) : clamp(current.spacingH, 10, 80, 30),
    spacingV: Object.hasOwn(patch, 'spacingV') ? clamp(patch.spacingV, 10, 80, 30) : clamp(current.spacingV, 10, 80, 30)
  }
}

function clamp(value, min, max, fallback) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback
}

function sameObject(left, right) {
  return JSON.stringify(left) === JSON.stringify(right)
}

function showComingSoon(action) {
  const existing = document.querySelector('[data-mindflow-toast]')
  const toast = existing || document.createElement('div')
  toast.dataset.mindflowToast = 'true'
  toast.setAttribute('role', 'status')
  toast.textContent = action === 'findReplace' ? '尋找與取代即將推出' : '此功能即將推出'
  Object.assign(toast.style, {
    position: 'fixed', left: '50%', bottom: '28px', transform: 'translateX(-50%)',
    zIndex: '9999', padding: '10px 16px', borderRadius: '8px', color: '#fff',
    background: 'rgba(15, 23, 42, .92)', boxShadow: '0 8px 24px rgba(0,0,0,.2)'
  })
  if (!existing) document.body.append(toast)
  window.clearTimeout(showComingSoon.timer)
  showComingSoon.timer = window.setTimeout(() => toast.remove(), 1800)
  return true
}

function toggleFullscreen() {
  if (document.fullscreenElement) return document.exitFullscreen?.()
  return document.documentElement.requestFullscreen?.()
}
