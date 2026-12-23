import assert from 'node:assert/strict'
import test from 'node:test'
import { documentToSvg } from '../js/io/export.js'
import { createFormulaToken, replaceFormula } from '../js/editor/formula.js'
import { planPdfPage, planRasterScale } from '../js/editor/native-export.js'
import { createDefaultDoc, createNode } from '../js/editor/model.js'

const doc = children => createDefaultDoc({ root: createNode('中心', { id: 'root', children }) })
const box = (x, y, w = 100, h = 37) => ({ x, y, w, h })

test('匯出：有畫面快照的節點照快照畫，超出節點框的部分也算進畫布', () => {
  const map = doc([createNode('貼紙', { id: 'a', icons: ['priority:1'] })])
  const positions = new Map([['root', box(0, 0)], ['a', box(200, 0)]])
  const painted = new Map([['a', { markup: '<image href="data:image/png;base64,AA"/>', box: { minX: 200, minY: -40, maxX: 340, maxY: 37 } }]])
  const svg = documentToSvg(map, { positions, painted, margin: 0 })
  assert.match(svg, /<g data-node-id="a">.*<image href="data:image\/png;base64,AA"\/><\/g>/u)
  assert.ok(!svg.includes('P1'))
  assert.match(svg, /^<svg[^>]*width="340" height="77"/u)
})

test('匯出：浮水印開著才畫', () => {
  const map = doc([])
  assert.ok(!documentToSvg(map).includes('data-watermark'))
  map.canvas.watermark = { enabled: true, text: '勿轉傳', color: '#000000', rotation: 'left', opacity: 20, size: 18 }
  assert.match(documentToSvg(map), /勿轉傳<\/text><\/pattern>.*data-watermark/u)
})

test('匯出：畫面座標缺節點（剛新增還沒重畫）就重排，不漏節點', () => {
  const map = doc([createNode('舊', { id: 'a' }), createNode('新', { id: 'b' })])
  const svg = documentToSvg(map, { positions: new Map([['root', box(0, 0)], ['a', box(200, 0)]]) })
  assert.ok(svg.includes('data-node-id="b"'))
})

test('匯出：窄節點照節點寬度折行，每行都不超過框寬', () => {
  const map = doc([createNode('一二三四五六七八九十甲乙丙丁戊己', { id: 'a' })])
  const svg = documentToSvg(map, { positions: new Map([['root', box(0, 0)], ['a', box(200, 0, 80, 140)]]) })
  const group = svg.match(/<g data-node-id="a">.*?<\/g>/u)[0]
  const size = Number(group.match(/<text[^>]*font-size="([\d.]+)"/u)[1])
  const lines = Array.from(group.matchAll(/<tspan[^>]*>([^<]*)<\/tspan>/gu), match => match[1])
  assert.ok(lines.length >= 3, String(lines.length))
  for (const line of lines) assert.ok(line.length * size <= 80, `超框：${line}`)
})

test('PDF：A4 依圖的比例選直橫、滿版留 10 mm；另一種頁面等於整張圖', () => {
  const wide = planPdfPage(2000, 800, 'a4')
  assert.deepEqual([wide.width, wide.height], [841.89, 595.28])
  assert.ok(Math.abs(wide.draw.x - 28.35) < 0.1 && Math.abs(wide.draw.w + 2 * 28.35 - 841.89) < 0.1)
  const tall = planPdfPage(400, 1600, 'a4')
  assert.deepEqual([tall.width, tall.height], [595.28, 841.89])
  assert.ok(Math.abs(tall.draw.y - 28.35) < 0.1)
  assert.deepEqual(planPdfPage(1000, 500, 'fit').draw, { x: 0, y: 0, w: 750, h: 375 })
})

test('很長的圖自動降倍率，不超過瀏覽器畫布', () => {
  const scale = planRasterScale(577, 42027, 2, { pixels: 64_000_000, side: 32000 })
  assert.ok(42027 * scale <= 32000)
})

test('改公式只換指定那一個', () => {
  const source = `A ${createFormulaToken('x')} B ${createFormulaToken('y')}`
  assert.equal(replaceFormula(source, 1, createFormulaToken('z')), `A ${createFormulaToken('x')} B ${createFormulaToken('z')}`)
})
