/**
 * 首頁和編輯器用的文件動作：正式版的那幾支函式原樣用。
 * 回傳 false（或 null）＝沒有做，例如別的視窗剛動過：照正式版，不說做好了，也不猜原因，畫面重畫成現在的樣子。
 * 寫不進去會丟例外。
 */
import { deleteDocument, duplicateDocument, getDocumentMeta, permanentlyDeleteDocument, renameDocument, restoreDocument, toggleFavorite } from './store.js'

export const documentActions = Object.freeze({
  trash: async id => deleteDocument(id),
  restore: async id => restoreDocument(id),
  deleteForever: async id => permanentlyDeleteDocument(id),
  // toggleFavorite 回傳的是「現在有沒有收藏」，不是有沒有做
  favorite: async (id, on) => { toggleFavorite(id, on); return getDocumentMeta(id)?.favorite === on },
  rename: async (id, title) => renameDocument(id, title),
  duplicate: async id => duplicateDocument(id)
})

// ── 講給人聽的話 ──

// 這幾個只寫目錄那一筆：寫失敗就是完全沒變。其他動作可能已經寫了一半，不保證。
const INDEX_ONLY = new Set(['移到回收筒', '還原', '復原', '加入收藏', '取消收藏'])

const reasonOf = error => (error?.name === 'QuotaExceededError' ? '這台裝置的空間滿了' : '這台裝置現在寫不進去')

/** 單獨一份寫不進去時的那句話。改名、副本、永久刪除可能只差版本紀錄、其實已經做好了，不能說沒有。 */
export const failureText = (name, error) => (INDEX_ONLY.has(name) ? `沒有${name}：${reasonOf(error)}，文件沒有變。` : `${name}做到一半：${reasonOf(error)}。可能已經做好了，請看一下清單。`)

/** 逐份做；寫不進去就停。finished 真的做了的、skipped 沒有做的（函式回 false）、left 還沒輪到或正在忙的份數。 */
export async function runBatch(ids, action, { busy = new Set() } = {}) {
  const result = { finished: [], skipped: 0, left: 0, error: null }
  for (const id of ids) {
    if (busy.has(id)) continue
    busy.add(id)
    try {
      if (await action(id)) result.finished.push(id)
      else result.skipped += 1
    } catch (error) {
      console.error('MindFlow：批次動作沒有成功', error)
      result.error = error
    } finally {
      busy.delete(id)
    }
    if (result.error) break
  }
  result.left = ids.length - result.finished.length - result.skipped
  return result
}

/** 批次做完的那句話；done(數字) 只在真的做到至少一份時說。 */
export function batchText(name, { finished, skipped, left, error }, done) {
  const parts = []
  // 永久刪除是先拿掉內容再改目錄：寫失敗的那一份已經做到一半，不能說它沒有動
  if (error && !INDEX_ONLY.has(name)) parts.push(`${name}了 ${finished.length} 份，有 1 份做到一半（${reasonOf(error)}），剩下的 ${left - 1} 份沒有動。`)
  else if (error) parts.push(finished.length ? `只${name} ${finished.length} 份；剩下的 ${left} 份沒有動（${reasonOf(error)}）。` : `沒有${name}：${reasonOf(error)}，${left} 份都沒有動。`)
  else {
    if (finished.length) parts.push(done(finished.length))
    if (left) parts.push(`有 ${left} 份正在處理別的動作，沒有動。`)
  }
  if (skipped) parts.push(`有 ${skipped} 份沒有動。`)
  return parts.join('')
}
