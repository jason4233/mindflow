/**
 * Phase A 純函數自測：直接以 Node 執行，不需要 DOM 或外部套件。
 */
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import {
  FLOATING_PREFIX,
  buildMapRootLookup,
  findNodeContext,
  getFloatingMeta,
  chooseBalancedSide,
  createDefaultDoc,
  createNode,
  deserializeDoc,
  findNode,
  normalizeDoc,
  serializeDoc,
  walkNodes
} from '../js/editor/model.js'
import {
  CommandManager,
  addChild,
  addSiblingAfter,
  addSiblingBefore,
  deleteNodes,
  moveNode,
  setStyle,
  toggleCollapse,
  updateRichText,
  updateText
} from '../js/editor/commands.js'
import { getLayoutBounds, layout } from '../js/editor/layout.js'
import { getRegisteredActionNames, hasAction, registerAction, runAction } from '../js/editor/actions.js'
import { ACTION_BINDINGS, KeyboardController, assertRegisteredActions, dispatchGlobalShortcut, findShortcutBinding, isFormTarget, matchesBinding, modifierFromCode, resolveImeFallbackBinding, resolveOrphanKeyupBinding } from '../js/editor/keyboard.js'
import {
  createThemePreviewSvg,
  encodeLineToken,
  encodeStyleToken,
  getLineAppearance,
  getNodeAppearance,
  getTheme,
  getThemeList,
  parseLineToken,
  parseStyleToken
} from '../js/editor/themes.js'

const tests = []
const test = (name, fn) => tests.push({ name, fn })
const measure = (node, depth) => ({
  w: Math.min(250, 36 + Math.max(...node.text.split('\n').map(line => line.length), 1) * 7 + (depth === 0 ? 28 : 0)),
  h: 28 + (node.text.split('\n').length - 1) * 18
})

test('預設 Doc 符合 v1 schema，中心主題有四個左右平衡分支', () => {
  const doc = createDefaultDoc()
  assert.equal(doc.layout, 'mindmap-both')
  assert.equal(doc.themeId, 'classic-blue')
  assert.equal(doc.root.text, '中心主題')
  assert.equal(doc.root.children.length, 4)
  assert.deepEqual(doc.root.children.map(node => node.side), ['right', 'left', 'right', 'left'])
  assert.deepEqual(doc.canvas, {
    background: '#f5f5f5',
    watermark: { enabled: false, text: 'MindFlow', color: '#64748b', rotation: 'left', opacity: 12, size: 18 },
    spacingH: 30,
    spacingV: 30
  })
  const ids = []
  walkNodes(doc.root, node => {
    ids.push(node.id)
    assert.ok(Array.isArray(node.children))
    assert.ok(Array.isArray(node.icons))
    assert.equal(typeof node.style, 'object')
  })
  assert.equal(new Set(ids).size, ids.length)
})

test('序列化、反序列化與損壞欄位正規化可穩定往返', () => {
  const doc = createDefaultDoc({ title: '往返測試' })
  const restored = deserializeDoc(serializeDoc(doc))
  assert.deepEqual(restored, doc)

  const normalized = normalizeDoc({ root: { id: 'same', children: [{ id: 'same' }] }, layout: 'invalid' })
  assert.equal(normalized.layout, 'mindmap-both')
  assert.notEqual(normalized.root.id, normalized.root.children[0].id)
})

test('addChild 自動平衡左右側且 undo/redo 保留同一節點', () => {
  const doc = createDefaultDoc()
  const manager = new CommandManager()
  const command = addChild(doc, doc.root.id, undefined, { text: '新增分支' })
  assert.equal(manager.execute(command), true)
  assert.equal(findNode(doc.root, command.nodeId).side, 'left')
  manager.undo()
  assert.equal(findNode(doc.root, command.nodeId), null)
  manager.redo()
  assert.equal(findNode(doc.root, command.nodeId).text, '新增分支')
})

test('同級前後新增、刪除整棵子樹與 undo 正確恢復順序', () => {
  const doc = createDefaultDoc()
  const manager = new CommandManager()
  const anchor = doc.root.children[0]
  const before = addSiblingBefore(doc, anchor.id, { text: '前' })
  const after = addSiblingAfter(doc, anchor.id, { text: '後' })
  manager.execute(before)
  manager.execute(after)
  assert.deepEqual(doc.root.children.slice(0, 3).map(node => node.text), ['前', '分支主題', '後'])

  const nested = addChild(doc, anchor.id, undefined, { text: '會一起刪除' })
  manager.execute(nested)
  manager.execute(deleteNodes(doc, [anchor.id, nested.nodeId]))
  assert.equal(findNode(doc.root, anchor.id), null)
  assert.equal(findNode(doc.root, nested.nodeId), null)
  manager.undo()
  assert.equal(findNode(doc.root, anchor.id).children[0].id, nested.nodeId)
})

test('moveNode 可換父、排序、左右側，且拒絕移入自身後代', () => {
  const doc = createDefaultDoc()
  const manager = new CommandManager()
  const moving = doc.root.children[0]
  const newParent = doc.root.children[1]
  const oldIndex = doc.root.children.indexOf(moving)
  manager.execute(moveNode(doc, moving.id, newParent.id, 0))
  assert.equal(newParent.children[0].id, moving.id)
  assert.equal(moving.side, null)
  assert.equal(manager.execute(moveNode(doc, newParent.id, moving.id, 0)), false)
  manager.undo()
  assert.equal(doc.root.children[oldIndex].id, moving.id)
  assert.equal(moving.side, 'right')

  manager.execute(moveNode(doc, moving.id, doc.root.id, 3, 'left'))
  assert.equal(moving.side, 'left')
})

test('toggleCollapse、setStyle 與 updateText 都能完整復原', () => {
  const doc = createDefaultDoc()
  const manager = new CommandManager()
  const node = doc.root.children[0]
  manager.execute(addChild(doc, node.id, undefined, { text: '子節點' }))
  manager.execute(toggleCollapse(doc, node.id))
  manager.execute(setStyle(doc, [node.id], { fill: '#000000', bold: true, unknown: 1 }))
  manager.execute(updateText(doc, node.id, '新文字'))
  assert.equal(node.collapsed, true)
  assert.deepEqual(node.style, { fill: '#000000', bold: true })
  assert.equal(node.text, '新文字')
  manager.undo()
  manager.undo()
  manager.undo()
  assert.equal(node.text, '分支主題')
  assert.deepEqual(node.style, {})
  assert.equal(node.collapsed, false)
})

test('連續 20 次 undo/redo 不破壞文字狀態，且新命令清空 redo', () => {
  const doc = createDefaultDoc()
  const manager = new CommandManager()
  const id = doc.root.children[0].id
  for (let index = 1; index <= 20; index += 1) manager.execute(updateText(doc, id, `版本 ${index}`))
  assert.equal(findNode(doc.root, id).text, '版本 20')
  for (let index = 0; index < 20; index += 1) assert.equal(manager.undo(), true)
  assert.equal(findNode(doc.root, id).text, '分支主題')
  for (let index = 0; index < 20; index += 1) assert.equal(manager.redo(), true)
  assert.equal(findNode(doc.root, id).text, '版本 20')
  manager.undo()
  manager.execute(updateText(doc, id, '新分支歷史'))
  assert.equal(manager.canRedo, false)
})

test('undo stack 嚴格限制 100 步', () => {
  const doc = createDefaultDoc()
  const manager = new CommandManager({ limit: 100 })
  const id = doc.root.children[0].id
  for (let index = 0; index < 120; index += 1) manager.execute(updateText(doc, id, `步驟 ${index}`))
  assert.equal(manager.undoStack.length, 100)
  for (let index = 0; index < 100; index += 1) manager.undo()
  assert.equal(findNode(doc.root, id).text, '步驟 19')
})

test('batch 將文字、richText 與樣式視為單一 undo/redo 記錄', () => {
  const doc = createDefaultDoc()
  const node = doc.root.children[0]
  node.richText = '<b>舊文字</b>'
  const manager = new CommandManager()

  assert.equal(manager.batch('編輯節點文字', [
    updateText(doc, node.id, '新文字'),
    updateRichText(doc, node.id, '<i>新文字</i>'),
    setStyle(doc, [node.id], { align: 'right', lineHeight: 1.8 })
  ]), true)
  assert.equal(manager.undoStack.length, 1)
  assert.deepEqual([node.text, node.richText, node.style.align, node.style.lineHeight], ['新文字', '<i>新文字</i>', 'right', 1.8])

  assert.equal(manager.undo(), true)
  assert.equal(node.text, '分支主題')
  assert.equal(node.richText, '<b>舊文字</b>')
  assert.deepEqual(node.style, {})
  assert.equal(manager.redo(), true)
  assert.equal(node.text, '新文字')
  assert.equal(node.richText, '<i>新文字</i>')
})

test('無變化 command 不入棧且不清空 redo', () => {
  const doc = createDefaultDoc()
  const node = doc.root.children[0]
  node.style.fill = '#fff'
  const manager = new CommandManager()
  manager.execute(updateText(doc, node.id, '暫存版本'))
  manager.undo()
  assert.equal(manager.canRedo, true)
  assert.equal(manager.execute(setStyle(doc, [node.id], { fill: '#fff' })), false)
  assert.equal(manager.undoStack.length, 0)
  assert.equal(manager.canRedo, true)
})

test('mindmap-both 根在中央、左右展開，layout 不修改 Doc', () => {
  const doc = createDefaultDoc()
  const before = serializeDoc(doc)
  const positions = layout(doc, measure)
  const root = positions.get(doc.root.id)
  assert.equal(positions.size, 5)
  for (const child of doc.root.children) {
    const position = positions.get(child.id)
    if (child.side === 'left') assert.ok(position.x + position.w < root.x)
    else assert.ok(position.x > root.x + root.w)
  }
  assertNoOverlaps(positions)
  assert.equal(serializeDoc(doc), before)
})

test('mindmap-right 忽略 side 全向右，兄弟垂直間距至少 12px', () => {
  const doc = createDefaultDoc({ layout: 'mindmap-right' })
  const positions = layout(doc, measure)
  const root = positions.get(doc.root.id)
  const children = doc.root.children.map(child => positions.get(child.id)).sort((a, b) => a.y - b.y)
  assert.ok(children.every(position => position.x > root.x + root.w))
  for (let index = 1; index < children.length; index += 1) {
    assert.ok(children[index].y - (children[index - 1].y + children[index - 1].h) >= 12)
  }
  assertNoOverlaps(positions)
})

test('摺疊後代不佔版面且展開可還原所有座標項目', () => {
  const doc = createDefaultDoc()
  const branch = doc.root.children[0]
  branch.children.push(createNode('A', { children: [createNode('B')] }), createNode('C'))
  const expanded = layout(doc, measure)
  branch.collapsed = true
  const collapsed = layout(doc, measure)
  assert.equal(expanded.size, 8)
  assert.equal(collapsed.size, 5)
  assert.ok(collapsed.has(branch.id))
  assertNoOverlaps(collapsed)
})

test('左右平衡依可見子樹總高度，而非只看直接分支數', () => {
  const root = createNode('root', {
    children: [
      createNode('高左', { side: 'left', children: [createNode('1'), createNode('2'), createNode('3')] }),
      createNode('低右', { side: 'right' })
    ]
  })
  assert.equal(chooseBalancedSide(root), 'right')
})

test('150 節點 layout 在合理時間內完成、座標有限且 bounds 正確', () => {
  const doc = createDefaultDoc({ layout: 'mindmap-right' })
  doc.root.children = []
  for (let index = 0; index < 15; index += 1) {
    const branch = createNode(`分支 ${index}`)
    for (let child = 0; child < 9; child += 1) branch.children.push(createNode(`節點 ${index}-${child}`))
    doc.root.children.push(branch)
  }
  const started = performance.now()
  const positions = layout(doc, measure)
  const elapsed = performance.now() - started
  assert.equal(positions.size, 151)
  assert.ok(elapsed < 1000, `layout 耗時 ${elapsed.toFixed(1)}ms`)
  for (const position of positions.values()) {
    assert.ok([position.x, position.y, position.w, position.h].every(Number.isFinite))
  }
  const bounds = getLayoutBounds(positions)
  assert.ok(bounds.width > 0 && bounds.height > 0)
  assertNoOverlaps(positions)
})

test('action registry 可註冊、執行、覆寫並以精確 cleanup 移除', () => {
  const name = 'test.alpha.registry'
  const unregisterOld = registerAction(name, value => value + 1)
  assert.equal(hasAction(name), true)
  assert.equal(runAction(name, 4), 5)
  const unregisterNew = registerAction(name, value => value * 3)
  unregisterOld()
  assert.equal(runAction(name, 4), 12)
  assert.ok(getRegisteredActionNames().includes(name))
  unregisterNew()
  assert.equal(hasAction(name), false)
  assert.equal(runAction(name), false)
})

test('快捷鍵表對齊最新 SPEC，含四向空間導覽且保留 Shift 同級選取', () => {
  const hasBinding = (action, key, modifiers = {}) => ACTION_BINDINGS.some(binding => binding.action === action
    && binding.key === key
    && Boolean(binding.ctrl) === Boolean(modifiers.ctrl)
    && Boolean(binding.shift) === Boolean(modifiers.shift)
    && Boolean(binding.alt) === Boolean(modifiers.alt))

  assert.equal(hasBinding('insertParent', 'Tab', { shift: true }), true)
  assert.equal(hasBinding('toggleCollapse', '/', { ctrl: true }), true)
  assert.equal(hasBinding('dissolve', 'Delete', { ctrl: true }), true)
  assert.equal(hasBinding('duplicate', 'd', { ctrl: true }), true)
  assert.equal(hasBinding('fit', 'f', { ctrl: true, alt: true }), true)
  assert.equal(hasBinding('centerRoot', 'r', { ctrl: true, shift: true }), true)
  assert.equal(hasBinding('openThemePanel', 'p', { ctrl: true }), true)
  assert.equal(hasBinding('openStylePanel', 'y', { alt: true }), true)
  assert.equal(hasBinding('edit', ' '), true)
  assert.equal(ACTION_BINDINGS.some(binding => binding.key === 'F2'), false)
  assert.equal(hasBinding('navigateUp', 'ArrowUp'), true)
  assert.equal(hasBinding('navigateDown', 'ArrowDown'), true)
  assert.equal(hasBinding('navigateLeft', 'ArrowLeft'), true)
  assert.equal(hasBinding('navigateRight', 'ArrowRight'), true)
  assert.equal(hasBinding('selectPreviousSibling', 'ArrowUp', { shift: true }), true)
  assert.equal(hasBinding('selectNextSibling', 'ArrowDown', { shift: true }), true)
  assert.equal(ACTION_BINDINGS.some(binding => binding.key === 'f' && binding.ctrl && binding.shift), false)
})

test('每條快捷鍵優先以實體 code 比對，IME Process 與數字鍵盤皆可命中', () => {
  const namedCodes = {
    ' ': ['Space'],
    '/': ['Slash'],
    '>': ['Period'],
    '<': ['Comma'],
    Tab: ['Tab'],
    Enter: ['Enter'],
    Delete: ['Delete'],
    Insert: ['Insert'],
    Backspace: ['Backspace'],
    '=': ['Equal', 'NumpadAdd'],
    '-': ['Minus', 'NumpadSubtract'],
    ArrowUp: ['ArrowUp'],
    ArrowDown: ['ArrowDown'],
    ArrowLeft: ['ArrowLeft'],
    ArrowRight: ['ArrowRight'],
    F4: ['F4'],
    F6: ['F6'],
    F11: ['F11'],
    Escape: ['Escape']
  }
  const expectedCodes = key => {
    if (/^[a-z]$/iu.test(key)) return [`Key${key.toUpperCase()}`]
    if (/^\d$/u.test(key)) return [`Digit${key}`, `Numpad${key}`]
    return namedCodes[key] || []
  }
  const imeEvent = (binding, code) => ({
    key: 'Process',
    code,
    keyCode: 229,
    ctrlKey: Boolean(binding.ctrl),
    metaKey: false,
    shiftKey: Boolean(binding.shift),
    altKey: Boolean(binding.alt)
  })

  for (const binding of ACTION_BINDINGS) {
    const codes = expectedCodes(binding.key)
    assert.ok(codes.length > 0, `${binding.action} 缺少測試端 key→code 對照`)
    for (const code of codes) {
      assert.equal(matchesBinding(imeEvent(binding, code), binding), true, `${binding.action} 未接受 ${code}`)
    }
  }

  const save = ACTION_BINDINGS.find(binding => binding.action === 'save')
  assert.equal(matchesBinding({ ...imeEvent(save, 'KeyM'), key: 's' }, save), false, '標準 code 不符時不可被 event.key 推翻')
  assert.equal(matchesBinding({ ...imeEvent(save, 'IntlRo'), key: 'S' }, save), true, '未知／非標準 code 應退回 event.key')
  assert.equal(matchesBinding({ ...imeEvent(save, 'Unidentified'), key: 'S' }, save), true, '非標準 code 應退回 event.key')
  assert.equal(matchesBinding({ ...imeEvent(save, ''), key: 's' }, save), true, '缺少 code 應退回 event.key')
})

test('IME Process 直接輸入字母或數字時以空 seed 啟動所選節點編輯', () => {
  const starts = []
  const controller = Object.create(KeyboardController.prototype)
  controller.edit = {
    isEditing: false,
    start(id, seed) {
      starts.push([id, seed])
      return true
    }
  }
  controller.selection = { canvas: { hidden: false }, primaryId: 'node-a' }
  const imeEvent = code => ({
    key: 'Process',
    code,
    keyCode: 229,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    defaultPrevented: false,
    target: { tagName: 'DIV', isContentEditable: false, closest: () => null },
    preventDefault() { this.defaultPrevented = true }
  })

  const letter = imeEvent('KeyM')
  controller.handleKeydown(letter)
  const digit = imeEvent('Digit7')
  controller.handleKeydown(digit)
  controller.handleKeydown(imeEvent('Numpad7'))

  assert.deepEqual(starts, [['node-a', ''], ['node-a', '']])
  assert.equal(letter.defaultPrevented, false, '不可取消 IME keydown，後續 composition 必須進入 contenteditable')
  assert.equal(digit.defaultPrevented, false, '不可取消 IME keydown，後續 composition 必須進入 contenteditable')
})

test('焦點守衛放行一般輸入與原生剪貼簿，但攔截全域瀏覽器衝突鍵', () => {
  const calls = []
  const cleanups = [
    registerAction('save', () => calls.push('save')),
    registerAction('duplicate', () => calls.push('duplicate')),
    registerAction('priority1', () => calls.push('priority1')),
    registerAction('nextTheme', () => calls.push('nextTheme')),
    registerAction('paste', () => calls.push('paste')),
    registerAction('navigateRight', () => calls.push('navigateRight'))
  ]
  const event = (key, modifiers = {}) => ({
    key,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    prevented: false,
    preventDefault() { this.prevented = true },
    ...modifiers
  })

  const plain = event('a')
  assert.equal(dispatchGlobalShortcut(plain, { formMode: true }), false)
  assert.equal(plain.prevented, false)
  const copy = event('c', { ctrlKey: true })
  assert.equal(dispatchGlobalShortcut(copy, { formMode: true }), false)
  assert.equal(copy.prevented, false)
  const paste = event('v', { ctrlKey: true })
  assert.equal(dispatchGlobalShortcut(paste), false)
  assert.equal(paste.prevented, false)
  const editingArrow = event('ArrowRight')
  assert.equal(dispatchGlobalShortcut(editingArrow, { formMode: true }), false)
  assert.equal(editingArrow.prevented, false)
  for (const current of [event('s', { ctrlKey: true }), event('d', { ctrlKey: true }), event('1', { ctrlKey: true }), event('F6')]) {
    assert.equal(dispatchGlobalShortcut(current, { formMode: true }), true)
    assert.equal(current.prevented, true)
  }
  const canvasArrow = event('ArrowRight')
  assert.equal(dispatchGlobalShortcut(canvasArrow), true)
  assert.equal(canvasArrow.prevented, true)
  assert.deepEqual(calls, ['save', 'duplicate', 'priority1', 'nextTheme', 'navigateRight'])
  const handled = event('Enter', { defaultPrevented: true })
  assert.equal(dispatchGlobalShortcut(handled), false)
  assert.equal(isFormTarget({ tagName: 'BUTTON', isContentEditable: false }), true)
  assert.equal(isFormTarget({ tagName: 'DIV', isContentEditable: false, closest: selector => selector.includes('role') ? {} : null }), true)
  assert.equal(findShortcutBinding(event('o', { ctrlKey: true })).action, 'toggleOutline')
  assert.throws(() => assertRegisteredActions(['definitely-missing-action']), /尚未註冊|未註冊/u)
  cleanups.forEach(cleanup => cleanup())
})

test('編輯中的 Ctrl+F 會先 commit，避免搜尋重繪留下 detached session', async () => {
  const { EditController } = await import('../js/editor/edit.js')
  const controller = Object.create(EditController.prototype)
  const order = []
  controller.commit = () => { order.push('commit'); return true }
  const cleanup = registerAction('findReplace', () => { order.push('findReplace'); return true })
  const event = {
    key: 'f',
    ctrlKey: true,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true },
    stopPropagation() { this.propagationStopped = true }
  }

  assert.equal(typeof controller.handleEditingKeydown, 'function')
  controller.handleEditingKeydown(event)
  assert.deepEqual(order, ['commit', 'findReplace'])
  assert.equal(event.defaultPrevented, true)
  assert.equal(event.propagationStopped, true)
  cleanup()
})

test('獨立心智圖：懸浮節點自成一棵樹，不佔主圖版位、子樹跟著它走', () => {
  const doc = createDefaultDoc()
  const independent = createNode('第二張圖')
  independent.icons = [`${FLOATING_PREFIX}600,-400`]
  const child = createNode('子項')
  independent.children = [child]
  const mainChildIds = doc.root.children.map(node => node.id)
  doc.root.children.push(independent)

  const positions = layout(doc, measure)
  const anchorPos = positions.get(independent.id)
  const childPos = positions.get(child.id)
  assert.ok(anchorPos && childPos)

  // 1. 錨點就是它自己的座標（不被主圖排版擺佈）
  assert.equal(anchorPos.x, 600)
  assert.equal(anchorPos.y, -400)
  // 2. 子節點跟著它走：距離必須在同一張圖的合理範圍
  assert.ok(Math.hypot(childPos.x - anchorPos.x, childPos.y - anchorPos.y) < 400,
    `子節點離錨點 ${Math.round(Math.hypot(childPos.x - anchorPos.x, childPos.y - anchorPos.y))}px，等於沒跟著走`)
  // 3. 它自成一棵樹：depth 從 0 起算（＝中心主題）
  assert.equal(anchorPos.depth, 0)
  assert.equal(childPos.depth, 1)
  // 4. 不佔主圖版位：主圖各節點座標與「沒有這張獨立圖」時完全相同
  const withoutIndependent = createDefaultDoc()
  const basePositions = layout(withoutIndependent, measure)
  const baseIds = withoutIndependent.root.children.map(node => node.id)
  mainChildIds.forEach((id, index) => {
    const actual = positions.get(id)
    const expected = basePositions.get(baseIds[index])
    assert.deepEqual({ x: actual.x, y: actual.y }, { x: expected.x, y: expected.y },
      '獨立心智圖不得改變主圖排版（原本會佔一個子節點位置，在原圖留下連線殘段）')
  })
})

test('獨立心智圖的語意深度與座標防禦（面板與畫布必須一致）', () => {
  const doc = createDefaultDoc()
  const independent = createNode('第二張圖')
  independent.icons = [`${FLOATING_PREFIX}300,300`]
  const child = createNode('子')
  independent.children = [child]
  doc.root.children.push(independent)

  // 樣式面板與畫布共用同一個語意深度：獨立圖 root 是中心主題（0），不是主圖分支（1）
  const context = findNodeContext(doc.root, independent.id)
  assert.equal(context.depth, 1, '資料樹深度仍是 1（結構操作用）')
  assert.equal(context.semanticDepth, 0, '語意深度是 0，否則面板顯示與畫布不一致、選色會 no-op')
  assert.equal(context.mapRootId, independent.id)
  assert.equal(findNodeContext(doc.root, child.id).semanticDepth, 1)
  assert.equal(findNodeContext(doc.root, doc.root.children[0].id).semanticDepth, 1, '主圖分支不受影響')

  // 壞掉的座標 token 不得被當成獨立心智圖（否則整張圖會被丟到 (0,0) 疊在主圖上）
  for (const bad of ['NaN,50', '10,Infinity', '1e308,1e308', 'abc,def']) {
    const broken = createNode('壞')
    broken.icons = [`${FLOATING_PREFIX}${bad}`]
    assert.equal(getFloatingMeta(broken), null, `${bad} 應被拒絕`)
  }
  const ok = createNode('好')
  ok.icons = [`${FLOATING_PREFIX}-120.5,88`]
  assert.deepEqual(getFloatingMeta(ok), { x: -120.5, y: 88 })
})

test('把獨立心智圖掛到一般節點下會清掉座標 token，undo 可完整還原', () => {
  const doc = createDefaultDoc()
  const independent = createNode('第二張圖')
  independent.icons = [`${FLOATING_PREFIX}600,-400`, 'priority:1']
  doc.root.children.push(independent)
  const target = doc.root.children[0]
  const manager = new CommandManager()

  assert.equal(manager.execute(moveNode(doc, independent.id, target.id, 0)), true)
  assert.equal(getFloatingMeta(independent), null, '掛回樹後不得殘留座標，否則日後移回 root 舊座標會復活')
  assert.ok(independent.icons.includes('priority:1'), '其他 icon 不受影響')

  manager.undo()
  assert.deepEqual(getFloatingMeta(independent), { x: 600, y: -400 }, 'undo 要還原座標')
  assert.ok(independent.icons.includes('priority:1'))
})

test('演示步驟逐圖分組：獨立心智圖不把主圖 root 一起納入', async () => {
  const { buildPresentationSteps } = await import('../js/editor/presentation.js')
  const doc = createDefaultDoc()
  const independent = createNode('第二張圖')
  independent.icons = [`${FLOATING_PREFIX}500,500`]
  const child = createNode('子')
  independent.children = [child]
  doc.root.children.push(independent)

  const steps = buildPresentationSteps(doc.root)
  const mainRootStep = steps[0]
  // B160：第一頁是主圖總覽（含第一層分支），仍然不得含獨立心智圖
  assert.deepEqual(mainRootStep.ids, [doc.root.id, ...doc.root.children.filter(child => child !== independent).map(child => child.id)])
  const independentSteps = steps.filter(step => step.branchId === independent.id || step.branchId === child.id)
  assert.equal(independentSteps.length, 2, '獨立圖要有自己的 root step 與分支 step')
  for (const step of independentSteps) {
    assert.equal(step.ids.includes(doc.root.id), false, '獨立圖的步驟不得含主圖 root，否則演示會 fit 兩張遠隔的圖')
  }
  // 主圖的分支步驟不得把獨立圖算進去
  const mainBranchStep = steps.find(step => step.branchId === doc.root.children[0].id)
  assert.equal(mainBranchStep.ids.includes(independent.id), false)
})

test('概要不得跨圖：獨立心智圖 root 與主圖分支不能組成同一個概要', async () => {
  const { getSummaryRange } = await import('../js/editor/summary.js')
  const doc = createDefaultDoc()
  const independent = createNode('第二張圖')
  independent.icons = [`${FLOATING_PREFIX}500,500`]
  doc.root.children.push(independent)
  const mainBranch = doc.root.children[0]

  assert.equal(getSummaryRange(doc.root, [mainBranch.id, independent.id]), null, '跨圖概要必須被拒絕')
  // 同一張圖內仍可建立
  const sameMap = getSummaryRange(doc.root, [doc.root.children[0].id, doc.root.children[2].id])
  assert.ok(sameMap, '同圖同側相鄰節點仍應可建立概要')
})

test('buildMapRootLookup 把每個節點歸到自己那張圖，間距縮放才不會跨圖', () => {
  const doc = createDefaultDoc()
  const independent = createNode('第二張圖')
  independent.icons = [`${FLOATING_PREFIX}300,300`]
  const grandchild = createNode('孫')
  const child = createNode('子')
  child.children = [grandchild]
  independent.children = [child]
  doc.root.children.push(independent)

  const lookup = buildMapRootLookup(doc.root)
  assert.equal(lookup.get(doc.root.id), doc.root.id)
  assert.equal(lookup.get(doc.root.children[0].id), doc.root.id, '主圖分支屬於主圖')
  assert.equal(lookup.get(independent.id), independent.id, '獨立圖 root 是自己')
  assert.equal(lookup.get(child.id), independent.id)
  assert.equal(lookup.get(grandchild.id), independent.id, '整棵子樹都屬於獨立圖')
})

test('getLiveEdit 讀出進行中文字但不結束 session（週期存檔不得把使用者踢出編輯）', async () => {
  const { EditController } = await import('../js/editor/edit.js')
  const controller = Object.create(EditController.prototype)
  let cleanedUp = false
  controller.cleanup = () => { cleanedUp = true }
  assert.equal(controller.getLiveEdit(), null, '沒有 session 時回 null')

  controller.session = {
    id: 'n1',
    original: '',
    finishing: false,
    textElement: { innerText: '市場策略' }
  }
  assert.deepEqual(controller.getLiveEdit(), { id: 'n1', text: '市場策略', richText: null, changed: true })
  assert.equal(cleanedUp, false, 'getLiveEdit 不得 cleanup')
  assert.ok(controller.session, 'session 必須保留')

  controller.session.textElement.innerText = ''
  assert.deepEqual(controller.getLiveEdit(), { id: 'n1', text: '', richText: null, changed: false }, '文字未變時 changed=false')

  // 收尾中的 session 不再回報，避免 commit 過程重複寫入
  controller.session.finishing = true
  assert.equal(controller.getLiveEdit(), null)
})

test('內建主題至少 12 個且包含 ALPHA 指定主題與完整資料欄位', () => {
  const builtIns = getThemeList()
  assert.ok(builtIns.length >= 12)
  const required = [
    'classic-blue', 'office-pink', 'deep-space', 'monochrome-outline',
    'duo-capsule', 'watercolor-mint', 'autumn-warm', 'cream-notes', 'magenta-rainbow'
  ]
  required.forEach(id => assert.ok(builtIns.some(item => item.id === id), `缺少主題 ${id}`))
  for (const item of builtIns) {
    assert.equal(typeof item.name, 'string')
    assert.equal(typeof item.canvasBg, 'string')
    assert.ok(item.branchPalette.length >= 1)
    assert.ok(['curved', 'dotted', 'orthogonal'].includes(item.lineShape))
    assert.deepEqual(item.lineWidthByDepth, [4, 3, 2, 1])
    assert.ok(item.rootStyle && item.level2Style && item.leafStyle)
  }
  assert.equal(getTheme('deep-space').canvasBg, '#0B0B2A')
  assert.equal(getTheme('office-pink').rootStyle.fill, '#DAEEF3')
})

test('主題 mini-SVG 由資料即時產生且不引用點陣圖片', () => {
  for (const item of getThemeList()) {
    const svg = createThemePreviewSvg(item)
    assert.match(svg, /^<svg[\s\S]*<\/svg>$/)
    assert.match(svg, new RegExp(item.canvasBg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'))
    assert.equal(/<(image|foreignObject)\b/i.test(svg), false)
    assert.ok((svg.match(/<path\b/g) || []).length >= 5)
  }
})

test('樣式 token 與線型 token 可保留 shape、進階控制及繁中文字', () => {
  const token = encodeStyleToken('rounded', {
    radius: 13,
    align: 'right',
    lineHeight: 1.75,
    watermarkText: '晨睿測試',
    richText: '<b>局部粗體</b>'
  }, 'diamond')
  const parsed = parseStyleToken(token)
  assert.equal(parsed.shape, 'diamond')
  assert.equal(parsed.metadata.radius, '13')
  assert.equal(parsed.metadata.watermarkText, '晨睿測試')
  assert.equal(parsed.metadata.richText, '<b>局部粗體</b>')

  const lineToken = encodeLineToken('solid', 'dash-dot', 'orthogonal')
  assert.deepEqual(parseLineToken(lineToken), { lineStyle: 'dash-dot', lineShape: 'orthogonal' })
})

test('只改線型不會釘住主題 shape，切換主題後節點連線仍跟隨', () => {
  const doc = createDefaultDoc()
  doc.themeId = 'monochrome-outline'
  const target = doc.root.children[0]
  const manager = new CommandManager()
  const controller = new KeyboardController({
    doc,
    manager,
    selection: {
      primaryId: target.id,
      getSelectedIds: () => [target.id]
    },
    viewport: {},
    edit: { isEditing: false },
    save: () => true,
    getPositions: () => new Map()
  })

  assert.equal(controller.applyLineStyle({ style: 'dotted' }), true)
  assert.equal(getLineAppearance(target, 1, getTheme('monochrome-outline')).shape, 'orthogonal')
  doc.themeId = 'classic-blue'
  assert.equal(getLineAppearance(target, 1, getTheme('classic-blue')).shape, 'curved')
})

test('舊 shape 複合 token 載入時遷移到 node、style 與 canvas 一級欄位', () => {
  const restored = normalizeDoc({
    root: {
      id: 'legacy-root',
      text: '舊文件',
      style: { shape: encodeStyleToken('pill', {
      radius: 18,
      align: 'right',
      lineHeight: 1.7,
      richText: '<b>舊文件</b>',
      spacingH: 42,
      spacingV: 36,
      watermarkText: 'MindFlow',
      watermarkColor: '#123456',
      watermarkRotation: 'horizontal',
      watermarkOpacity: 22,
      watermarkSize: 24
      }) }
    },
    canvas: { background: '#fff', watermark: true }
  })
  const appearance = getNodeAppearance(restored.root, 0, getTheme(restored.themeId))
  assert.equal(restored.root.style.shape, 'pill')
  assert.equal(restored.root.style.radius, 18)
  assert.equal(restored.root.style.align, 'right')
  assert.equal(restored.root.style.lineHeight, 1.7)
  assert.equal(restored.root.richText, '<b>舊文件</b>')
  assert.equal(appearance.shape, 'pill')
  assert.equal(appearance.radius, 18)
  assert.equal(restored.canvas.spacingH, 42)
  assert.equal(restored.canvas.spacingV, 36)
  assert.deepEqual(restored.canvas.watermark, {
    enabled: true,
    text: 'MindFlow',
    color: '#123456',
    rotation: 'horizontal',
    opacity: 22,
    size: 24
  })
  assert.equal(restored.root.style.shape.includes('|'), false)

  const emptyText = normalizeDoc({
    root: { id: 'new-root' },
    canvas: { watermark: { enabled: true, text: '', color: '#64748b', rotation: 'left', opacity: 12, size: 18 } }
  })
  assert.equal(emptyText.canvas.watermark.text, '')
  assert.equal(emptyText.canvas.watermark.enabled, true)
})

function assertNoOverlaps(positions) {
  const entries = Array.from(positions.entries())
  for (let left = 0; left < entries.length; left += 1) {
    for (let right = left + 1; right < entries.length; right += 1) {
      const [leftId, a] = entries[left]
      const [rightId, b] = entries[right]
      const overlaps = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
      assert.equal(overlaps, false, `${leftId} 與 ${rightId} 發生重疊`)
    }
  }
}

test('IME keyup 補償：code 缺失的 Process keydown 由 keyup 實體碼補判', () => {
  const pending = { ctrl: true, alt: true, shift: false, time: 1000 }
  // keyup 帶真實碼且修飾鍵一致 → 命中 insertNote
  const hit = resolveImeFallbackBinding(pending, { key: 'm', code: 'KeyM', ctrlKey: true, altKey: true, shiftKey: false }, 1200)
  assert.equal(hit?.action, 'insertNote', '應補償命中 insertNote')
  // 修飾鍵自身 keyup → undefined（保留等待）
  assert.equal(resolveImeFallbackBinding(pending, { key: 'Alt', code: 'AltLeft', ctrlKey: true, altKey: false, shiftKey: false }, 1200), undefined)
  // 超過 800ms → null
  assert.equal(resolveImeFallbackBinding(pending, { key: 'm', code: 'KeyM', ctrlKey: true, altKey: true, shiftKey: false }, 2000), null)
  // 修飾鍵狀態不一致（已放開）→ null，避免誤觸
  assert.equal(resolveImeFallbackBinding(pending, { key: 'm', code: 'KeyM', ctrlKey: false, altKey: false, shiftKey: false }, 1200), null)
  // 非英數實體碼 → null
  assert.equal(resolveImeFallbackBinding(pending, { key: 'Enter', code: 'Enter', ctrlKey: true, altKey: true, shiftKey: false }, 1200), null)
  // Numpad 數字：Ctrl+1 優先順序也可補償
  const num = resolveImeFallbackBinding({ ctrl: true, alt: false, shift: false, time: 1000 }, { key: '1', code: 'Numpad1', ctrlKey: true, altKey: false, shiftKey: false }, 1200)
  assert.equal(num?.action, 'priority1', 'Numpad1 應補償命中 priority1')
})

test('孤兒 keyup 救援：系統全域熱鍵吞掉 keydown 時，Ctrl+Alt+M 仍由 keyup 派發且不重複', () => {
  const calls = []
  registerAction('insertNote', () => { calls.push('insertNote'); return true })
  const controller = new KeyboardController({
    doc: createDefaultDoc(),
    manager: new CommandManager(),
    selection: { primaryId: 'x', getSelectedIds: () => ['x'] },
    viewport: {},
    edit: { isEditing: false },
    save: () => true,
    getPositions: () => new Map()
  })
  const makeEvent = props => ({
    key: '', code: '', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, target: null,
    defaultPrevented: false, preventDefault() { this.defaultPrevented = true }, ...props
  })

  const keydown = props => {
    const event = makeEvent(props)
    controller.trackKeydown(event)
    controller.handleKeydown(event)
    return event
  }
  const armChord = () => {
    keydown({ key: 'Control', code: 'ControlLeft', ctrlKey: true })
    keydown({ key: 'Alt', code: 'AltLeft', ctrlKey: true, altKey: true })
  }
  const releaseChord = () => {
    controller.handleKeyup(makeEvent({ key: 'Alt', code: 'AltLeft', ctrlKey: true }))
    controller.handleKeyup(makeEvent({ key: 'Control', code: 'ControlLeft' }))
  }

  // 實測指紋（RegisterHotKey）：Ctrl↓ Alt↓ 到達，M 的 keydown 消失，只剩 M↑ Alt↑ Ctrl↑
  armChord()
  const orphan = makeEvent({ key: 'm', code: 'KeyM', ctrlKey: true, altKey: true })
  controller.handleKeyup(orphan)
  assert.deepEqual(calls, ['insertNote'], '孤兒 keyup 應派發 insertNote')
  assert.equal(orphan.mindflowDispatched, true, '派發以旗標標記')
  assert.equal(orphan.defaultPrevented, false, 'keyup 不得 preventDefault，否則 Electron 會把 Alt↑ 當單獨按 Alt 翻出選單列')
  releaseChord()
  assert.deepEqual(calls, ['insertNote'], '修飾鍵 keyup 不得再派發')

  // 正常路徑：keydown 有到 → keydown 派發一次，緊接的 keyup 不得重複派發
  armChord()
  keydown({ key: 'm', code: 'KeyM', ctrlKey: true, altKey: true })
  controller.handleKeyup(makeEvent({ key: 'm', code: 'KeyM', ctrlKey: true, altKey: true }))
  releaseChord()
  assert.deepEqual(calls, ['insertNote', 'insertNote'], 'keydown 已派發者 keyup 不得重複')

  // 未武裝：按著修飾鍵從別的視窗／原生對話框回焦（blur 已重置），放開字母鍵不得派發
  armChord()
  controller.resetKeyState()
  controller.handleKeyup(makeEvent({ key: 'm', code: 'KeyM', ctrlKey: true, altKey: true }))
  assert.deepEqual(calls, ['insertNote', 'insertNote'], '回焦後未重按修飾鍵的 keyup 不得派發')
  // 重新按下修飾鍵（keydown 在本視窗到達）才重新武裝
  armChord()
  controller.handleKeyup(makeEvent({ key: 'm', code: 'KeyM', ctrlKey: true, altKey: true }))
  releaseChord()
  assert.deepEqual(calls, ['insertNote', 'insertNote', 'insertNote'], '重新武裝後孤兒 keyup 可救援')

  // keydown/keyup code 不對稱（IME／Intl 鍵）：keydown 以 key 命中並派發，帶標準碼的 keyup 不得再派發
  for (const asymmetricCode of ['', 'IntlYen']) {
    armChord()
    keydown({ key: 'm', code: asymmetricCode, ctrlKey: true, altKey: true })
    controller.handleKeyup(makeEvent({ key: 'm', code: 'KeyM', ctrlKey: true, altKey: true }))
    releaseChord()
  }
  assert.deepEqual(calls, ['insertNote', 'insertNote', 'insertNote', 'insertNote', 'insertNote'], 'code 不對稱時只派發一次（keydown）')

  // 已被較早 listener 消費（defaultPrevented）或組字中的孤兒 keyup 不派發
  armChord()
  controller.handleKeyup(makeEvent({ key: 'm', code: 'KeyM', ctrlKey: true, altKey: true, defaultPrevented: true }))
  controller.handleKeyup(makeEvent({ key: 'm', code: 'KeyM', ctrlKey: true, altKey: true, isComposing: true }))
  assert.equal(calls.length, 5, 'defaultPrevented／isComposing 不得派發')

  // 已知標準碼只記觀測值：正常 Ctrl+Digit1 不得順手殘留 Numpad1，之後 Ctrl+Numpad1 孤兒 keyup 仍要救
  registerAction('priority1', () => { calls.push('priority1'); return true })
  keydown({ key: 'Control', code: 'ControlLeft', ctrlKey: true })
  keydown({ key: '1', code: 'Digit1', ctrlKey: true })
  controller.handleKeyup(makeEvent({ key: '1', code: 'Digit1', ctrlKey: true }))
  assert.equal(controller.seenKeydownCodes.has('Numpad1'), false, '標準碼 keydown 不得污染等價碼')
  controller.handleKeyup(makeEvent({ key: '1', code: 'Numpad1', ctrlKey: true }))
  controller.handleKeyup(makeEvent({ key: 'Control', code: 'ControlLeft' }))
  assert.deepEqual(calls.slice(-2), ['priority1', 'priority1'], 'Digit1 於 keydown 派發、Numpad1 孤兒 keyup 仍救援')

  // 節點文字編輯中（formMode）：非表單全域動作不派發
  controller.edit.isEditing = true
  armChord()
  controller.handleKeyup(makeEvent({ key: 'm', code: 'KeyM', ctrlKey: true, altKey: true }))
  assert.equal(calls.length, 7, '編輯中不得派發 insertNote')
})

test('預備輸入（armed）的節點文字：快捷鍵照常派發、一般字元交給瀏覽器原生輸入', () => {
  const calls = []
  const armedTarget = { tagName: 'DIV', isContentEditable: true, closest: () => null }
  let started = []
  const controller = new KeyboardController({
    doc: createDefaultDoc(), manager: new CommandManager(),
    selection: { primaryId: 'x', getSelectedIds: () => ['x'] },
    viewport: {},
    edit: {
      isEditing: false,
      isArmedTarget: target => target === armedTarget,
      start: (id, seed) => { started.push([id, seed]); return true }
    },
    save: () => true, getPositions: () => new Map()
  })
  // controller 建構時會註冊真正的 insertChild，stub 必須在其後覆蓋
  registerAction('insertChild', () => { calls.push('insertChild'); return true })
  const makeEvent = props => ({
    key: '', code: '', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, target: armedTarget,
    defaultPrevented: false, preventDefault() { this.defaultPrevented = true }, ...props
  })

  // Tab 落在預備元素上：不是表單焦點，insertChild 要派發
  const tab = makeEvent({ key: 'Tab', code: 'Tab' })
  controller.handleKeydown(tab)
  assert.deepEqual(calls, ['insertChild'], '預備元素上的快捷鍵必須照常派發')
  assert.equal(tab.defaultPrevented, true)

  // 一般字元：不得 preventDefault、不得再以該字元種字（瀏覽器原生插入會取代全選原文）
  const letter = makeEvent({ key: 's', code: 'KeyS' })
  controller.handleKeydown(letter)
  assert.equal(letter.defaultPrevented, false, '不得攔截原生輸入，否則輸入法組字會被取消')
  assert.deepEqual(started, [], '不得再用英文字母當種子（這正是「第一個字變英文」的根因）')

  // 輸入法第一鍵（Process）同樣交給原生組字
  const process = makeEvent({ key: 'Process', code: 'KeyS' })
  controller.handleKeydown(process)
  assert.equal(process.defaultPrevented, false)
  assert.deepEqual(started, [])

  // 對照：非預備的一般 contenteditable（真正的表單）仍是 formMode，不派發 insertChild
  const form = makeEvent({ key: 'Tab', code: 'Tab', target: { tagName: 'INPUT', isContentEditable: false, closest: () => null } })
  controller.handleKeydown(form)
  assert.deepEqual(calls, ['insertChild'], '真正的表單焦點不得派發節點快捷鍵')
})

test('孤兒 keyup 救援的排除規則：只救已武裝的 Ctrl／Alt 和弦，Win／AltGr／單鍵／paste 一律不救', () => {
  const up = props => ({ key: '', code: '', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...props })
  const armed = new Set(['control', 'alt'])
  assert.equal(resolveOrphanKeyupBinding(up({ key: 'm', code: 'KeyM', ctrlKey: true, altKey: true }), armed)?.action, 'insertNote')
  assert.equal(resolveOrphanKeyupBinding(up({ key: 'k', code: 'KeyK', ctrlKey: true, altKey: true }), armed)?.action, 'insertLink')
  assert.equal(resolveOrphanKeyupBinding(up({ key: 'Process', code: 'KeyT', ctrlKey: true, altKey: true }), armed)?.action, 'insertSummary', 'IME 模式 keyup 以實體碼判定')
  assert.equal(resolveOrphanKeyupBinding(up({ key: 'h', code: 'KeyH', altKey: true, shiftKey: true }), new Set(['alt', 'shift']))?.action, 'history')
  // Shift 同樣要武裝：只武裝 Alt 的 Shift+Alt+H 不救（floatingNode 等有資料副作用）
  assert.equal(resolveOrphanKeyupBinding(up({ key: 'h', code: 'KeyH', altKey: true, shiftKey: true }), new Set(['alt'])), null, 'Shift 未武裝')
  assert.equal(resolveOrphanKeyupBinding(up({ key: 'f', code: 'KeyF', altKey: true, shiftKey: true }), new Set(['alt'])), null, 'Shift 未武裝（floatingNode）')
  // 未武裝：keyup 帶的修飾鍵沒有在本視窗收到過 keydown → 不救
  assert.equal(resolveOrphanKeyupBinding(up({ key: 'm', code: 'KeyM', ctrlKey: true, altKey: true })), null)
  assert.equal(resolveOrphanKeyupBinding(up({ key: 'm', code: 'KeyM', ctrlKey: true, altKey: true }), new Set(['control'])), null, 'Alt 未武裝')
  assert.equal(resolveOrphanKeyupBinding(up({ key: 'x', code: 'KeyX', ctrlKey: true }), new Set(['alt'])), null, 'Ctrl 未武裝')
  // Win 鍵組合（Win+S 等）屬 OS，keyup 落到本視窗也不派發；Win 鍵武裝中亦不救
  assert.equal(resolveOrphanKeyupBinding(up({ key: 's', code: 'KeyS', metaKey: true }), armed), null)
  assert.equal(resolveOrphanKeyupBinding(up({ key: 's', code: 'KeyS', ctrlKey: true, metaKey: true }), armed), null)
  assert.equal(resolveOrphanKeyupBinding(up({ key: 's', code: 'KeyS', ctrlKey: true }), new Set(['control', 'meta'])), null)
  // AltGr（歐洲配置打 µ 等字元）在 Chromium 呈現為 Ctrl+Alt + AltGraph 狀態 → 不救
  assert.equal(resolveOrphanKeyupBinding(up({ key: 'µ', code: 'KeyM', ctrlKey: true, altKey: true, getModifierState: name => name === 'AltGraph' }), armed), null)
  // Alt+Tab 切回視窗：Tab keyup（帶 Alt 或不帶）都不得插入節點
  assert.equal(resolveOrphanKeyupBinding(up({ key: 'Tab', code: 'Tab', altKey: true }), armed), null)
  assert.equal(resolveOrphanKeyupBinding(up({ key: 'Tab', code: 'Tab' }), armed), null)
  // 無修飾鍵的單鍵、純 Shift 和弦不救（沒有全域熱鍵會搶它們）
  assert.equal(resolveOrphanKeyupBinding(up({ key: 'Enter', code: 'Enter' }), armed), null)
  assert.equal(resolveOrphanKeyupBinding(up({ key: 'ArrowUp', code: 'ArrowUp', shiftKey: true }), armed), null)
  // Ctrl+V 保留原生 paste 資料流
  assert.equal(resolveOrphanKeyupBinding(up({ key: 'v', code: 'KeyV', ctrlKey: true }), armed), null)
  // 修飾鍵自身 keyup
  assert.equal(resolveOrphanKeyupBinding(up({ key: 'Alt', code: 'AltLeft', ctrlKey: true }), armed), null)
  // IME pending 完整路徑與 orphan 共用派發尾端：同樣單次派發、不 preventDefault、旗標標記
  const calls = []
  registerAction('insertNote', () => { calls.push('insertNote'); return true })
  const controller = new KeyboardController({
    doc: createDefaultDoc(), manager: new CommandManager(),
    selection: { primaryId: 'x', getSelectedIds: () => ['x'] },
    viewport: {}, edit: { isEditing: false }, save: () => true, getPositions: () => new Map()
  })
  const processDown = { key: 'Process', code: '', ctrlKey: true, altKey: true, shiftKey: false, metaKey: false, target: null, defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }
  controller.trackKeydown(processDown)
  controller.handleKeydown(processDown)
  assert.ok(controller.pendingImeChord, 'code 缺失的 Process keydown 應進入 pending')
  const imeUp = { key: 'm', code: 'KeyM', ctrlKey: true, altKey: true, shiftKey: false, metaKey: false, target: null, defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }
  controller.handleKeyup(imeUp)
  assert.deepEqual(calls, ['insertNote'])
  assert.equal(controller.pendingImeChord, null, 'pending 派發後清除')
  assert.equal(imeUp.defaultPrevented, false, 'IME pending 派發同樣不得 preventDefault')
  assert.equal(imeUp.mindflowDispatched, true)
  assert.equal(modifierFromCode('ControlRight'), 'control')
  assert.equal(modifierFromCode('AltLeft'), 'alt')
  assert.equal(modifierFromCode('MetaLeft'), 'meta')
  assert.equal(modifierFromCode('KeyM'), null)
  assert.equal(modifierFromCode(''), null)
})

let passed = 0
for (const { name, fn } of tests) {
  try {
    await fn()
    passed += 1
    console.log(`PASS ${name}`)
  } catch (error) {
    console.error(`FAIL ${name}`)
    console.error(error)
    process.exitCode = 1
  }
}

console.log(`\n${passed}/${tests.length} tests passed`)
