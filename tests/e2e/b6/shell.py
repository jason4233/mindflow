"""6E 深色、清空回收筒、拿掉即將推出、雙擊開檔的頁面部分。
用法：python P/tools/guard.py --browsers 1 --timeout 600 -- python <樹>/tests/e2e/b6/shell.py <要測的樹> <before|after> [案例名…]"""
import json, os, subprocess, sys, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
TREE = Path(sys.argv[1]).resolve()
LABEL = sys.argv[2]
ONLY = sys.argv[3:]
P = next(p for p in Path(__file__).resolve().parents if (p / 'briefs').is_dir())
EV = P / 'evidence' / 'b6' / 'E'
EV.mkdir(parents=True, exist_ok=True)
PORT = int(os.environ.get('MF_PORT', 19350))
BASE = f'http://127.0.0.1:{PORT}'
CASES = []


def case(fn):
    CASES.append(fn)
    return fn


def expect(cond, message):
    if not cond:
        raise AssertionError(message)


def node(id, text, children=(), **extra):
    return {'id': id, 'text': text, 'children': list(children), 'collapsed': False, 'side': None, 'style': {},
            'richText': None, 'notes': None, 'link': None, 'icons': [], 'image': None, **extra}


def make_doc():
    kids = [node('a', '行銷', [node('a1', '有備註的主題', notes='記得看'), node('a2', '有連結', link='https://example.com')], side='right'),
            node('b', '產品', [node('b1', '收起來的')], side='right', collapsed=True, icons=['priority-1']),
            node('c', '客服', side='left'), node('d', '財務', side='left')]
    return {'id': 'd1', 'title': '年度計畫', 'createdAt': '2026-01-01T00:00:00Z', 'updatedAt': '2026-12-20T04:00:00Z',
            'root': node('root', '年度計畫', kids), 'layout': 'mindmap-both', 'themeId': 'classic-blue', 'summaries': [],
            'relations': [{'id': 'r1', 'fromId': 'a', 'toId': 'b', 'label': '關聯', 'cp1': {'x': 90, 'y': 0}, 'cp2': {'x': 90, 'y': 0},
                           'style': {'color': '#d9480f', 'width': 3, 'lineStyle': 'solid'}, 'outer': 'right'}],
            'canvas': {'background': '#f4f7fb', 'watermark': {'enabled': True, 'text': '浮水印', 'color': '#64748b', 'opacity': 20, 'size': 18, 'rotation': 'left'}, 'spacingH': 30, 'spacingV': 30}}


# 看得到的字跟它後面實際底色的對比；心智圖本身（文件內容）和停用的按鈕不算
CONTRAST = """() => {
  const rgb = v => { const m = v.match(/[\\d.]+/g); return m ? [+m[0], +m[1], +m[2], m[3] === undefined ? 1 : +m[3]] : [0, 0, 0, 0] }
  const lum = c => { const f = v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4 }; return .2126 * f(c[0]) + .7152 * f(c[1]) + .0722 * f(c[2]) }
  const over = (top, under) => [0, 1, 2].map(i => top[i] * top[3] + under[i] * (1 - top[3]))
  const bad = []
  for (const el of document.querySelectorAll('body *')) {
    const own = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) || (el.matches('input:not([type=checkbox]):not([type=radio]):not([type=color]):not([type=range]), select, textarea') && el.offsetWidth)
    if (!own || el.closest('.world, .measure-layer, .visually-hidden, [disabled], [hidden], img, option, .canvas-watermark, .skip-link')) continue
    const box = el.getBoundingClientRect()
    if (box.width < 2 || box.height < 2 || box.right <= 0 || box.bottom <= 0 || box.left >= innerWidth || box.top >= innerHeight) continue
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
    const hit = document.elementFromPoint(Math.min(innerWidth - 1, Math.max(0, box.left + box.width / 2)), Math.min(innerHeight - 1, Math.max(0, box.top + box.height / 2)))
    if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) continue
    const layers = []
    let canvas = false
    for (let at = el; at; at = at.parentElement) {
      if (at.id === 'canvas') canvas = true
      const c = rgb(getComputedStyle(at).backgroundColor)
      if (c[3]) layers.push(c)
      if (c[3] === 1) break
    }
    // 直接壓在畫布上的半透明元件：底是文件的顏色
    let back = [18, 18, 18]
    if (canvas && !layers.some(c => c[3] === 1)) back = [244, 247, 251]
    for (const layer of layers.reverse()) back = over(layer, back)
    const ink = over(rgb(getComputedStyle(el).color), back)
    const [hi, lo] = [lum(ink), lum(back)].sort((a, b) => b - a)
    const ratio = (hi + .05) / (lo + .05)
    if (ratio < 4.5) bad.push(`${ratio.toFixed(2)} <${el.tagName.toLowerCase()} ${el.className && el.className.baseVal === undefined ? el.className : ''} #${el.id}> ${(el.innerText || el.value || '').trim().slice(0, 18)} 字${ink.map(Math.round)} 底${back.map(Math.round)}`)
  }
  return [...new Set(bad)]
}"""


class App:
    def __init__(self, browser, scheme='light', phone=False, doc=None):
        size = {'width': 390, 'height': 844} if phone else {'width': 1440, 'height': 900}
        self.context = browser.new_context(viewport=size, locale='zh-TW', has_touch=phone, is_mobile=phone, accept_downloads=True, color_scheme=scheme, reduced_motion='reduce')
        self.page = page = self.context.new_page()
        page.set_default_timeout(8000)
        page.set_default_navigation_timeout(30000)
        self.errors = []
        page.on('pageerror', lambda e: self.errors.append(str(e)))
        page.goto(BASE + '/tools/serve.mjs')
        page.evaluate('d => localStorage.setItem("mindflow.doc.d1", d)', json.dumps(doc or make_doc()))

    def open(self, path='index.html'):
        self.page.goto(f'{BASE}/{path}')
        self.page.wait_for_selector('.nodes-layer .mind-node' if 'editor' in path else '#document-grid')
        self.wait(900)

    def wait(self, ms=350):
        self.page.wait_for_timeout(ms)

    def js(self, code, arg=None):
        return self.page.evaluate(code, arg)

    def shot(self, name):
        self.page.screenshot(path=str(EV / f'{name}-{LABEL}.png'))

    def docs(self, *titles):
        self.js("""async titles => { const s = await import('/js/store.js')
          for (const title of titles) { const d = s.createDocument(); s.renameDocument(d.id, title) }
          }""", list(titles))


def scan(app, where, found):
    app.wait(250)
    found += [f'[{where}] {line}' for line in app.js(CONTRAST)]
    app.shot(f'dark-{where}')


@case
def dark_contrast(browser):
    found = []
    for phone in (False, True):
        tag = 'phone' if phone else 'pc'
        app = App(browser, 'dark', phone)
        app.open()
        app.docs('會議紀錄', '旅行清單')
        app.open()
        scan(app, f'{tag}-home', found)
        app.js("document.querySelector('[data-view-target=\"templates\"]').click()")
        scan(app, f'{tag}-templates', found)
        app.js("window.__mindflowOpenFile({name: '壞掉.mindflow', text: '{'})")
        scan(app, f'{tag}-toast', found)
        app.js("document.querySelector('#settings-button').click()")
        scan(app, f'{tag}-settings', found)
        app.page.keyboard.press('Escape')
        app.open('editor.html?id=d1')
        scan(app, f'{tag}-editor', found)
        if not phone:
            for tab in ['style', 'theme', 'layout', 'icon']:
                if app.js("document.querySelector('#sidepanel').classList.contains('is-collapsed')"):
                    app.page.click('#theme-button')
                app.page.click(f'[data-panel-tab="{tab}"]')
                scan(app, f'panel-{tab}', found)
            app.page.click('#close-sidepanel-button')
            app.page.click('.nodes-layer [data-node-id="c"]', button='right')
            scan(app, 'contextmenu', found)
            app.page.keyboard.press('Escape')
            app.page.click('#more-button')
            scan(app, 'more', found)
            app.page.keyboard.press('Escape')
            app.page.click('#export-button')
            scan(app, 'export', found)
            app.page.keyboard.press('Escape')
            app.wait()
            app.page.keyboard.press('Control+f')
            scan(app, 'find', found)
            app.page.keyboard.press('Escape')
            app.page.keyboard.press('Alt+Shift+H')
            scan(app, 'history', found)
            app.page.keyboard.press('Escape')
        # 匯入結果、大綱、圖片檢視
        doc = make_doc()
        doc['root']['children'][2]['image'] = {'src': 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI4MCIgaGVpZ2h0PSI1MCI+PHJlY3Qgd2lkdGg9IjgwIiBoZWlnaHQ9IjUwIiBmaWxsPSJ0ZWFsIi8+PC9zdmc+', 'width': 80, 'height': 50}
        app.js("""d => { localStorage.setItem('mindflow.doc.d1', d); localStorage.setItem('mindflow.import-report.d1', JSON.stringify({ dropped: ['自由主題的框線沒有帶到'], notice: '' })) }""", json.dumps(doc))
        app.context.close()
        app = App(browser, 'dark', phone, doc)
        app.js("() => localStorage.setItem('mindflow.import-report.d1', JSON.stringify({ dropped: ['有一個框線沒有帶到'], notice: '' }))")
        app.open('editor.html?id=d1')
        scan(app, f'{tag}-report', found)
        app.open('editor.html?id=d1')
        app.js("document.querySelector('.node-image img, img.node-image, .node-image').dispatchEvent(new MouseEvent('dblclick', {bubbles: true}))")
        scan(app, f'{tag}-image', found)
        app.page.keyboard.press('Escape')
        app.wait()
        app.js("document.querySelector('[data-view-mode=\\'outline\\']').click()")
        scan(app, f'{tag}-outline', found)
        app.context.close()
    print('\n'.join(found))
    expect(not found, f'{len(found)} 個字對比不到 4.5')
    return app


@case
def map_and_export_unchanged(browser):
    results = {}
    for scheme in ['light', 'dark']:
        app = App(browser, scheme)
        app.open('editor.html?id=d1')
        styles = app.js("""() => [getComputedStyle(document.querySelector('#canvas')).backgroundColor, ...[...document.querySelectorAll('#world, #world *')].map(el => {
          const s = getComputedStyle(el); return [el.getAttribute('class'), s.color, s.backgroundColor, s.borderTopColor, s.fill, s.stroke].join('|') })]""")
        files = {}
        for kind in ['png', 'jpg', 'mindflow']:
            app.page.click('#export-button')
            app.page.click(f'[data-export-format="{kind}"]')
            with app.page.expect_download(timeout=30000) as info:
                app.page.click('[data-export-submit]')
            files[kind] = Path(info.value.path()).read_bytes()
            (EV / f'export-{scheme}-{LABEL}.{kind}').write_bytes(files[kind])
            app.page.keyboard.press('Escape')
            app.wait()
        app.page.add_style_tag(content='body * { visibility: hidden !important } #canvas, #world, #world * { visibility: visible !important }')
        app.wait()
        files['screen'] = app.page.screenshot(path=str(EV / f'map-{scheme}-{LABEL}.png'))
        results[scheme] = (styles, files)
        app.context.close()
    light, dark = results['light'], results['dark']
    differ = [(a, b) for a, b in zip(light[0], dark[0]) if a != b]
    expect(len(light[0]) == len(dark[0]) and not differ, f'心智圖元素顏色不同 {differ[:5]}')
    for kind in light[1]:
        expect(light[1][kind] == dark[1][kind], f'{kind} 兩種介面不一樣')
    return app


@case
def theme_choice(browser):
    app = App(browser, 'light')
    app.open()
    bg = "getComputedStyle(document.body).backgroundColor"
    app.shot('light-home')
    white = app.js(bg)
    app.page.click('#settings-button')
    expect(app.page.is_checked('[name="ui-theme"][value="system"]'), '預設不是跟系統')
    app.page.check('[name="ui-theme"][value="dark"]'); app.wait(150)
    expect(app.js(bg) != white, '選深色沒變深')
    app.page.check('[name="ui-theme"][value="light"]'); app.wait(150)
    expect(app.js(bg) == white, '換回淺色沒有完全還原')
    app.page.check('[name="ui-theme"][value="dark"]'); app.wait(150)
    app.open()
    expect(app.js(bg) != white, '重開沒記住')
    app.open('editor.html?id=d1')
    expect(app.js('document.documentElement.dataset.uiTheme') == 'dark', '編輯器沒跟著')
    app.page.emulate_media(color_scheme='dark')
    app.open()
    app.page.click('#settings-button')
    app.page.check('[name="ui-theme"][value="system"]'); app.wait(150)
    app.page.emulate_media(color_scheme='light')
    app.wait()
    expect(app.js(bg) == white, '跟系統時系統換淺色沒跟著')
    return app


@case
def empty_trash(browser):
    for phone in (False, True):
        app = App(browser, 'dark' if phone else 'light', phone)
        app.open()
        app.docs('甲', '乙', '丙')
        app.js("""async () => { const s = await import('/js/store.js')
          for (const d of s.listDocuments().filter(d => '甲乙丙'.includes(d.title))) s.trashDocument(d.id) }""")
        app.open()
        app.js("document.querySelector('[data-view-target=\"trash\"]').click()")
        count = "document.querySelectorAll('.document-card').length"
        app.page.click('#empty-trash')
        message = app.page.inner_text('#confirm-dialog')
        expect('3 份' in message and '拿不回來' in message, message)
        app.shot(f'empty-confirm-{"phone" if phone else "pc"}')
        if phone:
            low = app.js(CONTRAST)
            expect(not low, f'深色確認框對比不夠 {low}')
        app.page.click('#confirm-dialog .secondary-button')
        expect(app.js(count) == 3, '取消卻刪了')
        app.page.click('#empty-trash')
        app.page.keyboard.press('Escape')
        app.wait()
        expect(app.js(count) == 3, 'Esc 卻刪了')
        if not phone:
            # 第一份刪完之後寫不進去
            app.js("""() => { const real = Storage.prototype.setItem; let n = 0
              Storage.prototype.setItem = function (key, value) { if (key === 'mindflow.docs.index' && ++n > 1) throw new DOMException('full', 'QuotaExceededError'); return real.call(this, key, value) } }""")
            app.page.click('#empty-trash')
            app.page.click('#confirm-delete')
            app.wait(1200)
            text = app.page.inner_text('#dashboard-toast')
            expect(text.startswith('永久刪除了 1 份，有 1 份做到一半') and '剩下的 1 份沒有動' in text and app.js(count) == 2, f'{text} {app.js(count)}')
            app.open()
            app.js("document.querySelector('[data-view-target=\"trash\"]').click()")
        # 確認框開著的時候，另一個分頁把一份還原了：那份不能刪，也要說有一份沒動
        app.page.click('#empty-trash')
        other = app.context.new_page()
        other.goto(app.page.url)
        back = other.evaluate('''async () => { const s = await import('/js/store.js'); const [row] = s.listTrashedDocuments(); s.restoreDocument(row.id); return row.id }''')
        other.close()
        app.page.click('#confirm-delete')
        app.wait(1000)
        text = app.page.inner_text('#dashboard-toast')
        expect('有 1 份沒有動' in text, text)
        expect(app.js(f"import('/js/store.js').then(s => s.listDocuments().some(d => d.id === '{back}'))"), '確認框開著時被還原的那份還是被刪了')
        app.js(f"import('/js/store.js').then(s => s.trashDocument('{back}'))")
        app.open()
        app.js("document.querySelector('[data-view-target=\"trash\"]').click()")
        app.page.click('#empty-trash')
        app.page.click('#confirm-delete')
        app.wait(1000)
        expect(app.js(count) == 0 and not app.page.is_visible('#empty-trash'), '沒清空')
        app.context.close()
    return app


@case
def no_coming_soon(browser):
    app = App(browser)
    for path in ['index.html', 'editor.html?id=d1']:
        app.open(path)
        html = app.js('document.body.outerHTML')
        expect('即將推出' not in html and '團隊協作' not in html, f'{path} 還有即將推出')
        app.shot(f'soon-{path.split(".")[0]}')
    return app


@case
def open_file(browser):
    app = App(browser)
    app.open()
    result = app.js("window.__mindflowOpenFile({name: '壞掉.mindflow', text: '{'})")
    expect(result['ok'] is False and '壞掉.mindflow' in result['message'], f'{result}')
    doc = {**make_doc(), 'title': '雙擊打開的圖'}
    with app.page.expect_navigation():
        app.js("d => void window.__mindflowOpenFile({name: '圖 #1 100%.mindflow', text: d})", json.dumps(doc))
    app.page.wait_for_selector('.nodes-layer .mind-node')
    expect(app.page.input_value('#document-title') == '雙擊打開的圖' and 'id=d1' not in app.page.url, app.page.url)
    return app


def main():
    server = subprocess.Popen(['node', str(TREE / 'tools' / 'serve.mjs'), str(PORT)], stdout=subprocess.DEVNULL)
    print(f'伺服器 PID {server.pid} 埠 {PORT} 樹 {TREE.name}', flush=True)
    failed = 0
    try:
        for _ in range(50):
            try:
                urllib.request.urlopen(BASE + '/editor.html', timeout=2); break
            except OSError:
                time.sleep(0.2)
        with sync_playwright() as p:
            browser = p.chromium.launch()
            for fn in CASES:
                if ONLY and fn.__name__ not in ONLY:
                    continue
                try:
                    app = fn(browser)
                    expect(not app.errors, f'頁面錯誤 {app.errors}')
                    print('PASS', fn.__name__, flush=True)
                except Exception as error:
                    failed += 1
                    print('FAIL', fn.__name__, str(error)[:900], flush=True)
                for context in browser.contexts:
                    context.close()
            browser.close()
    finally:
        server.kill(); server.wait()
        print(f'伺服器已關閉 PID {server.pid}')
    print(f'{failed} 失敗')
    sys.exit(1 if failed else 0)


main()
