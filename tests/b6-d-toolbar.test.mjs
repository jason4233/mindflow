// M-031：沒做好的「評論」不放；A214：分享走匯出那一套。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

test('插入選單和更多選單裡沒有評論', () => {
  assert.doesNotMatch(read('js/editor/attachments.js'), /'comment'/)
  assert.doesNotMatch(read('js/editor/shortcuthelp.js'), /評論|data-comment/)
})

test('分享有自己的實作（不再是即將推出），產生檔案走匯出的流程', () => {
  const source = read('js/editor/exportdialog.js')
  assert.match(source, /registerAction\('share'/)
  assert.equal(source.match(/await exportSelectedFormat\(/g).length, 1)
})

test('沒有評論快捷鍵，更多選單沒有「即將推出」', () => {
  assert.doesNotMatch(read('js/editor/keyboard.js'), /insertComment/)
  assert.doesNotMatch(read('js/editor/shortcuthelp.js'), /即將推出|團隊協作/)
})
