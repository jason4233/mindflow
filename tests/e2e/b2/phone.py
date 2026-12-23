"""第 2 批 B：手機選單、首頁、返回鍵、按鈕大小。
用法：python tools/guard.py --browsers 1 --timeout 900 -- python <樹>/tests/e2e/b2/phone.py <要測的樹> <before|after> [名稱片段]
有任何一條失敗就回傳非零。截圖存 evidence/b2/phone/。"""
import json, subprocess, sys, time, traceback, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
TREE = Path(sys.argv[1]).resolve()
LABEL = sys.argv[2]
ONLY = sys.argv[3] if len(sys.argv) > 3 else ''
P = next(p for p in Path(__file__).resolve().parents if (p / 'briefs').is_dir())
EV = P / 'evidence' / 'fallback' / 'e2e' / 'b2' / 'phone'
EV.mkdir(parents=True, exist_ok=True)
PORT = int(__import__('os').environ.get('B2_PORT', 18860))
BASE = f'http://127.0.0.1:{PORT}'
SIZES = {'直': (390, 844), '橫': (844, 390)}
CASES = []
# 假的 Android 外殼：只提供返回鍵
NATIVE = """window.Capacitor = { isNativePlatform: () => true, Plugins: { App: {
  addListener: (name, fn) => { (window.__app ||= {})[name] = fn; return Promise.resolve({ remove() {} }) },
  minimizeApp: () => { window.__left = true; return Promise.resolve() } } } }"""


def case(fn):
    CASES.append(fn)
    return fn


def node(id, text, children=(), **extra):
    return {'id': id, 'text': text, 'children': list(children), 'collapsed': False, 'side': None, 'style': {},
            'richText': None, 'notes': None, 'link': None, 'icons': [], 'image': None, **extra}


def make_doc(id='d1', title='手機測試'):
    return {'id': id, 'title': title, 'createdAt': '2026-01-01T00:00:00Z', 'updatedAt': '2026-01-01T00:00:00Z',
            'root': node('root', '中心主題', [node('a', '分支甲', [node('a1', '甲一')], side='right'), node('b', '分支乙', side='right'),
                                           node('c', '分支丙', side='left')]),
            'layout': 'mindmap-both', 'themeId': 'classic-blue', 'relations': [], 'summaries': [],
            'canvas': {'background': '#f4f7fb', 'watermark': {'enabled': False}, 'spacingH': 30, 'spacingV': 30}}


def expect(cond, message):
    if not cond:
        raise AssertionError(message)


class App:
    def __init__(self, browser, shape, phone=True, native=False, url='editor.html?id=d1'):
        width, height = SIZES[shape] if phone else (1440, 900)
        self.shape, self.phone = shape, phone
        self.context = browser.new_context(viewport={'width': width, 'height': height}, locale='zh-TW', has_touch=phone, is_mobile=phone)
        if native:
            self.context.add_init_script(NATIVE)
        self.page = page = self.context.new_page()
        page.set_default_timeout(6000)
        self.errors = []
        page.on('pageerror', lambda e: self.errors.append(str(e)))
        page.goto(BASE + '/tools/serve.mjs')
        for i, title in [(1, '手機測試'), (2, '分支筆記'), (3, '分支清單')]:
            page.evaluate('([k, v]) => localStorage.setItem(k, v)', [f'mindflow.doc.d{i}', json.dumps(make_doc(f'd{i}', title))])
        # 正式版的首頁靠目錄列出文件，造假資料時目錄一起寫
        page.evaluate("rows => localStorage.setItem('mindflow.docs.index', JSON.stringify({ version: 2, docs: rows, trash: [], favorites: [] }))",
                      [{'id': f'd{i}', 'title': title, 'createdAt': '2026-01-01T00:00:00Z', 'updatedAt': '2026-01-01T00:00:00Z', 'thumbnail': ''} for i, title in [(1, '手機測試'), (2, '分支筆記'), (3, '分支清單')]])
        page.goto(f'{BASE}/{url}')
        page.wait_for_selector('.nodes-layer .mind-node' if 'editor' in url else '.document-card')
        page.wait_for_timeout(900)
        self.cdp = self.context.new_cdp_session(page)

    def wait(self, ms=350):
        self.page.wait_for_timeout(ms)

    def tap(self, x, y):
        self.page.touchscreen.tap(x, y)
        self.wait()

    def touch(self, type, points):
        self.cdp.send('Input.dispatchTouchEvent', {'type': type, 'touchPoints': [{'x': x, 'y': y} for x, y in points]})

    def hold(self, x, y):
        self.touch('touchStart', [(x, y)])
        self.wait(800)
        self.touch('touchEnd', [])
        self.wait()

    def swipe(self, x1, y, x2):
        self.touch('touchStart', [(x1, y)])
        for i in range(1, 6):
            self.touch('touchMove', [(x1 + (x2 - x1) * i / 5, y)])
            self.wait(16)
        self.touch('touchEnd', [])
        self.wait()

    def center(self, selector):
        box = self.page.locator(selector).first.bounding_box()
        expect(box, f'看不到 {selector}')
        return box['x'] + box['width'] / 2, box['y'] + box['height'] / 2

    def press(self, selector):
        # 選到節點時底部換成節點動作列：同一顆在「更多」裡
        if selector.startswith('[data-mobile-action=') and not self.visible(selector) and self.visible('[data-touch-action="more"]'):
            self.page.locator('[data-touch-action="more"]').first.tap()
            self.wait()
            selector = selector.replace('data-mobile-action', 'data-mobile-more')
        self.page.locator(selector).first.tap()
        self.wait()

    def deselect(self):
        """點空白取消選取：選取節點旁的浮動鈕才不會蓋住下一個要點的節點。"""
        self.tap(*self.blank())

    def node(self, id):
        return f'.nodes-layer .mind-node[data-node-id="{id}"]'

    def blank(self):
        """畫布上一個沒有任何東西的點。"""
        return self.page.evaluate("""() => {
          for (let y = innerHeight - 190; y > 80; y -= 23) for (let x = 20; x < innerWidth - 20; x += 31) {
            const t = document.elementFromPoint(x, y)
            if (t && ['canvas', 'world', 'nodes-layer', 'connections-layer'].includes(t.id)) return [x, y]
          }
          return null }""")

    def visible(self, selector):
        return self.page.locator(selector).first.is_visible()

    def doc(self):
        return self.page.evaluate('JSON.parse(localStorage.getItem("mindflow.doc.d1"))')

    def selected(self):
        return sorted(self.page.locator('.mind-node.is-selected').evaluate_all('els => els.map(e => e.dataset.nodeId)'))

    def reachable(self, selector):
        """元素整個在畫面裡、而且最上層就是它（需要的話先在它的容器裡捲過去）。"""
        return self.page.locator(selector).last.evaluate("""el => { el.scrollIntoView({ block: 'nearest' }); const r = el.getBoundingClientRect()
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
          return r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && (el === hit || el.contains(hit)) }""")

    def back(self):
        self.page.evaluate('window.__app.backButton()')
        self.wait(500)

    def shot(self, name):
        self.page.screenshot(path=str(EV / f'{name}-{self.shape}-{LABEL}.png'))

    def close(self):
        errors = self.errors
        self.context.close()
        expect(not errors, errors)


def both(fn):
    def run(browser):
        for shape in SIZES:
            try:
                fn(browser, shape)
            except Exception as e:
                raise AssertionError(f'[{shape}] {e}') from e
    run.__name__ = fn.__name__
    CASES.append(run)
    return run


@both
def outside_closes_menu(browser, shape):
    app = App(browser, shape)
    for where in ['blank', 'topbar', 'bottombar', 'othernode']:
        app.hold(*app.center(app.node('b')))
        expect(app.visible('.context-menu'), '長按節點沒有選單')
        menu = app.page.locator('.context-menu').bounding_box()
        before = (json.dumps(app.doc()['root']), app.selected(), app.page.url)
        width = app.page.viewport_size['width']
        if where == 'blank':
            spot = app.page.evaluate("""m => { for (let y = 90; y < innerHeight - 90; y += 19) for (let x = 12; x < innerWidth - 12; x += 23) {
              if (x > m.x - 4 && x < m.x + m.width + 4 && y > m.y - 4 && y < m.y + m.height + 4) continue
              const t = document.elementFromPoint(x, y); if (t && ['canvas', 'world', 'nodes-layer'].includes(t.id)) return [x, y] } return null }""", menu)
        elif where == 'topbar':
            spot = app.center('#back-home')
        elif where == 'bottombar':
            spot = app.center('[data-mobile-action="theme"]')
        else:
            spot = app.center(app.node('c'))
        covered = app.page.evaluate('([x, y]) => Boolean(document.elementFromPoint(x, y)?.closest(".context-menu"))', spot)
        if covered:
            app.tap(*app.center('#back-home'))
            continue
        app.tap(*spot)
        expect(not app.visible('.context-menu'), f'點 {where} 選單沒關')
        expect((json.dumps(app.doc()['root']), app.selected(), app.page.url) == before, f'點 {where} 同時做了別的事 {app.selected()} {app.page.url}')
        expect(not app.visible('#sidepanel:not(.is-collapsed)'), f'點 {where} 打開了面板')
        # 關掉之後下一下照常有作用
        app.tap(*app.center(app.node('a')))
        expect(app.selected() == ['a'], f'關掉後下一下沒作用 {app.selected()}')
        app.deselect()
    app.close()


@both
def node_menu_fits(browser, shape):
    app = App(browser, shape)
    for id in ['c', 'b', 'root']:
        app.hold(*app.center(app.node(id)))
        app.shot(f'menu-{id}')
        expect(app.reachable('.context-menu > button:last-of-type'), f'{id} 最後一項看不到')
        for label in ['選擇', '插入']:
            app.page.locator('.context-menu > button.has-submenu', has_text=label).first.tap(position={'x': 30, 'y': 18})
            app.wait()
            sub = app.page.locator('.context-menu > button.has-submenu', has_text=label).locator('.context-submenu')
            expect(sub.is_visible(), f'{id} {label} 子選單沒展開')
            box = sub.bounding_box()
            expect(box['x'] >= 0 and box['x'] + box['width'] <= app.page.viewport_size['width'], f'{id} {label} 子選單超出左右 {box}')
            for i in range(sub.locator('button').count()):
                item = sub.locator('button').nth(i)
                item.scroll_into_view_if_needed()
                b = item.bounding_box()
                expect(b['y'] >= 0 and b['y'] + b['height'] <= app.page.viewport_size['height'], f'{id} {label} 第 {i} 項在畫面外 {b}')
            app.shot(f'submenu-{id}-{label}')
        expect(app.page.locator('.context-menu > button', has_text='插入關聯線').count() == 1, '節點選單沒有插入關聯線')
        app.tap(*app.center('#back-home'))
    app.close()


@both
def canvas_long_press(browser, shape):
    app = App(browser, shape)
    app.hold(*app.blank())
    app.shot('canvas-menu')
    expect(app.visible('.context-menu'), '長按空白沒有選單')
    text = app.page.locator('.context-menu').inner_text()
    for label in ['一鍵整理', '展開／收起', '全選', '懸浮節點']:
        expect(label in text, f'缺 {label}')
    expect(app.reachable('.context-menu > button:last-of-type'), '最後一項看不到')
    app.page.locator('.context-menu button', has_text='全選').last.tap()
    app.wait()
    expect(len(app.selected()) == 5, f'全選 {app.selected()}')
    # 手指移動是平移，不開選單
    x, y = app.blank()
    app.touch('touchStart', [(x, y)])
    app.touch('touchMove', [(x + 40, y)])
    app.wait(800)
    app.touch('touchEnd', [])
    expect(not app.visible('.context-menu'), '滑動開了選單')
    app.close()


@both
def entries(browser, shape):
    app = App(browser, shape)
    app.press(app.node('a'))
    app.press('[data-mobile-action="insert"]')
    app.shot('insert-menu')
    for label in ['概要', '關聯線', '演示', '全部展開', '全部收起']:
        item = app.page.locator('.insert-menu button', has_text=label)
        expect(item.count() == 1 and item.is_visible(), f'插入缺 {label}')
    expect(app.reachable('.insert-menu button'), '插入最後一項看不到')
    app.press('.insert-menu button:has-text("全部收起")')
    app.wait(1500)
    expect(all(n['collapsed'] for n in app.doc()['root']['children'] if n['children']), '全部收起沒作用')
    app.press('[data-mobile-action="insert"]')
    app.press('.insert-menu button:has-text("全部展開")')
    app.wait(1500)
    expect(not any(n['collapsed'] for n in app.doc()['root']['children']), '全部展開沒作用')
    # 中心主題自己收起來，全部展開也要救得回
    app.press('#fit-button')
    app.press(app.node('root') + ' [data-collapse-control]')
    app.wait(1200)
    expect(app.doc()['root']['collapsed'], '中心沒收起')
    app.press('#more-button')
    app.press('.more-menu button:has-text("全部展開")')
    app.wait(1500)
    expect(not app.doc()['root']['collapsed'] and app.page.locator('.nodes-layer .mind-node').count() == 5, '中心收合後全部展開沒作用')
    app.press('#more-button')
    app.shot('more-menu')
    box = app.page.locator('#more-button').bounding_box()
    over = app.page.locator('#more-button').evaluate('b => b.scrollWidth - b.clientWidth')
    expect(box['x'] + box['width'] <= app.page.viewport_size['width'] and over <= 0, f'三個點超出 {box} {over}')
    app.press('.more-menu button:has-text("演示")')
    expect(app.page.evaluate('document.body.classList.contains("is-presentation-mode")'), '更多的演示沒作用')
    app.close()


@both
def relation_on_phone(browser, shape):
    app = App(browser, shape)
    start = lambda: (app.press(app.node('b')), app.press('[data-mobile-action="insert"]'), app.press('.insert-menu button:has-text("關聯線")'))
    start()
    app.shot('relation-hint')
    expect(app.visible('.relation-hint') and '點另一個節點接過去，點空白取消' in app.page.locator('.relation-hint').inner_text(), '沒有說明')
    app.tap(*app.blank())
    expect(not app.visible('.relation-hint'), '點空白沒取消')
    app.tap(*app.center(app.node('c')))
    expect(not app.doc()['relations'], '取消後還接線')
    start()
    app.tap(*app.center(app.node('c')))
    app.wait(1200)
    app.shot('relation-done')
    expect([(r['fromId'], r['toId']) for r in app.doc()['relations']] == [('b', 'c')] and not app.visible('.relation-hint'), app.doc()['relations'])
    # 長按選單的「插入關聯線」也接得起來
    app.hold(*app.center(app.node('a')))
    app.press('.context-menu button:has-text("插入關聯線")')
    app.tap(*app.center(app.node('c')))
    app.wait(1200)
    expect(len(app.doc()['relations']) == 2, app.doc()['relations'])
    app.close()


@both
def multiselect_summary(browser, shape):
    app = App(browser, shape)
    app.hold(*app.center(app.node('a')))
    app.press('.context-menu button:has-text("多選")')
    expect('已選 1 個' in app.page.locator('.multiselect-hint').inner_text(), '沒有已選幾個')
    app.tap(*app.center(app.node('b')))
    expect(app.selected() == ['a', 'b'] and '已選 2 個' in app.page.locator('.multiselect-hint').inner_text(), app.selected())
    app.shot('multiselect')
    app.tap(*app.center(app.node('b')))
    expect(app.selected() == ['a'], f'再點要拿掉 {app.selected()}')
    app.tap(*app.center(app.node('b')))
    app.tap(*app.blank())
    expect(app.selected() == ['a', 'b'], f'點空白不該清掉 {app.selected()}')
    app.press('[data-mobile-action="insert"]')
    app.press('.insert-menu button:has-text("概要")')
    app.wait(1200)
    app.shot('summary')
    summaries = app.doc()['summaries']
    expect(len(summaries) == 1 and {summaries[0]['startNodeId'], summaries[0]['endNodeId']} == {'a', 'b'}, summaries)
    expect(not app.visible('.multiselect-hint'), '做完沒離開多選')
    app.press('#more-button')
    app.press('.more-menu button:has-text("多選")')
    app.press('.multiselect-hint button:has-text("完成")')
    expect(not app.visible('.multiselect-hint'), '完成沒離開')
    app.close()


@both
def note_buttons_visible(browser, shape):
    app = App(browser, shape)
    app.press(app.node('b'))
    app.press('[data-mobile-action="insert"]')
    app.press('.insert-menu button:has-text("備註")')
    drawer = '.feature-drawer:not([hidden])'
    for inset in [0, 260 if shape == '直' else 170]:
        app.page.evaluate('v => document.documentElement.style.setProperty("--mobile-keyboard-inset", v + "px")', inset)
        app.wait(200)
        app.shot(f'note-{inset}')
        for i in range(app.page.locator(f'{drawer} button').count()):
            state = app.page.locator(f'{drawer} button').nth(i).evaluate("""(b, inset) => { const r = b.getBoundingClientRect()
              return { ok: b === document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) && r.bottom <= innerHeight - inset && r.top >= 0, rect: [r.top, r.bottom], text: b.textContent } }""", inset)
            expect(state['ok'], f'鍵盤 {inset} 時按鈕被蓋住 {state}')
    app.close()


@both
def back_order_editor(browser, shape):
    app = App(browser, shape, native=True)
    here = lambda: 'editor.html' in app.page.url
    app.hold(*app.center(app.node('a')))
    app.page.locator('.context-menu > button.has-submenu', has_text='插入').tap(position={'x': 30, 'y': 18})
    app.wait()
    sub = '.context-menu button.has-submenu:has-text("插入") > .context-submenu'
    expect(app.visible(sub), '子選單沒開')
    app.back()
    expect(app.visible('.context-menu') and not app.visible(sub) and here(), '返回要先只關子選單')
    app.back()
    expect(not app.visible('.context-menu') and here(), '返回要關選單')
    for opener, popup in [('[data-mobile-action="insert"]', '.insert-menu'), ('#more-button', '.more-menu'), ('[data-mobile-action="layout"]', '#sidepanel:not(.is-collapsed)')]:
        app.press(opener)
        expect(app.visible(popup), f'{popup} 沒開')
        app.back()
        app.wait()
        expect(not app.page.locator(popup).count() or not app.page.evaluate('s => { const e = document.querySelector(s); return e && !e.hidden && e.getBoundingClientRect().left < innerWidth }', popup), f'返回沒關 {popup}')
        expect(here(), f'{popup} 時返回直接離開了')
    app.press('#more-button')
    app.press('.more-menu button:has-text("多選")')
    app.back()
    expect(not app.visible('.multiselect-hint') and here(), '返回要先離開多選')
    app.deselect()
    app.press(app.node('b'))
    app.press('[data-mobile-action="insert"]')
    app.press('.insert-menu button:has-text("關聯線")')
    app.back()
    expect(not app.visible('.relation-hint') and here(), '返回要先取消接線')
    app.press('#more-button')
    app.press('.more-menu button:has-text("演示")')
    width, height = app.page.viewport_size['width'], app.page.viewport_size['height']
    app.tap(width / 2, height * .3)
    expect(app.visible('.presentation-menu'), '中間沒叫出工具列')
    app.shot('present-bar')
    presenting = lambda: app.page.evaluate('document.body.classList.contains("is-presentation-mode")')
    app.back()
    expect(not app.visible('.presentation-menu') and presenting(), '返回要先收工具列')
    app.back()
    expect(not presenting() and here(), '返回要離開演示、留在編輯器')
    app.back()
    app.page.wait_for_url('**/index.html')
    app.close()


@case
def presentation_edges(browser):
    for phone, shape in [(True, '直'), (True, '橫'), (False, '直')]:
        app = App(browser, shape, phone=phone)
        app.page.evaluate('async () => (await import("./js/editor/actions.js")).runAction("presentation")')
        app.wait(600)
        size = app.page.viewport_size
        def hit(fx):
            (app.page.touchscreen.tap if phone else app.page.mouse.click)(size['width'] * fx, size['height'] * .3)
            app.wait()
        index = lambda: app.page.evaluate("""() => { const c = document.querySelector('[data-presentation-count]'), d = [...document.querySelectorAll('[data-presentation-step]')]
          return c ? [Number(c.textContent.split('／')[0]) - 1, Number(c.textContent.split('／')[1])] : [d.findIndex(x => x.classList.contains('is-active')), d.length] }""")
        count = index()[1]
        hit(.12)
        expect(index()[0] == 0, f'{phone} {shape} 第一頁點左 {index()}')
        for i in range(count + 1):
            hit(.88)
        expect(index()[0] == count - 1 and app.page.evaluate('document.body.classList.contains("is-presentation-mode")'), f'最後一頁點右 {index()} {count}')
        app.close()


@both
def home(browser, shape):
    app = App(browser, shape, native=True, url='index.html')
    app.shot('home')
    height = app.page.viewport_size['height']
    search = app.page.locator('.global-search').bounding_box()
    first = app.page.locator('.document-card').first.bounding_box()
    expect(search['y'] < 120 and first['y'] < height * .65 and first['y'] + 60 < height, f'第一屏要有搜尋框和最近的文件 {search} {first}')
    drawer_open = lambda: app.page.evaluate('(() => document.querySelector(".dashboard-sidebar").getBoundingClientRect().left > -10)()')
    expect(not drawer_open(), '抽屜應該收著')
    hamburger = '.dashboard-hamburger'
    expect(app.visible(hamburger), '沒有左上抽屜鈕')
    size = app.page.viewport_size
    for how in ['outside', 'back', 'swipe']:
        app.press(hamburger)
        expect(drawer_open(), '抽屜沒開')
        if how == 'outside':
            app.shot('drawer')
            expect(app.reachable('.sidebar-library-card button'), '抽屜裡看不到範本庫')
            app.tap(size['width'] - 20, size['height'] / 2)
        elif how == 'back':
            app.back()
        else:
            app.swipe(240, size['height'] / 2, 40)
        expect(not drawer_open() and 'editor' not in app.page.url and not app.page.evaluate('window.__left'), f'{how} 沒關抽屜')
    app.press(hamburger)
    app.press('.sidebar-library-card button')
    app.wait()
    expect(app.visible('.template-card') and not drawer_open(), '範本庫沒打開')
    app.shot('templates')
    app.back()
    expect(app.visible('.document-card'), '返回要回到最近編輯')
    app.press('#global-search-input')
    app.page.fill('#global-search-input', '分支')
    app.wait(600)
    keyboard = 300 if shape == '直' else 160
    app.shot('search')
    tops = app.page.locator('.search-result__open').evaluate_all('els => els.map(e => e.getBoundingClientRect().bottom)')
    expect(len(tops) >= 2 and tops[1] <= size['height'] - keyboard, f'鍵盤彈出時看不到兩筆 {tops} 可視高 {size["height"] - keyboard}')
    app.back()
    expect(app.page.input_value('#global-search-input') == '' and app.visible('.document-card'), '返回要清搜尋')
    app.close()


SIZE_SCAN = """scope => [...document.querySelectorAll(scope)].flatMap(root => [root, ...root.querySelectorAll('*')])
  .filter(el => el.matches('button, a[href], input, select, textarea, summary, [role="button"], [role^="menuitem"]'))
  .filter(el => {
    const s = getComputedStyle(el), r = el.getBoundingClientRect()
    if (!r.width || !r.height || s.visibility === 'hidden' || Number(s.opacity) === 0 || s.pointerEvents === 'none' || el.closest('[inert], [hidden]')) return false
    if (el.matches('.visually-hidden, .skip-link, input[type=file]')) return false
    return r.right > 0 && r.left < innerWidth
  })
  .map(el => {
    const target = el.matches('input[type=checkbox], input[type=radio], input[type=color]') && el.closest('label') || el
    const r = target.getBoundingClientRect(), after = getComputedStyle(target, '::after')
    const w = Math.max(r.width, after.content !== 'none' && parseFloat(after.width) || 0), h = Math.max(r.height, after.content !== 'none' && parseFloat(after.height) || 0)
    return { w: Math.round(w), h: Math.round(h), name: `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}#${el.id} ${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 12)}` }
  })
  .filter(x => x.w < 44 || x.h < 44)"""


@case
def sizes(browser):
    bad = {}
    def scan(app, where, scope='body'):
        for x in app.page.evaluate(SIZE_SCAN, scope):
            bad.setdefault(f"{where} | {x['name']}", f"{x['w']}x{x['h']}")
    for shape in SIZES:
        app = App(browser, shape, url='index.html')
        scan(app, '首頁')
        app.press('.dashboard-hamburger') if app.visible('.dashboard-hamburger') else None
        scan(app, '抽屜', '.dashboard-sidebar')
        app.close()
        app = App(browser, shape)
        scan(app, '編輯器')
        app.hold(*app.center(app.node('a')))
        scan(app, '節點選單', '.context-menu')
        app.tap(*app.center('#back-home'))
        app.hold(*app.blank())
        scan(app, '畫布選單', '.context-menu')
        app.tap(*app.center('#back-home'))
        app.deselect()
        for opener, popup in [('[data-mobile-action="insert"]', '.insert-menu'), ('#more-button', '.more-menu')]:
            app.press(opener)
            scan(app, popup, popup)
            app.press(opener)
        app.deselect()
        app.press(app.node('b'))
        scan(app, '節點動作列')
        app.press('[data-touch-action="more"]')
        scan(app, '動作列的更多', '.mobile-more-sheet')
        app.press('[data-touch-action="more"]')
        app.press('[data-mobile-action="layout"]')
        for tab in ['style', 'theme', 'layout', 'icon']:
            app.press(f'[data-panel-tab="{tab}"]')
            scan(app, f'面板 {tab}', '#sidepanel')
        app.press('#close-sidepanel-button')
        app.press('[data-mobile-action="insert"]')
        app.press('.insert-menu button:has-text("備註")')
        scan(app, '備註面板', '.feature-drawer')
        app.press('.feature-drawer [data-note-close]')
        app.page.evaluate('async () => (await import("./js/editor/actions.js")).runAction("presentation")')
        app.wait(600)
        size = app.page.viewport_size
        app.tap(size['width'] / 2, size['height'] * .3)
        scan(app, '演示')
        app.close()
    for key, value in bad.items():
        print('  不合格', value, key)
    expect(not bad, f'{len(bad)} 個可點元素小於 44x44')


def main():
    server = subprocess.Popen(['node', str(TREE / 'tools' / 'serve.mjs'), str(PORT)], stdout=subprocess.DEVNULL)
    print(f'serve pid {server.pid} port {PORT} tree {TREE}')
    failed = 0
    try:
        for _ in range(50):
            try:
                urllib.request.urlopen(BASE + '/index.html', timeout=1)
                break
            except Exception:
                time.sleep(0.1)
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True)
            for fn in CASES:
                if ONLY not in fn.__name__:
                    continue
                try:
                    fn(browser)
                    print('PASS', fn.__name__)
                except Exception as e:
                    failed += 1
                    cause = e.__cause__ or e
                    where = [f.lineno for f in traceback.extract_tb(cause.__traceback__) if f.filename == __file__]
                    print('FAIL', fn.__name__, f'行 {where}', str(e)[:500])
                for context in browser.contexts:
                    context.close()
            browser.close()
    finally:
        server.terminate()
        server.wait()
        print(f'serve pid {server.pid} closed')
    print(f'{failed} failed')
    sys.exit(1 if failed else 0)


main()
