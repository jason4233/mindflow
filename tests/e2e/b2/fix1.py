"""第 2 批外審第 1 輪（手勢和手機）：H1～H4、M1、M4、M9 的真瀏覽器測試。

用法：python tools/guard.py --browsers 1 --timeout 600 -- python <樹>/tests/e2e/b2/fix1.py --tree <要測的樹> [--only h1,h2]
自己開 tools/serve.mjs（埠 19110，可用 B2_PORT 換）、自己關。
"""
import argparse, contextlib, os, subprocess, sys, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
parser = argparse.ArgumentParser()
parser.add_argument('--tree', default=str(Path(__file__).resolve().parents[3]))
parser.add_argument('--only')
options = parser.parse_args()
PORT = int(os.environ.get('B2_PORT', 19110))
URL = f'http://127.0.0.1:{PORT}'

SEED = """async () => {
  const store = await import('/js/store.js')
  const node = (id, text, children = [], more = {}) => ({ id, text, children, ...more })
  const root = node('root', '中心主題', [
    node('a', '甲', [node('a1', '甲一')], { side: 'right' }),
    node('b', '乙', [], { side: 'right' }),
    node('d', '丁', [], { side: 'right' }),
    node('c', '丙', [], { side: 'left' })
  ])
  store.createDocument({ id: 'doc', title: '假資料', layout: 'mindmap-both', root,
    relations: [{ id: 'r1', fromId: 'c', toId: 'd', label: '', style: {} }],
    summaries: [{ id: 's1', parentId: 'root', startNodeId: 'a', endNodeId: 'b', text: '概要', style: {} }] })
  await store.flushStorage?.()
}"""


FINE = """(() => { const real = window.matchMedia.bind(window)
  window.matchMedia = query => query === '(pointer: coarse)' ? { matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : real(query) })()"""


def q(node_id):
    return f'.mind-node[data-node-id="{node_id}"]'


class App:
    def __init__(self, browser, width=390, height=844, touch=True, mobile=True, fine=False):
        self.context = browser.new_context(viewport={'width': width, 'height': height}, has_touch=touch, is_mobile=mobile)
        if fine:
            # 觸控筆電：主要指標是滑鼠（無視窗瀏覽器開了觸控會回報成手指）
            self.context.add_init_script(FINE)
        seed = self.context.new_page()
        seed.goto(f'{URL}/index.html')
        seed.evaluate(SEED)
        seed.close()
        self.page = self.context.new_page()
        self.errors = []
        self.page.on('pageerror', lambda error: self.errors.append(str(error)))
        self.page.set_default_timeout(4000)
        self.page.goto(f'{URL}/editor.html?id=doc')
        self.page.wait_for_selector('.mind-node', timeout=30000)
        self.cdp = self.context.new_cdp_session(self.page)
        self.wait(700)

    def wait(self, ms=300):
        self.page.wait_for_timeout(ms)

    def js(self, code, arg=None):
        return self.page.evaluate(code, arg)

    def run(self, action):
        self.js("async n => (await import('/js/editor/actions.js')).runAction(n)", action)
        self.wait(400)

    def center(self, selector):
        b = self.page.locator(selector).first.bounding_box()
        return b['x'] + b['width'] / 2, b['y'] + b['height'] / 2

    def node_point(self, node_id):
        return self.center(q(node_id) + ' .mind-node__text')

    def tap_node(self, node_id):
        self.page.touchscreen.tap(*self.node_point(node_id))
        self.wait(450)

    def touch(self, kind, *points):
        self.cdp.send('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': [{'x': x, 'y': y, 'id': i} for i, x, y in points]})

    def swipe(self, start, end, hold=0):
        self.touch('touchStart', (1, *start))
        if hold:
            self.wait(hold)
        for i in range(1, 9):
            self.touch('touchMove', (1, start[0] + (end[0] - start[0]) * i / 8, start[1] + (end[1] - start[1]) * i / 8))
            self.wait(16)
        self.touch('touchEnd')
        self.wait(450)

    def pinch(self, first, second):
        """第一指不動，第二指從 second 往外拉。"""
        dx, dy = second[0] - first[0], second[1] - first[1]
        self.touch('touchStart', (1, *first))
        self.touch('touchStart', (1, *first), (2, *second))
        for i in range(1, 7):
            self.touch('touchMove', (1, first[0] - dx * i / 30, first[1] - dy * i / 30), (2, second[0] + dx * i / 12, second[1] + dy * i / 12))
            self.wait(20)
        self.touch('touchEnd')
        self.wait(500)

    def blank(self, avoid=None):
        return tuple(self.js("""a => { for (let y = innerHeight * .72; y > 90; y -= 19) for (let x = 24; x < innerWidth - 24; x += 29) {
          const e = document.elementFromPoint(x, y)
          if (e && ['canvas','world','nodes-layer','connections-layer'].includes(e.id) && (!a || Math.hypot(x - a[0], y - a[1]) > 110)) return [x, y] } return null }""", avoid))

    def view(self):
        return self.js("(() => { const m = new DOMMatrix(getComputedStyle(document.querySelector('#world')).transform); return [Math.round(m.e), Math.round(m.f), Math.round(m.a * 1000)] })()")

    def doc(self):
        self.wait(900)
        return self.js("async () => { const s = await import('/js/store.js'); await s.flushStorage?.(); return s.loadDocument('doc') }")

    def find(self, node_id):
        def walk(n):
            if n['id'] == node_id:
                return n
            return next((f for f in map(walk, n['children']) if f), None)
        return walk(self.doc()['root'])

    def parents(self):
        out = {}
        def walk(n):
            for child in n['children']:
                out[child['id']] = n['id']
                walk(child)
        walk(self.doc()['root'])
        return out

    def selected(self):
        return sorted(self.page.locator('.mind-node.is-selected').evaluate_all('els => els.map(e => e.dataset.nodeId)'))

    def undo_disabled(self):
        return self.page.locator('#undo-button').is_disabled()


results = []


def check(name, ok, detail=''):
    results.append((name, bool(ok)))
    print(f"{'過' if ok else '紅'} {name}{'' if ok else f'  {detail}'}", flush=True)


def h1(browser):
    p = App(browser)
    p.tap_node('a1')
    p.page.locator('[data-touch-action="edit"]').tap()
    p.wait()
    p.page.keyboard.insert_text('新的字')
    p.page.touchscreen.tap(*p.center(q('a') + ' [data-collapse-control]'))
    p.wait(600)
    p.run('undo')
    check('H1 打字中按收合，復原一次只展開、字還在', not p.find('a')['collapsed'] and p.find('a1')['text'] == '新的字', (p.find('a')['collapsed'], p.find('a1')['text']))
    p.context.close()
    p = App(browser, 1280, 800, touch=False, mobile=False)
    p.page.locator(q('a1')).dblclick()
    p.page.keyboard.type('new text')
    p.run('collapseAll')
    p.run('undo')
    check('H1 打字中執行「全部收起」，復原一次只展開、字還在', not p.find('a')['collapsed'] and p.find('a1')['text'] == 'new text', (p.find('a')['collapsed'], p.find('a1')['text']))
    p.page.locator(q('b')).dblclick()
    p.page.keyboard.type('second')
    p.run('undo')
    check('H1 打字中按復原：退掉剛打的字', p.find('b')['text'] == '乙' and p.find('a1')['text'] == 'new text', (p.find('b')['text'], p.find('a1')['text']))
    p.context.close()


def h2(browser):
    p = App(browser, 1280, 800, touch=True, mobile=False, fine=True)
    p.page.mouse.click(*p.node_point('b'))
    p.wait(500)
    armed = p.page.locator(q('b') + '.is-armed').count()
    before, view = p.parents(), p.view()
    p.swipe(p.node_point('b'), p.center(q('c')))
    check('H2 觸控筆電：預備打字的節點上手指直接滑＝移動畫面', armed == 1 and p.parents() == before and p.view() != view, (armed, p.parents(), view, p.view()))
    p.page.mouse.click(*p.node_point('b'))
    p.wait(500)
    view = p.view()
    p.swipe(p.node_point('b'), p.node_point('d'), hold=600)
    check('H2 觸控筆電：按住再拖仍然搬節點', p.parents().get('b') == 'd' and p.view() == view, (p.parents(), view, p.view()))
    p.context.close()


def h3(browser):
    for label, target, selector in (('關聯線控制點', '.relation-hitarea', '.relation-control'), ('關聯線端點', '.relation-hitarea', '.relation-endpoint'), ('概要邊界', '[data-summary-node="s1"]', '.summary-boundary')):
        for order in ('控制點先', '空白先'):
            p = App(browser)
            # 概要在畫面右邊外面，先整張放進畫面
            p.js("document.querySelector('#fit-button').click()")
            p.wait(400)
            if target == '.relation-hitarea':
                p.js("document.querySelector('.relation-hitarea').dispatchEvent(new MouseEvent('click', { bubbles: true }))")
            else:
                p.js("document.querySelector('[data-summary-node=\"s1\"]').click()")
            p.wait(500)
            # 挑一個沒被節點蓋住、真的按得到的控制點
            point = p.js("""s => { for (const e of document.querySelectorAll(s)) { const r = e.getBoundingClientRect(); const x = r.x + r.width / 2, y = r.y + r.height / 2
              if (document.elementFromPoint(x, y) === e) return [x, y] } return null }""", selector)
            assert point, f'{label} 沒有按得到的控制點'
            point = tuple(point)
            other = p.blank(list(point))
            before, view = p.doc(), p.view()
            assert 0 < point[0] < 390 and 0 < point[1] < 844, f'控制點不在畫面裡 {point}'
            p.pinch(point, other) if order == '控制點先' else p.pinch(other, point)
            after = p.doc()
            check(f'H3 {label}（{order}）兩指＝縮放，線不變、沒有復原紀錄',
                  p.view()[2] != view[2] and after['relations'] == before['relations'] and after['summaries'] == before['summaries'] and p.undo_disabled(),
                  (view, p.view(), after['relations'], p.undo_disabled()))
            # 放開後同一個控制點單指照樣拖得動
            p.context.close()
    p = App(browser)
    p.js("document.querySelector('.relation-hitarea').dispatchEvent(new MouseEvent('click', { bubbles: true }))")
    p.wait(500)
    point = p.center('.relation-control')
    before = p.doc()['relations']
    p.swipe(point, (point[0] - 40, point[1] + 50))
    check('H3 單指拉控制點仍然有效', p.doc()['relations'] != before and not p.undo_disabled(), p.doc()['relations'])
    p.context.close()


def h4(browser):
    p = App(browser)
    p.tap_node('a')
    p.run('multiSelect')
    p.run('insertRelation')
    p.tap_node('b')
    p.wait(400)
    pairs = [(r['fromId'], r['toId']) for r in p.doc()['relations']]
    check('H4 多選中挑關聯線：接到目標、回到多選', ('a', 'b') in pairs and p.page.locator('.multiselect-hint').is_visible() and p.selected() == ['a'], (pairs, p.selected()))
    p.tap_node('d')
    check('H4 回到多選後點節點照樣加入', p.selected() == ['a', 'd'], p.selected())
    before, view = p.parents(), p.view()
    start = p.node_point('a')
    p.swipe(start, (start[0] + 40, start[1] + 60))
    check('H4 多選中從節點單指滑＝移動畫面、選取不變', p.view()[:2] != view[:2] and p.selected() == ['a', 'd'] and p.parents() == before, (view, p.view(), p.selected()))
    start = p.node_point('a')
    view = p.view()
    p.pinch(start, p.blank(list(start)))
    check('H4 多選中節點＋空白兩指＝縮放、選取不變', p.view()[2] != view[2] and p.selected() == ['a', 'd'] and not p.page.locator('.context-menu').is_visible(), (view, p.view(), p.selected()))
    p.page.locator('#fit-button').evaluate('b => b.click()')
    p.wait(500)
    view = p.view()
    p.swipe(p.node_point('b'), p.node_point('b'), hold=700)
    check('H4 多選中按住節點不開選單、不搬', not p.page.locator('.context-menu').is_visible() and p.parents() == before, p.selected())
    p.context.close()


def m1(browser):
    p = App(browser)
    p.js("document.querySelector('[data-view-mode=\"outline\"]').click()")
    p.wait(500)
    count = p.page.locator('[data-outline-row]').count()
    p.js("document.querySelector('[data-mobile-action=\"add\"]').click()")
    p.wait(600)
    now = p.js("(() => { const e = document.activeElement; const r = e?.closest?.('[data-outline-row]'); return r ? { id: r.dataset.nodeId, selected: String(getSelection()), text: e.innerText } : null })()")
    check('M1 純大綱按「節點」：游標在看得到的新列、預設字全選', p.page.locator('[data-outline-row]').count() == count + 1 and now and now['selected'] == now['text'] != '', now)
    if now:
        p.page.keyboard.insert_text('大綱新列')
        p.js("document.activeElement.blur()")
        check('M1 打的字存下來', p.find(now['id'])['text'] == '大綱新列', p.find(now['id']))
    p.context.close()


def m4(browser):
    p = App(browser)
    p.page.touchscreen.tap(*p.center(q('root') + ' [data-collapse-control]'))
    p.wait(500)
    collapsed = p.page.locator('#nodes-layer .mind-node').count()
    p.page.locator('#more-button').tap()
    p.wait()
    p.page.locator('.more-menu button', has_text='全部展開').tap()
    p.wait(600)
    count = p.page.locator('#nodes-layer .mind-node').count()
    check('M4 中心收合後「全部展開」有效', collapsed == 1 and count == 6, (collapsed, count))
    p.context.close()


def m9(browser):
    p = App(browser)
    p.swipe(p.node_point('b'), p.node_point('b'), hold=700)
    opened = p.page.locator('.context-menu').is_visible()
    point = p.blank()
    p.touch('touchStart', (1, *point))
    p.touch('touchCancel')
    p.wait(300)
    p.js("() => { window.__clicks = 0; const b = document.querySelector('#more-button'); b.addEventListener('click', () => window.__clicks++); b.focus() }")
    p.page.keyboard.press('Enter')
    p.wait(300)
    clicks = p.js('window.__clicks')
    check('M9 關選單那一下被系統取消後，鍵盤 Enter 不被吃掉', opened and clicks == 1, (opened, clicks))
    p.context.close()


server = subprocess.Popen(['node', 'tools/serve.mjs', str(PORT)], cwd=options.tree, stdout=subprocess.DEVNULL)
print(f'伺服器 PID {server.pid}（埠 {PORT}），樹 {options.tree}', flush=True)
try:
    for _ in range(100):
        with contextlib.suppress(OSError):
            urllib.request.urlopen(f'{URL}/index.html').read()
            break
        time.sleep(0.05)
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        for name in (options.only.split(',') if options.only else ['h1', 'h2', 'h3', 'h4', 'm1', 'm4', 'm9']):
            try:
                globals()[name](browser)
            except Exception as error:
                check(f'{name} 跑不完', False, str(error).splitlines()[0][:200])
                for context in browser.contexts:
                    context.close()
        browser.close()
finally:
    server.kill()
    server.wait()
    print(f'伺服器 PID {server.pid} 已關', flush=True)
passed = sum(ok for _, ok in results)
print(f'合計 {passed}/{len(results)} 過')
sys.exit(passed != len(results))
