/** 匯入別家的檔之後的說明：按關閉才收掉（重新整理、重開都還在）。 */
import { GUESS_NOTICE } from '../io/decode.js'

export const importReportKey = id => `mindflow.import-report.${id}`
export const IMPORT_PROMISE = '主題、備註、連結、圖片、關聯線，認得出來的都帶進來了。其他內容可能沒帶到，原本的檔請先留著。'
const OPEN_LIMIT = 5

const stores = () => ['localStorage', 'sessionStorage'].map(name => globalThis[name]).filter(Boolean)

const LINE_LIMIT = 200
const COUNT_LIMIT = 500

/** 回傳有沒有留得住；false 時呼叫端要改用網址帶。 */
export function saveImportReport(id, report, candidates = stores()) {
  const all = report.dropped || []
  const dropped = all.slice(0, COUNT_LIMIT).map(text => text.length > LINE_LIMIT ? `${text.slice(0, LINE_LIMIT)}…` : text)
  if (all.length > COUNT_LIMIT) dropped.push(`還有 ${all.length - COUNT_LIMIT} 條`)
  const full = { dropped, notice: report.notice }
  const short = { dropped: [], count: all.length, notice: report.notice }
  const [lasting, ...rest] = candidates
  // 先求關掉分頁還在（只剩句子和條數也好），最後才退到這次開著的期間
  for (const [storage, value] of [[lasting, full], [lasting, short], ...rest.map(item => [item, full])]) {
    try {
      storage.setItem(importReportKey(id), JSON.stringify(value))
      return true
    } catch {
      // 換下一種
    }
  }
  return false
}

export function showImportReport(id, candidates = stores()) {
  const key = importReportKey(id)
  const storage = candidates.find(item => item.getItem(key) !== null)
  const params = new URLSearchParams(globalThis.location?.search || '')
  if (!storage && !params.has('imported')) return
  let report
  try {
    report = storage ? JSON.parse(storage.getItem(key)) : { count: Number(params.get('imported')) || 0, notice: params.has('guessed') ? GUESS_NOTICE : '' }
  } catch {
    report = {}
  }
  const dropped = Array.isArray(report?.dropped) ? report.dropped : []
  const banner = document.createElement('aside')
  banner.className = 'import-report'
  banner.dataset.importReport = 'true'
  const body = document.createElement('div')
  const line = text => {
    const paragraph = document.createElement('p')
    paragraph.textContent = text
    body.append(paragraph)
  }
  line(IMPORT_PROMISE)
  if (report?.notice) report.notice.split('\n').forEach(line)
  if (report?.count) line(`已知沒帶到的有 ${report.count} 樣（清單太長，這台裝置存不下）`)
  if (dropped.length) {
    const list = document.createElement('ul')
    for (const text of dropped) {
      const item = document.createElement('li')
      item.textContent = text
      list.append(item)
    }
    const title = `已知沒帶到的有 ${dropped.length} 樣`
    if (dropped.length > OPEN_LIMIT) {
      const details = document.createElement('details')
      const summary = document.createElement('summary')
      summary.textContent = `${title}（點開看是哪幾樣）`
      details.append(summary, list)
      body.append(details)
    } else {
      line(`${title}：`)
      body.append(list)
    }
  }
  const close = document.createElement('button')
  close.type = 'button'
  close.textContent = '×'
  close.setAttribute('aria-label', '關閉')
  close.addEventListener('click', () => {
    storage?.removeItem(key)
    if (params.has('imported')) {
      params.delete('imported')
      params.delete('guessed')
      globalThis.history.replaceState(null, '', `?${params}`)
    }
    banner.remove()
  })
  banner.append(body, close)
  document.body.append(banner)
}
