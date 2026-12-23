/**
 * 自己取名的版本。跟自動版本分開放（mindflow.named.<文件編號>）：
 * 自動版本滿 30 個丟舊的、空間滿了整批清掉（js/store.js）都碰不到這裡；文件永久刪除時由那邊一起清掉。
 * 每份文件最多 10 個，滿了要自己刪一個，不會自動擠掉舊的。
 * key 是 mindflow. 開頭，所以跟自動版本一樣會進備份；只在這台裝置，不同步。
 */
import { createId, normalizeDoc, structuredCloneSafe, walkNodes } from './model.js'

export const NAMED_LIMIT = 10
export const NAME_LENGTH = 40
// 存完至少還要剩這麼多字的空間，才不會害文件、偏好之後存不進去（做法同 clipboard.js 的 storeClip）
export const NAMED_ROOM = 500_000
const ROOM_KEY = 'mfnamed.room'

const keyOf = docId => `mindflow.named.${docId}`

export function listNamedVersions(docId, storage = globalThis.localStorage) {
  try {
    const parsed = JSON.parse(storage.getItem(keyOf(docId)) || '[]')
    return Array.isArray(parsed)
      ? parsed.filter(item => item && typeof item.id === 'string' && typeof item.name === 'string' && item.document?.root && !Number.isNaN(Date.parse(item.createdAt)))
      : []
  } catch {
    return []
  }
}

/** 回傳 { ok, reason: 'full'|'storage', version }。存不下的時候原本的一個都不動。 */
export function saveNamedVersion(doc, name, storage = globalThis.localStorage) {
  const versions = listNamedVersions(doc.id, storage)
  if (versions.length >= NAMED_LIMIT) return { ok: false, reason: 'full' }
  const document = structuredCloneSafe(normalizeDoc(doc))
  let nodeCount = 0
  walkNodes(document.root, () => { nodeCount += 1 })
  // 局部版型不在文件格式裡（normalizeDoc 會拿掉），版本自己記一份
  const structures = {}
  walkNodes(doc.root, node => { if (node.style?.structure) structures[node.id] = node.style.structure })
  const version = {
    id: createId('named'),
    name: String(name ?? '').trim().slice(0, NAME_LENGTH) || '未命名版本',
    createdAt: new Date().toISOString(),
    nodeCount,
    document,
    structures
  }
  const key = keyOf(doc.id)
  const before = storage.getItem(key)
  let stored = false
  let kept = false
  try {
    storage.setItem(key, JSON.stringify([...versions, version]))
    stored = true
    storage.setItem(ROOM_KEY, ' '.repeat(NAMED_ROOM))
    kept = true
  } catch { /* 空間不夠，下面收回 */ }
  try { storage.removeItem(ROOM_KEY) } catch { /* 同上 */ }
  if (kept) return { ok: true, version }
  if (stored) {
    // 寫回原本的內容（比較小，一定放得下）
    if (before === null) storage.removeItem(key)
    else storage.setItem(key, before)
  }
  return { ok: false, reason: 'storage' }
}

export function removeNamedVersion(docId, versionId, storage = globalThis.localStorage) {
  const rest = listNamedVersions(docId, storage).filter(item => item.id !== versionId)
  if (rest.length) storage.setItem(keyOf(docId), JSON.stringify(rest))
  else storage.removeItem(keyOf(docId))
}
