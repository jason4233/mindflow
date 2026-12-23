/**
 * 節點上的圖示排在文字左邊：畫面量測、畫圖示、匯出共用同一套寬高。
 */
const GLYPHS = new Set(['priority', 'progress', 'flag', 'emoji', 'symbol'])

export function iconStripSize(node) {
  let width = 0
  let height = 0
  for (const token of Array.isArray(node?.icons) ? node.icons : []) {
    const category = String(token).split(':')[0]
    if (category === 'sticker') { width += 50; height = 52 }
    else if (GLYPHS.has(category)) { width += 22; height = Math.max(height, 22) }
  }
  // 最後 4px 是圖示和文字之間的空隙
  return { w: width ? width + 4 : 0, h: height }
}
