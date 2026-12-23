// B8：打字中別處把文件和排版換新了（同步收進來、另一個視窗），離開時不可以把畫面退回進打字時的舊排版
import test from 'node:test'
import assert from 'node:assert/strict'

import { initLiveSize } from '../js/editor/live-size.js'
import { layout } from '../js/editor/layout.js'

globalThis.window = { getSelection: () => null, setTimeout, clearTimeout, innerHeight: 800 }
globalThis.document = { querySelector: () => null }

const node = (id, text, children = []) => ({ id, text, children })

function setup() {
  const doc = { root: node('root', '中心', [node('a', '甲'), node('b', '乙')]), layout: 'mindmap-both' }
  const measureFn = item => ({ w: 40 + String(item.text).length * 10, h: 30 })
  let positions = layout(doc, measureFn)
  const element = { style: { cssText: '', width: '50px', height: '30px' }, dataset: { depth: '1' }, isConnected: true }
  const session = { id: 'a', nodeElement: element, textElement: {}, pendingStyle: {}, pendingMetadata: {} }
  const edit = { session, live: null, getLiveEdit: () => edit.live, positionToolbar: () => {} }
  const viewport = { getState: () => ({ panX: 0, panY: 0, zoom: 1 }), setPan: () => {} }
  const liveSize = initLiveSize({
    doc, edit, viewport, measureFn, svgLayer: null, nodesLayer: { closest: () => null }, canvas: null,
    getPositions: () => positions, setPositions: next => { positions = next }, revealMargin: () => ({})
  })
  const type = text => { edit.live = { id: 'a', text, richText: null, changed: true }; liveSize.update() }
  const leave = () => { edit.session = null; liveSize.finish() }
  // 別處改了同一張圖並重排
  const external = () => {
    doc.root.children[1].text = '乙被別處改成很長的一段字'
    doc.root.children.push(node('c', '新來的'))
    positions = layout(doc, measureFn)
    return positions
  }
  return { type, leave, external, positions: () => positions }
}

test('沒有別的變動：按 Esc 放回進打字時的排版', () => {
  const env = setup()
  const before = env.positions()
  env.type('打了很長很長的一段字')
  assert.ok(env.positions().get('a').w > before.get('a').w)
  env.leave()
  assert.equal(env.positions(), before)
})

test('打字中別處重排過：按 Esc 不退回舊排版', () => {
  const env = setup()
  env.type('打了很長很長的一段字')
  const fresh = env.external()
  env.leave()
  assert.equal(env.positions(), fresh)
  assert.ok(env.positions().get('c'), '別處新加的節點要留著')
})

test('打字中別處重排過、之後又打字：以新的排版為底', () => {
  const env = setup()
  env.type('打了很長很長的一段字')
  const fresh = env.external()
  env.type('打了很長很長的一段字再多幾個')
  assert.ok(env.positions().get('c'))
  assert.equal(env.positions().get('b').w, fresh.get('b').w)
  env.leave()
  assert.equal(env.positions(), fresh)
})
