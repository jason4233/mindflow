/**
 * 匯出下載：直接存進「下載」（同名加 (2)、(3)），Electron 真的寫完才通知頁面；
 * 寫不進去就講原因，改跳另存視窗讓使用者自己選。
 */
import { closeSync, existsSync, openSync, unlinkSync } from 'node:fs'
import { basename, join, parse } from 'node:path'

const REASONS = { EACCES: '沒有寫入權限', EPERM: '沒有寫入權限', EROFS: '這個位置不能寫入', ENOSPC: '磁碟空間不足', ENOENT: '資料夾不存在', ENOTDIR: '資料夾不存在' }

/** 可以寫回空字串，否則回原因。 */
export function probeFolder(directory) {
  const path = join(directory, `.mindflow-probe-${process.pid}-${Date.now()}`)
  try {
    closeSync(openSync(path, 'wx'))
    unlinkSync(path)
    return ''
  } catch (error) {
    return REASONS[error.code] || error.code || error.message
  }
}

export function createExportDownloadHandler({ downloads, documents, report, probe = probeFolder }) {
  // 寫到一半斷掉的下一次，直接讓使用者選位置
  let interrupted = ''
  // 正在寫、檔案還沒出現的目的路徑
  const writing = new Set()
  return (event, item) => {
    const wanted = item.getFilename()
    // 頁面靠這次的下載網址認自己那筆
    const url = item.getURL?.()
    const answer = result => report({ ...result, ...(url && { url }) })
    let target = ''
    const reason = interrupted || probe(downloads())
    interrupted = ''
    // 先掛上結束通知再指定去處，馬上取消也收得到
    item.once('done', (_event, state) => {
      writing.delete(target.toLowerCase())
      if (state === 'completed') {
        const path = item.getSavePath()
        answer({ ok: true, name: basename(path), path, reason })
      } else if (state === 'cancelled') {
        answer({ ok: false, reason: reason ? `「下載」寫不進去（${reason}），也沒有選其他位置` : '下載被取消' })
      } else {
        interrupted = '上次寫到一半中斷'
        answer({ ok: false, reason: '寫到一半中斷（磁碟空間不足或沒有權限），再按一次匯出可以自己選位置' })
      }
    })
    if (reason) {
      item.setSaveDialogOptions({ title: `「下載」資料夾寫不進去（${reason}），請選別的位置`, defaultPath: join(documents(), wanted) })
    } else {
      const { name, ext } = parse(wanted)
      target = join(downloads(), `${name}${ext}`)
      for (let number = 2; existsSync(target) || writing.has(target.toLowerCase()); number += 1) target = join(downloads(), `${name} (${number})${ext}`)
      writing.add(target.toLowerCase())
      item.setSavePath(target)
    }
  }
}
