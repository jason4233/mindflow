// 介面深色（M-026）。把畫面樣式表裡「介面」的顏色換成深色版；心智圖本身（畫布、節點、線）是文件內容，一律不碰。
// 直接改原本的規則而不是再蓋一層，規則之間誰贏誰輸跟淺色時完全一樣；之後新增的樣式也自動跟著深。
// 一般 <script>（不是 module）：要在畫面畫出來之前就套好。
(() => {
  const KEY = 'mindflow.ui-theme'
  const CHOICES = ['system', 'light', 'dark']
  // 心智圖本身與簡報畫面：選到這些的規則原封不動
  const MAP = /\.(mind-node|connection|world(?![-\w])|canvas(?![-\w])|canvas-watermark|connections-layer|summary-(node|bracket|boundary)|relation-(path|label|overlay|arrow|endpoint|guide|handle|hitarea)|drag-ghost|collapse-control|node-(image|attachment|link|icon|sticker)|phasec-formula|presentation-(slide|ink))|#(canvas|world|nodes-layer|connections-layer|measure-layer)(?![-\w])|is-presentation-mode|data-presentation-bg|\[data-ui-theme/
  const COLOR = /rgba?\([^)]*\)|#[0-9a-f]{3,8}\b|\b(?:white|black)\b/gi

  function parse(text) {
    const value = text.toLowerCase()
    if (value === 'white') return [255, 255, 255, 1]
    if (value === 'black') return [0, 0, 0, 1]
    if (value.startsWith('#')) {
      let hex = value.slice(1)
      if (hex.length < 6) hex = [...hex].map(c => c + c).join('')
      return [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16)).concat(hex.length === 8 ? parseInt(hex.slice(6), 16) / 255 : 1)
    }
    const parts = value.match(/[\d.]+%?/g).map((part, i) => part.endsWith('%') ? parseFloat(part) / 100 * (i === 3 ? 1 : 255) : Number(part))
    return [parts[0], parts[1], parts[2], parts[3] ?? 1]
  }

  function toHsl([r, g, b]) {
    const [x, y, z] = [r / 255, g / 255, b / 255]
    const max = Math.max(x, y, z); const min = Math.min(x, y, z); const d = max - min
    const l = (max + min) / 2
    if (!d) return [0, 0, l]
    const h = max === x ? (y - z) / d + (y < z ? 6 : 0) : max === y ? (z - x) / d + 2 : (x - y) / d + 4
    return [h * 60, d / (1 - Math.abs(2 * l - 1)), l]
  }

  const hsl = (h, s, l, a) => `hsla(${Math.round(h)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%, ${a})`

  /** 一個淺色版的顏色在深色介面裡該長怎樣。kind：text｜bg｜border。不用改就原樣回傳。 */
  function darkColor(text, kind) {
    const rgba = parse(text)
    const [h, s, l] = toHsl(rgba)
    const a = rgba[3]
    if (!a) return text
    const vivid = s > 0.5 && l > 0.3 && l < 0.7
    if (kind === 'text') {
      if (vivid || (s > 0.5 && l <= 0.3)) return hsl(h, Math.min(s, 0.85), Math.max(l, h < 15 || h > 345 ? 0.76 : 0.68), a)
      return l < 0.75 ? hsl(h, Math.min(s, 0.3), Math.max(0.68, 0.92 - l * 0.45), a) : text
    }
    // 彩色按鈕壓深一點，上面的白字才看得清楚
    if (kind === 'bg' && vivid) return l > 0.37 ? hsl(h, s, 0.37, a) : text
    if (vivid) return text
    if (l < 0.5) return kind === 'bg' && l < 0.3 && a === 1 ? hsl(215, 0.16, 0.24, a) : kind === 'border' ? hsl(h, Math.min(s, 0.2), 0.45, a) : text
    const next = kind === 'bg' ? Math.min(0.3, 0.13 + (1 - l) * 0.7) : Math.min(0.42, 0.24 + (1 - l) * 0.6)
    // 淺色版的白和淺灰沒有色相，照算會一塊偏灰、一塊偏藍；底色一律靠到同一個冷色
    const warm = s > 0.3 && (h < 70 || h > 330)
    return warm ? hsl(h, 0.3, next, a) : hsl(215, 0.16, next, a)
  }

  // 品牌色的變數淺色深色共用一個值，換的是「用在哪裡」：當字用要亮一點，當底用要深一點（上面是白字）
  const ACCENT_NAME = /(primary|orange|accent|danger)(-hover|-dark)?$/
  const ACCENT_USE = /^var\(--[\w-]*(primary|orange|accent|danger)(-hover|-dark)?\s*[,)]/

  function kindOf(property) {
    if (property.startsWith('--')) {
      if (ACCENT_NAME.test(property) || property.includes('shadow')) return null
      return /text|muted|subtle|danger/.test(property) ? 'text' : /border|line/.test(property) ? 'border' : 'bg'
    }
    if (/^(color|fill|stroke|caret-color|-webkit-text-fill-color|text-decoration-color)$/.test(property)) return 'text'
    if (/^background(-color|-image)?$/.test(property)) return 'bg'
    return /^(border(-\w+)*-color|outline-color|column-rule-color)$/.test(property) ? 'border' : null
  }

  function darkValue(property, value) {
    const kind = kindOf(property)
    if (!kind || !value || value.includes('url(')) return value
    const accent = ACCENT_USE.exec(value)
    if (accent) {
      const [hue, saturation, light, fill] = accent[1] === 'danger' ? [0, 75, 76, 45] : [25, 88, 68, 37]
      return kind === 'text' ? `hsla(${hue}, ${saturation}%, ${light}%, 1)` : kind === 'bg' ? `hsla(${hue}, ${saturation}%, ${fill}%, 1)` : value
    }
    return value.replace(COLOR, match => darkColor(match, kind))
  }

  const api = { KEY, CHOICES, darkColor, darkValue, isMapSelector: selector => MAP.test(selector) }
  globalThis.mindflowTheme = api
  if (typeof document === 'undefined') return

  const root = document.documentElement
  const system = window.matchMedia('(prefers-color-scheme: dark)')
  const changed = new Map()
  const lightVars = new Map()
  let keep = null

  api.get = () => {
    try {
      const saved = localStorage.getItem(KEY)
      return CHOICES.includes(saved) ? saved : 'system'
    } catch {
      return 'system'
    }
  }
  api.set = choice => {
    try { localStorage.setItem(KEY, choice) } catch { /* 記不了：這次照樣換 */ }
    apply(choice)
  }
  api.isDark = () => root.dataset.uiTheme === 'dark'

  function darken(rules) {
    for (const rule of rules) {
      if (rule.cssRules?.length) darken(rule.cssRules)
      if (!rule.selectorText || !rule.style || changed.has(rule) || MAP.test(rule.selectorText)) continue
      const originals = []
      // background: var(--color-primary) 這種簡寫拆不出分項，要另外看簡寫本身
      for (const property of new Set([...rule.style, 'background'])) {
        const value = rule.style.getPropertyValue(property)
        const next = darkValue(property, value)
        if (next === value) continue
        const priority = rule.style.getPropertyPriority(property)
        originals.push([property, value, priority])
        if (property.startsWith('--')) lightVars.set(property, value)
        rule.style.setProperty(property, next, priority)
      }
      changed.set(rule, originals)
    }
  }

  function sweep() {
    if (!api.isDark()) return
    for (const sheet of document.styleSheets) {
      if (sheet.ownerNode === keep) continue
      try { darken(sheet.cssRules) } catch { /* 還沒載完：載完的事件會再掃一次 */ }
    }
    // 變數換深了，心智圖那一塊要拿回淺色的值
    const vars = [...lightVars].map(([name, value]) => `${name}:${value}`).join(';')
    const css = `:root[data-ui-theme="dark"] :is(.world,.measure-layer,.drag-ghost){${vars};color:${lightVars.get('--color-text') || '#25282d'};color-scheme:light}`
    if (!keep) keep = document.createElement('style')
    if (keep.textContent !== css) keep.textContent = css
    if (!keep.isConnected) document.head.append(keep)
  }

  function apply(choice = api.get()) {
    const dark = choice === 'dark' || (choice === 'system' && system.matches)
    root.dataset.uiTheme = dark ? 'dark' : 'light'
    root.style.colorScheme = dark ? 'dark' : ''
    if (dark) return sweep()
    for (const [rule, originals] of changed) for (const [property, value, priority] of originals) rule.style.setProperty(property, value, priority)
    changed.clear()
    keep?.remove()
  }

  apply()
  system.addEventListener?.('change', () => apply())
  // 之後才掛上的樣式表（功能用到才載）
  document.addEventListener('load', event => { if (event.target?.tagName === 'LINK') sweep() }, true)
  new MutationObserver(records => {
    if (records.some(record => [...record.addedNodes].some(node => node !== keep && node.tagName === 'STYLE'))) sweep()
  }).observe(document.head, { childList: true })
  document.addEventListener('DOMContentLoaded', sweep)
  window.addEventListener('pageshow', () => apply())
  window.addEventListener('storage', event => { if (event.key === KEY) apply() })
})()
