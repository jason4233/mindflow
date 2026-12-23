import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createExportDownloadHandler, probeFolder } from '../export-download.mjs'

const folder = async t => { const dir = await mkdtemp(join(tmpdir(), 'mf-dl-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir }

function item(name) {
  const state = { path: '', dialog: null, done: null }
  return { state, getFilename: () => name, setSavePath: path => { state.path = path }, getSavePath: () => state.path, setSaveDialogOptions: options => { state.dialog = options }, once: (_name, fn) => { state.done = fn } }
}

test('寫完才回報；同名加 (2) 並回實際檔名', async t => {
  const directory = await folder(t)
  await writeFile(join(directory, '圖.pdf'), '舊的')
  const reports = []
  const handler = createExportDownloadHandler({ downloads: () => directory, documents: () => directory, report: value => reports.push(value) })
  const download = item('圖.pdf')
  handler({}, download)
  assert.equal(reports.length, 0, '還沒寫完不能回報')
  download.state.done({}, 'completed')
  assert.deepEqual([reports[0].ok, reports[0].name], [true, '圖 (2).pdf'])
})

test('下載資料夾寫不進去：講原因、跳另存視窗；取消與中斷都不算成功', async t => {
  const directory = await folder(t)
  assert.equal(probeFolder(join(directory, '沒有這個')), '資料夾不存在')
  const reports = []
  const handler = createExportDownloadHandler({ downloads: () => join(directory, '沒有這個'), documents: () => directory, report: value => reports.push(value) })
  const first = item('a.txt')
  handler({}, first)
  assert.equal(first.state.path, '')
  assert.match(first.state.dialog.title, /資料夾不存在/u)
  first.state.done({}, 'cancelled')
  assert.equal(reports[0].ok, false)
  assert.match(reports[0].reason, /資料夾不存在/u)

  const good = createExportDownloadHandler({ downloads: () => directory, documents: () => directory, report: value => reports.push(value) })
  const broken = item('b.txt')
  good({}, broken)
  broken.state.done({}, 'interrupted')
  assert.equal(reports[1].ok, false)
  const again = item('b.txt')
  good({}, again)
  assert.match(again.state.dialog.title, /中斷/u, '下一次讓他自己選')
})

test('同名兩筆還沒落地時不會拿到同一個路徑；回報帶下載網址', async t => {
  const directory = await folder(t)
  const reports = []
  const handler = createExportDownloadHandler({ downloads: () => directory, documents: () => directory, report: value => reports.push(value) })
  const first = { ...item('a.txt'), getURL: () => 'blob:1' }
  const second = { ...item('a.txt'), getURL: () => 'blob:2' }
  handler({}, first)
  handler({}, second)
  assert.notEqual(first.state.path, second.state.path)
  second.state.done({}, 'completed')
  assert.equal(reports[0].url, 'blob:2')
  first.state.done({}, 'completed')
  const third = { ...item('a.txt'), getURL: () => 'blob:3' }
  handler({}, third)
  assert.equal(third.state.path, first.state.path, '寫完就放掉保留的名字（這裡沒有真的檔案）')
})
