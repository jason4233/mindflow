"""6D 其他常用（電腦 1440×900、手機 390×844）。
用法：python P/tools/guard.py --browsers 1 --timeout 900 -- python <樹>/tests/e2e/b6/extras.py <要測的樹> <before|after> [案例名…]"""
import base64, io, json, os, subprocess, sys, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
TREE = Path(sys.argv[1]).resolve()
LABEL = sys.argv[2]
ONLY = sys.argv[3:]
P = next(p for p in Path(__file__).resolve().parents if (p / 'briefs').is_dir())
EV = P / 'evidence' / 'b6' / 'D'
EV.mkdir(parents=True, exist_ok=True)
PORT = int(os.environ.get('MF_PORT', 19300))
BASE = f'http://127.0.0.1:{PORT}'
CASES = []

# 假的手機 App 外掛：只記下叫系統分享時給了什麼
NATIVE = """window.__shared = [];
window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android', isPluginAvailable: () => true, Plugins: {
  Filesystem: { writeFile: async () => ({}), appendFile: async () => ({}), getUri: async o => ({ uri: 'file:///cache/' + o.path }),
    readdir: async () => ({ files: [] }), rmdir: async () => ({}), readFile: async () => { throw new Error('File does not exist') },
    stat: async () => { throw new Error('File does not exist') }, copy: async () => ({}), mkdir: async () => ({}), rename: async () => ({}), deleteFile: async () => ({}) },
  Share: { share: async o => { window.__shared.push(o); return {} } } } };"""


def case(fn):
    CASES.append(fn)
    return fn


def node(id, text, children=(), **extra):
    return {'id': id, 'text': text, 'children': list(children), 'collapsed': False, 'side': None, 'style': {},
            'richText': None, 'notes': None, 'link': None, 'icons': [], 'image': None, **extra}


def make_doc(layout='mindmap-both', spacing=30, relation=True):
    kids = [node(i, t, [node(i + '1', t + '的細節'), node(i + '2', t + '的待辦')], side=s)
            for i, t, s in [('a', '行銷', 'right'), ('b', '產品', 'right'), ('c', '客服', 'left'), ('d', '財務', 'left'), ('e', '人事', 'right')]]
    relations = [{'id': 'r1', 'fromId': 'a', 'toId': 'b', 'label': '', 'cp1': {'x': 90, 'y': 0}, 'cp2': {'x': 90, 'y': 0},
                  'style': {'color': '#d9480f', 'width': 3, 'lineStyle': 'solid'}, 'outer': 'right'}] if relation else []
    return {'id': 'd1', 'title': '年度計畫', 'createdAt': '2026-01-01T00:00:00Z', 'updatedAt': '2026-12-20T04:00:00Z',
            'root': node('root', '年度計畫', kids), 'layout': layout, 'themeId': 'classic-blue', 'relations': relations, 'summaries': [],
            'canvas': {'background': '#f4f7fb', 'watermark': {'enabled': False}, 'spacingH': spacing, 'spacingV': spacing}}


def expect(cond, message):
    if not cond:
        raise AssertionError(message)


class App:
    def __init__(self, browser, doc=None, phone=False, native=False):
        size = {'width': 390, 'height': 844} if phone else {'width': 1440, 'height': 900}
        self.phone = phone
        self.context = browser.new_context(viewport=size, locale='zh-TW', has_touch=phone, is_mobile=phone, accept_downloads=True)
        if native:
            self.context.add_init_script(NATIVE)
        self.page = page = self.context.new_page()
        page.set_default_timeout(6000)
        page.set_default_navigation_timeout(30000)
        self.errors = []
        page.on('pageerror', lambda e: self.errors.append(str(e)))
        page.goto(BASE + '/tools/serve.mjs')
        page.evaluate('d => localStorage.setItem("mindflow.doc.d1", d)', json.dumps(doc or make_doc()))
        self.open()

    def open(self):
        self.page.goto(f'{BASE}/editor.html?id=d1')
        self.page.wait_for_selector('.nodes-layer .mind-node')
        self.wait(1200)

    def wait(self, ms=350):
        self.page.wait_for_timeout(ms)

    def shot(self, name):
        self.page.screenshot(path=str(EV / f'{name}-{LABEL}.png'))

    def js(self, code, arg=None):
        return self.page.evaluate(code, arg)

    def doc(self, id='d1'):
        self.wait(900)
        return json.loads(self.js('id => localStorage.getItem("mindflow.doc." + id)', id))

    def node(self, id):
        return f'.nodes-layer [data-node-id="{id}"]'

    def present(self):
        if self.phone:
            self.page.tap('[data-touch-action="more"]')
            self.page.tap('[data-mobile-more="present"]')
        else:
            self.page.click('#presentation-button')
        self.wait(700)

    def step(self):
        return self.js("""() => { const dots = [...document.querySelectorAll('[data-presentation-step]')]
          return [dots.findIndex(d => d.classList.contains('is-active')) + 1, dots.length] }""")

    def title_shown(self):
        return self.page.is_visible('.presentation-slide__title')

    def panel(self, tab):
        if self.js("document.querySelector('#sidepanel').classList.contains('is-collapsed')"):
            self.page.click('#theme-button')
        self.page.click(f'[data-panel-tab="{tab}"]')
        self.wait()

    def select_relation(self):
        self.js("document.querySelector('.relation-overlay .relation-hitarea').dispatchEvent(new MouseEvent('click', {bubbles: true}))")
        self.wait()

    def relation_menu(self):
        self.js("""() => { const hit = document.querySelector('.relation-overlay .relation-hitarea'), p = hit.getPointAtLength(hit.getTotalLength() * .3)
          const s = new DOMPoint(p.x, p.y).matrixTransform(hit.getScreenCTM())
          hit.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true, clientX: s.x, clientY: s.y})) }""")
        self.wait()

    def export_png(self):
        self.page.click('#export-button')
        self.page.click('[data-export-format="png"]')
        with self.page.expect_download(timeout=20000) as info:
            self.page.click('[data-export-submit]')
        return Path(info.value.path()).read_bytes()


# ── 舊檔不能變樣：同一步驟在改前改後各拍一張，最後比像素 ──
@case
def compat_old_file(browser):
    for name, doc in [('mindmap', make_doc(spacing=30)), ('wide', make_doc(spacing=80)), ('narrow', make_doc('org', spacing=10))]:
        app = App(browser, doc)
        app.page.mouse.move(5, 890)
        app.page.locator('#canvas').screenshot(path=str(EV / f'compat-{name}-{LABEL}.png'))
        (EV / f'compat-{name}-export-{LABEL}.png').write_bytes(app.export_png())
        app.context.close()
    return app


@case
def b161_title(browser):
    app = App(browser)
    app.present()
    app.shot('B161-desktop')
    expect(app.title_shown(), '第一頁不是標題頁')
    expect(app.page.inner_text('.presentation-slide__title') == '年度計畫', '標題不是中心主題')
    expect(app.page.inner_text('.presentation-slide__date') == '2026 年 12 月 20 日', '日期不是最後修改日')
    app.context.close()
    phone = App(browser, phone=True)
    phone.present()
    phone.shot('B161-phone')
    expect(phone.title_shown(), '手機第一頁不是標題頁')
    return phone


@case
def b162_overview(browser):
    app = App(browser)
    app.present()
    app.page.keyboard.press('ArrowRight'); app.wait(600)
    app.shot('B162-desktop')
    cells = app.page.locator('.presentation-slide__cell')
    expect(cells.count() == 5, f'總覽格數 {cells.count()}')
    total = app.step()[1]
    expect(app.step()[0] == 2, f'總覽是第 {app.step()[0]} 頁')
    cells.nth(2).click(); app.wait(900)
    app.shot('B162-jumped')
    jumped = app.step()[0]
    expect(jumped > 3 and not app.page.is_visible('.presentation-slide'), f'點第三格停在第 {jumped} 頁')
    expect(app.js("document.querySelector('.nodes-layer [data-node-id=c]').classList.contains('is-presentation-visible')"), '跳到的不是客服那一段')
    app.page.keyboard.press('ArrowLeft'); app.wait(500)
    expect(app.step() == [jumped - 1, total], '上一頁頁數不對')
    for _ in range(jumped - 3):
        app.page.keyboard.press('ArrowLeft')
    app.wait(500)
    expect(app.step()[0] == 2 and cells.count() == 5, '退回總覽')
    app.page.mouse.click(40, 450); app.wait(500)
    expect(app.title_shown() and app.step()[0] == 1, '點左半邊沒回標題頁')
    app.page.mouse.click(1400, 450); app.wait(500)
    expect(app.step()[0] == 2, '點右半邊沒到總覽')
    app.page.keyboard.press('Tab'); app.page.keyboard.press('Tab')
    app.page.keyboard.press('Enter'); app.wait(800)
    expect(app.step()[0] > 3 and not app.page.is_visible('.presentation-slide'), f'Tab＋Enter 沒跳過去 {app.step()}')
    app.page.keyboard.press('Escape'); app.wait(500)
    expect(not app.page.is_visible('.presentation-slide'), 'Esc 後投影片還在')
    app.context.close()
    one = make_doc(relation=False)
    one['root']['children'] = one['root']['children'][:1]
    app = App(browser, one)
    app.present()
    app.page.keyboard.press('ArrowRight'); app.wait(500)
    expect(app.page.locator('.presentation-slide__cell').count() == 0 and not app.page.is_visible('.presentation-slide'), '只有一支也出現總覽')
    app.context.close()
    phone = App(browser, phone=True)
    phone.present()
    phone.page.touchscreen.tap(360, 120); phone.wait(700)
    phone.shot('B162-phone')
    expect(phone.page.locator('.presentation-slide__cell').count() == 5, '手機右側點一下沒到總覽')
    phone.page.locator('.presentation-slide__cell').nth(1).tap(); phone.wait(900)
    expect(phone.step()[0] > 3, f'手機點格子沒跳 {phone.step()}')
    return phone


@case
def b309_versions(browser):
    app = App(browser)
    app.page.keyboard.press('Shift+Alt+H'); app.wait()
    field = app.page.locator('.history-save input')
    field.click()
    # 注音組字中按 Enter、Esc：不能存、不能關
    cdp = app.context.new_cdp_session(app.page)
    cdp.send('Input.imeSetComposition', {'text': 'ㄉㄧㄥ', 'selectionStart': 3, 'selectionEnd': 3})
    cdp.send('Input.dispatchKeyEvent', {'type': 'rawKeyDown', 'key': 'Enter', 'code': 'Enter', 'windowsVirtualKeyCode': 229})
    for key in ('Enter', 'Escape'):
        app.js("k => document.querySelector('.history-save input').dispatchEvent(new KeyboardEvent('keydown', {key: k, isComposing: true, keyCode: 229, bubbles: true, cancelable: true}))", key)
    app.wait()
    expect(app.page.locator('.history-list__item.is-named').count() == 0, '組字中就存了')
    expect(app.page.is_visible('.history-panel'), '組字中按 Esc 把面板關了')
    cdp.send('Input.insertText', {'text': '定稿給老闆'})
    app.page.keyboard.press('Enter'); app.wait(600)
    expect(app.page.locator('.history-list__item.is-named').count() == 1, '沒有存成取名版本')
    app.shot('B309-desktop')
    expect('定稿給老闆' in app.page.inner_text('.history-list'), '清單沒有名字')
    remove = app.page.locator('.history-preview__remove')
    remove.click()
    expect(app.page.locator('.history-list__item.is-named').count() == 1, '按一下就刪了')
    remove.click(); app.wait()
    expect(app.page.locator('.history-list__item.is-named').count() == 0, '刪不掉')
    app.context.close()
    phone = App(browser, phone=True)
    phone.js("() => import('/js/editor/actions.js').then(m => m.runAction('history'))"); phone.wait()
    phone.page.fill('.history-save input', '出門前的版本')
    phone.page.tap('.history-save button'); phone.wait(600)
    phone.shot('B309-phone')
    expect(phone.page.locator('.history-list__item.is-named').count() == 1, '手機沒存成')
    box = phone.page.locator('.history-save button').bounding_box()
    expect(box['x'] + box['width'] <= 390, '手機上按鈕超出畫面')
    return phone


@case
def a283_caps(browser):
    app = App(browser)
    app.select_relation()
    app.panel('style')
    app.page.select_option('[data-relation-cap="start"]', 'dot', timeout=3000)
    app.page.select_option('[data-relation-cap="end"]', 'diamond')
    app.wait()
    expect(app.page.locator('.relation-overlay .relation-tail').get_attribute('data-cap') == 'dot', '起點沒畫圓點')
    saved = app.doc()['relations'][0]
    expect((saved['startCap'], saved['endCap']) == ('dot', 'diamond'), f'沒存 {saved}')
    app.shot('A283-desktop')
    radius = app.page.locator('.relation-endpoint[data-handle="toId"]').get_attribute('r')
    expect(int(radius) >= 19, f'選取圈比菱形小 r={radius}')
    end = app.page.locator('.relation-endpoint[data-handle="toId"]').bounding_box()
    app.page.screenshot(path=str(EV / f'A283-selected-end-{LABEL}.png'), clip={'x': end['x'] - 20, 'y': end['y'] - 20, 'width': end['width'] + 40, 'height': end['height'] + 40})
    (EV / f'A283-export-{LABEL}.png').write_bytes(app.export_png())
    svg = app.js("() => import('/js/io/export.js').then(m => m.documentToSvg(JSON.parse(localStorage.getItem('mindflow.doc.d1'))))")
    expect('data-relation-tail="r1"' in svg and ' A ' in svg, 'SVG 沒有起點')
    for format in ['pdf']:
        app.page.click('#export-button')
        app.page.click(f'[data-export-format="{format}"]')
        with app.page.expect_download(timeout=20000) as info:
            app.page.click('[data-export-submit]')
        (EV / f'A283-export-{LABEL}.pdf').write_bytes(Path(info.value.path()).read_bytes())
    app.relation_menu()
    app.page.hover('.context-menu .has-submenu >> nth=1')
    app.wait()
    app.shot('A283-menu')
    app.page.click('.context-menu [data-context-action="relationCap:end:square"]'); app.wait()
    expect(app.doc()['relations'][0]['endCap'] == 'square', '右鍵選單沒改到')
    app.page.keyboard.press('Control+z'); app.wait()
    expect(app.doc()['relations'][0]['endCap'] == 'diamond', '復原沒退一步')
    app.context.close()
    phone = App(browser, phone=True)
    phone.wait(1000)
    phone.select_relation()
    state = phone.js("() => [document.body.className, !!document.querySelector('.relation-overlay.is-selected')]")
    expect('has-node-selection' not in state[0] and state[1], f'手機沒選到線 {state}')
    phone.page.tap('.mobile-bottom-toolbar button:has-text("主題")'); phone.wait()
    phone.page.tap('[data-panel-tab="style"]'); phone.wait(700)
    phone.page.select_option('[data-relation-cap="end"]', 'arrow', timeout=3000)
    phone.page.locator('[data-relation-cap="end"]').scroll_into_view_if_needed(); phone.wait()
    phone.shot('A283-phone')
    expect(phone.doc()['relations'][0]['endCap'] == 'arrow', '手機沒改到')
    return phone


@case
def a260_spacing(browser):
    app = App(browser, make_doc('org', relation=False))
    app.panel('style')
    h = app.page.locator('[data-spacing="spacingH"]')
    expect((h.get_attribute('min'), h.get_attribute('max')) == ('-30', '200'), f'組織圖水平 {h.get_attribute("min")}～{h.get_attribute("max")}')
    overlap = """() => { const r = [...document.querySelectorAll('.nodes-layer .mind-node')].map(e => e.getBoundingClientRect())
      return r.some((a, i) => r.slice(i + 1).some(b => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1)) }"""
    for value, label in [(200, 'max'), (-30, 'min')]:
        h.fill(str(value)); app.page.locator('[data-spacing="spacingV"]').fill(str(value)); app.wait(900)
        saved = app.doc()['canvas']
        expect((saved['spacingH'], saved['spacingV']) == (value, value), f'沒存到 {saved["spacingH"]} {saved["spacingV"]}')
        app.js("() => import('/js/editor/actions.js').then(m => m.runAction('fitToScreen'))")
        app.wait(900)
        app.shot(f'A260-org-{label}')
        expect(not app.js(overlap), f'{value} 時節點重疊')
    app.open()
    expect(app.doc()['canvas']['spacingH'] == -30, '重開後值跑掉')
    app.context.close()
    app = App(browser)
    app.panel('style')
    expect(app.page.locator('[data-spacing="spacingH"]').get_attribute('min') == '2', '心智圖水平下限不是 2')
    expect(app.page.locator('[data-spacing="spacingV"]').get_attribute('min') == '-30', '心智圖垂直下限不是 -30')
    return app


@case
def a340_new_map_layout(browser):
    app = App(browser)
    app.panel('layout')
    app.page.select_option('[data-new-map-layout]', 'org', timeout=3000)
    app.page.locator('[data-new-map-layout]').scroll_into_view_if_needed()
    app.shot('A340-desktop')
    expect(app.doc()['layout'] == 'mindmap-both', '現有的圖被改了版型')
    app.page.goto(f'{BASE}/index.html'); app.wait(1200)
    app.page.click('#create-document')
    app.page.wait_for_url('**/editor.html?id=*'); app.page.wait_for_selector('.nodes-layer .mind-node'); app.wait(900)
    new_id = app.page.url.split('id=')[1].split('&')[0]
    app.shot('A340-new-map')
    expect(app.doc(new_id)['layout'] == 'org', f'新圖版型 {app.doc(new_id)["layout"]}')
    app.page.goto(f'{BASE}/editor.html'); app.page.wait_for_url('**id=*'); app.wait(900)
    expect(app.doc(app.page.url.split('id=')[1])['layout'] == 'org', '直接開編輯器的新圖沒套用')
    app.context.close()
    phone = App(browser, phone=True)
    phone.wait(800)
    phone.page.tap('.nodes-layer [data-node-id="root"]')
    phone.page.tap('[data-touch-action="more"]')
    phone.page.tap('[data-mobile-more="layout"]'); phone.wait(700)
    phone.page.select_option('[data-new-map-layout]', 'timeline-h', timeout=3000)
    phone.page.locator('[data-new-map-layout]').scroll_into_view_if_needed(); phone.wait()
    phone.shot('A340-phone')
    return phone


@case
def b024_highlight(browser):
    app = App(browser)
    app.page.click(app.node('a'))
    app.page.click(app.node('c'), modifiers=['Control'])
    app.wait(500)
    app.page.click('[data-node-highlight-toggle]', timeout=3000)
    app.shot('B024-picker')
    app.page.click('[data-highlight="#fff176"]'); app.wait()
    app.shot('B024-desktop')
    kids = {n['id']: n for n in app.doc()['root']['children']}
    expect(all('background-color' in (kids[i]['richText'] or '') for i in 'ac') and not kids['b']['richText'], '兩個節點沒一起上色')
    png = app.export_png()
    (EV / f'B024-export-{LABEL}.png').write_bytes(png)
    app.page.keyboard.press('Control+z'); app.wait()
    kids = {n['id']: n for n in app.doc()['root']['children']}
    expect(not kids['a']['richText'] and not kids['c']['richText'], '一次復原沒有兩個都退')
    app.context.close()
    phone = App(browser, phone=True)
    phone.page.tap(phone.node('a')); phone.wait()
    phone.page.tap('[data-touch-action="more"]')
    phone.page.tap('[data-mobile-more="text"]'); phone.wait(700)
    phone.page.tap('[data-node-highlight-toggle]', timeout=3000); phone.wait()
    phone.shot('B024-phone')
    phone.page.tap('[data-highlight="#bbdefb"]'); phone.wait()
    expect('background-color' in (phone.doc()['root']['children'][0]['richText'] or ''), '手機沒上色')
    return phone


@case
def m031_comment(browser):
    app = App(browser)
    app.page.click(app.node('a'))
    app.page.click('#more-button'); app.wait()
    app.shot('M-031-more')
    more = app.page.inner_text('.more-menu')
    app.page.keyboard.press('Escape')
    app.js("() => document.querySelector('.insert-menu') || null")
    insert = app.js("() => document.querySelector('.insert-menu').textContent")
    expect('評論' not in more, '更多選單還有評論')
    expect('評論' not in insert, '插入選單還有評論')
    expect('即將推出' not in more and '團隊協作' not in more, '更多選單還有即將推出')
    app.page.click(app.node('a'))
    app.page.keyboard.press('Control+Alt+r'); app.wait()
    expect(not app.js("document.body.innerText.includes('即將推出')"), 'Ctrl+Alt+R 還會跳即將推出')
    return app


@case
def a214_share(browser):
    app = App(browser)
    app.page.click('#share-button'); app.wait()
    app.shot('A214-desktop')
    expect(app.page.is_visible('.export-dialog'), '電腦按分享沒有打開匯出視窗')
    app.context.close()
    phone = App(browser, phone=True, native=True)
    phone.shot('A214-phone-bar')
    expect(phone.page.is_visible('#share-button'), '手機上看不到分享鈕')
    for id in ['#share-button', '#export-button', '#more-button']:
        box = phone.page.locator(id).bounding_box()
        expect(box['x'] >= 0 and box['x'] + box['width'] <= 390, f'{id} 超出畫面')
    phone.page.tap('#share-button'); phone.wait()
    phone.shot('A214-phone')
    visible = phone.js("() => [...document.querySelectorAll('[data-export-format]')].filter(e => e.offsetParent).map(e => e.dataset.exportFormat)")
    expect(sorted(visible) == ['jpg', 'mindflow', 'png'], f'分享視窗的格式 {visible}')
    expect(not phone.page.is_visible('[data-export-submit]'), '分享視窗還有「存到手機」')
    for format, ext in [('mindflow', '.mindflow'), ('png', '.png')]:
        if not phone.page.is_visible('.export-dialog'):
            phone.page.tap('#share-button')
        phone.page.tap(f'[data-export-format="{format}"]')
        phone.page.tap('[data-export-share]'); phone.wait(2500)
        shared = phone.js('window.__shared')
        expect(shared and shared[-1]['files'][0].endswith(ext), f'沒有叫出系統分享 {ext}：{shared}')
    phone.page.evaluate("() => document.querySelector('.export-dialog').close()")
    phone.page.tap('#export-button'); phone.wait()
    expect(phone.page.locator('[data-export-format]:visible').count() > 3 and phone.page.is_visible('[data-export-submit]'), '匯出視窗被分享模式弄壞了')
    return phone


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
