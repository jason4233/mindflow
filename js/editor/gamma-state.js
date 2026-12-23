/**
 * GAMMA 本機佈局記錄的純函數：決定 localStorage 的佈局能不能覆蓋文件本身的佈局。
 * 文件的 layout 會跟著同步走，本機記錄不會；所以本機記錄只在「文件佈局沒被別台改過」時才生效。
 */
import { LAYOUTS } from './model.js'
import { isLayoutName, normalizeLayoutName } from './layout.js'

// 舊版存不進文件、只記在本機的佈局：讀回來的文件是退回的預設值 mindmap-both。
const ONCE_UNSAVABLE = ['timeline-v']

/** normalizeDoc 讀回文件時會保留下來的 layout 值（不在 LAYOUTS 裡的佈局存檔後會退回 mindmap-both）。 */
export function persistedLayout(layout) {
  return LAYOUTS.includes(layout) ? layout : 'mindmap-both'
}

/** 寫進 mindflow.gamma.<id> 的佈局欄位：實際佈局，加上記錄當下文件會存成的值。 */
export function gammaLayoutRecord(docLayout) {
  return {
    layout: normalizeLayoutName(docLayout),
    docLayout: persistedLayout(docLayout)
  }
}

/**
 * 回傳應套用到文件的佈局；不該覆蓋時回傳 null。
 * - 新格式（有 docLayout）：文件 layout 仍等於記錄當下的值才套用；別台改過就以文件為準。
 * - 舊格式（沒有 docLayout）：只補回存不進文件的佈局（例如垂直時間軸），
 *   而且文件仍是存檔退回的預設值時才套用；其餘情況文件本身已記住佈局，不覆蓋。
 */
export function gammaLayoutOverride(state, docLayout) {
  if (!state || typeof state !== 'object' || !isLayoutName(state.layout)) return null
  const layout = normalizeLayoutName(state.layout)
  if (typeof state.docLayout === 'string') {
    return state.docLayout === docLayout ? layout : null
  }
  if (LAYOUTS.includes(layout) && !ONCE_UNSAVABLE.includes(layout)) return null
  return docLayout === 'mindmap-both' ? layout : null
}

// 版本紀錄本身不帶局部版型（文件裡沒有這個欄位），另在本機記「哪個時間起是哪一套」，還原時照版本的時間回查。
// 跟正文搶同一塊空間，所以有上限：超過就丟最舊的，至少留最後一筆。
export const STRUCTURE_LOG_CHARS = 20_000

/** 節點編號 → 認得的排法名稱；壞掉的紀錄一律當作沒有。 */
export function isStructures(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    && Object.values(value).every(item => typeof item === 'string' && isLayoutName(item))
}

const isEntry = item => typeof item?.at === 'string' && isStructures(item.structures)
// 全部都好就原樣交回（呼叫的人用「是不是同一份」判斷有沒有變）
const validEntries = log => !Array.isArray(log) ? [] : log.every(isEntry) ? log : log.filter(isEntry)

// 紀錄的時間晚一毫秒：同一毫秒裡「先存版本、再換排法」的版本，回查要拿到換之前那一套
export const logStamp = (now = Date.now()) => new Date(now + 1).toISOString()

/**
 * 排法真的變了才記一筆。第一筆之前是哪一套（previous）也要知道：since 是「從什麼時候起確定是那一套」。
 * @param {{ previous: Record<string, string>, since: string }} [before]
 */
export function logStructures(log, structures, at, before = null) {
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right)
  let list = validEntries(log)
  if (same(list.at(-1)?.structures ?? before?.previous, structures)) return list
  if (!list.length && before) list = [{ at: before.since, structures: before.previous }]
  list = [...list, { at, structures }]
  while (list.length > 1 && JSON.stringify(list).length > STRUCTURE_LOG_CHARS) list = list.slice(1)
  return list
}

/** 那個時間點的局部版型；開始記之前的回 null（沒有資料，照現在的）。 */
export function structuresAt(log, time) {
  const entry = validEntries(log).findLast(item => Date.parse(item.at) <= Date.parse(time))
  return entry ? entry.structures : null
}
