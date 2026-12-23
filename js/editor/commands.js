/**
 * 所有文件修改的 Command Pattern 實作；每個 command 都必須可逆。
 */
import {
  FLOATING_PREFIX,
  NODE_STYLE_KEYS,
  chooseBalancedSide,
  createNode,
  findNode,
  findNodeContext,
  getFloatingMeta,
  indexNodes,
  getTopLevelIds,
  isDescendant,
  structuredCloneSafe
} from './model.js'
import { getSummaryNodes, renderedPositions, shownSide } from './summary-geometry.js'
import { strings } from '../strings.js'

// 這個節點底下是不是左右分的平衡心智圖：主圖、獨立圖的中心照整張的版型，其他節點要自己指定
export function isBalancedParent(doc, parent) {
  const own = parent?.style?.structure
  const name = own && own !== 'inherit' && own !== 'default' ? own : parent === doc.root || getFloatingMeta(parent) ? doc.layout : null
  return name === 'mindmap-both' || name === 'mindmap'
}

export class CommandManager {
  // beforeChange：任何改文件的動作開始之前（例：打到一半的字要先收下，復原順序才對）
  constructor({ limit = 100, onChange = () => {}, beforeChange = () => {} } = {}) {
    this.limit = limit
    this.beforeChange = beforeChange
    this.onChange = onChange
    this.undoStack = []
    this.redoStack = []
    this.touches = { seen: new Map(), undo: [], redo: [] }
    // 只能看的時候（演示）回 true：所有修改、復原、重做一律不做，不必每顆鍵、每個面板各擋一次
    this.isLocked = () => false
  }

  execute(command) {
    assertCommand(command)
    if (this.isLocked()) return false
    this.beforeChange()
    const changed = command.do()
    if (changed === false) return false
    this.undoStack.push(command)
    if (this.undoStack.length > this.limit) this.undoStack.shift()
    // 新分支一旦產生，舊 redo 歷史已不再能套用到目前狀態。
    this.redoStack.length = 0
    this.touches.redo.length = 0
    this.notifyChange('execute', command)
    return true
  }

  batch(description, commands) {
    if (!Array.isArray(commands)) throw new TypeError('batch commands 必須是陣列')
    return this.execute(createBatchCommand(description, commands))
  }

  undo() {
    if (this.isLocked()) return false
    this.beforeChange()
    const command = this.undoStack.pop()
    if (!command) return this.replayTouch('undo', 'redo')
    command.undo()
    this.redoStack.push(command)
    this.notifyChange('undo', command)
    return true
  }

  redo() {
    if (this.isLocked()) return false
    this.beforeChange()
    const command = this.redoStack.pop()
    if (!command) return this.replayTouch('redo', 'undo')
    const changed = command.do()
    if (changed === false) {
      this.redoStack.push(command)
      return false
    }
    this.undoStack.push(command)
    this.notifyChange('redo', command)
    return true
  }

  // 打開一格、沒改就離開：內容不動、不多一步復原，只通知外面「存檔重新計時」。
  // 以前這裡會記一步看不出差別的修改（把空的寫成一個看不見的字、去掉結尾的換行）。步數不要了，
  // 但存檔的時間點要跟以前一模一樣：多存一次、少存一次都可能讓下一格的字晚存，或把刪到一半的存進去。
  // 同一格同樣的內容以前只會記一次，復原、重做到底時也各算一次。
  touch(key, content) {
    if (this.touches.seen.get(key) === content) return
    this.touches.seen.set(key, content)
    this.touches.undo.push([key, content])
    this.touches.redo.length = 0
    this.onChange({ type: 'touch', command: null })
  }

  replayTouch(from, to) {
    const touch = this.touches[from].pop()
    if (!touch) return false
    if (from === 'undo') this.touches.seen.delete(touch[0])
    else this.touches.seen.set(...touch)
    this.touches[to].push(touch)
    this.onChange({ type: 'touch', command: null })
    return false
  }

  clear() {
    this.undoStack.length = 0
    this.redoStack.length = 0
    this.touches = { seen: new Map(), undo: [], redo: [] }
    this.notifyChange('clear', null)
  }

  preview() {
    this.beforeChange()
    this.onChange({ type: 'preview', command: null })
  }

  notifyChange(type, command) {
    this.onChange({ type, command })
    if (command?.affectedIds?.length && !command.keepSelection && typeof globalThis.window?.dispatchEvent === 'function' && typeof globalThis.CustomEvent === 'function') {
      globalThis.window.dispatchEvent(new CustomEvent('mindflow:commandselection', {
        detail: { type, affectedIds: command.affectedIds.slice() }
      }))
    }
  }

  get canUndo() {
    return this.undoStack.length > 0
  }

  get canRedo() {
    return this.redoStack.length > 0
  }
}

function assertCommand(command) {
  if (!command || typeof command.do !== 'function' || typeof command.undo !== 'function') {
    throw new TypeError('Command 必須包含 do() 與 undo()')
  }
}

function clampIndex(index, length) {
  if (!Number.isFinite(Number(index))) return length
  return Math.max(0, Math.min(length, Math.trunc(Number(index))))
}

function makeCommand(description, doAction, undoAction, extra = {}) {
  return { description, do: doAction, undo: undoAction, ...extra }
}

function createBatchCommand(description, commands) {
  commands.forEach(assertCommand)
  let applied = []
  const affectedIds = Array.from(new Set(commands.flatMap(command => command.affectedIds || [])))
  return makeCommand(
    String(description || '批次操作'),
    () => {
      const changed = []
      try {
        for (const command of commands) {
          if (command.do() !== false) changed.push(command)
        }
      } catch (error) {
        for (const command of changed.reverse()) command.undo()
        throw error
      }
      applied = changed
      return applied.length > 0
    },
    () => {
      for (const command of applied.slice().reverse()) command.undo()
    },
    { affectedIds }
  )
}

export function addChild(doc, parentId, index, options = {}) {
  const node = options.node ? structuredCloneSafe(options.node) : createNode(options.text || '')
  let insertedIndex = null
  let assignedSide = options.side || node.side
  let initialized = false

  return makeCommand(
    strings.commands.addChild,
    () => {
      const parent = findNode(doc.root, parentId)
      if (!parent || findNode(doc.root, node.id)) return false

      if (!initialized) {
        insertedIndex = clampIndex(index, parent.children.length)
        if (parent === doc.root && doc.layout === 'mindmap-both') {
          assignedSide = assignedSide === 'left' || assignedSide === 'right'
            ? assignedSide
            : chooseBalancedSide(doc.root)
        }
        initialized = true
      }

      node.side = parent === doc.root && doc.layout === 'mindmap-both' ? assignedSide : null
      parent.children.splice(clampIndex(insertedIndex, parent.children.length), 0, node)
      return true
    },
    () => {
      const context = findNodeContext(doc.root, node.id)
      if (context?.parent) context.parent.children.splice(context.index, 1)
    },
    { nodeId: node.id, node, affectedIds: [node.id, parentId] }
  )
}

export function addSiblingAfter(doc, nodeId, options = {}) {
  return createSiblingCommand(doc, nodeId, false, options)
}

export function addSiblingBefore(doc, nodeId, options = {}) {
  return createSiblingCommand(doc, nodeId, true, options)
}

function createSiblingCommand(doc, nodeId, before, options) {
  const node = options.node ? structuredCloneSafe(options.node) : createNode(options.text || '')
  let delegate = null
  return makeCommand(
    before ? strings.commands.addSiblingBefore : strings.commands.addSiblingAfter,
    () => {
      if (!delegate) {
        const context = findNodeContext(doc.root, nodeId)
        if (!context?.parent) return false
        // 獨立心智圖的中心沒有同級：加在它自己這張圖裡
        if (context.parent === doc.root && getFloatingMeta(context.node)) {
          delegate = addChild(doc, nodeId, undefined, { ...options, node })
          return delegate.do()
        }
        // 首次執行才讀取 index，確保 command 建立後即使樹有變化仍緊鄰目標節點。
        delegate = addChild(doc, context.parent.id, context.index + (before ? 0 : 1), {
          ...options,
          node,
          side: context.parent === doc.root ? shownSide(doc, context.node) : null
        })
      }
      return delegate.do()
    },
    () => delegate?.undo(),
    { nodeId: node.id, node, affectedIds: [node.id, nodeId] }
  )
}

export function insertSubtrees(doc, parentId, nodes, index) {
  const insertedNodes = nodes.map(node => structuredCloneSafe(node))
  let startIndex = null
  return makeCommand(
    strings.commands.pasteSubtrees,
    () => {
      const parent = findNode(doc.root, parentId)
      if (!parent || insertedNodes.some(node => findNode(doc.root, node.id))) return false
      if (startIndex === null) startIndex = clampIndex(index, parent.children.length)
      const safeIndex = clampIndex(startIndex, parent.children.length)
      for (const node of insertedNodes) {
        if (parent !== doc.root) node.side = null
        else if (doc.layout === 'mindmap-both' && node.side !== 'left' && node.side !== 'right') {
          node.side = chooseBalancedSide(doc.root)
        }
      }
      parent.children.splice(safeIndex, 0, ...insertedNodes)
      return insertedNodes.length > 0
    },
    () => {
      for (const node of insertedNodes) {
        const context = findNodeContext(doc.root, node.id)
        if (context?.parent) context.parent.children.splice(context.index, 1)
      }
    },
    { nodeIds: insertedNodes.map(node => node.id), nodes: insertedNodes, affectedIds: [...insertedNodes.map(node => node.id), parentId] }
  )
}

export function deleteNodes(doc, ids) {
  // 中心主題刪不掉，但全選時不能讓它「蓋住」其他節點：先排除再取頂層
  const selectedIds = getTopLevelIds(doc.root, ids.filter(id => id !== doc.root.id))
  const parentIds = Array.from(new Set(selectedIds
    .map(id => findNodeContext(doc.root, id)?.parent?.id)
    .filter(Boolean)))
  let records = null

  return makeCommand(
    strings.commands.deleteNodes,
    () => {
      if (selectedIds.length === 0) return false
      if (!records) {
        records = selectedIds
          .map(id => findNodeContext(doc.root, id))
          .filter(context => context?.parent)
          .map(context => ({
            parentId: context.parent.id,
            index: context.index,
            node: context.node
          }))
      }
      if (records.length === 0) return false

      // 同父節點由後往前刪，避免前面的 splice 改變後方索引。
      const current = records
        .map(record => findNodeContext(doc.root, record.node.id))
        .filter(context => context?.parent)
        .sort((a, b) => b.index - a.index)
      for (const context of current) context.parent.children.splice(context.index, 1)
      return current.length > 0
    },
    () => {
      const sorted = records.slice().sort((a, b) => a.index - b.index)
      for (const record of sorted) {
        const parent = findNode(doc.root, record.parentId)
        if (parent && !findNode(doc.root, record.node.id)) {
          parent.children.splice(clampIndex(record.index, parent.children.length), 0, record.node)
        }
      }
    },
    { deletedIds: selectedIds, affectedIds: [...selectedIds, ...parentIds] }
  )
}

export function updateRichText(doc, id, html) {
  let previous
  let initialized = false
  const next = typeof html === 'string' && html ? html : null
  return makeCommand(
    '更新富文字',
    () => {
      const node = findNode(doc.root, id)
      if (!node) return false
      if (!initialized) {
        previous = node.richText || null
        initialized = true
      }
      if ((node.richText || null) === next) return false
      node.richText = next
      return true
    },
    () => {
      const node = findNode(doc.root, id)
      if (node) node.richText = previous
    },
    { affectedIds: [id] }
  )
}

export function updateText(doc, id, text) {
  let previous
  let initialized = false
  const next = String(text)
  return makeCommand(
    strings.commands.updateText,
    () => {
      const node = findNode(doc.root, id)
      if (!node) return false
      if (!initialized) {
        previous = node.text
        initialized = true
      }
      if (node.text === next) return false
      node.text = next
      return true
    },
    () => {
      const node = findNode(doc.root, id)
      if (node) node.text = previous
    },
    { affectedIds: [id] }
  )
}

/**
 * 節點換上級時讓概要跟著走；先在搬之前呼叫，搬完呼叫回傳值的 follow()，復原呼叫 restore()。
 * 兩端一起搬走＝概要換到新上級；只搬走一端（或中間）＝縮到留下來的那幾個。
 */
export function trackSummaries(doc, ids) {
  const parents = new Set(ids.map(id => findNodeContext(doc.root, id)?.parent?.id).filter(Boolean))
  const affected = (doc.summaries || []).filter(summary => parents.has(summary.parentId))
  const positions = renderedPositions(doc)
  const tracked = affected
    .map(summary => ({
      summary,
      previous: structuredCloneSafe(summary),
      covered: getSummaryNodes(summary, findNode(doc.root, summary.parentId), doc.layout, positions).map(node => node.id)
    }))
    .filter(record => record.covered.length > 0)

  return {
    follow() {
      for (const { summary, covered } of tracked) {
        const parent = findNode(doc.root, summary.parentId)
        const stayed = covered.filter(id => parent.children.some(node => node.id === id))
        const left = new Set(covered.filter(id => !stayed.includes(id)))
        // 舊檔用第幾個記範圍：同層少了人序號就會錯位，改記節點。
        let range = [stayed[0], stayed.at(-1)]
        if (left.has(covered[0]) && left.has(covered.at(-1))) {
          const next = findNodeContext(doc.root, covered[0]).parent
          const moved = next.children.filter(node => left.has(node.id))
          summary.parentId = next.id
          range = [moved[0].id, moved.at(-1).id]
        } else if (left.size === 0 && summary.startNodeId) continue
        else if (left.size === 0) range = [covered[0], covered.at(-1)]
        else if (!left.has(covered[0]) && !left.has(covered.at(-1)) && summary.startNodeId) continue
        summary.startNodeId = range[0]
        summary.endNodeId = range[1]
        delete summary.startIndex
        delete summary.endIndex
      }
    },
    restore() {
      for (const { summary, previous } of tracked) {
        const index = doc.summaries.findIndex(item => item.id === summary.id)
        if (index >= 0) doc.summaries[index] = summary
        for (const key of Object.keys(summary)) delete summary[key]
        Object.assign(summary, structuredCloneSafe(previous))
      }
    }
  }
}

export const hasIndexSummaries = (doc, parentId) => (doc.summaries || []).some(item => item.parentId === parentId && !item.startNodeId)

// followSummaries: false＝整批搬移，概要由呼叫端對整批一次處理。
export function moveNode(doc, id, newParentId, index, side = null, { followSummaries = true } = {}) {
  let original = null
  let summaries = null

  return makeCommand(
    strings.commands.moveNode,
    () => {
      const context = findNodeContext(doc.root, id)
      const newParent = findNode(doc.root, newParentId)
      if (!context?.parent || !newParent || id === newParentId || isDescendant(doc.root, id, newParentId)) return false

      if (!original) {
        original = {
          parentId: context.parent.id,
          index: context.index,
          side: context.node.side,
          icons: Array.isArray(context.node.icons) ? [...context.node.icons] : context.node.icons
        }
      }

      const node = context.node
      const targetIndex = clampIndex(index, newParent.children.length - (context.parent === newParent ? 1 : 0))
      const samePlace = context.parent === newParent
        && context.index === targetIndex
        && (side === null || node.side === side || (newParent !== doc.root && !isBalancedParent(doc, newParent)))
      if (samePlace) return false

      summaries = followSummaries && (context.parent !== newParent || hasIndexSummaries(doc, newParentId)) ? trackSummaries(doc, [id]) : null
      context.parent.children.splice(context.index, 1)
      if (newParent === doc.root && doc.layout === 'mindmap-both') {
        node.side = side === 'left' || side === 'right'
          ? side
          : (original.parentId === doc.root.id ? original.side : chooseBalancedSide(doc.root))
      } else {
        node.side = (side === 'left' || side === 'right') && isBalancedParent(doc, newParent) ? side : null
      }
      newParent.children.splice(clampIndex(targetIndex, newParent.children.length), 0, node)
      // 掛到非 root 之下就不再是獨立心智圖：清掉座標 token，否則日後移回 root 舊座標會復活
      if (newParent !== doc.root && Array.isArray(node.icons)) {
        node.icons = node.icons.filter(icon => !String(icon).startsWith(FLOATING_PREFIX))
      }
      summaries?.follow()
      return true
    },
    () => {
      if (!original) return
      const current = findNodeContext(doc.root, id)
      const oldParent = findNode(doc.root, original.parentId)
      if (!current?.parent || !oldParent) return
      current.parent.children.splice(current.index, 1)
      current.node.side = original.side
      if (original.icons !== undefined) current.node.icons = Array.isArray(original.icons) ? [...original.icons] : original.icons
      oldParent.children.splice(clampIndex(original.index, oldParent.children.length), 0, current.node)
      summaries?.restore()
    },
    { affectedIds: [id, newParentId] }
  )
}

export function toggleCollapse(doc, id) {
  let previous
  let initialized = false
  return makeCommand(
    strings.commands.toggleCollapse,
    () => {
      const node = findNode(doc.root, id)
      if (!node || node.children.length === 0) return false
      if (!initialized) {
        previous = node.collapsed
        initialized = true
      }
      node.collapsed = !previous
      return true
    },
    () => {
      const node = findNode(doc.root, id)
      if (node) node.collapsed = previous
    },
    { affectedIds: [id] }
  )
}

export function setStyle(doc, ids, patch) {
  const allowedPatch = {}
  for (const key of NODE_STYLE_KEYS) {
    if (Object.hasOwn(patch, key)) allowedPatch[key] = patch[key]
  }
  let previous = null

  return makeCommand(
    strings.commands.setStyle,
    () => {
      const index = indexNodes(doc.root)
      const nodes = ids.map(id => index.get(id)?.node).filter(Boolean)
      if (nodes.length === 0 || Object.keys(allowedPatch).length === 0) return false
      const changedNodes = nodes.filter(node => Object.entries(allowedPatch).some(([key, value]) => !sameValue(node.style[key], value)))
      if (changedNodes.length === 0) return false
      if (!previous) previous = changedNodes.map(node => ({ id: node.id, style: structuredCloneSafe(node.style) }))
      for (const node of changedNodes) node.style = { ...node.style, ...allowedPatch }
      return true
    },
    () => {
      const index = indexNodes(doc.root)
      for (const record of previous || []) {
        const node = index.get(record.id)?.node
        if (node) node.style = structuredCloneSafe(record.style)
      }
    },
    { affectedIds: ids.slice() }
  )
}

function sameValue(left, right) {
  if (Object.is(left, right)) return true
  if ((left === undefined || left === null) && (right === undefined || right === null)) return true
  return false
}

export function updateDocumentTitle(doc, title) {
  const next = String(title).trim()
  let previous
  let initialized = false
  return makeCommand(
    strings.commands.updateDocumentTitle,
    () => {
      if (!next || doc.title === next) return false
      if (!initialized) {
        previous = doc.title
        initialized = true
      }
      doc.title = next
      return true
    },
    () => {
      doc.title = previous
    }
  )
}
