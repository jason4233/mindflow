// B8：自動版本的分支排法——同一毫秒建立又還原不拿錯、紀錄壞掉不整個拋錯也不清掉現在的排法
import test from 'node:test'
import assert from 'node:assert/strict'

import { logStructures, structuresAt, logStamp } from '../js/editor/gamma-state.js'

const AT = '2026-12-23T08:00:00.000Z'

test('同一毫秒先存版本、再換排法：版本拿到換之前那一套', () => {
  const log = logStructures([{ at: '2026-12-23T07:00:00.000Z', structures: { a: 'org' } }], { a: 'mindmap-right' }, logStamp(Date.parse(AT)))
  assert.deepEqual(structuresAt(log, AT), { a: 'org' })
})

test('紀錄壞掉當作沒有', () => {
  for (const log of [[null], [{}], 'x', [{ at: AT }], [{ at: AT, structures: null }], [{ at: AT, structures: ['org'] }], [{ at: AT, structures: { a: 5 } }], [{ at: AT, structures: { a: 'no-such-layout' } }]]) {
    assert.equal(structuresAt(log, AT), null, JSON.stringify(log))
  }
})

test('壞紀錄之後照樣能記新的', () => {
  const log = logStructures([null, { at: AT, structures: 7 }], { a: 'org' }, AT)
  assert.deepEqual(structuresAt(log, AT), { a: 'org' })
})

test('排法值不是字串的整筆當作沒有，不丟例外', () => {
  for (const value of [['org'], { toString: 3 }, 0, null, true]) {
    assert.equal(structuresAt([{ at: AT, structures: { a: value } }], AT), null, JSON.stringify(value))
  }
})

test('沒有任何局部排法的紀錄是有效的', () => {
  assert.deepEqual(structuresAt([{ at: AT, structures: {} }], AT), {})
})
