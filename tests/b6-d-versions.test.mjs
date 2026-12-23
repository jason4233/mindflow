// B309：自己取名的版本，自動版本怎麼清都不會清到它。
import assert from 'node:assert/strict'
import test from 'node:test'
import { createDefaultDoc } from '../js/editor/model.js'

const data = new Map()
const storage = {
  get length() { return data.size },
  key: index => [...data.keys()][index] ?? null,
  getItem: key => (data.has(key) ? data.get(key) : null),
  setItem: (key, value) => void data.set(key, String(value)),
  removeItem: key => void data.delete(key)
}
globalThis.localStorage = storage
const store = await import('../js/store.js')
const named = await import('../js/editor/named-versions.mjs')

test('自動版本超過 30 個被清舊的，自己取名的還在', () => {
  const doc = createDefaultDoc()
  const { version } = named.saveNamedVersion(doc, '  定稿  ')
  assert.equal(version.name, '定稿')
  for (let index = 0; index < store.SNAPSHOT_LIMIT + 5; index += 1) store.createDocumentSnapshot(doc)
  assert.equal(store.listDocumentSnapshots(doc.id).length, store.SNAPSHOT_LIMIT)
  assert.deepEqual(named.listNamedVersions(doc.id).map(item => item.name), ['定稿'])
})

test('最多 10 個，滿了不存、舊的不被擠掉；空間不夠也不動原本的', () => {
  const doc = createDefaultDoc()
  for (let index = 0; index < named.NAMED_LIMIT; index += 1) assert.ok(named.saveNamedVersion(doc, `v${index}`).ok)
  assert.equal(named.saveNamedVersion(doc, '多的').reason, 'full')
  assert.equal(named.listNamedVersions(doc.id)[0].name, 'v0')
  named.removeNamedVersion(doc.id, named.listNamedVersions(doc.id)[0].id)
  const full = { getItem: key => storage.getItem(key), setItem() { throw new Error('quota') }, removeItem() {} }
  assert.equal(named.saveNamedVersion(doc, '新的', full).reason, 'storage')
  assert.equal(named.listNamedVersions(doc.id).length, named.NAMED_LIMIT - 1)
})

test('文件永久刪除時，自己取名的版本一起清掉；只移到回收筒的還在', () => {
  const doc = store.createDocument()
  assert.ok(named.saveNamedVersion(doc, '定稿').ok)
  store.trashDocument(doc.id)
  assert.equal(named.listNamedVersions(doc.id).length, 1)
  assert.equal(store.permanentlyDeleteDocument(doc.id), true)
  assert.equal(storage.getItem(`mindflow.named.${doc.id}`), null)
})

test('沒打名字給預設名；壞掉的紀錄讀成空清單', () => {
  const doc = createDefaultDoc()
  assert.equal(named.saveNamedVersion(doc, '   ').version.name, '未命名版本')
  storage.setItem(`mindflow.named.${doc.id}`, '{壞')
  assert.deepEqual(named.listNamedVersions(doc.id), [])
})

test('存完剩不到 50 萬字就不存，原本的版本不動、不留佔位', () => {
  const FULL = 5 * 1024 * 1024
  const doc = createDefaultDoc()
  const map = new Map()
  const used = () => [...map].reduce((sum, [key, value]) => sum + key.length + value.length, 0)
  const limited = {
    get length() { return map.size },
    key: index => [...map.keys()][index],
    getItem: key => map.get(key) ?? null,
    removeItem: key => void map.delete(key),
    setItem(key, value) {
      if (used() - (map.has(key) ? key.length + map.get(key).length : 0) + key.length + value.length > FULL) throw new Error('quota')
      map.set(key, value)
    }
  }
  const fillTo = room => { map.delete('other'); map.set('other', 'x'.repeat(FULL - used() - room - 'other'.length)) }
  assert.ok(named.saveNamedVersion(doc, '第一個', limited).ok)
  const one = map.get(`mindflow.named.${doc.id}`).length
  fillTo(named.NAMED_ROOM + one - 100) // 版本本身放得下，剩下的不夠 50 萬
  const before = [...map]
  assert.equal(named.saveNamedVersion(doc, '第二個', limited).reason, 'storage')
  assert.deepEqual([...map], before)
  fillTo(named.NAMED_ROOM + one + 100)
  assert.ok(named.saveNamedVersion(doc, '第二個', limited).ok)
  assert.ok(FULL - used() >= named.NAMED_ROOM)
  assert.deepEqual([...map.keys()].sort(), [`mindflow.named.${doc.id}`, 'other'])
  // 第一次存就不夠：整個 key 都不留
  const fresh = createDefaultDoc()
  fillTo(5000)
  assert.equal(named.saveNamedVersion(fresh, 'x', limited).reason, 'storage')
  assert.equal(map.has(`mindflow.named.${fresh.id}`), false)
})
