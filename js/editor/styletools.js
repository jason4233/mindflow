/**
 * 6B 樣式小工具：清除樣式、只選取就能改字級與對齊、整張圖換字型。
 */
import { registerAction, runAction } from './actions.js'
import { NODE_STYLE_KEYS, indexNodes, structuredCloneSafe, walkNodes } from './model.js'
import { getNodeAppearance, getScopedSpacing, getTheme, withScopedSpacing } from './themes.js'
import { registerOverlay } from './render.js'

// 節點裡的局部格式會蓋過節點樣式，改整個節點時要一起拿掉。
const INLINE = Object.freeze({
  fontFamily: [/\sface\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/giu, /font-family\s*:(&quot;|[^;"])*;?/giu],
  fontSize: [/\ssize\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/giu, /font-size\s*:[^;"]*;?/giu],
  align: [/\salign\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/giu, /text-align\s*:[^;"]*;?/giu]
})
// 引號裡的 > 不算標籤結尾
const TAG = /<[a-z](?:"[^"]*"|'[^']*'|[^'">])*>/giu

/** 多個節點一次改，算一步復原。change(node) 直接改 node.style／node.richText。 */
export function restyleCommand(doc, ids, description, change) {
  let records = null
  const write = which => {
    const index = indexNodes(doc.root)
    for (const record of records) {
      const node = index.get(record.id)?.node
      if (!node) continue
      node.style = structuredCloneSafe(record[which].style)
      if (record[which].richText === undefined) delete node.richText
      else node.richText = record[which].richText
    }
    return records.length > 0
  }
  return {
    description,
    affectedIds: ids.slice(),
    do() {
      if (!records) {
        const index = indexNodes(doc.root)
        records = ids.map(id => index.get(id)?.node).filter(Boolean).map(node => {
          const before = { style: structuredCloneSafe(node.style || {}), richText: node.richText }
          const draft = { style: structuredCloneSafe(before.style), richText: before.richText }
          change(draft)
          return JSON.stringify(draft) === JSON.stringify(before) ? null : { id: node.id, before, after: draft }
        }).filter(Boolean)
      }
      return write('after')
    },
    undo() { write('before') }
  }
}

/** 回到主題原樣：外觀和局部格式都拿掉；手動位置、局部結構、子樹間距不算樣式，留著。 */
export function clearNodeStyle(node) {
  const spacing = getScopedSpacing(node)
  for (const key of NODE_STYLE_KEYS) delete node.style[key]
  if (spacing) node.style.lineStyle = withScopedSpacing('inherit', spacing)
  if (node.richText) node.richText = null
}

export function setNodeText(node, key, value) {
  node.style[key] = value
  // 只改標籤本身：內文裡剛好寫著 font-size: 之類的字不能被當成格式刪掉
  if (node.richText) node.richText = node.richText.replace(TAG, tag => INLINE[key].reduce((out, pattern) => out.replace(pattern, ''), tag))
}

export function initializeStyleTools(ctx) {
  const run = (ids, description, change) => ids.length > 0 && ctx.manager.execute(restyleCommand(ctx.doc, ids, description, change))
  const selected = () => ctx.selection.getSelectedIds()
  const everyId = () => {
    const ids = []
    walkNodes(ctx.doc.root, node => ids.push(node.id))
    return ids
  }
  registerAction('clearStyle', () => {
    if (selected().length === 0) { ctx.notify?.('請先選取節點'); return false }
    return run(selected(), '清除樣式', clearNodeStyle)
  })
  registerAction('setSelectionText', (key, value) => run(selected(), '設定文字', node => setNodeText(node, key, value)))
  registerAction('setMapFont', value => run(everyId(), '整張圖換字型', node => setNodeText(node, 'fontFamily', value)))
  mountSection(ctx)
}

function mountSection(ctx) {
  const view = globalThis.document?.querySelector('[data-panel-view="style"]')
  const source = globalThis.document?.querySelector('#text-font-family')
  const sizes = globalThis.document?.querySelector('#text-font-size')
  if (!view || !source || !sizes) return
  const fonts = source.innerHTML
  const section = document.createElement('section')
  section.className = 'panel-section text-section'
  section.dataset.nodeStyle = ''
  section.innerHTML = `
    <h3>文字</h3>
    <div class="control-row"><label>字級</label><select data-node-size aria-label="選取節點的字級"><option value="" hidden></option>${sizes.innerHTML.replace(/ selected(="")?/gu, '')}</select></div>
    <div class="control-row"><label>對齊</label><div class="text-align-row">
      <button type="button" data-node-align="left">靠左</button><button type="button" data-node-align="center">置中</button><button type="button" data-node-align="right">靠右</button>
    </div></div>
    <div class="control-row"><label>整張圖字型</label><select data-map-font aria-label="整張圖的字型"><option value="" hidden>選一個</option>${fonts}</select></div>
    <div class="text-align-row"><button type="button" data-clear-style title="Ctrl+Alt+0">清除樣式</button></div>`
  // 排在「形狀」後面：最常用的形狀、填色位置不動。
  const shape = view.querySelector('.shape-grid')?.closest('.panel-section')
  if (shape) shape.after(section)
  else view.append(section)
  const size = section.querySelector('[data-node-size]')
  const font = section.querySelector('[data-map-font]')
  size.addEventListener('change', () => runAction('setSelectionText', 'fontSize', Number(size.value)))
  font.addEventListener('change', () => {
    runAction('setMapFont', font.value)
    font.value = ''
  })
  section.querySelectorAll('[data-node-align]').forEach(button => button.addEventListener('click', () => runAction('setSelectionText', 'align', button.dataset.nodeAlign)))
  section.querySelector('[data-clear-style]').addEventListener('click', () => runAction('clearStyle'))
  // 顯示現在的字級；多選又不一樣大才空白
  const showSize = () => {
    if (ctx.sidepanel?.panel?.classList.contains('is-collapsed')) return
    const ids = ctx.selection.getSelectedIds()
    const index = ids.length ? indexNodes(ctx.doc.root) : null
    const theme = getTheme(ctx.doc.themeId)
    const found = new Set(ids.map(id => index.get(id)).filter(Boolean)
      .map(entry => String(getNodeAppearance(entry.node, entry.semanticDepth, theme).fontSize)))
    const value = found.size === 1 ? [...found][0] : ''
    // 主題自己的字級不一定在清單裡（例：17）
    if (value && !Array.from(size.options).some(option => option.value === value)) {
      const option = new Option(value, value)
      option.hidden = true
      size.append(option)
    }
    size.value = value
  }
  window.addEventListener('mindflow:selectionchange', showSize)
  window.addEventListener('mindflow:panelopen', showSize)
  registerOverlay(showSize)
}
