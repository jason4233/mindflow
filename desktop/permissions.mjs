import { APP_HOST, APP_SCHEME } from './protocol.mjs'

// clipboard-read：右鍵「黏貼」；clipboard-sanitized-write：複製時寫自訂格式
const ALLOWED = new Set(['clipboard-read', 'clipboard-sanitized-write'])

/** 網頁權限一律拒絕，只讓 MindFlow 主視窗自己的主畫面讀寫剪貼簿。四個條件都要對。 */
export function isPermissionAllowed({ permission, requestingUrl, isMainFrame, isMainWindow } = {}) {
  if (!ALLOWED.has(permission) || isMainFrame !== true || isMainWindow !== true) return false
  try {
    const url = new URL(requestingUrl)
    return url.protocol === `${APP_SCHEME}:` && url.hostname === APP_HOST
  } catch {
    return false
  }
}
