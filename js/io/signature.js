/**
 * 自家匯出的 txt／md 記號：檔尾一行看不見的字，裡面是格式（txt／markdown）和格式＋內容的雜湊。
 * 記事本打開看不到東西；內容改過就對不上，當成別家的檔。
 */
export const NOTE_PREFIX = '備註：'
export const LINK_PREFIX = '連結：'
const EDGE = '\u2063'
const SIGNATURE_LINE = /^\u2063[\u200b\u200c]{33}\u2063$/u
const FORMATS = { txt: '\u200b', markdown: '\u200c' }

function mark(body, format) {
  const signed = `${format}\n${body}`
  let hash = 0x811c9dc5
  for (let index = 0; index < signed.length; index += 1) hash = Math.imul(hash ^ signed.charCodeAt(index), 0x01000193)
  return EDGE + FORMATS[format] + Array.from((hash >>> 0).toString(2).padStart(32, '0'), bit => bit === '1' ? '\u200c' : '\u200b').join('') + EDGE
}

export const signOutline = (body, format = 'txt') => `${body}\n${mark(body, format)}`

/** 傳入換行已統一成 \n 的全文；回傳拿掉記號行的內容、是不是原封不動的自家檔、是的話當初是哪種格式（跟副檔名無關）。 */
export function readSignature(source) {
  const lines = source.split('\n')
  let end = lines.length
  while (end > 0 && lines[end - 1] === '') end -= 1
  if (end && SIGNATURE_LINE.test(lines[end - 1])) {
    const body = lines.slice(0, end - 1).join('\n')
    const format = Object.keys(FORMATS).find(name => mark(body, name) === lines[end - 1])
    if (format) return { body, own: true, format }
  }
  // 改過的自家檔：記號行拿掉就好，不要變成一個看不見的節點
  return { body: lines.filter(line => !SIGNATURE_LINE.test(line)).join('\n'), own: false }
}
