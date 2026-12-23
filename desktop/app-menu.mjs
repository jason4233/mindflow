// 應用程式選單。Electron 預設的英文選單帶 Ctrl+R 重新載入、Ctrl+W 關閉、Ctrl+M 最小化、
// Ctrl+Shift+I 開發工具，打字時誤按會中斷編輯；只留文字編輯需要的項目，開發工具只在開發模式出現。
export function buildMenuTemplate({ isPackaged }) {
  const template = [{
    label: '編輯',
    submenu: [
      { role: 'undo', label: '復原' },
      { role: 'redo', label: '重做' },
      { type: 'separator' },
      { role: 'cut', label: '剪下' },
      { role: 'copy', label: '複製' },
      { role: 'paste', label: '貼上' },
      { role: 'selectAll', label: '全選' }
    ]
  }]
  if (!isPackaged) template.push({ label: '開發', submenu: [{ role: 'reload', label: '重新載入' }, { role: 'toggleDevTools', label: '開發工具' }] })
  return template
}
