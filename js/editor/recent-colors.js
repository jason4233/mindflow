/** 最近用過的顏色：樣式面板與節點浮動列共用。 */
const RECENT_COLORS_KEY = 'mindflow.colors.recent'

export function readRecentColors() {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_COLORS_KEY))
    return Array.isArray(list) ? list.filter(color => /^#[0-9a-f]{6}$/i.test(color)).slice(0, 10) : []
  } catch {
    return []
  }
}

export function rememberColor(color) {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return
  const recent = readRecentColors().filter(item => item !== color)
  try {
    localStorage.setItem(RECENT_COLORS_KEY, JSON.stringify([color, ...recent].slice(0, 10)))
  } catch { /* 空間滿了就不記，不能擋住套顏色 */ }
}
