/**
 * 空的手機從備份檔整份放回來：文件編號、回收筒、收藏、版本紀錄、單獨設過的排法、主題都照原樣，不當副本加入。
 * 換手機、或移除 App 再裝新的時候用。這台有任何一份文件（回收筒裡的也算）就不走這裡。
 *
 * 先一口氣放進 localStorage：放不下就當場全部撤回，跟沒按過一樣，之後也不會自己跑出來。
 * 放得下，才把整份記成 App 私有資料夾裡的一個檔，然後說放好了。localStorage 寫進去要過幾秒才真的到磁碟，中間 App 被關掉就沒了：
 *   放的順序是文件、設定、目錄，最後才是記號（MARK）。localStorage 照寫入的先後落盤，
 *   所以重開之後看得到記號，就是全部都在；看不到，就照那個檔重放一次（finishWholeRestore）。
 *   目錄放在後面，是連那個檔都沒存到的時候，清單上還是空的，同一個備份檔可以再選一次。
 */
import { DOCUMENT_INDEX_KEY, DOCUMENT_KEY_PREFIX } from './backup-rules.mjs'
import { backupDocuments, formatBackupStamp, readStorageEntries, writeOrRollBack } from './mobile-backup.mjs'
import { roomLeft } from './storage-room.mjs'
import { SNAPSHOT_LIMIT } from './store.js'
import { STORE_EPOCH_KEY, assertSupportedDocument, newStoreEpoch } from './sync-plan.mjs'

/** { id: 哪一次放的, epoch: 放的時候換的本機識別碼, left: 放不下、還沒放好的設定 } */
const MARK = 'mindflow.backup.wholeRestore'
/** 版本紀錄（自動的、自己取名的）最占空間：放完至少還要剩這麼多字，不能為了舊版本害他接著打的字存不進去。 */
const ROOM = 200_000
const VERSIONS = /^mindflow\.(history|named)\./u
/** 跟著某一份文件的設定：那份文件後來刪掉了，就不要再補。 */
const PER_DOCUMENT = /^mindflow\.(?:history|named|gamma|viewmode)\.(.+)$/u

/** 文件和目錄以外的設定；只跟這支手機有關的（更新提示、備份提示）不帶。同步的記號在讀備份檔時就拿掉了（backup-rules.mjs）。 */
const isSetting = key => !/^mindflow\.(?:mobile|backup|journal)\./u.test(key) && key !== DOCUMENT_INDEX_KEY && !key.startsWith(DOCUMENT_KEY_PREFIX)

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

/** 這台目錄上已經有的留著，加上備份裡的。 */
function mergeIndex(raw, { docs, trash, favorites }) {
  const mine = rowsIn(raw)
  const taken = new Set([...mine.docs, ...mine.trash].map(({ id }) => id))
  const added = rows => rows.filter(({ id }) => !taken.has(id))
  return JSON.stringify({ version: 2, docs: [...mine.docs, ...added(docs)], trash: [...mine.trash, ...added(trash)], favorites: [...new Set([...mine.favorites, ...favorites])] })
}

/**
 * 之後才補的設定，這台已經有自己的一份：版本紀錄兩邊的都留，其他以這台的為準。回傳要寫的內容，null＝不用動。
 * 這台的排在後面、一個都不丟（手機的時鐘可能不準，不照時間排）；自動版本有上限，剩下的位置才給備份裡最新的幾個。
 */
function combine(key, backup, mine) {
  if (mine === null) return backup
  const [now, old] = [mine, backup].map(parseJson)
  if (!VERSIONS.test(key) || !Array.isArray(now) || !Array.isArray(old)) return null
  const extra = old.filter(item => item?.id && !now.some(version => version?.id === item.id))
  const kept = key.startsWith('mindflow.history.') ? extra.slice(Math.max(0, extra.length - Math.max(0, SNAPSHOT_LIMIT - now.length))) : extra
  return kept.length ? JSON.stringify([...kept, ...now]) : null
}

/**
 * 放進 localStorage；文件和目錄放不下就全部撤回、丟出錯誤。回傳先沒放的設定。中間不能 await。
 * @param {boolean} options.again  重開之後重放：這台後來又有的不蓋掉
 */
function place({ storage, session }, { id, docs, settings, index }, { again = false } = {}) {
  const wanted = Object.entries(settings)
    .map(([key, value]) => [key, again ? combine(key, value, storage.getItem(key)) : value])
    .filter(([, value]) => value !== null)
    // 小的先放：版本紀錄最大，不能擠掉主題和排法。
    .sort(([, one], [, other]) => one.length - other.length)
  const added = Object.entries(docs).filter(([key]) => storage.getItem(key) === null)
  const list = mergeIndex(storage.getItem(DOCUMENT_INDEX_KEY), index)
  let room = roomLeft(storage) - ROOM - size([...added, [DOCUMENT_INDEX_KEY, list], ...wanted.filter(([key]) => !VERSIONS.test(key))])
  const tight = []
  const fits = wanted.filter(([key, value]) => {
    if (!VERSIONS.test(key)) return true
    const more = size([[key, value]]) - (storage.getItem(key)?.length ?? 0)
    if (more > room) { tight.push(key); return false }
    room -= more
    return true
  })
  const left = writeOrRollBack(storage, [
    ...added,
    ...fits,
    [DOCUMENT_INDEX_KEY, list],
    [MARK, progress => JSON.stringify({ id, epoch: progress.epoch, left: [...tight, ...progress.left] })]
  ], { spare: key => Object.hasOwn(settings, key), undoEpoch: !again })
  rememberRun(session, id)
  return [...tight, ...left]
}

const size = entries => entries.reduce((sum, [key, value]) => sum + key.length + value.length, 0)

/** sessionStorage 換頁還在、App 重開就沒了：用來分辨 localStorage 讀到的是不是真的從磁碟來的。 */
function rememberRun(session, id) {
  try { session.setItem(MARK, id) } catch { /* 記不住就當作重開過：那個檔早一點清掉 */ }
}

/**
 * 從畫面上選了一份備份：這台一份文件都沒有，就整份照原樣放回來；不然照舊（otherwise，以副本加入）。
 * @param {(why: string) => any} options.otherwise  why 是要先跟他講的一句：為什麼不是整份放回來
 */
export async function restoreFromScreen(backup, { store, confirm, say, windowRef, otherwise }) {
  const { localStorage: storage, sessionStorage: session } = windowRef
  const { broken, newer, ...content } = sortBackup(backup.entries)
  const ids = [...content.index.docs, ...content.index.trash].map(({ id }) => id)
  if (newer || !ids.length) return otherwise('')
  if (!isEmpty(storage, content.docs)) return otherwise('這台已經有文件（回收筒裡的也算），所以不能整份照原樣放回來。')

  const count = backupDocuments(backup.entries).length
  if (!confirm(`這台現在是空的。要把 ${formatBackupStamp(backup.createdAt)} 的備份（${count} 份文件）整份照原樣放回來嗎？`)) return
  // 上一次整份放回來記的檔先清掉：這次的萬一沒記成，下次打開才不會拿舊的來補，把他後來刪掉的又放回來。
  await store.writeWholeRestore(null).catch(error => console.warn('MindFlow：上次的紀錄清不掉', error))
  // 剛剛這段時間，同步可能剛好放了文件進來。
  if (!isEmpty(storage, content.docs)) return say('沒有放回來（這台剛剛多了文件）。備份檔沒有動，再選一次就會以副本加入。', 'error')
  say('正在放回來，先不要關掉 App…', 'progress')
  const pending = { id: newStoreEpoch(), ...content }
  let left
  try {
    left = place({ storage, session }, pending)
  } catch (error) {
    console.error('MindFlow：整份放回來沒有成功', error)
    say('沒有放回來（手機空間不夠），這台還是原來的樣子。備份檔沒有動，清出空間後再選一次。', 'error')
    return
  }
  const recorded = await store.writeWholeRestore(JSON.stringify(pending)).then(() => true, () => false)
  const parts = [`已把備份整份放回來：${ids.length} 份文件（其中 ${content.index.trash.length} 份在回收筒）`]
  if (broken.length) parts.push(`${broken.map(title => `《${title}》`).join('、')}在備份檔裡就打不開，沒有放回來`)
  const histories = left.filter(key => key.startsWith('mindflow.history.')).length
  if (!recorded) parts.push('還沒完全存進手機，先不要關掉 App，等一分鐘')
  if (left.length) parts.push(`手機空間不夠，還有${histories ? ` ${histories} 份文件的版本紀錄` : '一些設定'}沒放好，清出空間後重開 App 會自己補上`)
  say(`${parts.join('；')}。`, parts.length > 1 ? 'warning' : 'success')
  windowRef.dispatchEvent(new windowRef.CustomEvent('mindflow:sync-applied', { detail: { changedDocIds: ids, source: 'backup-restore' } }))
}

/**
 * 每次打開頁面、同步開始之前叫一次：上次放到一半，或放好了但還沒真的進磁碟就被關掉的，補齊。
 * @returns {Promise<false | 'placed' | 'partial'>} 有重放（partial＝還有設定沒放下）：頁面要重新載入
 */
export async function finishWholeRestore({ store, storage, session }) {
  const pending = parseJson(await store.readWholeRestore())
  if (!pending?.id) return false
  const mark = parseJson(storage.getItem(MARK))
  if (mark?.id === pending.id) {
    if (mark.left.length) placeLeft({ storage, session }, pending, mark)
    else if (session?.getItem(MARK) !== pending.id) await store.writeWholeRestore(null)
    return false
  }
  // 放好之後又存過自動備份的，那份比較新。
  const latest = await store.readLatestBackup()
  const was = parseJson(latest?.entries[MARK])
  let content = pending
  if (was?.id === pending.id) {
    content = sortBackup(latest.entries)
    // 那時候還沒放下的，自動備份裡沒有，要從原本那份拿
    for (const key of was.left.filter(belongs(content.index))) {
      const value = combine(key, pending.settings[key], content.settings[key] ?? null)
      if (value !== null) content.settings[key] = value
    }
  }
  // 從這裡到放完不能 await：他可能正在開新的一份。沒有記號，留在這台的就只是上次放到一半的，先拿掉再整份重放。
  for (const [key, value] of Object.entries({ ...pending.docs, ...pending.settings, [DOCUMENT_INDEX_KEY]: mergeIndex(null, pending.index) })) {
    if (storage.getItem(key) === value) storage.removeItem(key)
  }
  try {
    return place({ storage, session }, { ...content, id: pending.id }, { again: true }).length ? 'partial' : 'placed'
  } catch (error) {
    // 放不下：他可以再選一次備份檔。
    await store.writeWholeRestore(null)
    throw error
  }
}

/** 這個設定跟著的那份文件還在（不跟著文件的設定一律算）。 */
function belongs({ docs, trash }) {
  const ids = new Set([...docs, ...trash].map(({ id }) => id))
  return key => {
    const docId = PER_DOCUMENT.exec(key)?.[1]
    return !docId || ids.has(docId)
  }
}

/** 上次放不下的設定，再試一次；還是放不下的留著下次。 */
function placeLeft({ storage, session }, { id, settings }, mark) {
  let room = roomLeft(storage) - ROOM
  const left = mark.left.filter(belongs(rowsIn(storage.getItem(DOCUMENT_INDEX_KEY)))).filter(key => {
    const mine = storage.getItem(key)
    const value = combine(key, settings[key], mine)
    if (value === null) return false
    const more = value.length - (mine === null ? -key.length : mine.length)
    if (VERSIONS.test(key) && more > room) return true
    try { storage.setItem(key, value) } catch { return true }
    room -= more
    return false
  })
  storage.setItem(MARK, JSON.stringify({ ...mark, left }))
  rememberRun(session, id)
}

/** 剛整份放回來、還沒跟雲端同步成功過：同步每成功一次就會換識別碼。 */
export function isFreshWholeRestore(entries) {
  const epoch = parseJson(entries[MARK])?.epoch
  return Boolean(epoch) && epoch === entries[STORE_EPOCH_KEY]
}
