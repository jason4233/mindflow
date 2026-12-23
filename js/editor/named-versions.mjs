/**
 * 自己取名的版本。跟自動版本分開放（mindflow.named.<文件編號>）：
 * 自動版本滿 30 個丟舊的、空間滿了整批清掉（js/store.js）都碰不到這裡；文件永久刪除時由那邊一起清掉。
 * 每份文件最多 10 個，滿了要自己刪一個，不會自動擠掉舊的。
 * key 是 mindflow. 開頭，所以跟自動版本一樣會進備份；只在這台裝置，不同步。
 */
import { roomLeft } from '../storage-room.mjs'
import { createId, normalizeDoc, structuredCloneSafe, walkNodes } from './model.js'

export const NAMED_LIMIT = 10
export const NAME_LENGTH = 40
// 存完至少還要剩這麼多字的空間，才不會害文件、偏好之後存不進去
export const NAMED_ROOM = 500_000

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

/** 回傳 { ok, reason: 'full'|'storage', extra, version }。存不下的時候原本的一個都不動；extra＝滿了要先刪幾個。 */
export function saveNamedVersion(doc, name, storage = globalThis.localStorage) {
  const versions = listNamedVersions(doc.id, storage)
  if (versions.length >= NAMED_LIMIT) return { ok: false, reason: 'full', extra: versions.length - NAMED_LIMIT + 1 }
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
  const next = JSON.stringify([...versions, version])
  const more = next.length - (storage.getItem(key)?.length ?? -key.length)
  if (roomLeft(storage) - more < NAMED_ROOM) return { ok: false, reason: 'storage' }
  try { storage.setItem(key, next) } catch { return { ok: false, reason: 'storage' } }
  return { ok: true, version }
}

export function removeNamedVersion(docId, versionId, storage = globalThis.localStorage) {
  const rest = listNamedVersions(docId, storage).filter(item => item.id !== versionId)
  if (rest.length) storage.setItem(keyOf(docId), JSON.stringify(rest))
  else storage.removeItem(keyOf(docId))
}
