"""瀏覽器測試共用：造假資料、讀回「正本」。同一支測試在兩種樹都能跑。

有本機日誌的樹：從文件庫存進去、等真的寫完；讀的時候等寫完，再直接讀日誌（IndexedDB）裡那一份。
沒有日誌的舊樹：文件庫本來就直接寫 localStorage，讀也讀 localStorage。
seed／wipe 要在開著同一個來源的頁面上叫；seed 請在首頁叫，才不會跟開著的編輯器搶著寫。
"""

SEED = """async doc => {
  const store = await import('/js/store.js')
  if (store.storageStatus && store.storageStatus().mode !== 'journal') throw new Error('日誌沒有打開')
  if (store.loadDocument(doc.id) === null) store.saveDocument(doc, { allowCreate: true })
  else store.saveDocument(doc)
  if (store.flushStorage && !await store.flushStorage()) throw new Error('假資料沒有寫進去')
}"""

READ = """async id => {
  const store = await import('/js/store.js')
  if (!store.whenDurable) return JSON.parse(localStorage.getItem(`mindflow.doc.${id}`))
  if (!await store.whenDurable()) throw new Error('存檔沒有寫進磁碟')
  const done = request => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error) })
  const database = await done(indexedDB.open('mindflow-journal'))
  try {
    const record = await done(database.transaction('docs').objectStore('docs').get(id))
    return record?.raw ? JSON.parse(record.raw) : null
  } finally {
    database.close()
  }
}"""

WIPE = """async () => {
  localStorage.clear()
  for (const { name } of await indexedDB.databases()) {
    await new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name)
      request.onsuccess = resolve
      request.onerror = () => reject(request.error)
      request.onblocked = () => reject(new Error(`${name} 還有頁面開著，清不掉`))
    })
  }
}"""


def seed(page, doc):
    page.evaluate(SEED, doc)


def read(page, doc_id):
    return page.evaluate(READ, doc_id)


def wipe(page, base):
    """整個清乾淨再回首頁。先到一個不載入程式的位址，資料庫才沒有人開著。"""
    page.goto(base + '/css/base.css')
    page.evaluate(WIPE)
    page.goto(base + '/index.html')
