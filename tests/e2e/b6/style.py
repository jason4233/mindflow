"""6B 樣式版型（電腦）。用法：python P/tools/guard.py --browsers 1 --timeout 600 -- python <樹>/tests/e2e/b6/style.py <要測的樹> <before|after>"""
import json, subprocess, sys, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
TREE = Path(sys.argv[1]).resolve()
LABEL = sys.argv[2]
P = next(p for p in Path(__file__).resolve().parents if (p / 'briefs').is_dir())
EV = P / 'evidence' / 'b6' / '6B'
EV.mkdir(parents=True, exist_ok=True)
PORT = int(__import__('os').environ.get('MF_PORT', 19030))
BASE = f'http://127.0.0.1:{PORT}'
CASES = []


def case(fn):
    CASES.append(fn)
    return fn


def node(id, text, children=(), **extra):
    return {'id': id, 'text': text, 'children': list(children), 'collapsed': False, 'side': None, 'style': {},
            'richText': None, 'notes': None, 'link': None, 'icons': [], 'image': None, **extra}


def make_doc(big=False):
    if big:
        kids = [node(f'b{i}', f'這是一個比較長的分支主題 {i}', [node(f'b{i}c{j}', f'子項目內容說明 {i}-{j}') for j in range(5)],
                     side='right' if i % 2 else 'left') for i in range(6)]
    else:
        kids = [node('a', '分支甲', side='right'), node('b', '分支乙', side='right'), node('c', '分支丙', side='left'),
                node('d', '分支丁', side='left'), node('e', '分支戊', side='right')]
    return {'id': 'd1', 'title': '樣式測試', 'createdAt': '2026-01-01T00:00:00Z', 'updatedAt': '2026-01-01T00:00:00Z',
            'root': node('root', '中心主題', kids), 'layout': 'mindmap-both', 'themeId': 'classic-blue', 'relations': [], 'summaries': [],
            'canvas': {'background': '#f4f7fb', 'watermark': {'enabled': False}, 'spacingH': 30, 'spacingV': 30}}


def expect(cond, message):
    if not cond:
        raise AssertionError(message)


class App:
    def __init__(self, browser, big=False):
        self.context = browser.new_context(viewport={'width': 1440, 'height': 900}, locale='zh-TW')
        self.page = page = self.context.new_page()
        page.set_default_timeout(8000)
        page.set_default_navigation_timeout(30000)  # 機器忙時開頁會超過幾秒
        self.errors = []
        page.on('pageerror', lambda e: self.errors.append(str(e)))
        page.goto(BASE + '/tools/serve.mjs')
        page.evaluate('d => localStorage.setItem("mindflow.doc.d1", d)', json.dumps(make_doc(big)))
        self.open()

    def open(self):
        self.page.goto(f'{BASE}/editor.html?id=d1')
        self.page.wait_for_selector('.nodes-layer .mind-node')
        self.page.wait_for_timeout(700)

    def wait(self, ms=350):
        self.page.wait_for_timeout(ms)

    def shot(self, name):
        self.page.screenshot(path=str(EV / f'{name}-{LABEL}.png'))

    def panel_open(self):
        return self.page.evaluate("!document.querySelector('#sidepanel').classList.contains('is-collapsed')")

    def open_panel(self, tab='style'):
        if not self.panel_open():
            self.page.click('#theme-button')
        self.page.click(f'[data-panel-tab="{tab}"]')
        self.wait()

    def zoom(self):
        return int(self.page.inner_text('#zoom-display').rstrip('%'))

    def hidden_nodes(self):
        return self.page.evaluate("""() => {
          const panel = document.querySelector('#sidepanel:not(.is-collapsed)')
          const right = panel ? panel.getBoundingClientRect().left : innerWidth
          return [...document.querySelectorAll('.nodes-layer .mind-node')].filter(el => {
            const r = el.getBoundingClientRect()
            return r.left < 0 || r.right > right || r.top < 0 || r.bottom > innerHeight
          }).length }""")

    def click_node(self, id, **kwargs):
        self.page.click(f'.nodes-layer [data-node-id="{id}"]', **kwargs)
        self.wait(200)

    def doc(self):
        self.wait(900)
        return json.loads(self.page.evaluate('localStorage.getItem("mindflow.doc.d1")'))

    def style(self, id):
        def find(n):
            if n['id'] == id:
                return n
            return next((hit for hit in map(find, n['children']) if hit), None)
        return find(self.doc()['root'])['style']


@case
def d037_panel(browser):
    app = App(browser)
    app.shot('D-037')
    expect(not app.panel_open(), '第一次開圖側欄是開的')
    app.page.click('#theme-button'); app.wait()
    app.open()
    expect(app.panel_open(), '開著離開，再開沒有記住')
    app.page.click('#close-sidepanel-button'); app.open()
    expect(not app.panel_open(), '按過關閉，重開又出現')
    return app


@case
def a212_style_button(browser):
    app = App(browser)
    app.page.click('#style-panel-button'); app.wait()
    expect(app.panel_open() and app.page.is_visible('[data-shape="rounded"]'), '樣式鈕沒有打開樣式分頁')
    app.page.click('#style-panel-button'); app.wait()
    expect(not app.panel_open(), '再按一次沒有收起')
    return app


@case
def d038_open_fits(browser):
    app = App(browser, big=True)
    app.shot('D-038')
    expect(app.hidden_nodes() == 0, f'開檔有 {app.hidden_nodes()} 個節點看不到（{app.zoom()}%）')
    return app


@case
def d039_fit_cap(browser):
    app = App(browser)
    app.open_panel()
    app.page.click('#fit-button'); app.wait(500)
    app.shot('D-039')
    expect(app.zoom() <= 100, f'適應放到 {app.zoom()}%')
    expect(app.hidden_nodes() == 0, f'適應後 {app.hidden_nodes()} 個節點被蓋住')
    big = App(browser, big=True)
    big.open_panel()
    big.page.click('#fit-button'); big.wait(500)
    expect(big.hidden_nodes() == 0, f'大圖開著側欄按適應，{big.hidden_nodes()} 個看不到')
    big.context.close()
    return app


@case
def d040_timeline(browser):
    app = App(browser)
    app.open_panel('layout')
    app.page.click('[data-layout-id="timeline-v"]'); app.wait()
    expect(app.doc()['layout'] == 'timeline-v', f"文件寫的是 {app.doc()['layout']}")
    app.page.evaluate("localStorage.removeItem('mindflow.gamma.d1')")
    app.open()
    expect(app.doc()['layout'] == 'timeline-v', '沒有本機紀錄（換機）就變回去了')
    app.open_panel('layout')
    app.page.click('[data-layout-id="org"]'); app.wait()
    app.page.keyboard.press('Control+z'); app.wait()
    expect(app.doc()['layout'] == 'timeline-v', '復原回不到垂直時間軸')
    return app


@case
def a020_f4_two_nodes(browser):
    app = App(browser)
    app.click_node('a'); app.click_node('c', modifiers=['Control'])
    app.page.keyboard.press('F4'); app.wait()
    relations = app.doc()['relations']
    expect(len(relations) == 1 and {relations[0]['fromId'], relations[0]['toId']} == {'a', 'c'}, f'沒有直接連起來 {relations}')
    app.page.keyboard.press('Control+z')
    expect(app.doc()['relations'] == [], '復原沒退掉')
    return app


@case
def b029_clear_style(browser):
    app = App(browser)
    app.open_panel()
    app.click_node('a')
    app.page.keyboard.press('Control+b'); app.wait()
    expect(app.style('a').get('bold'), '前置：粗體沒套上')
    app.page.keyboard.press('Control+Alt+0'); app.wait()
    expect(not app.style('a'), f"快捷鍵沒清掉 {app.style('a')}")
    app.page.keyboard.press('Control+z'); app.wait()
    expect(app.style('a').get('bold'), '復原沒回來')
    app.page.click('[data-clear-style]'); app.wait()
    expect(not app.style('a'), '按鈕沒清掉')
    return app


@case
def b025_b017_b018_text(browser):
    app = App(browser)
    app.open_panel()
    app.click_node('a')
    app.page.click('[data-node-align="right"]'); app.wait()
    expect(app.style('a').get('align') == 'right', '只選取時改不了對齊')
    app.page.select_option('[data-node-size]', '48'); app.wait()
    expect(app.style('a').get('fontSize') == 48, '字級沒有 48')
    app.page.select_option('[data-map-font]', 'cursive'); app.wait()
    expect(all(app.style(i).get('fontFamily') == 'cursive' for i in ['root', 'a', 'c', 'e']), '整張圖字型沒全換')
    app.shot('B017')
    app.page.keyboard.press('Control+z'); app.wait()
    expect(not app.style('c').get('fontFamily'), '整張圖換字型沒有一次退回')
    return app


@case
def b037_sticky_painter(browser):
    app = App(browser)
    app.click_node('a')
    app.page.keyboard.press('Control+b'); app.wait()
    app.page.dblclick('#format-painter-button'); app.wait()
    expect(app.page.is_visible('.painter-hint'), '沒有提示列')
    app.click_node('b'); app.click_node('c')
    app.shot('B037')
    expect(app.style('b').get('bold') and app.style('c').get('bold'), '刷一次就結束了')
    app.page.keyboard.press('Escape'); app.wait()
    expect(not app.page.is_visible('.painter-hint'), 'Esc 後提示還在')
    app.click_node('d')
    expect(not app.style('d').get('bold'), 'Esc 後還在刷')
    return app


@case
def already_zoom_keys_and_ctrl_g(browser):
    app = App(browser)
    app.page.keyboard.press('Control+='); app.wait()
    expect(app.zoom() > 100, f'Ctrl+= 沒放大 {app.zoom()}')
    app.page.keyboard.press('Control+-'); app.page.keyboard.press('Control+-'); app.wait()
    expect(app.zoom() < 100, f'Ctrl+- 沒縮小 {app.zoom()}')
    app.click_node('a')
    app.page.keyboard.press('Control+g'); app.wait()
    expect(app.page.evaluate("document.querySelector('#canvas').classList.contains('is-format-painting')"), 'Ctrl+G 沒進格式刷')
    return app


server = subprocess.Popen(['node', 'tools/serve.mjs', str(PORT)], cwd=TREE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
print('server pid', server.pid, 'port', PORT)
failed = 0
try:
    for _ in range(50):
        try:
            urllib.request.urlopen(BASE + '/editor.html', timeout=1); break
        except OSError:
            time.sleep(0.2)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        for fn in CASES:
            try:
                app = fn(browser)
                expect(not app.errors, f'頁面錯誤 {app.errors}')
                app.context.close()
                print('PASS', fn.__name__)
            except Exception as error:
                failed += 1
                print('FAIL', fn.__name__, str(error).split('\n')[0])
            for context in browser.contexts:
                context.close()
        browser.close()
finally:
    server.kill()
    server.wait()
    print('server closed', server.pid)
print(f'{len(CASES) - failed}/{len(CASES)} 通過')
sys.exit(1 if failed else 0)
