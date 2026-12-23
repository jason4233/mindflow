// 外審第 1 輪第 9、10 條：首頁講的話（第 11、12 條是「匯出全部」，這一版拿掉了）
import assert from 'node:assert/strict'
import test from 'node:test'

const items = new Map()
let failOn = null
const local = {
  get length() { return items.size },
  key: index => [...items.keys()][index] ?? null,
  getItem: key => items.get(key) ?? null,
  setItem: (key, value) => {
    if (failOn?.(key)) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' })
    items.set(key, String(value))
  },
  removeItem: key => { items.delete(key) }
}
globalThis.localStorage = local
const store = await import('../js/store.js')
const actions = await import('../js/document-actions.mjs')

const { documentActions } = actions
const reset = () => { items.clear(); failOn = null }
const make = () => store.createDocument().id
const dropBody = id => items.delete(`mindflow.doc.${id}`)
const thrown = async act => { try { await act() } catch (error) { return error } assert.fail('應該要丟例外') }

// ── 第 9 條：照正式版看回傳值，沒有做就不說做好了 ──
const INDEX = 'mindflow.docs.index'
const editIndex = act => { const index = JSON.parse(items.get(INDEX)); act(index); items.set(INDEX, JSON.stringify(index)) }

test('9 沒有做的動作：回傳不是真的、儲存內容一個字都沒變，畫面就不會說做好了', async () => {
  const cases = {
    '內容不在：建立副本': [id => dropBody(id), id => documentActions.duplicate(id)],
    '內容不在：改名': [id => dropBody(id), id => documentActions.rename(id, '新名')],
    '內容是空字串：建立副本': [id => items.set(`mindflow.doc.${id}`, ''), id => documentActions.duplicate(id)],
    '已經還原過：還原': [() => {}, id => documentActions.restore(id)],
    '不在回收筒：永久刪除': [() => {}, id => documentActions.deleteForever(id)],
    '清單沒有這一列：移到回收筒': [() => editIndex(index => { index.docs = [] }), id => documentActions.trash(id)],
    '清單沒有這一列：加入收藏': [() => editIndex(index => { index.docs = [] }), id => documentActions.favorite(id, true)],
    '清單沒有這一列：取消收藏': [() => editIndex(index => { index.docs = [] }), id => documentActions.favorite(id, false)]
  }
  for (const [name, [damage, act]] of Object.entries(cases)) {
    reset()
    const a = make()
    damage(a)
    const before = JSON.stringify([...items])
    assert.ok(!await act(a), name)
    // 收藏會把目錄原樣重寫一次，內容要一樣
    assert.equal(JSON.stringify([...items]), before, name)
  }
})

test('9 真的做了的動作：儲存內容真的變了才回真的；兩邊都列著的、回收筒裡主檔是空字串的也一樣', async () => {
  reset()
  const a = make()
  editIndex(index => { index.trash.push({ ...index.docs[0], deletedAt: '2026-12-01T00:00:00Z' }) })
  assert.ok(await documentActions.trash(a))
  assert.equal(store.listDocuments().length, 0)
  reset()
  const b = make()
  assert.ok(await documentActions.trash(b))
  items.set(`mindflow.doc.${b}`, '')
  assert.ok(await documentActions.restore(b))
  assert.deepEqual(store.listDocuments().map(({ id }) => id), [b])
  assert.ok(await documentActions.favorite(b, true))
  assert.ok(await documentActions.favorite(b, false))
  assert.equal(store.getDocumentMeta(b).favorite, false)
})

test('9 批次和批次復原：數字只算真的做到的', async () => {
  reset()
  const [a, b, c] = [make(), make(), make()]
  editIndex(index => { index.docs = index.docs.filter(({ id }) => id !== b) })
  const trash = await actions.runBatch([a, b, c], documentActions.trash)
  assert.deepEqual(trash.finished, [a, c])
  assert.equal(actions.batchText('移到回收筒', trash, n => `已把 ${n} 份文件移到回收筒。`), '已把 2 份文件移到回收筒。有 1 份沒有動。')
  await documentActions.deleteForever(c)
  const undo = await actions.runBatch(trash.finished, documentActions.restore)
  assert.equal(actions.batchText('還原', undo, n => `已還原 ${n} 份文件。`), '已還原 1 份文件。有 1 份沒有動。')
  const none = actions.batchText('還原', await actions.runBatch([c], documentActions.restore), n => `已還原 ${n} 份文件。`)
  assert.equal(none, '有 1 份沒有動。')
})

// ── 第 10 條 ──
test('10 只寫目錄的動作寫不進去：說文件沒有變，而且真的沒變', async () => {
  reset()
  const a = make()
  const before = [...items]
  failOn = key => key === 'mindflow.docs.index'
  const text = actions.failureText('移到回收筒', await thrown(() => documentActions.trash(a)))
  assert.match(text, /空間滿了，文件沒有變/u)
  assert.deepEqual([...items], before)
})

test('10 改名、永久刪除、副本寫到一半：不保證原樣', async () => {
  for (const [name, setup, act] of [
    ['改名', async () => {}, id => documentActions.rename(id, '新名')],
    ['永久刪除', id => documentActions.trash(id), id => documentActions.deleteForever(id)],
    ['建立副本', async () => {}, id => documentActions.duplicate(id)]
  ]) {
    reset()
    const a = make()
    await setup(a)
    const before = JSON.stringify([...items])
    failOn = key => key === 'mindflow.docs.index'
    const text = actions.failureText(name, await thrown(() => act(a)))
    assert.notEqual(JSON.stringify([...items]), before, '這個情境應該已經寫了一半')
    assert.equal(text, `${name}做到一半：這台裝置的空間滿了。可能已經做好了，請看一下清單。`)
  }
})

test('10 批次停在第 2 份：它和後面的都說沒有動', async () => {
  reset()
  const ids = [make(), make(), make()]
  let writes = 0
  failOn = key => key === 'mindflow.docs.index' && ++writes > 1
  const result = await actions.runBatch(ids, documentActions.trash)
  const text = actions.batchText('移到回收筒', result, n => `已把 ${n} 份文件移到回收筒。`)
  assert.equal(text, '只移到回收筒 1 份；剩下的 2 份沒有動（這台裝置的空間滿了）。')
})
