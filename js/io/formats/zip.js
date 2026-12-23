/** 只讀的 zip 解壓（中央目錄＋瀏覽器內建 deflate-raw），給 XMind 與 Word 用。 */
import { OLE_MESSAGE, isOleFile } from '../decode.js'
import { ImportError, LIMITS } from './common.js'

export function openZip(bytes, { maxBytes = LIMITS.unzippedBytes } = {}) {
  if (isOleFile(bytes)) throw new ImportError(OLE_MESSAGE)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let end = -1
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 65535); at -= 1) {
    if (view.getUint32(at, true) === 0x06054b50) { end = at; break }
  }
  if (end < 0) throw new ImportError('檔案壞掉了：不是完整的壓縮檔（可能沒下載完）')
  const entries = new Map()
  let declared = 0
  let at = view.getUint32(end + 16, true)
  for (let index = 0; index < view.getUint16(end + 10, true); index += 1) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) throw new ImportError('檔案壞掉了：壓縮檔的目錄讀不出來')
    const entry = {
      method: view.getUint16(at + 10, true),
      encrypted: (view.getUint16(at + 8, true) & 1) === 1,
      packed: view.getUint32(at + 20, true),
      size: view.getUint32(at + 24, true),
      offset: view.getUint32(at + 42, true)
    }
    const nameLength = view.getUint16(at + 28, true)
    entries.set(new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength)), entry)
    declared += entry.size
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
  }
  const tooBig = () => new ImportError(`檔案解開後超過 ${Math.round(maxBytes / 1048576)} MB，太大了，沒有匯入`)
  if (declared > maxBytes) throw tooBig()

  // 目錄寫的大小可以造假，所以解的時候照實際吐出來的量再算一次
  let used = 0
  const read = async name => {
    const entry = entries.get(name)
    if (!entry) return null
    if (entry.encrypted) throw new ImportError('這個檔案有密碼保護，請先在原本的軟體取消密碼再匯入')
    const header = entry.offset
    if (header + 30 > bytes.length || view.getUint32(header, true) !== 0x04034b50) throw new ImportError(`檔案壞掉了：「${name}」讀不出來`)
    const start = header + 30 + view.getUint16(header + 26, true) + view.getUint16(header + 28, true)
    const packed = bytes.subarray(start, start + entry.packed)
    if (entry.method === 0) {
      used += packed.length
      if (used > maxBytes) throw tooBig()
      return packed
    }
    if (entry.method !== 8) throw new ImportError(`「${name}」用了不支援的壓縮方式`)
    const chunks = []
    let length = 0
    try {
      const reader = new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        length += value.length
        used += value.length
        if (used > maxBytes) { await reader.cancel(); throw tooBig() }
        chunks.push(value)
      }
    } catch (error) {
      if (error instanceof ImportError) throw error
      throw new ImportError(`檔案壞掉了：「${name}」解不開`)
    }
    const result = new Uint8Array(length)
    chunks.reduce((offset, chunk) => { result.set(chunk, offset); return offset + chunk.length }, 0)
    return result
  }
  return { names: [...entries.keys()], has: name => entries.has(name), read, text: async name => {
    const data = await read(name)
    return data === null ? null : new TextDecoder().decode(data)
  } }
}
