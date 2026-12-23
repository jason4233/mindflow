"""第 2 批 A：手機觸控與連續打字的真瀏覽器測試（Playwright 觸控，390×844 和 844×390）。

用法：python tools/guard.py --browsers 1 --timeout 900 -- python <樹>/tests/e2e/b2/touch.py --tree <要測的樹> --shots <資料夾> --tag before|after [--only 1,2]
自己開 tools/serve.mjs（埠 18800，可用 B2_PORT 換）、自己關；每一條各開一個新 context 和假資料。
"""
import argparse, contextlib, os, subprocess, sys, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
parser = argparse.ArgumentParser()
parser.add_argument('--tree', default=str(Path(__file__).resolve().parents[3]))
parser.add_argument('--shots')
parser.add_argument('--tag', default='after')
parser.add_argument('--only')
options = parser.parse_args()
PORT = int(os.environ.get('B2_PORT', 18800))
URL = f'http://127.0.0.1:{PORT}'
SIZES = {'直': (390, 844), '橫': (844, 390)}

SEED = """async ({ layout }) => {
  const store = await import('/js/store.js')
  const node = (id, text, children = [], more = {}) => ({ id, text, children, ...more })
  const root = node('root', '中心主題', [
    node('a', '甲', [node('a1', '甲一')], { side: 'right' }),
    node('b', '乙', [], { side: 'right' }),
    node('c', '丙', [], { side: 'left' })
  ])
  store.createDocument({ id: 'doc', title: '假資料', layout, root })
  await store.flushStorage?.()
}"""


def q(node_id):
    return f'.mind-node[data-node-id="{node_id}"]'


class Phone:
    def __init__(self, browser, size):
        width, height = SIZES[size]
        self.context = browser.new_context(viewport={'width': width, 'height': height}, has_touch=True, is_mobile=True)
        self.context.grant_permissions(['clipboard-read', 'clipboard-write'], origin=URL)
        seed = self.context.new_page()
        seed.goto(f'{URL}/index.html')
        seed.evaluate(SEED, {'layout': 'mindmap-both'})
        seed.close()
        self.page = self.context.new_page()
        self.errors = []
        self.page.on('pageerror', lambda error: self.errors.append(str(error)))
        self.page.set_default_timeout(3000)
        self.page.goto(f'{URL}/editor.html?id=doc')
        self.page.wait_for_selector('.mind-node', timeout=30000)
        self.cdp = self.context.new_cdp_session(self.page)
        self.wait(600)

    def wait(self, ms=250):
        self.page.wait_for_timeout(ms)

    def js(self, code, arg=None):
        return self.page.evaluate(code, arg)

    def box(self, selector):
        return self.page.locator(selector).first.bounding_box()

    def center(self, selector):
        b = self.box(selector)
        return b['x'] + b['width'] / 2, b['y'] + b['height'] / 2

    def tap(self, selector):
        self.page.locator(selector).first.tap()
        self.wait()

    def tap_node(self, node_id):
        self.page.touchscreen.tap(*self.center(q(node_id) + ' .mind-node__text'))
        self.wait(450)

    def touch(self, kind, *points):
        self.cdp.send('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': [{'x': x, 'y': y, 'id': i} for i, x, y in points]})

    def drag(self, start, end, hold=0, release=True, steps=8):
        self.touch('touchStart', (1, *start))
        if hold:
            self.wait(hold)
        for step in range(1, steps + 1):
            self.touch('touchMove', (1, start[0] + (end[0] - start[0]) * step / steps, start[1] + (end[1] - start[1]) * step / steps))
            self.wait(16)
        if release:
            self.touch('touchEnd')
            self.wait(400)

    def pan(self):
        return self.js("(() => { const m = new DOMMatrix(getComputedStyle(document.querySelector('#world')).transform); return [Math.round(m.e), Math.round(m.f), Math.round(m.a * 100)] })()")

    def tree(self):
        return self.js("""() => {
          const walk = id => id
          return [...document.querySelectorAll('.mind-node')].map(n => n.dataset.nodeId).sort().join()
        }""")

    def saved(self):
        self.wait(900)
        return self.js("""async () => {
          const store = await import('/js/store.js')
          await store.flushStorage?.()
          const raw = JSON.parse(localStorage.getItem('mindflow.doc.doc') || 'null')
          const doc = raw?.root ? raw : store.loadDocument('doc')
          const walk = n => ({ t: n.text, c: n.children.map(walk), id: n.id })
          return walk(doc.root)
        }""")

    def parents(self):
        out = {}
        def walk(n):
            for child in n['c']:
                out[child['id']] = n['id']
                walk(child)
        walk(self.saved())
        return out

    def editing(self):
        return self.js("(() => { const t = document.activeElement; const n = t?.closest?.('.mind-node'); return n && t.isContentEditable ? { id: n.dataset.nodeId, text: t.innerText, selected: String(getSelection()) } : null })()")

    def shown(self, selector):
        return self.js("s => [...document.querySelectorAll(s)].some(e => { const b = e.getBoundingClientRect(); const c = getComputedStyle(e); return b.width > 0 && b.height > 0 && c.visibility !== 'hidden' && c.display !== 'none' && c.opacity !== '0' })", selector)

    def visible_node(self, node_id):
        """節點整個在畫面裡，而且上面沒有被底列、打字列、面板蓋住。"""
        return self.js("""id => {
          const node = document.querySelector(`.mind-node[data-node-id="${id}"]`)
          const b = node.getBoundingClientRect()
          if (b.left < -1 || b.right > innerWidth + 1 || b.top < -1 || b.bottom > innerHeight + 1) return false
          const covers = [...document.querySelectorAll('.editor-toolbar .toolbar-capsule, .mobile-bottom-toolbar, .mobile-node-toolbar, #text-toolbar, #sidepanel:not(.is-collapsed)')]
          return !covers.some(e => { const c = e.getBoundingClientRect(); return c.height && getComputedStyle(e).visibility !== 'hidden' && c.left < b.right - 2 && c.right > b.left + 2 && c.top < b.bottom - 2 && c.bottom > b.top + 2 })
        }""", node_id)

    def selected(self):
        return self.js("[...document.querySelectorAll('.mind-node.is-selected')].map(n => n.dataset.nodeId)")

    def shot(self, name):
        if options.shots:
            self.page.screenshot(path=str(Path(options.shots) / f'{name}-{options.tag}.png'))


results = []


def check(name, ok, detail=''):
    results.append((name, bool(ok)))
    print(f"{'過' if ok else '紅'} {name}{'' if ok else f'  {detail}'}", flush=True)


def case_1(p, size):
    """連續打字"""
    p.tap_node('b')
    p.tap('[data-touch-action="insertChild"]')
    first = p.editing()
    check(f'{size} 按「下級」直接打字、預設字全選', first and first['selected'] == first['text'] != '', first)
    p.page.keyboard.insert_text('第一行')
    for label, key in (('下級', 'child'), ('同級', 'sibling')):
        shown = p.shown(f'[data-typing-key="{key}"]')
        check(f'{size} 打字時有「{label}」鍵', shown)
    check(f'{size} 打字時其他浮動列全收起', not any(p.shown(s) for s in ('.mobile-bottom-toolbar', '.mobile-node-toolbar', '.zoom-controls', '.viewmode-control', '.node-toolbar')))
    p.shot(f'1-{size}-typing')
    p.tap('[data-typing-key="child"]')
    second = p.editing()
    check(f'{size} 按「下級」收下上一格、新節點直接打字', second and second['id'] != first['id'] and second['selected'] == second['text'], second)
    p.page.keyboard.insert_text('第二行')
    p.tap('[data-typing-key="sibling"]')
    third = p.editing()
    p.page.keyboard.insert_text('第三行')
    check(f'{size} 按「同級」接著打', third and third['id'] != second['id'])
    p.tap('[data-typing-key="newline"]')
    p.page.keyboard.insert_text('換行後')
    check(f'{size} 按「換行」在同一格換行', p.editing() and p.editing()['text'] == '第三行\n換行後', p.editing())
    check(f'{size} 正在打的節點看得到', p.visible_node(third['id']))
    # 打字中滑畫面：只移動畫面，鍵盤（焦點）不收
    for label, start in (('別的節點', p.center(q('root') + ' .mind-node__text')), ('空白', tuple(blank_point(p)))):
        view = p.pan()
        p.drag(start, (start[0] + 30, start[1] + 20))
        now = p.editing()
        check(f'{size} 打字中從{label}滑動：畫面動、還在打同一格', p.pan() != view and now and now['id'] == third['id'], (view, p.pan(), now))
    # 注音選字中按下級：還沒選的字不能不見，也不能跑到下一格
    p.tap('[data-typing-key="sibling"]')
    fourth = p.editing()
    p.cdp.send('Input.imeSetComposition', {'text': 'ㄋㄧˇ', 'selectionStart': 3, 'selectionEnd': 3})
    p.wait(150)
    p.tap('[data-typing-key="child"]')
    fifth = p.editing()
    check(f'{size} 組字中按「下級」，新格是乾淨的', fifth and 'ㄋ' not in fifth['text'], fifth)
    p.tap('[data-typing-key="done"]')
    check(f'{size} 按「收鍵盤」結束打字', p.editing() is None and not p.shown('#text-toolbar'))
    tree = p.saved()
    texts = {}
    def walk(n):
        texts[n['id']] = n['t']
        for c in n['c']:
            walk(c)
    walk(tree)
    parents = p.parents()
    check(f'{size} 三行字都存下來、層級正確', texts.get(first['id']) == '第一行' and texts.get(second['id']) == '第二行' and parents.get(second['id']) == first['id'] and parents.get(third['id']) == first['id'], texts)
    check(f'{size} 換行那一格整格存對', texts.get(third['id']) == '第三行\n換行後', texts.get(third['id']))
    check(f'{size} 組字中的字留在原格', fourth and texts.get(fourth['id']) == 'ㄋㄧˇ', texts.get(fourth['id']) if fourth else None)
    # 底列「節點」
    p.page.touchscreen.tap(60, SIZES[size][1] * 0.25)
    p.wait(500)
    p.tap('[data-mobile-action="add"]')
    added = p.editing()
    check(f'{size} 底列「節點」直接打字全選', added and added['selected'] == added['text'] != '', added)


def case_8(p, size):
    """組字中按其他打字鍵；鍵盤還開著就轉向"""
    def saved_texts():
        out = {}
        def walk(n):
            out[n['id']] = n['t']
            for c in n['c']:
                walk(c)
        walk(p.saved())
        return out

    def compose(text):
        p.cdp.send('Input.imeSetComposition', {'text': text, 'selectionStart': len(text), 'selectionEnd': len(text)})
        p.wait(150)

    p.tap_node('b')
    p.tap('[data-touch-action="insertChild"]')
    first = p.editing()
    compose('ㄅ')
    p.tap('[data-typing-key="sibling"]')
    second = p.editing()
    check(f'{size} 組字中按「同級」：字留原格、新格乾淨', second and second['id'] != first['id'] and 'ㄅ' not in second['text'], second)
    p.page.keyboard.insert_text('前面')
    compose('ㄆ')
    p.tap('[data-typing-key="newline"]')
    p.page.keyboard.insert_text('後面')
    now = p.editing()
    check(f'{size} 組字中按「換行」：同一格、字都在', now and now['id'] == second['id'] and now['text'] == '前面ㄆ\n後面', now)
    p.tap('[data-typing-key="sibling"]')
    third = p.editing()
    compose('ㄇ')
    p.tap('[data-typing-key="done"]')
    # 輸入法晚一步才送出選好的字：這時已經收下了，不能多長、不能少
    p.page.keyboard.insert_text('媽')
    p.wait(400)
    texts = saved_texts()
    check(f'{size} 組字中按「收鍵盤」、晚到的選字不弄壞任何一格',
          p.editing() is None and texts.get(first['id']) == 'ㄅ' and texts.get(second['id']) == '前面ㄆ\n後面' and texts.get(third['id']) == 'ㄇ', texts)
    # 鍵盤還開著（正在打字）就轉向
    p.tap_node('b')
    p.tap('[data-touch-action="insertChild"]')
    typing = p.editing()
    p.page.keyboard.insert_text('轉向前')
    width, height = SIZES[size]
    p.page.set_viewport_size({'width': height, 'height': int(width * 0.6)})
    p.wait(900)
    now = p.editing()
    check(f'{size} 打字中轉向：還在打同一格、看得到', now and now['id'] == typing['id'] and p.visible_node(typing['id']), now)
    p.page.keyboard.insert_text('轉向後')
    p.tap('[data-typing-key="done"]')
    check(f'{size} 轉向前後打的字都在', saved_texts().get(typing['id']) == '轉向前轉向後', saved_texts().get(typing['id']))


def blank_point(p):
    return p.js("""() => { for (let y = innerHeight * .3; y < innerHeight * .75; y += 17) for (let x = 20; x < innerWidth - 20; x += 23) {
      const e = document.elementFromPoint(x, y); if (e && ['canvas','world','nodes-layer','connections-layer'].includes(e.id)) return [x, y] } return [30, innerHeight * .4] }""")


def case_2(p, size):
    """滑動與搬移分開"""
    before_parents, before = p.parents(), p.pan()
    start = p.center(q('b') + ' .mind-node__text')
    p.drag(start, (start[0] - 70, start[1] + 40))
    moved = p.pan()
    check(f'{size} 起手在節點上滑動＝移動畫面', abs(moved[0] - before[0] + 70) < 16 and abs(moved[1] - before[1] - 40) < 16 and p.parents() == before_parents, (before, moved))
    blank = blank_point(p)
    p.drag(tuple(blank), (blank[0] + 60, blank[1] - 30))
    again = p.pan()
    check(f'{size} 起手在空白滑動＝移動畫面', abs(again[0] - moved[0] - 60) < 16 and p.parents() == before_parents, (moved, again))
    p.shot(f'2-{size}-panned')
    # 按住 0.6 秒再拖到甲上面
    start = p.center(q('c') + ' .mind-node__text')
    target = p.center(q('b') + ' .mind-node__text')
    view = p.pan()
    p.drag(start, target, hold=600, release=False)
    hint = p.page.locator('.drop-hint').text_content() if p.page.locator('.drop-hint').count() else ''
    check(f'{size} 拖著時看得到會接到哪', '乙' in hint and p.page.locator('.is-drop-parent, .drop-indicator:not([hidden])').count() > 0, hint)
    p.shot(f'2-{size}-dragging')
    p.touch('touchEnd')
    p.wait(500)
    check(f'{size} 按住再拖＝搬節點，畫面不動', p.parents().get('c') == 'b' and p.pan() == view and p.page.locator('.drag-ghost, .drop-hint').count() == 0, (p.parents(), view, p.pan()))
    check(f'{size} 搬完沒有跳選單', not p.shown('.context-menu'))
    # 按住直接放開＝選單
    point = p.center(q('b') + ' .mind-node__text')
    p.touch('touchStart', (1, *point))
    p.wait(650)
    check(f'{size} 按住時節點放大提示', p.page.locator('.is-touch-held').count() == 1)
    p.shot(f'2-{size}-held')
    p.touch('touchEnd')
    p.wait(400)
    check(f'{size} 按住放開＝開選單', p.shown('.context-menu') and p.selected() == ['b'] and len(p.parents()) == 4, (p.selected(), p.parents()))
    p.page.touchscreen.tap(*blank_point(p))
    p.wait(400)
    check(f'{size} 點空白選單收掉', not p.shown('.context-menu'))
    # 兩指縮放中途放掉一指
    for label, anchor in (('節點上', p.center(q('b') + ' .mind-node__text')), ('空白', tuple(blank_point(p)))):
        parents, start_view = p.parents(), p.pan()
        other = (anchor[0] + 90 if anchor[0] < SIZES[size][0] / 2 else anchor[0] - 90, anchor[1] - 50)
        p.touch('touchStart', (1, *anchor))
        p.touch('touchStart', (1, *anchor), (2, *other))
        for step in range(1, 6):
            p.touch('touchMove', (1, anchor[0], anchor[1]), (2, other[0] + (other[0] - anchor[0]) * step / 10, other[1] - step * 4))
            p.wait(16)
        p.wait(550)
        p.touch('touchEnd', (2, other[0] + (other[0] - anchor[0]) / 2, other[1] - 20))
        mid = p.pan()
        for step in range(1, 6):
            p.touch('touchMove', (1, anchor[0] - 20 + step * 8, anchor[1] + step * 8))
            p.wait(16)
        p.touch('touchEnd')
        p.wait(400)
        end = p.pan()
        check(f'{size} 兩指縮放（起手{label}）放掉一指：有縮放、接著平移、沒搬節點沒開選單',
              mid[2] != start_view[2] and end[2] == mid[2] and end[:2] != mid[:2] and p.parents() == parents and not p.shown('.context-menu'), (start_view, mid, end))
        p.tap('#fit-button')


def case_7(p, size):
    """手把、懸浮節點、搬移中放第二指、返回關「更多」"""
    p.tap_node('b')
    handle = q('b') + ' .node-width-handle--right'
    width = p.box(q('b'))['width']
    x, y = p.center(handle)
    view = p.pan()
    p.drag((x, y), (x + 60, y))
    check(f'{size} 在寬度把手上滑動＝移動畫面、寬度不變', p.pan() != view and abs(p.box(q('b'))['width'] - width) < 1)
    x, y = p.center(handle)
    p.drag((x, y), (x + 60, y), hold=600)
    check(f'{size} 按住寬度把手再拖＝改寬度', p.box(q('b'))['width'] > width + 40, (width, p.box(q('b'))['width']))
    p.tap('#fit-button')
    # 搬到一半第二指放上去：取消搬移、改成縮放
    parents = p.parents()
    start, target = p.center(q('c') + ' .mind-node__text'), p.center(q('b') + ' .mind-node__text')
    p.drag(start, target, hold=600, release=False)
    p.touch('touchStart', (1, *target), (2, target[0], target[1] - 90))
    p.touch('touchMove', (1, *target), (2, target[0], target[1] - 130))
    p.wait(100)
    p.touch('touchEnd')
    p.wait(400)
    check(f'{size} 搬移中放第二指：不搬、影子收掉', p.parents() == parents and p.page.locator('.drag-ghost, .drop-hint, .is-drop-parent').count() == 0, p.parents())
    p.tap_node('b')
    p.tap('[data-touch-action="more"]')
    closed = p.js("async () => { const { closeTopPanel } = await import('/js/editor/panels.js'); return closeTopPanel() }")
    check(f'{size} 返回鍵先關「更多」', closed and not p.shown('.mobile-more-sheet'))
    # 懸浮節點：按住拖得動，滑動不會搬到
    p.js("""() => { const c = document.querySelector('#canvas'); const e = new MouseEvent('dblclick', { bubbles: true, clientX: 60, clientY: innerHeight * .3 }); Object.defineProperty(e, 'mindflowTouchGesture', { value: true }); c.dispatchEvent(e) }""")
    p.wait(500)
    floating = p.page.locator('.mind-node--floating')
    if floating.count():
        p.js("document.activeElement?.blur()")
        p.wait(400)
        a = floating.first.bounding_box()
        start = (a['x'] + a['width'] / 2, a['y'] + a['height'] / 2)
        view = p.pan()
        p.drag(start, (start[0] + 30, start[1] + 50))
        b = floating.first.bounding_box()
        check(f'{size} 懸浮節點上滑動＝整個畫面一起移', p.pan() != view and abs((b['x'] - a['x']) - (p.pan()[0] - view[0])) < 3)
        view = p.pan()
        start = (b['x'] + b['width'] / 2, b['y'] + b['height'] / 2)
        # 放到真的空白處（放在別的節點上是另一件事：接上去）。先縮放過，中心主題可能就在正下方，不能寫死往下
        blank = p.js("""([x, y]) => {
          const free = (px, py) => [-30, 0, 30].every(dx => [-34, 0, 34].every(dy => ['canvas', 'world', 'nodes-layer', 'connections-layer'].includes(document.elementFromPoint(px + dx, py + dy)?.id)))
          for (let reach = 60; reach < innerHeight; reach += 10) for (const dy of [reach, -reach]) for (const dx of [0, 60, -60, 120, -120, 200]) if (free(x + dx, y + dy)) return [x + dx, y + dy]
          return null
        }""", list(start))
        p.drag(start, blank, hold=600)
        c = floating.first.bounding_box()
        check(f'{size} 懸浮節點按住再拖＝搬它', p.pan() == view and abs(c['y'] - b['y']) > 25, (b, c, blank, view, p.pan()))
        # 放到中心主題上：接上去，按復原又回到懸浮
        start = (c['x'] + c['width'] / 2, c['y'] + c['height'] / 2)
        root = p.box(q('root'))
        p.drag(start, (root['x'] + root['width'] * .75, root['y'] + root['height'] / 2), hold=600)
        check(f'{size} 懸浮節點放到中心主題＝接上去', floating.count() == 0, p.tree())
        p.js("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }))")
        p.wait(300)
        check(f'{size} 復原後又是懸浮節點', floating.count() == 1)
    else:
        check(f'{size} 建得出懸浮節點', False)


def case_3(p, size):
    """底部動作列"""
    p.tap_node('b')
    buttons = p.js("[...document.querySelectorAll('[data-touch-node-actions] button')].filter(b => b.getBoundingClientRect().width).map(b => b.textContent)")
    check(f'{size} 動作列七顆', buttons == ['編輯', '同級', '下級', '刪除', '複製', '貼上', '更多'], buttons)
    bar = p.box('[data-touch-node-actions]')
    nodes = [p.box(q(i)) for i in ('root', 'a', 'b', 'c', 'a1')]
    check(f'{size} 固定在底部、沒蓋住任何節點', bar and bar['y'] + bar['height'] > SIZES[size][1] - 24 and all(n['y'] + n['height'] <= bar['y'] for n in nodes), (bar, nodes))
    sizes = p.js("[...document.querySelectorAll('[data-touch-node-actions] button')].map(b => Math.min(b.offsetWidth, b.offsetHeight))")
    check(f'{size} 每顆至少 44', sizes and min(sizes) >= 44, sizes)
    p.shot(f'3-{size}-bar')
    p.tap('[data-touch-action="copy"]')
    p.tap_node('c')
    p.tap('[data-touch-action="paste"]')
    p.wait(600)
    check(f'{size} 複製貼上', list(p.parents().values()).count('c') == 1, p.parents())
    p.tap_node('a')
    before = p.parents()
    p.tap('[data-touch-action="remove"]')
    notice = p.js("document.querySelector('[data-storage-notice]:last-of-type')?.textContent || [...document.querySelectorAll('[data-storage-notice]')].map(e => e.textContent).join()")
    check(f'{size} 刪除後有「已刪除／復原」', 'a' not in p.parents() and '已刪除' in notice and '復原' in notice, notice)
    p.shot(f'3-{size}-deleted')
    p.page.locator('[data-storage-notice] button', has_text='復原').first.tap()
    p.wait(400)
    check(f'{size} 按復原救回來', p.parents() == before, p.parents())
    p.tap_node('root')
    check(f'{size} 中心主題不能刪、沒有同級', p.page.locator('[data-touch-action="remove"]').is_disabled() and p.page.locator('[data-touch-action="insertAfter"]').is_disabled())
    p.tap('[data-touch-action="more"]')
    check(f'{size} 「更多」打得開', p.shown('.mobile-more-sheet [data-mobile-more="undo"]'))
    p.shot(f'3-{size}-more')


def case_4(p, size):
    """畫面跟著走"""
    for index in range(7):
        p.tap_node('b') if index == 0 else None
        p.tap('[data-touch-action="insertChild"]' if index == 0 else '[data-typing-key="child"]')
        p.wait(350)
        now = p.editing()
        if not now or not p.visible_node(now['id']):
            check(f'{size} 第 {index + 1} 個新節點看得到、沒被擋住', False, now)
            break
    else:
        check(f'{size} 連加 7 個，每個都看得到、沒被擋住', True)
    last = p.editing()['id']
    width, height = SIZES[size]
    p.page.set_viewport_size({'width': width, 'height': int(height * 0.55)})  # 鍵盤彈出
    p.wait(700)
    check(f'{size} 鍵盤彈出後看得到', p.visible_node(last))
    p.shot(f'4-{size}-keyboard')
    p.page.set_viewport_size({'width': width, 'height': height})
    p.wait(700)
    p.tap('[data-typing-key="done"]')
    check(f'{size} 鍵盤收起後看得到', p.visible_node(last))
    p.page.set_viewport_size({'width': height, 'height': width})  # 轉向
    p.wait(900)
    check(f'{size} 轉向後選到的節點看得到', p.visible_node(last))
    p.shot(f'4-{size}-rotated')


def case_5(p, size):
    """收合鈕"""
    for node in ('root', 'a'):
        selector = q(node) + ' [data-collapse-control]'
        if not p.page.locator(selector).count():
            check(f'{size} {node} 有收合鈕', False)
            continue
        check(f'{size} {node} 的收合鈕一直看得到、顯示減號', p.shown(selector) and p.page.locator(selector).text_content() == '−')
        # 範圍從鈕靠節點那一側往外算 44×44，不蓋到自己的節點
        b = p.box(selector)
        left = p.js("s => document.querySelector(s).closest('.mind-node').dataset.side === 'left'", selector)
        inner, way = (b['x'] + b['width'], -1) if left else (b['x'], 1)
        y = b['y'] + b['height'] / 2
        hits = p.js("([pts, s]) => pts.map(([x, y]) => document.elementFromPoint(x, y) === document.querySelector(s))",
                    [[[inner + way * dx, y + dy] for dx, dy in ((3, 0), (41, 0), (22, -20), (22, 20))], selector])
        check(f'{size} {node} 點的範圍至少 44', all(hits), hits)
    p.shot(f'5-{size}-open')
    for node, count in (('a', '+1'), ('root', '+4')):
        selector = q(node) + ' [data-collapse-control]'
        if not p.page.locator(selector).count():
            continue
        x, y = p.center(selector)
        p.page.touchscreen.tap(x, y)
        p.wait(500)
        label = p.page.locator(selector).text_content() if p.page.locator(selector).count() else None
        check(f'{size} 點 {node} 收合鈕：收起並顯示數量', label == count, label)
    p.shot(f'5-{size}-closed')
    x, y = p.center(q('root') + ' [data-collapse-control]')
    view = p.pan()
    p.drag((x, y), (x + 50, y + 30))
    check(f'{size} 在收合鈕上起手滑動＝移動畫面、不展開', p.pan() != view and p.page.locator('#nodes-layer .mind-node').count() == 1, (view, p.pan()))


def case_6(p, size):
    """字級、字型、字色、底色"""
    p.tap_node('b')
    p.tap('[data-touch-action="more"]')
    p.tap('[data-mobile-more="style"]')
    p.wait(600)
    look = lambda: p.js("(() => { const n = document.querySelector('.mind-node[data-node-id=\"b\"]'); const t = n.querySelector('.mind-node__text'); const c = getComputedStyle(t); return { size: parseFloat(c.fontSize), color: c.color, family: c.fontFamily, fill: n.style.background } })()")
    start = look()
    p.tap('[data-mobile-text] [data-size="1"]')
    check(f'{size} 字級加一', look()['size'] == start['size'] + 1, (start, look()))
    p.tap('[data-mobile-text] [data-size="-1"]')
    p.tap('[data-mobile-text] [data-size="-1"]')
    check(f'{size} 字級減一', look()['size'] == start['size'] - 1, look())
    p.page.locator('[data-mobile-text] select').select_option(index=4)
    p.wait()
    check(f'{size} 換字型', 'Courier' in look()['family'], look())
    p.tap('[data-mobile-text] [data-colors="text"] [data-color="#ef4444"]')
    check(f'{size} 字色', look()['color'] == 'rgb(239, 68, 68)', look())
    p.tap('[data-mobile-text] [data-colors="fill"] [data-color="#dbeafe"]')
    check(f'{size} 底色', 'rgb(219, 234, 254)' in look()['fill'], look())
    check(f'{size} 面板開著時看得到那個節點', p.visible_node('b'), (p.box(q('b')), p.box('#sidepanel')))
    p.shot(f'6-{size}-panel')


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
        for number in (options.only.split(',') if options.only else '12345678'):
            case = globals()[f'case_{number}']
            for size in SIZES:
                phone = None
                try:
                    phone = Phone(browser, size)
                    case(phone, size)
                    if phone.errors:
                        check(f'{size} 第{number}條沒有頁面錯誤', False, phone.errors[:3])
                except Exception as error:
                    check(f'{size} 第{number}條 {case.__doc__}', False, str(error).splitlines()[0][:200])
                finally:
                    if phone:
                        phone.context.close()
        browser.close()
finally:
    server.kill()
    server.wait()
    print(f'伺服器 PID {server.pid} 已關', flush=True)
passed = sum(ok for _, ok in results)
print(f'合計 {passed}/{len(results)} 過')
sys.exit(passed != len(results))
