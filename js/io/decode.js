/** 匯入檔的文字解碼（txt、md、mm、opml 共用）。寧可拒收，也不把亂碼當成功。 */
import { ImportError } from './formats/common.js'

const UNREADABLE = '這個檔的文字編碼看不懂，請用記事本另存成 UTF-8'
const BOMS = [['utf-8', [0xef, 0xbb, 0xbf]], ['utf-16le', [0xff, 0xfe]], ['utf-16be', [0xfe, 0xff]]]

/** 檔頭是舊式 Office 容器：有密碼的 .docx 或舊版 .doc。 */
export const isOleFile = bytes => [0xd0, 0xcf, 0x11, 0xe0].every((value, index) => bytes[index] === value)
export const OLE_MESSAGE = '這個檔有密碼保護，或是舊版 .doc，請先用 Word 打開、拿掉密碼、另存成 .docx'

/** BOM → XML 檔頭宣告（xml: true）→ 嚴格 UTF-8 → 嚴格 Big5。 */
export function decodeText(bytes, { xml = false } = {}) {
  const bom = BOMS.find(([, mark]) => mark.every((value, index) => bytes[index] === value))
  if (bom) return decodeAs(bom[0], bytes)
  const declared = xml ? declaredEncoding(bytes) : ''
  if (declared) return decodeAs(declared, bytes)
  try {
    return decodeAs('utf-8', bytes)
  } catch {
    const text = decodeAs('big5', bytes)
    // GB2312 之類的位元組在 Big5 裡多半也合法，但會落在大量罕用字（C940 以後）
    const { pairs, rare, lowTrail } = big5Profile(bytes)
    // 短檔裡一兩個罕用字很正常（「顧客回饋」）；第二個位元組落在 40–7E 的不會是 GB2312
    if (rare >= 2 && rare / pairs > 0.2 && (pairs >= 12 || !lowTrail)) throw new ImportError(UNREADABLE)
    return text
  }
}

function decodeAs(label, bytes) {
  let text
  try {
    text = new TextDecoder(label, { fatal: true }).decode(bytes)
  } catch {
    throw new ImportError(UNREADABLE)
  }
  // 有 NUL 就不是文字檔（常見是沒有 BOM 的 UTF-16）
  if (text.includes('\0')) throw new ImportError(UNREADABLE)
  return text
}

function declaredEncoding(bytes) {
  // 沒有 BOM 的 UTF-16：'<' 旁邊是 0
  if (bytes[0] === 0x3c && bytes[1] === 0) return 'utf-16le'
  if (bytes[0] === 0 && bytes[1] === 0x3c) return 'utf-16be'
  const head = String.fromCharCode(...bytes.subarray(0, 200))
  const label = head.match(/^<\?xml[^>]*?\bencoding\s*=\s*["']([\w.:-]+)["']/)?.[1] || ''
  // 寫著 UTF-16、實際卻是單位元組的檔：宣告是錯的，照一般規則判斷
  return /^utf-?16/i.test(label) ? '' : label
}

function big5Profile(bytes) {
  let pairs = 0
  let rare = 0
  let lowTrail = false
  for (let index = 0; index < bytes.length - 1; index += 1) {
    if (bytes[index] < 0x81) continue
    pairs += 1
    if (bytes[index] >= 0xc9) rare += 1
    if (bytes[index + 1] < 0x7f) lowTrail = true
    index += 1
  }
  return { pairs, rare, lowTrail }
}

export const GUESS_NOTICE = '文字編碼是用猜的，看起來怪就用 UTF-8 重存一次'

/** 沒有 BOM、沒有宣告、又不是 UTF-8：decodeText 是當 Big5 猜的。 */
export function guessedBig5(bytes, { xml = false } = {}) {
  if (BOMS.some(([, mark]) => mark.every((value, index) => bytes[index] === value)) || (xml && declaredEncoding(bytes))) return false
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return false
  } catch {
    return true
  }
}
