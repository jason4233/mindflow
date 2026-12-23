/**
 * 空的手機從備份檔整份放回來：文件編號、回收筒、收藏、自己取名的版本、單獨設過的排法、主題都照原樣，不當副本加入。
 * 自動留的歷史版本不帶：帶了就占掉大半空間，他接著打的字會比較早存不進去。跟以副本加入時一樣，每一份當場留一個版本。
 * 換手機、或移除 App 再裝新的時候用。這台有任何一份文件（回收筒裡的也算）就不走這裡。
 *
 * 一口氣放進 localStorage，放不下就一個都不動。localStorage 要過幾秒到一兩分鐘才真的到磁碟，所以剛裝好的手機放好馬上存一份自動備份：
 * 這時候 App 被關掉，下次打開不是整份都在、就是跟平常資料不見時一樣從自動備份救回來，不然就還是空的，同一個檔再選一次。
 * 這裡不另外記「放到哪裡」，也不在之後補放：補放會跟他後來改的、刪的打架。
 */
import { DOCUMENT_INDEX_KEY, DOCUMENT_KEY_PREFIX } from './backup-rules.mjs'
import { backupDocuments, formatBackupStamp, readStorageEntries } from './mobile-backup.mjs'
import { roomLeft } from './storage-room.mjs'
import { createDocumentSnapshot } from './store.js'
import { STORE_EPOCH_KEY, assertSupportedDocument, newStoreEpoch } from './sync-plan.mjs'

/** 放回來的時候換的本機識別碼；跟現在的一樣＝之後還沒同步成功過（同步每成功一次就會換）。 */
const MARK = 'mindflow.backup.wholeRestore'
/** 放完至少還要剩這麼多字，不能害他接著打的字存不進去。自己取名的版本比較大：放完還剩一半才放。 */
const roomAfter = key => (key.startsWith('mindflow.named.') ? 2_600_000 : 200_000)

/** 文件和目錄以外的設定；自動留的歷史版本、只跟這支手機有關的（更新提示、備份提示）不帶。同步的記號在讀備份檔時就拿掉了（backup-rules.mjs）。 */
const isSetting = key => !/^mindflow\.(?:history|mobile|backup|journal)\./u.test(key) && key !== DOCUMENT_INDEX_KEY && !key.startsWith(DOCUMENT_KEY_PREFIX)

function parseJson(text) {
  try { return JSON.parse(text) } catch { return null }
}

/** 目錄上的每一列；讀不出來就是都沒有。 */
function rowsIn(raw) {
  const index = parseJson(raw)
  const rows = list => (Array.isArray(list) ? list.filter(row => typeof row?.id === 'string') : [])
  return { docs: rows(index?.docs), trash: rows(index?.trash), favorites: Array.isArray(index?.favorites) ? index.favorites : [] }
}

/** 備份裡有什麼：docs、settings、index 是放得回去的，broken 是打不開的標題，newer 是有沒有較新版本寫的。 */
function sortBackup(entries) {
  const readable = new Map(backupDocuments(entries).map(({ key, raw, document }) => [document.id, { key, raw, document }]))
  const index = rowsIn(entries[DOCUMENT_INDEX_KEY])
  const listed = [...index.docs, ...index.trash]
  // 目錄沒列、內容完好的：遺失的文件，放回清單。
  const lost = [...readable].filter(([id]) => !listed.some(row => row.id === id))
    .map(([id, { document: { title, createdAt, updatedAt, thumbnail } }]) => ({ id, title, createdAt, updatedAt, thumbnail }))
  const opens = ({ id }) => readable.has(id)
  return {
    docs: Object.fromEntries([...readable.values()].map(({ key, raw }) => [key, raw])),
    settings: Object.fromEntries(Object.entries(entries).filter(([key]) => isSetting(key))),
    index: { docs: [...index.docs.filter(opens), ...lost], trash: index.trash.filter(opens), favorites: index.favorites.filter(id => readable.has(id)) },
    broken: listed.filter(row => !opens(row)).map(({ title }) => title),
    newer: [...readable].some(([id, { raw }]) => { try { assertSupportedDocument(raw, id); return false } catch { return true } })
  }
}

/** 這台一份文件都沒有，回收筒也沒有。上次放到一半、目錄還沒寫就斷電的，內容跟這份備份一字不差，不算文件。 */
function isEmpty(storage, docs) {
  const { docs: active, trash } = rowsIn(storage.getItem(DOCUMENT_INDEX_KEY))
  if (active.length + trash.length) return false
  return !Object.entries(readStorageEntries(storage)).some(([key, value]) => key.startsWith(DOCUMENT_KEY_PREFIX) && docs[key] !== value)
}

/** 寫了這個 key，會比現在多用幾個字。 */
const grows = (storage, key, value) => value.length - (storage.getItem(key)?.length ?? -key.length)

/**
 * 每一份當場留一個版本，跟以副本加入時一樣：少了這步，之後留版本的時間會錯開，快滿的時候可能比較早存不進別張圖的新字。
 * 全部放得下（還要留 spare 個字）才留，不然一個都不留。回傳寫了哪些 key。
 */
function keepVersions(storage, docs, spare) {
  const kept = []
  try {
    for (const raw of Object.values(docs)) {
      const document = JSON.parse(raw)
      const key = `mindflow.history.${document.id}`
      if (storage.getItem(key) !== null) continue
      createDocumentSnapshot(document)
      kept.push(key)
    }
    if (roomLeft(storage) >= spare) return kept
  } catch (error) {
    console.error('MindFlow：空間不夠，放回來的圖先不留版本', error)
  }
  for (const key of kept) storage.removeItem(key)
  return []
}

/**
 * 放進 localStorage；文件放不下就什麼都不動，回傳 null。放得下就回傳哪些設定沒放。中間不能 await。
 * 目錄最後才寫：萬一只有一半進了磁碟，清單上還是空的，同一個檔可以再選一次。
 */
function place(storage, { docs, settings, index }) {
  const epoch = newStoreEpoch()
  const documents = [[STORE_EPOCH_KEY, epoch], ...Object.entries(docs)]
  const list = [[DOCUMENT_INDEX_KEY, JSON.stringify({ version: 2, ...index })], [MARK, epoch]]
  const size = entries => entries.reduce((sum, [key, value]) => sum + grows(storage, key, value), 0)
  if (roomLeft(storage) < size([...documents, ...list])) return null
  const undo = []
  const put = ([key, value]) => {
    const previous = storage.getItem(key)
    storage.setItem(key, value)
    undo.unshift(() => (previous === null ? storage.removeItem(key) : storage.setItem(key, previous)))
  }
  try {
    documents.forEach(put)
    for (const key of keepVersions(storage, docs, size(list))) undo.unshift(() => storage.removeItem(key))
    let room = roomLeft(storage) - size(list)
    const left = []
    // 小的先放：大的不能擠掉主題和排法。
    for (const [key, value] of Object.entries(settings).sort(([, one], [, other]) => one.length - other.length)) {
      const more = grows(storage, key, value)
      if (room - more < roomAfter(key)) { left.push(key); continue }
      room -= more
      put([key, value])
    }
    list.forEach(put)
    return left
  } catch (error) {
    // 照相反的順序一個一個退，每一步都回到剛剛放得下的樣子。
    console.error('MindFlow：整份放回來沒有成功', error)
    for (const step of undo) step()
    return null
  }
}

/**
 * 從畫面上選了一份備份：這台一份文件都沒有，就整份照原樣放回來；不然照舊（otherwise，以副本加入）。
 * @param {(why: string) => any} options.otherwise  why 是要先跟他講的一句：為什麼不是整份放回來
 */
export async function restoreFromScreen(backup, { store, confirm, say, windowRef, otherwise }) {
  const storage = windowRef.localStorage
  const { broken, newer, ...content } = sortBackup(backup.entries)
  const ids = [...content.index.docs, ...content.index.trash].map(({ id }) => id)
  if (newer || !ids.length) return otherwise('')
  if (!isEmpty(storage, content.docs)) return otherwise('這台已經有文件（回收筒裡的也算），所以不能整份照原樣放回來。')

  const count = backupDocuments(backup.entries).length
  if (!confirm(`這台現在是空的。要把 ${formatBackupStamp(backup.createdAt)} 的備份（${count} 份文件）整份照原樣放回來嗎？以前自動留的歷史版本不會一起放。`)) return
  // 問的這段時間，可能剛好多了文件。
  if (!isEmpty(storage, content.docs)) return say('沒有放回來（這台剛剛多了文件）。備份檔沒有動，再選一次就會以副本加入。', 'error')
  const left = place(storage, content)
  if (!left) return say('沒有放回來（App 的空間不夠），這台還是原來的樣子。備份檔沒有動。', 'error')
  windowRef.dispatchEvent(new windowRef.CustomEvent('mindflow:sync-applied', { detail: { changedDocIds: ids, source: 'backup-restore' } }))
  say('正在放回來，先不要關掉 App…', 'progress')
  // 只有一份自動備份都沒有的時候才馬上存：已經有的不能為了這個擠掉一份，照平常的時間存就好。
  await store.listBackups().then(list => list.length || store.writeBackup({ reason: 'whole-restore' }))
    .catch(error => console.error('MindFlow 手機備份失敗', error))
  const parts = [`已把備份整份放回來：${ids.length} 份文件（其中 ${content.index.trash.length} 份在回收筒）`]
  if (broken.length) parts.push(`${broken.map(title => `《${title}》`).join('、')}在備份檔裡就打不開，沒有放回來`)
  if (left.length) parts.push('為了留空間給新的字，有些自己取名的版本或設定沒有放回來（圖和字都在）')
  say(`${parts.join('；')}。先不要關掉 App，等一分鐘讓它存好。`, parts.length > 1 ? 'warning' : 'success')
}

/** 剛整份放回來、還沒跟雲端同步成功過。 */
export function isFreshWholeRestore(entries) {
  return Boolean(entries[MARK]) && entries[MARK] === entries[STORE_EPOCH_KEY]
}
