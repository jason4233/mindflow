import assert from 'node:assert/strict'
import test from 'node:test'

const items = new Map()
globalThis.localStorage = {
  get length() { return items.size },
  key: index => [...items.keys()][index] ?? null,
  getItem: key => items.get(key) ?? null,
  setItem: (key, value) => { items.set(key, String(value)) },
  removeItem: key => { items.delete(key) }
}
const { createDocument, listTrashedDocuments, listDocuments } = await import('../js/store.js')
const { documentActions } = await import('../js/document-actions.mjs')

test('文件已經不在清單裡：每個動作都回「沒有做」，畫面才不會說做好了', async () => {
  for (const act of [
    () => documentActions.trash('gone'),
    () => documentActions.restore('gone'),
    () => documentActions.deleteForever('gone'),
    () => documentActions.favorite('gone', true),
    () => documentActions.rename('gone', '新名字'),
    () => documentActions.duplicate('gone')
  ]) assert.ok(!await act())
})

test('文件在：移到回收筒、還原、收藏、改名、副本都照做', async () => {
  const { id } = createDocument()
  await documentActions.trash(id)
  assert.equal(listTrashedDocuments().some(meta => meta.id === id), true)
  await documentActions.restore(id)
  await documentActions.favorite(id, true)
  await documentActions.favorite(id, false)
  await documentActions.rename(id, '新名字')
  assert.equal(listDocuments().find(meta => meta.id === id).title, '新名字')
  await documentActions.duplicate(id)
  assert.equal(listDocuments().length, 2)
  await documentActions.trash(id)
  await documentActions.deleteForever(id)
  assert.equal(listTrashedDocuments().length, 0)
})
