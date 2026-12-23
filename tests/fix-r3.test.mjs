// 外審第 2 輪第 11 條：匯入說明不保證每一種都有帶進來。
// 第 1～6 條在 tests/e2e/b4/review_r1.py 的 p1～p6；第 7、8 條改回正式版的做法，在 fix-r1-d.test.mjs；第 9、10 條是「匯出全部」，這一版拿掉了。
import assert from 'node:assert/strict'
import test from 'node:test'

import { IMPORT_PROMISE } from '../js/editor/importreport.js'

test('11 匯入說明不保證每一種都有帶進來', () => {
  assert.doesNotMatch(IMPORT_PROMISE, /^已帶進來/u)
  assert.match(IMPORT_PROMISE, /認得出來的都帶進來了/u)
})
