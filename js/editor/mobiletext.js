/**
 * 手機樣式面板的「文字」區：字級加減、字型、字色、底色。電腦版不顯示（CSS）。
 */
import { runAction } from './actions.js'

// 跟電腦版快速鍵放大縮小的範圍一樣
const MIN_SIZE = 8
const MAX_SIZE = 72
const TEXT_COLORS = ['#111827', '#ffffff', '#ef4444', '#f97316', '#22c55e', '#3b82f6', '#8b5cf6']
const FILL_COLORS = ['#ffffff', '#fee2e2', '#ffedd5', '#fef9c3', '#dcfce7', '#dbeafe', '#111827']

export function mountTextSection(ctx) {
  const view = document.querySelector('[data-panel-view="style"]')
  if (!view) return null
  const section = document.createElement('section')
  section.className = 'panel-section mobile-text-section'
  section.dataset.mobileText = 'true'
  section.innerHTML = `
    <h3>文字</h3>
    <div class="mobile-text-row"><span>字級</span><button type="button" data-size="-1" aria-label="字級減一">−</button><output></output><button type="button" data-size="1" aria-label="字級加一">＋</button></div>
    <div class="mobile-text-row"><span>字型</span><select aria-label="字型"></select></div>
    <div class="mobile-text-row" data-colors="text"><span>字色</span></div>
    <div class="mobile-text-row" data-colors="fill"><span>底色</span></div>`
  const output = section.querySelector('output')
  const family = section.querySelector('select')
  family.innerHTML = document.querySelector('#text-font-family')?.innerHTML || ''

  const appearance = () => runAction('getEditorSnapshot')?.primaryAppearance
  const refresh = () => {
    const current = appearance()
    output.textContent = current ? `${Number(current.fontSize) || 14}` : '－'
    family.value = current?.fontFamily || ''
  }
  const apply = (action, value) => { runAction(action, value); refresh() }

  for (const button of section.querySelectorAll('[data-size]')) {
    button.addEventListener('click', () => {
      const size = Number(appearance()?.fontSize) || 14
      apply('applyStyle', { fontSize: Math.max(MIN_SIZE, Math.min(MAX_SIZE, size + Number(button.dataset.size))) })
    })
  }
  family.addEventListener('change', () => apply('applyStyle', { fontFamily: family.value }))
  for (const [kind, colors, set] of [
    ['text', TEXT_COLORS, color => apply('setTextColor', color)],
    ['fill', FILL_COLORS, color => apply('applyStyle', { fill: color })]
  ]) {
    const row = section.querySelector(`[data-colors="${kind}"]`)
    for (const color of colors) {
      const swatch = document.createElement('button')
      swatch.type = 'button'
      swatch.dataset.color = color
      swatch.style.setProperty('--swatch', color)
      swatch.setAttribute('aria-label', `${kind === 'text' ? '字色' : '底色'} ${color}`)
      swatch.addEventListener('click', () => set(color))
      row.append(swatch)
    }
    const custom = document.createElement('input')
    custom.type = 'color'
    custom.setAttribute('aria-label', kind === 'text' ? '自訂字色' : '自訂底色')
    custom.addEventListener('change', () => set(custom.value))
    row.append(custom)
  }

  view.prepend(section)
  window.addEventListener('mindflow:selectionchange', refresh)
  refresh()
  return () => {
    window.removeEventListener('mindflow:selectionchange', refresh)
    section.remove()
  }
}
