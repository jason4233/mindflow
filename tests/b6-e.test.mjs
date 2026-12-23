// 第 6 批 E：深色、拿掉「即將推出」、清空回收筒、雙擊開檔的介面部分。畫面行為在 tests/e2e/b6/shell.py。
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
await import('../js/ui-theme.js')
const theme = globalThis.mindflowTheme

const luminance = hsla => {
  const [h, s, l] = hsla.match(/[\d.]+/g).map(Number).map((v, i) => (i ? v / 100 : v))
  const a = s * Math.min(l, 1 - l)
  const channel = n => { const k = (n + h / 30) % 12; const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
  return 0.2126 * channel(0) + 0.7152 * channel(8) + 0.0722 * channel(4)
}
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05) }

test('深色的主要文字、次要文字壓在深色底上至少 4.5:1', () => {
  const surface = theme.darkColor('#ffffff', 'bg')
  const hover = theme.darkColor('#e7e9ed', 'bg')
  for (const ink of ['#25282d', '#253044', '#68717d', '#4b5563', '#929aa5', '#9a4c17', '#c83f3f', '#f17e2e']) {
    for (const back of [surface, hover]) assert.ok(contrast(theme.darkColor(ink, 'text'), back) >= 4.5, `${ink} 在 ${back} 上只有 ${contrast(theme.darkColor(ink, 'text'), back).toFixed(2)}`)
  }
})

test('彩色按鈕底壓深到白字看得清楚', () => {
  assert.equal(theme.darkValue('color', 'var(--color-primary-hover)'), 'hsla(25, 88%, 68%, 1)')
  assert.equal(theme.darkValue('background', 'var(--editor-orange)'), 'hsla(25, 88%, 37%, 1)')
  assert.equal(theme.darkValue('background-color', 'var(--color-primary-soft)'), 'var(--color-primary-soft)')
  for (const fill of ['#f17e2e', '#d9651f', '#dc2626']) assert.ok(contrast(theme.darkColor(fill, 'bg'), 'hsla(0, 0%, 100%, 1)') >= 4.5, fill)
})

test('心智圖本身的樣式一律不換色，介面的才換', () => {
  for (const selector of ['.mind-node', '.mind-node.is-selected::before', '.canvas', '#canvas .x', '.world', '.connection-path', '.summary-node', '.relation-label text', '.collapse-control', '.node-attachment-button', 'body.is-presentation-mode .canvas']) assert.ok(theme.isMapSelector(selector), selector)
  for (const selector of ['.sidepanel', '.canvas-context-menu', '.zoom-button', '.dashboard-toast', '.outline-row', ':root', 'body']) assert.ok(!theme.isMapSelector(selector), selector)
  assert.equal(theme.darkValue('background-image', 'url("data:image/svg+xml,%23fff white")'), 'url("data:image/svg+xml,%23fff white")')
})

test('兩個頁面都在畫面出來前套用外觀；選擇記在本機設定', () => {
  for (const page of ['index.html', 'editor.html']) assert.match(read(page), /<script src="js\/ui-theme\.js"><\/script>[\s\S]*<body/u)
  assert.equal(theme.KEY, 'mindflow.ui-theme')
  assert.deepEqual(theme.CHOICES, ['system', 'light', 'dark'])
  assert.match(read('js/settings.js'), /跟系統一樣[\s\S]*淺色[\s\S]*深色/u)
})

test('畫面上沒有任何「即將推出」', () => {
  const files = ['index.html', 'editor.html', ...readdirSync(new URL('../js', import.meta.url), { recursive: true }).filter(name => /\.m?js$/u.test(name)).map(name => `js/${name}`)]
  for (const file of files) assert.doesNotMatch(read(file), /即將推出|敬請期待|sidebar-placeholder|soon-label|id="ai-button"/u, file)
})
