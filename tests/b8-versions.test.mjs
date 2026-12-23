// B8：版本裡記的分支排法壞掉時當作沒有，不拋錯也不清掉現在的排法
import test from 'node:test'
import assert from 'node:assert/strict'

import { isStructures } from '../js/editor/gamma-state.js'

test('壞掉的排法紀錄當作沒有', () => {
  for (const value of [null, 7, 'x', true, ['org'], { a: 5 }, { a: ['org'] }, { a: { toString: 3 } }, { a: 'no-such-layout' }]) {
    assert.equal(isStructures(value), false, JSON.stringify(value))
  }
})

test('沒有單獨設過、或都認得的，是有效的紀錄', () => {
  assert.equal(isStructures({}), true)
  assert.equal(isStructures({ a: 'org' }), true)
})
