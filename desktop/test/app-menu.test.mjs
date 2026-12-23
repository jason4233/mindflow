import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { buildMenuTemplate } from '../app-menu.mjs'

const items = template => template.flatMap(menu => menu.submenu).filter(item => item.role)

test('安裝版選單只有文字編輯：沒有重新載入、關閉、最小化、開發工具', () => {
  const roles = items(buildMenuTemplate({ isPackaged: true })).map(item => item.role)
  assert.deepEqual(roles, ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'])
})

test('開發模式保留開發工具', () => {
  assert.ok(items(buildMenuTemplate({ isPackaged: false })).some(item => item.role === 'toggleDevTools'))
})

test('主程式有套用選單，打包清單有帶到選單模組', () => {
  assert.match(readFileSync(new URL('../main.mjs', import.meta.url), 'utf8'), /Menu\.setApplicationMenu\(Menu\.buildFromTemplate\(buildMenuTemplate/)
  assert.ok(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).build.files.includes('app-menu.mjs'))
})
