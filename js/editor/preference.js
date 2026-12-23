/** 記住一個偏好。這台裝置空間滿了就記不住，但不能連累正在做的動作：動作照做，下次打開回到原本的樣子。 */
export function rememberPreference(write) {
  try {
    write()
    return true
  } catch (error) {
    console.warn('MindFlow：偏好沒有記住', error)
    return false
  }
}
