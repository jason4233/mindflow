/**
 * 節點圖片在畫面上佔的大小。排版量測與圖片 overlay 共用，兩邊不一致圖片就會蓋住別人。
 * 尺寸來自文件資料，不等圖片載入。
 */
export function imageBox(image) {
  return { width: clampImage(image?.w, 48, 360, 180), height: clampImage(image?.h, 36, 260, 110) }
}

export function withImageSize(node, measured) {
  if (!node?.image?.src) return measured
  const { width, height } = imageBox(node.image)
  return { w: Math.max(Number(measured?.w) || 0, width + 16), h: (Number(measured?.h) || 0) + height + 10 }
}

function clampImage(value, min, max, fallback) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback
}
