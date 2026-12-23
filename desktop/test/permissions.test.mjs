import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import { isPermissionAllowed } from '../permissions.mjs'
import { APP_SCHEME } from '../protocol.mjs'

const own = `${APP_SCHEME}://app/editor.html?id=1`

test('只有 MindFlow 主視窗自己的主畫面可以讀寫剪貼簿，其他一律拒絕', () => {
  const ok = { permission: 'clipboard-read', requestingUrl: own, isMainFrame: true, isMainWindow: true }
  assert.equal(isPermissionAllowed(ok), true)
  assert.equal(isPermissionAllowed({ ...ok, permission: 'clipboard-sanitized-write' }), true)
  for (const permission of ['media', 'geolocation', 'notifications', 'openExternal', 'fullscreen', undefined]) {
    assert.equal(isPermissionAllowed({ ...ok, permission }), false, String(permission))
  }
  for (const requestingUrl of ['https://example.com/', `https://${APP_SCHEME}/`, `${APP_SCHEME}://other/editor.html`, 'file:///C:/x.html', '', undefined]) {
    assert.equal(isPermissionAllowed({ ...ok, requestingUrl }), false, String(requestingUrl))
  }
  for (const isMainFrame of [false, undefined]) assert.equal(isPermissionAllowed({ ...ok, isMainFrame }), false)
  for (const isMainWindow of [false, undefined]) assert.equal(isPermissionAllowed({ ...ok, isMainWindow }), false)
})

test('打包清單有帶到 permissions.mjs', async () => {
  const { build } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  assert.ok(build.files.includes('permissions.mjs'))
})
