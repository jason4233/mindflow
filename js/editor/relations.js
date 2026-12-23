/**
 * 關聯線 command、貝茲 overlay 與控制點互動；不介入樹狀連接線核心渲染。
 */
import { registerAction, runAction } from './actions.js'
import { deleteNodes } from './commands.js'
import { buildMapContext, createId, findNode, findNodeContext, structuredCloneSafe } from './model.js'
import { registerOverlay } from './render.js'
import { cancelOnEscape, swallowNextClick } from './dragcancel.js'
import { getSummaryNodes } from './summary.js'
import { renderedPositions } from './summary-geometry.js'
import { RELATION_CAPS, RELATION_DEFAULT_STYLE as DEFAULT_STYLE, cubicPoint, normalizePoint, relationCap, relationCapTypes, relationDash, relationGeometry, relationHandleRadius, relationLabelBox, relationLabelPoint } from './relation-geometry.js'

export { relationGeometry }

const SVG_NS = 'http://www.w3.org/2000/svg'
const PICK_HINT = '請點選關聯線的目標節點'

export function createRelationCommand(doc, fromId, toId, overrides = {}) {
  const relation = {
    id: overrides.id || createId('relation'),
    fromId,
    toId,
    label: String(overrides.label || ''),
    // 控制點存相對於自然曲線控制點的偏移，佈局改變後弧度仍然合理。
    cp1: normalizePoint(overrides.cp1, { x: 0, y: -48 }),
    cp2: normalizePoint(overrides.cp2, { x: 0, y: 48 }),
    style: normalizeRelationStyle(overrides.style)
  }
  if (overrides.outer) relation.outer = overrides.outer
  return collectionInsertCommand(doc, 'relations', relation, '新增關聯線', item => {
    if (!findNode(doc.root, item.fromId) || !findNode(doc.root, item.toId)) return false
    if (item.fromId === item.toId) return false
    return !doc.relations.some(existing => existing.fromId === item.fromId && existing.toId === item.toId)
  })
}

export function updateRelationCommand(doc, relationId, patch, description = '調整關聯線') {
  let previous = null
  const nextPatch = structuredCloneSafe(patch || {})
  return {
    description,
    do: () => {
      const relation = doc.relations?.find(item => item.id === relationId)
      if (!relation) return false
      if (nextPatch.fromId && !findNode(doc.root, nextPatch.fromId)) return false
      if (nextPatch.toId && !findNode(doc.root, nextPatch.toId)) return false
      const nextFromId = nextPatch.fromId || relation.fromId
      const nextToId = nextPatch.toId || relation.toId
      if (nextFromId === nextToId) return false
      if (doc.relations.some(item => item.id !== relationId && item.fromId === nextFromId && item.toId === nextToId)) return false
      if (!previous) previous = structuredCloneSafe(relation)
      const { style, ...fields } = structuredCloneSafe(nextPatch)
      Object.assign(relation, fields)
      if (nextPatch.cp1) relation.cp1 = normalizePoint(nextPatch.cp1)
      if (nextPatch.cp2) relation.cp2 = normalizePoint(nextPatch.cp2)
      if (style) relation.style = normalizeRelationStyle({ ...relation.style, ...style })
      return JSON.stringify(relation) !== JSON.stringify(previous)
    },
    undo: () => {
      const index = doc.relations?.findIndex(item => item.id === relationId) ?? -1
      if (index >= 0 && previous) doc.relations[index] = structuredCloneSafe(previous)
    }
  }
}

export function removeRelationCommand(doc, relationId) {
  return collectionRemoveCommand(doc, 'relations', relationId, '刪除關聯線')
}

export function setRelationStyleCommand(doc, relationId, patch) {
  const stylePatch = {}
  if (patch.color || patch.lineColor) stylePatch.color = patch.color || patch.lineColor
  if (patch.width !== undefined || patch.lineWidth !== undefined) stylePatch.width = Number(patch.width ?? patch.lineWidth)
  if (patch.lineStyle || patch.style) stylePatch.lineStyle = patch.lineStyle || patch.style
  return updateRelationCommand(doc, relationId, { style: stylePatch }, '設定關聯線樣式')
}

export function setRelationCapCommand(doc, relationId, side, type) {
  const relation = doc.relations?.find(item => item.id === relationId)
  const valid = (side === 'start' || side === 'end') && RELATION_CAPS.some(([id]) => id === type)
  // 選到跟現在一樣的不寫欄位：舊檔不會平白多東西
  if (!valid || !relation || relationCapTypes(relation)[side] === type) return { description: '設定關聯線兩端', do: () => false, undo: () => {} }
  return updateRelationCommand(doc, relationId, { [`${side}Cap`]: type }, '設定關聯線兩端')
}

export function deleteNodesWithOverlaysCommand(doc, ids) {
  const treeCommand = deleteNodes(doc, ids)
  const deletedIds = collectSubtreeIds(doc.root, treeCommand.deletedIds || [])
  return withOverlayCleanupCommand(doc, deletedIds, treeCommand)
}

export function withOverlayCleanupCommand(doc, ids, treeCommand) {
  const deletedIds = new Set(ids || [])
  let removedRelations = null
  let removedSummaries = null
  return {
    description: '刪除節點與附屬資料',
    affectedIds: treeCommand.affectedIds || [],
    do: () => {
      if (deletedIds.size === 0) return false
      if (!removedRelations) {
        removedRelations = collectRemoved(doc.relations, relation => deletedIds.has(relation.fromId) || deletedIds.has(relation.toId))
        const positions = renderedPositions(doc)
        removedSummaries = collectRemoved(doc.summaries, summary => summaryTouchesDeletedNode(doc, summary, deletedIds, positions))
      }
      if (treeCommand.do() === false) return false
      removeCaptured(doc.relations, removedRelations)
      removeCaptured(doc.summaries, removedSummaries)
      return true
    },
    undo: () => {
      treeCommand.undo()
      restoreCaptured(doc.relations, removedRelations)
      restoreCaptured(doc.summaries, removedSummaries)
    }
  }
}

// 同一側、上下排列的兩個節點：直直連過去會穿過中間的節點，預設改往外側彎。
export function relationDefaultRoute(positions, fromId, toId) {
  const from = positions.get(fromId)
  const to = positions.get(toId)
  if (!from || !to || from.side !== to.side || (from.side !== 'left' && from.side !== 'right')) return {}
  if (from.x >= to.x + to.w || to.x >= from.x + from.w) return {}
  const direction = from.side === 'right' ? 1 : -1
  const others = Array.from(positions).filter(([id]) => id !== fromId && id !== toId).map(([, box]) => box)
  const edge = box => direction > 0 ? box.x + box.w : -box.x
  let route = {}
  // 逐步往外鼓，直到整條線不碰任何節點（最多 30 步）。
  for (let step = 0; step < 30; step += 1) {
    const bulge = Math.max(edge(from), edge(to)) + 56 + step * 32
    const flat = relationGeometry(positions, { fromId, toId, outer: from.side, cp1: { x: 0, y: 0 }, cp2: { x: 0, y: 0 } })
    route = {
      outer: from.side,
      cp1: { x: direction * bulge - flat.baseCp1.x, y: 0 },
      cp2: { x: direction * bulge - flat.baseCp2.x, y: 0 }
    }
    if (!crosses(relationGeometry(positions, { fromId, toId, ...route }), [...others, from, to])) break
  }
  return route
}

function crosses({ start, cp1, cp2, end }, boxes) {
  for (let i = 1; i < 80; i += 1) {
    const point = cubicPoint(start, cp1, cp2, end, i / 80)
    if (boxes.some(box => point.x > box.x + 1 && point.x < box.x + box.w - 1 && point.y > box.y + 1 && point.y < box.y + box.h - 1)) return true
  }
  return false
}

export function initializeRelations(ctx) {
  const state = ctx.featureState
  let relationSourceId = null

  const selectRelation = id => {
    // 已經選著就不重繪：雙擊的第二下重繪會把正在點的那條線換掉。
    if (state.selectedOverlay?.type === 'relation' && state.selectedOverlay.id === id && !ctx.selection.primaryId) return
    state.selectedOverlay = { type: 'relation', id }
    ctx.selection.clear()
    ctx.renderAll()
  }

  const startLabelEdit = relationId => {
    const relation = ctx.doc.relations.find(item => item.id === relationId)
    const label = document.querySelector(`[data-relation-label="${cssEscape(relationId)}"]`)
    if (!relation || !label) return false
    // 會換行、框跟著長高：整段都看得到
    const input = document.createElement('textarea')
    input.className = 'feature-inline-editor relation-editor'
    input.rows = 1
    input.value = relation.label || ''
    input.placeholder = '關聯說明'
    document.body.append(input)
    const initial = input.value
    const text = () => input.value.replace(/[\r\n]+/gu, ' ')
    const place = () => {
      const current = document.querySelector(`[data-relation-label="${cssEscape(relationId)}"]`)
      if (!current) return
      const rect = current.getBoundingClientRect()
      input.style.height = 'auto'
      input.style.height = `${input.scrollHeight + 4}px`
      const visible = window.visualViewport
      const bottom = visible ? visible.offsetTop + visible.height : window.innerHeight
      const clamp = (value, size, limit) => Math.max(8, Math.min(value, limit - size - 8))
      input.style.left = `${clamp(rect.left + rect.width / 2 - input.offsetWidth / 2, input.offsetWidth, window.innerWidth)}px`
      input.style.top = `${clamp(rect.top + rect.height / 2 - input.offsetHeight / 2, input.offsetHeight, bottom)}px`
    }
    const unfollow = ctx.viewport.subscribe(place)
    window.visualViewport?.addEventListener('resize', place)
    input.addEventListener('input', place)
    let finished = false
    const finish = commit => {
      if (finished) return
      finished = true
      const value = text().trim()
      unfollow()
      window.visualViewport?.removeEventListener('resize', place)
      input.remove()
      // 開了沒改就離開：原文的換行不能被換成空格
      if (commit && input.value !== initial && value !== relation.label) ctx.manager.execute(updateRelationCommand(ctx.doc, relationId, { label: value }, '編輯關聯線標籤'))
      else if (commit && input.value.replace(/[\r\n]+/gu, '').trim() !== relation.label) ctx.manager.touch(`relation ${relationId}`, relation.label)
    }
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); finish(true) }
      if (event.key === 'Escape') { event.preventDefault(); finish(false) }
    })
    input.addEventListener('blur', () => finish(true))
    input.focus({ preventScroll: true })
    input.select()
    return true
  }

  registerOverlay(overlayCtx => drawRelations(overlayCtx, ctx, selectRelation, startLabelEdit), { geometry: true })

  ctx.elements.nodesLayer.addEventListener('click', event => {
    const target = event.target.closest('.mind-node')
    if (!target || !relationSourceId) return
    const targetId = target.dataset.nodeId
    const sourceId = relationSourceId
    relationSourceId = null
    ctx.elements.canvas.classList.remove('is-relation-picking')
    ctx.notify.dismiss?.(PICK_HINT)
    if (targetId === sourceId) {
      ctx.notify('關聯線不能連到同一節點')
      return
    }
    const command = createRelationCommand(ctx.doc, sourceId, targetId, relationDefaultRoute(ctx.getPositions(), sourceId, targetId))
    if (ctx.manager.execute(command)) selectRelation(command.item.id)
    else ctx.notify('這兩個節點已有關聯線')
  })

  window.addEventListener('mindflow:selectionchange', event => {
    if (event.detail?.ids?.length && state.selectedOverlay) state.selectedOverlay = null
  })

  ctx.featureHandlers.removeRelation = id => ctx.manager.execute(removeRelationCommand(ctx.doc, id))
  ctx.featureHandlers.editRelation = startLabelEdit
  const cancelPicking = () => {
    relationSourceId = null
    ctx.notify.dismiss?.(PICK_HINT)
    ctx.elements.canvas.classList.remove('is-relation-picking')
    return true
  }
  ctx.featureHandlers.escape.push(cancelPicking)
  registerAction('cancelRelation', cancelPicking)

  registerAction('insertRelation', () => {
    // 已經選好兩個節點就直接連起來
    const pair = ctx.selection.getSelectedIds()
    if (pair.length === 2) {
      cancelPicking()
      const command = createRelationCommand(ctx.doc, pair[0], pair[1], relationDefaultRoute(ctx.getPositions(), pair[0], pair[1]))
      if (!ctx.manager.execute(command)) { ctx.notify('這兩個節點已有關聯線'); return false }
      selectRelation(command.item.id)
      return true
    }
    const sourceId = ctx.selection.primaryId
    if (!sourceId) { ctx.notify('請先選取關聯線起點'); return false }
    relationSourceId = sourceId
    state.selectedOverlay = null
    ctx.elements.canvas.classList.add('is-relation-picking')
    // 手機上方有自己的說明條（modes.js）
    if (!document.body.classList.contains('is-mobile-chrome')) ctx.notify(PICK_HINT)
    return true
  })
  // 右鍵選單
  registerAction('relationEditLabel', id => { selectRelation(id); return startLabelEdit(id) })
  registerAction('relationClearStyle', id => {
    const relation = ctx.doc.relations.find(item => item.id === id)
    // 只有選過兩端樣式的線才需要改回預設值
    const caps = relation?.startCap || relation?.endCap ? { startCap: 'none', endCap: 'triangle' } : {}
    return ctx.manager.execute(updateRelationCommand(ctx.doc, id, { style: { ...DEFAULT_STYLE }, ...caps }, '清除關聯線樣式'))
  })
  registerAction('relationCap', (id, side, type) => ctx.manager.execute(setRelationCapCommand(ctx.doc, id, side, type)))
  registerAction('getRelationCaps', id => relationCapTypes(ctx.doc.relations.find(item => item.id === id)))
  registerAction('relationRemove', id => {
    if (state.selectedOverlay?.id === id) state.selectedOverlay = null
    return ctx.manager.execute(removeRelationCommand(ctx.doc, id))
  })
  registerAction('getSelectedOverlay', () => state.selectedOverlay ? { ...state.selectedOverlay } : null)

  // 接管這些既有 action，先處理 overlay 選取，否則完整保留節點原行為。
  registerAction('remove', () => {
    const selected = state.selectedOverlay
    if (selected?.type === 'relation') {
      state.selectedOverlay = null
      return ctx.manager.execute(removeRelationCommand(ctx.doc, selected.id))
    }
    if (selected?.type === 'summary') {
      state.selectedOverlay = null
      return ctx.featureHandlers.removeSummary?.(selected.id) || false
    }
    const ids = ctx.selection.getSelectedIds()
    if (ids.length === 0) return false
    const fallback = runAction('selectionAfterRemove', ids)
    if (!ctx.manager.execute(deleteNodesWithOverlaysCommand(ctx.doc, ids))) return false
    ctx.selection.set([fallback])
    return true
  })

  registerAction('edit', () => {
    const selected = state.selectedOverlay
    if (selected?.type === 'relation') return startLabelEdit(selected.id)
    if (selected?.type === 'summary') return ctx.featureHandlers.editSummary?.(selected.id) || false
    return ctx.selection.primaryId ? ctx.edit.startAtEnd(ctx.selection.primaryId) : false
  })

  registerAction('applyRelationStyle', patch => {
    const selected = state.selectedOverlay
    return selected?.type === 'relation'
      ? ctx.manager.execute(setRelationStyleCommand(ctx.doc, selected.id, patch || {}))
      : false
  })

  // FIX 版色票以 preview/commit action 維持節點預覽；監看既有 swatch，僅在 relation 選取時轉送。
  const lineColorTrigger = document.querySelector('[data-panel-view="style"] [data-picker="line"] .color-trigger')
  if (lineColorTrigger) {
    const observer = new MutationObserver(() => {
      if (state.selectedOverlay?.type !== 'relation') return
      const color = lineColorTrigger.style.getPropertyValue('--swatch').trim()
      if (/^#[0-9a-f]{6}$/iu.test(color)) runAction('applyRelationStyle', { color })
    })
    observer.observe(lineColorTrigger, { attributes: true, attributeFilter: ['style'] })
  }

  registerAction('escape', () => {
    ctx.featureHandlers.escape.forEach(handler => handler())
    state.selectedOverlay = null
    ctx.selection.clear()
    ctx.renderAll()
    return true
  })
}

function drawRelations(overlayCtx, appCtx, selectRelation, startLabelEdit) {
  const { doc, positions, svgLayer } = overlayCtx
  // 標記所屬心智圖：拖曳整張獨立圖時只平移同圖的 overlay。
  // 兩端不同圖（跨圖關聯線）不標記——整條平移會讓另一端脫離它的節點。
  const mapContext = buildMapContext(doc.root)
  for (const relation of doc.relations || []) {
    const geometry = relationGeometry(positions, relation)
    if (!geometry) continue
    const selected = appCtx.featureState.selectedOverlay?.type === 'relation' && appCtx.featureState.selectedOverlay.id === relation.id
    const fromMap = mapContext.get(relation.fromId)?.mapRootId
    const toMap = mapContext.get(relation.toId)?.mapRootId
    const groupAttrs = { class: `relation-overlay${selected ? ' is-selected' : ''}`, 'data-relation-id': relation.id }
    if (fromMap && fromMap === toMap) groupAttrs['data-map-root'] = fromMap
    const group = svgElement('g', groupAttrs)
    const hit = svgElement('path', { d: geometry.path, class: 'relation-hitarea' })
    const path = svgElement('path', {
      d: geometry.path,
      class: 'relation-path',
      stroke: relation.style?.color || DEFAULT_STYLE.color,
      'stroke-width': clamp(relation.style?.width, 1, 8, DEFAULT_STYLE.width),
      'stroke-dasharray': relationDash(relation.style?.lineStyle)
    })
    hit.addEventListener('click', event => { event.stopPropagation(); selectRelation(relation.id) })
    hit.addEventListener('dblclick', event => { event.stopPropagation(); selectRelation(relation.id); startLabelEdit(relation.id) })
    const caps = relationCapTypes(relation)
    const lineWidth = Number(path.getAttribute('stroke-width'))
    const fill = relation.style?.color || DEFAULT_STYLE.color
    const capElement = (side, name) => svgElement('path', {
      d: relationCap(caps[side], geometry, side === 'start', lineWidth),
      class: name,
      'data-cap': caps[side] === 'triangle' && side === 'end' ? '' : caps[side],
      fill
    })
    const arrows = [capElement('end', 'relation-arrow'), ...(caps.start === 'none' ? [] : [capElement('start', 'relation-tail')])]
    if (selected) {
      for (const select of document.querySelectorAll('[data-relation-cap]')) select.value = caps[select.dataset.relationCap]
    }
    group.append(hit, path, ...arrows)

    if (relation.label || selected) {
      const size = relationLabelBox(relation.label || '雙擊輸入')
      const at = relationLabelPoint(positions, geometry, size)
      const label = svgElement('g', {
        class: 'relation-label',
        transform: `translate(${at.x} ${at.y})`,
        'data-relation-label': relation.id
      })
      label.append(
        svgElement('rect', { x: -size.width / 2, y: -size.height / 2, width: size.width, height: size.height, rx: 7 }),
        svgText(size.lines)
      )
      label.addEventListener('click', event => { event.stopPropagation(); selectRelation(relation.id) })
      label.addEventListener('dblclick', event => { event.stopPropagation(); startLabelEdit(relation.id) })
      group.append(label)
    }

    svgLayer.append(group)
    // 控制點與端點要蓋在節點上面才拖得到：放在節點層裡的獨立 SVG（節點層重繪時一起清掉）。
    if (selected) overlayCtx.nodesLayer.append(createHandleLayer(groupAttrs, group, relation, geometry, appCtx))
  }
}

function createHandleLayer(groupAttrs, group, relation, geometry, ctx) {
  const layer = svgElement('svg', { class: 'relation-handles-layer', width: 1, height: 1 })
  const handles = svgElement('g', { ...groupAttrs, class: 'relation-handles' })
  appendRelationHandles(handles, group, relation, geometry, ctx)
  layer.append(handles)
  return layer
}

function appendRelationHandles(handles, group, relation, geometry, ctx) {
  handles.append(
    svgElement('path', { d: `M ${geometry.start.x} ${geometry.start.y} L ${geometry.cp1.x} ${geometry.cp1.y}`, class: 'relation-guide' }),
    svgElement('path', { d: `M ${geometry.end.x} ${geometry.end.y} L ${geometry.cp2.x} ${geometry.cp2.y}`, class: 'relation-guide' })
  )
  // 線短的時候圓點會剛好蓋在字上：雙擊的第二下點到圓點，一樣是要改字。
  handles.addEventListener('dblclick', event => { event.stopPropagation(); ctx.featureHandlers.editRelation(relation.id) })
  for (const key of ['cp1', 'cp2']) {
    const point = geometry[key]
    const handle = svgElement('circle', { cx: point.x, cy: point.y, r: 7, class: 'relation-control', 'data-handle': key })
    handle.addEventListener('pointerdown', event => beginControlDrag(event, relation, key, geometry, ctx, group, handle))
    handles.append(handle)
  }
  for (const key of ['fromId', 'toId']) {
    const point = key === 'fromId' ? geometry.start : geometry.end
    const radius = relationHandleRadius(relationCapTypes(relation)[key === 'fromId' ? 'start' : 'end'], clamp(relation.style?.width, 1, 8, DEFAULT_STYLE.width))
    const handle = svgElement('circle', { cx: point.x, cy: point.y, r: radius, class: 'relation-endpoint', 'data-handle': key })
    handle.addEventListener('pointerdown', event => beginEndpointDrag(event, relation, key, geometry, ctx, group, handle))
    handles.append(handle)
  }
}

// 節點換側後第一次拖控制點：另一個控制點的偏移照畫面上的方向存回去。
function mirrored(relation, draggedKey, outer) {
  const other = draggedKey === 'cp1' ? 'cp2' : 'cp1'
  const point = normalizePoint(relation[other])
  return { outer, [other]: { x: -point.x, y: point.y } }
}

function repaintCaps(group, relation, geometry) {
  const caps = relationCapTypes(relation)
  const width = Number(group.querySelector('.relation-path')?.getAttribute('stroke-width'))
  group.querySelector('.relation-arrow')?.setAttribute('d', relationCap(caps.end, geometry, false, width))
  group.querySelector('.relation-tail')?.setAttribute('d', relationCap(caps.start, geometry, true, width))
}

function beginControlDrag(event, relation, key, geometry, ctx, group, handle) {
  // 右鍵是框選／右鍵選單的手勢，不得順便改文件
  if (event.button !== 0) return
  event.preventDefault()
  event.stopPropagation()
  const pointerId = event.pointerId
  let latest = geometry[key]
  let moved = false
  const move = moveEvent => {
    if (moveEvent.pointerId !== pointerId) return
    latest = ctx.viewport.screenToWorld(moveEvent.clientX, moveEvent.clientY)
    moved = true
    handle.setAttribute('cx', latest.x)
    handle.setAttribute('cy', latest.y)
    const cp1 = key === 'cp1' ? latest : geometry.cp1
    const cp2 = key === 'cp2' ? latest : geometry.cp2
    group.querySelector('.relation-path')?.setAttribute('d', `M ${geometry.start.x} ${geometry.start.y} C ${cp1.x} ${cp1.y}, ${cp2.x} ${cp2.y}, ${geometry.end.x} ${geometry.end.y}`)
    repaintCaps(group, relation, { ...geometry, cp1, cp2 })
  }
  const disposeEscape = cancelOnEscape(() => {
    cleanupPointer(move, end)
    swallowNextClick({ released: false })
    ctx.renderAll()
  })
  const end = endEvent => {
    if (endEvent.pointerId !== pointerId) return
    cleanupPointer(move, end)
    disposeEscape()
    if (endEvent.type === 'pointercancel') { ctx.renderAll(); return }
    if (!moved) return
    const base = key === 'cp1' ? geometry.baseCp1 : geometry.baseCp2
    ctx.manager.execute(updateRelationCommand(ctx.doc, relation.id, {
      [key]: { x: latest.x - base.x, y: latest.y - base.y },
      ...(geometry.outer && geometry.outer !== relation.outer ? mirrored(relation, key, geometry.outer) : {})
    }))
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', end)
}

function beginEndpointDrag(event, relation, key, geometry, ctx, group, handle) {
  if (event.button !== 0) return
  event.preventDefault()
  event.stopPropagation()
  const pointerId = event.pointerId
  let latest = key === 'fromId' ? geometry.start : geometry.end
  const move = moveEvent => {
    if (moveEvent.pointerId !== pointerId) return
    latest = ctx.viewport.screenToWorld(moveEvent.clientX, moveEvent.clientY)
    const start = key === 'fromId' ? latest : geometry.start
    const endPoint = key === 'toId' ? latest : geometry.end
    handle.setAttribute('cx', latest.x)
    handle.setAttribute('cy', latest.y)
    group.querySelector('.relation-path')?.setAttribute('d', `M ${start.x} ${start.y} C ${geometry.cp1.x} ${geometry.cp1.y}, ${geometry.cp2.x} ${geometry.cp2.y}, ${endPoint.x} ${endPoint.y}`)
    repaintCaps(group, relation, { ...geometry, start, end: endPoint })
  }
  const disposeEscape = cancelOnEscape(() => {
    cleanupPointer(move, end)
    swallowNextClick({ released: false })
    ctx.renderAll()
  })
  const end = endEvent => {
    if (endEvent.pointerId !== pointerId) return
    cleanupPointer(move, end)
    disposeEscape()
    if (endEvent.type === 'pointercancel') { ctx.renderAll(); return }
    const nodeElement = document.elementsFromPoint(endEvent.clientX, endEvent.clientY).find(element => element.classList?.contains('mind-node'))
    const targetId = nodeElement?.dataset.nodeId
    if (!targetId) { ctx.renderAll(); return }
    const otherId = key === 'fromId' ? relation.toId : relation.fromId
    if (targetId === otherId) { ctx.notify('關聯線兩端不能是同一節點'); ctx.renderAll(); return }
    ctx.manager.execute(updateRelationCommand(ctx.doc, relation.id, { [key]: targetId }, '重新吸附關聯線端點'))
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', end)
}

function collectSubtreeIds(root, ids) {
  const result = new Set()
  for (const id of ids) {
    const node = findNode(root, id)
    if (!node || node === root) continue
    const stack = [node]
    while (stack.length > 0) {
      const current = stack.pop()
      if (result.has(current.id)) continue
      result.add(current.id)
      for (const child of current.children || []) stack.push(child)
    }
  }
  return result
}

function collectRemoved(collection, predicate) {
  return (collection || []).map((item, index) => ({ item: structuredCloneSafe(item), index }))
    .filter(record => predicate(record.item))
}

function summaryTouchesDeletedNode(doc, summary, deletedIds, positions) {
  if (deletedIds.has(summary.parentId) || deletedIds.has(summary.startNodeId) || deletedIds.has(summary.endNodeId)) return true
  const parent = findNode(doc.root, summary.parentId)
  if (!parent) return false
  if (summary.startNodeId && summary.endNodeId) {
    return getSummaryNodes(summary, parent, doc.layout, positions).some(node => deletedIds.has(node.id))
  }
  if (!Number.isFinite(Number(summary.startIndex)) || !Number.isFinite(Number(summary.endIndex))) return false
  const start = Math.max(0, Number(summary.startIndex))
  const end = Math.min(parent.children.length - 1, Number(summary.endIndex))
  return parent.children.slice(start, end + 1).some(node => deletedIds.has(node.id))
}

function removeCaptured(collection, records) {
  const ids = new Set((records || []).map(record => record.item.id))
  for (let index = collection.length - 1; index >= 0; index -= 1) {
    if (ids.has(collection[index].id)) collection.splice(index, 1)
  }
}

function restoreCaptured(collection, records) {
  for (const record of records || []) {
    if (!collection.some(item => item.id === record.item.id)) {
      collection.splice(Math.min(record.index, collection.length), 0, structuredCloneSafe(record.item))
    }
  }
}

function collectionInsertCommand(doc, key, item, description, validate) {
  let index = null
  return {
    description,
    item,
    do: () => {
      if (!Array.isArray(doc[key])) doc[key] = []
      if (!validate(item) || doc[key].some(existing => existing.id === item.id)) return false
      if (index === null) index = doc[key].length
      doc[key].splice(Math.min(index, doc[key].length), 0, structuredCloneSafe(item))
      return true
    },
    undo: () => {
      const current = doc[key]?.findIndex(existing => existing.id === item.id) ?? -1
      if (current >= 0) doc[key].splice(current, 1)
    }
  }
}

function collectionRemoveCommand(doc, key, id, description) {
  let removed = null
  let index = -1
  return {
    description,
    do: () => {
      const current = doc[key]?.findIndex(item => item.id === id) ?? -1
      if (current < 0) return false
      if (!removed) { index = current; removed = structuredCloneSafe(doc[key][current]) }
      doc[key].splice(current, 1)
      return true
    },
    undo: () => {
      if (removed) doc[key].splice(Math.min(index, doc[key].length), 0, structuredCloneSafe(removed))
    }
  }
}

function normalizeRelationStyle(style = {}) {
  return {
    color: /^#[0-9a-f]{3,8}$/i.test(style.color || '') ? style.color : DEFAULT_STYLE.color,
    width: clamp(style.width, 1, 8, DEFAULT_STYLE.width),
    lineStyle: ['solid', 'dotted', 'dashed', 'dash-dot', 'long-dash'].includes(style.lineStyle) ? style.lineStyle : DEFAULT_STYLE.lineStyle
  }
}

function clamp(value, min, max, fallback) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback
}
function svgElement(name, attributes = {}) {
  const element = document.createElementNS(SVG_NS, name)
  Object.entries(attributes).forEach(([key, value]) => { if (value !== '') element.setAttribute(key, String(value)) })
  return element
}
function svgText(lines) {
  const text = svgElement('text', { 'text-anchor': 'middle', 'dominant-baseline': 'middle' })
  lines.forEach((line, index) => {
    const span = svgElement('tspan', { x: 0, y: (index - (lines.length - 1) / 2) * 16 + 1 })
    span.textContent = line
    text.append(span)
  })
  return text
}
function cleanupPointer(move, end) {
  window.removeEventListener('pointermove', move)
  window.removeEventListener('pointerup', end)
  window.removeEventListener('pointercancel', end)
}
function cssEscape(value) { return globalThis.CSS?.escape ? CSS.escape(value) : String(value).replace(/[^\w-]/g, '\\$&') }
