/** Chromium 給每個來源的 localStorage 上限：key 加 value 共這麼多字。電腦版、手機版、瀏覽器都一樣。 */
const STORAGE_CHARS = 5 * 1024 * 1024

/** localStorage 還放得下幾個字。用算的：塞一大段進去試再拿掉，中間 App 被關掉就會留在磁碟上占住空間。 */
export function roomLeft(storage) {
  let used = 0
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index)
    used += key.length + storage.getItem(key).length
  }
  return STORAGE_CHARS - used
}
