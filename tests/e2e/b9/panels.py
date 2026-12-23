"""B9b：面板、輸入框、提示、選單打開的當下不蓋住正在看或正在打的東西。
用法：python tools/guard.py --browsers 1 --timeout 600 -- python <樹>/tests/e2e/b9/panels.py <埠> [截圖資料夾] [名稱片段]
自己開靜態伺服器、自己關。全部假資料。有任何一條失敗回傳非零。"""
import contextlib, json, subprocess, sys, time, traceback, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
TREE = Path(__file__).resolve().parents[3]
PORT = int(sys.argv[1])
BASE = f'http://127.0.0.1:{PORT}'
SHOTS = Path(sys.argv[2]) if len(sys.argv) > 2 and sys.argv[2] != '-' else None
ONLY = sys.argv[3] if len(sys.argv) > 3 else ''
SIZES = {'pc': (1280, 800), 'narrow': (900, 600), 'phone': (390, 844), 'land': (844, 390)}
LONG = '關聯線上的字打很長一段看看輸入框會怎樣再多一點字最後一個字是尾'
CASES = []


def case(fn):
    CASES.append(fn)
    return fn


def node(id, text, children=(), **extra):
    return {'id': id, 'text': text, 'children': list(children), 'collapsed': False, 'side': None, 'style': {},
            'richText': None, 'notes': None, 'link': None, 'icons': [], 'image': None, **extra}


def make_doc(id='d1', title='假資料', **extra):
    root = node('root', '中心主題', [
        node('a', '分支甲', [node('a1', '甲一'), node('a2', '甲二', [node('a21', '最外層')]), node('a3', '甲三')], side='right'),
        node('b', '分支乙', [node('b1', '乙一'), node('b2', '乙二')], side='right'),
        node('c', '分支丙', [node('c1', '丙一'), node('c2', '丙二'), node('c3', '丙三')], side='left'),
        node('d', '分支丁', side='left')])
    return {'id': id, 'title': title, 'createdAt': '2026-01-01T00:00:00Z', 'updatedAt': '2026-01-01T00:00:00Z', 'root': root,
            'layout': 'mindmap-both', 'themeId': 'classic-blue', 'relations': [], 'summaries': [],
            'canvas': {'background': '#f4f7fb', 'watermark': {'enabled': False}, 'spacingH': 30, 'spacingV': 30}, **extra}


def expect(cond, message):
    if not cond:
        raise AssertionError(message)


def inter(a, b, slack=1):
    return a['x'] < b['x'] + b['width'] - slack and b['x'] < a['x'] + a['width'] - slack and a['y'] < b['y'] + b['height'] - slack and b['y'] < a['y'] + a['height'] - slack


class S:
    def __init__(self, browser, kind='pc', theme='light', docs=None, url='editor.html?id=d1'):
        self.kind = kind
        self.w, self.h = SIZES[kind]
        phone = kind in ('phone', 'land')
        self.context = browser.new_context(viewport={'width': self.w, 'height': self.h}, locale='zh-TW', has_touch=phone, is_mobile=phone, color_scheme=theme)
        self.page = page = self.context.new_page()
        page.set_default_timeout(4000)
        self.errors = []
        page.on('pageerror', lambda e: self.errors.append(str(e)))
        page.goto(BASE + '/css/base.css')
        page.evaluate('t => localStorage.setItem("mindflow.ui-theme", t)', theme)
        for d in (docs if docs is not None else [make_doc()]):
            page.evaluate('([k, v]) => localStorage.setItem(k, v)', [f"mindflow.doc.{d['id']}", json.dumps(d, ensure_ascii=False)])
        page.goto(f'{BASE}/{url}')
        page.wait_for_selector('.nodes-layer .mind-node' if 'editor' in url else '.list-tools', state='attached')
        page.wait_for_timeout(700)

    def wait(self, ms=350):
        self.page.wait_for_timeout(ms)

    def q(self, id):
        return f'.nodes-layer .mind-node[data-node-id="{id}"]'

    def box(self, sel):
        if not sel.startswith(('.', '#', '[', 'button', 'input', 'textarea')):
            sel = self.q(sel)
        return self.page.locator(sel).first.bounding_box()

    def click(self, id, ctrl=False):
        b = self.box(id)
        if ctrl:
            self.page.keyboard.down('Control')
        if self.kind in ('phone', 'land'):
            self.page.touchscreen.tap(b['x'] + b['width'] / 2, b['y'] + b['height'] / 2)
        else:
            self.page.mouse.click(b['x'] + b['width'] / 2, b['y'] + b['height'] / 2)
        if ctrl:
            self.page.keyboard.up('Control')
        self.wait(250)

    def act(self, name, *args):
        r = self.page.evaluate("async ([n, a]) => (await import('/js/editor/actions.js')).runAction(n, ...a)", [name, list(args)])
        self.wait(400)
        return r

    def select(self, *ids):
        self.click(ids[0])
        for id in ids[1:]:
            self.click(id, ctrl=True)

    def put(self, id, x, y):
        """用滾輪把節點中心移到 (x, y)。"""
        b = self.box(id)
        self.page.mouse.move(self.w / 2, self.h / 2)
        self.page.mouse.wheel(b['x'] + b['width'] / 2 - x, b['y'] + b['height'] / 2 - y)
        self.wait(350)

    def shot(self, name):
        if SHOTS:
            SHOTS.mkdir(parents=True, exist_ok=True)
            self.page.screenshot(path=str(SHOTS / f'{name}.png'))

    def close(self):
        expect(not self.errors, f'頁面錯誤 {self.errors[:3]}')
        self.context.close()


def close_panel(s):
    if s.page.locator('#sidepanel:not(.is-collapsed)').count():
        s.page.locator('#close-sidepanel-button').click()
        s.wait(400)


# 1 開面板時選取的節點不能被蓋住
def panel_case(browser, action, panel, theme='light'):
    s = S(browser, theme=theme)
    close_panel(s)
    s.put('a21', 1180, 420)
    s.click('a21')
    s.act(action)
    s.wait(400)
    s.shot(f'panel-{action}-{theme}')
    n, p = s.box('a21'), s.box(panel)
    expect(n['x'] + n['width'] <= p['x'], f"{action}：節點右緣 {n['x'] + n['width']:.0f} 在面板左緣 {p['x']:.0f} 右邊")
    expect(n['x'] >= 0 and n['y'] >= 0 and n['y'] + n['height'] <= s.h, f'{action}：節點跑出畫面 {n}')
    s.close()


@case
def panel_style(browser):
    panel_case(browser, 'openStylePanel', '#sidepanel')
    panel_case(browser, 'openStylePanel', '#sidepanel', 'dark')


@case
def panel_note(browser):
    panel_case(browser, 'insertNote', '.feature-drawer')


@case
def panel_history(browser):
    panel_case(browser, 'history', '.history-panel')


@case
def panel_stays_when_visible(browser):
    s = S(browser)
    close_panel(s)
    s.put('a21', 420, 700)
    s.click('a21')
    before = s.box('a21')
    s.act('openStylePanel')
    s.wait(400)
    after = s.box('a21')
    expect(abs(after['x'] - before['x']) < 1 and abs(after['y'] - before['y']) < 1, f'看得見卻移動了 {before} -> {after}')
    s.page.locator('#close-sidepanel-button').click()
    s.wait(300)
    expect(abs(s.box('a21')['x'] - before['x']) < 1, '關面板移動了')
    for _ in range(7):
        s.page.locator('#style-panel-button').click()
    s.wait(500)
    expect(abs(s.box('a21')['x'] - before['x']) < 1, '連按之後移動了')
    s.close()


@case
def panel_phone(browser):
    s = S(browser, 'phone')
    b = s.box('a1')
    s.put('a1', 200, 700)
    s.click('a1')
    s.act('openStylePanel')
    s.wait(500)
    s.shot('panel-phone')
    n, p = s.box('a1'), s.box('#sidepanel')
    expect(n['y'] + n['height'] <= p['y'], f'手機樣式面板蓋住節點 {n} {p}')
    s.close()


# 2 粗體小工具列
@case
def nodebar_offscreen(browser):
    s = S(browser)
    close_panel(s)
    s.click('a21')
    bar = s.page.locator('#node-toolbar')
    expect(bar.is_visible(), '工具列沒出現')
    s.page.mouse.wheel(0, 1500)
    s.wait(500)
    s.shot('nodebar-offscreen')
    expect(not bar.is_visible(), f'節點不在畫面上，工具列還在 {bar.bounding_box()}')
    s.page.mouse.wheel(0, -1500)
    s.wait(500)
    expect(bar.is_visible(), '節點回來了，工具列沒回來')
    s.act('openStylePanel')
    s.wait(300)
    z = s.page.evaluate("() => [+getComputedStyle(document.querySelector('#node-toolbar')).zIndex, +getComputedStyle(document.querySelector('#sidepanel')).zIndex]")
    expect(z[0] < z[1], f'工具列壓在面板上面 {z}')
    if bar.is_visible():
        expect(not inter(bar.bounding_box(), s.box('#sidepanel')), f"工具列蓋到面板 {bar.bounding_box()}")
    s.close()


@case
def toolbar_narrow(browser):
    for theme in ('light', 'dark'):
        s = S(browser, 'narrow', theme=theme)
        close_panel(s)
        header = s.box('#editor-toolbar')
        s.put('a1', 560, header['y'] + header['height'] + 30)
        s.click('a1')
        header = s.box('#editor-toolbar')
        bar = s.page.locator('#node-toolbar').bounding_box()
        expect(bar and bar['y'] >= header['y'] + header['height'], f'小工具列壓住頂部工具列 {bar} {header}')
        b = s.box('a1')
        s.page.mouse.dblclick(b['x'] + b['width'] / 2, b['y'] + b['height'] / 2)
        s.wait(500)
        s.shot(f'narrow-edit-{theme}')
        bar = s.box('#text-toolbar')
        expect(bar['y'] >= header['y'] + header['height'], f'打字工具列壓住頂部工具列 {bar} {header}')
        s.close()


# 3 概要輸入框
def make_summary(s, ids):
    s.select(*ids)
    s.act('insertSummary')
    s.page.wait_for_selector('.feature-inline-editor')
    s.wait(300)


def covered(s, ids):
    editor = s.box('.feature-inline-editor')
    for id in ids:
        expect(not inter(editor, s.box(id)), f'輸入框蓋住 {id}：{editor} {s.box(id)}')
    return editor


def summary_case(browser, ids, name, kind='pc', theme='light', put=None):
    s = S(browser, kind, theme=theme)
    close_panel(s)
    if put:
        s.put(put[0], put[1], put[2])
    make_summary(s, ids)
    s.shot(f'sum-{name}-open')
    covered(s, ids)
    s.page.keyboard.insert_text('概要上的字打很長一段看看輸入框會怎樣再多一點字尾')
    s.wait(300)
    s.shot(f'sum-{name}-typing')
    editor = covered(s, ids)
    expect(editor['x'] >= 0 and editor['x'] + editor['width'] <= s.w, f'輸入框超出畫面 {editor}')
    fits = s.page.evaluate("() => { const e = document.querySelector('.feature-inline-editor'); return [e.scrollWidth - e.clientWidth, e.scrollHeight - e.clientHeight] }")
    expect(fits[0] <= 1 and fits[1] <= 1, f'框沒跟著字長大 {fits}')
    before = s.box('a')
    editor = s.box('.feature-inline-editor')
    s.page.keyboard.press('Enter')
    s.wait(500)
    s.shot(f'sum-{name}-done')
    label = s.box('.summary-node')
    for key in ('x', 'y', 'width', 'height'):
        expect(abs(label[key] - editor[key]) <= 3, f'按 Enter 後跳了 {key}：輸入框 {editor} 字 {label}')
    expect(abs(s.box('a')['x'] - before['x']) < 1, '按 Enter 後畫面跳了')
    text = s.page.evaluate("() => JSON.parse(localStorage.getItem('mindflow.doc.d1')).summaries[0]?.text")
    expect(text in (None, '概要上的字打很長一段看看輸入框會怎樣再多一點字尾'), f'字不對 {text}')
    expect(s.page.locator('.summary-node').inner_text() == '概要上的字打很長一段看看輸入框會怎樣再多一點字尾', '字不見了')
    s.close()


@case
def summary_left(browser):
    summary_case(browser, ('c1', 'c2', 'c3'), 'left')
    summary_case(browser, ('c1', 'c2', 'c3'), 'left-dark', theme='dark')


@case
def summary_right(browser):
    summary_case(browser, ('b1', 'b2'), 'right')


@case
def summary_phone_left(browser):
    s = S(browser, 'phone')
    s.put('c2', 130, 350)
    for id in ('c1', 'c2'):
        pass
    s.close()
    summary_case(browser, ('c1',), 'phone-left', 'phone', put=('c1', 90, 350))


@case
def summary_escape_keeps_text(browser):
    s = S(browser)
    close_panel(s)
    make_summary(s, ('b1', 'b2'))
    s.page.keyboard.insert_text('不要這個')
    s.page.keyboard.press('Escape')
    s.wait(300)
    expect(s.page.locator('.summary-node').inner_text() == '概要', '取消後字沒放回去')
    expect(s.page.locator('.summary-node').is_visible(), '取消後字看不到')
    s.close()


# 4 關聯線長標籤、提示消失
def relation_case(browser, theme):
    s = S(browser, theme=theme)
    close_panel(s)
    s.click('a1')
    s.act('insertRelation')
    toast = s.page.locator('#feature-toast')
    expect(toast.is_visible(), '沒有提示')
    s.click('c1')
    s.shot(f'rel-open-{theme}')
    expect(not toast.is_visible(), '連好線提示還在')
    s.act('edit')
    s.page.wait_for_selector('.feature-inline-editor')
    s.page.keyboard.insert_text(LONG)
    s.wait(300)
    s.shot(f'rel-typing-{theme}')
    fits = s.page.evaluate("() => { const e = document.querySelector('.feature-inline-editor'); return [e.scrollWidth - e.clientWidth, e.scrollHeight - e.clientHeight] }")
    expect(fits[0] <= 1 and fits[1] <= 1, f'輸入時看不到整段 {fits}')
    s.page.keyboard.press('Enter')
    s.wait(500)
    s.shot(f'rel-done-{theme}')
    label = s.box('.relation-label')
    lines = s.page.locator('.relation-label text tspan').count()
    expect(lines >= 2 and label['width'] <= 250, f'沒換行 {lines} 行 {label}')
    text = s.page.locator('.relation-label text').text_content()
    expect(text == LONG, f'字不對 {text}')
    rect = s.box('.relation-label rect')
    inner = s.box('.relation-label text')
    expect(inner['x'] >= rect['x'] - 1 and inner['x'] + inner['width'] <= rect['x'] + rect['width'] + 1, f'字超出框 {inner} {rect}')
    for element in s.page.locator('.nodes-layer .mind-node').all():
        expect(not inter(label, element.bounding_box()), f"標籤被節點蓋住 {element.get_attribute('data-node-id')}")
    s.close()


@case
def relation_long(browser):
    relation_case(browser, 'light')
    relation_case(browser, 'dark')


# 5 手機浮層
def floating_case(browser, kind, theme):
    s = S(browser, kind, theme=theme)
    s.act('toggleMinimap')
    s.shot(f'mm-{kind}-{theme}')
    mini = s.box('.minimap-panel')
    for sel in ('.viewmode-control', '.zoom-controls', '.mobile-bottom-toolbar', '#editor-toolbar'):
        b = s.box(sel)
        expect(not inter(mini, b), f'{sel} 壓在小地圖上 {b} {mini}')
    s.act('notify', '概要需要選取同一父節點底下、畫面上相鄰的同級節點')
    s.shot(f'toast-{kind}-{theme}')
    toast = s.box('#feature-toast')
    bottom = s.box('.mobile-bottom-toolbar')
    expect(not inter(toast, bottom) and toast['y'] >= 0, f'提示蓋住底部工具列 {toast} {bottom}')
    s.close()


@case
def floating_phone(browser):
    floating_case(browser, 'phone', 'light')
    floating_case(browser, 'phone', 'dark')


@case
def floating_land(browser):
    floating_case(browser, 'land', 'light')


# 6 首頁
@case
def card_menu(browser):
    for kind, theme in (('pc', 'light'), ('pc', 'dark'), ('phone', 'light'), ('narrow', 'light')):
        docs = [make_doc(f'd{i}', f'文件{i}') for i in range(1, 7)]
        s = S(browser, kind, theme=theme, docs=docs, url='index.html')
        cards = s.page.locator('.document-card')
        for i in range(cards.count()):
            card = cards.nth(i)
            summary = card.locator('.card-menu summary')
            summary.evaluate("e => e.scrollIntoView({ block: 'end' })")
            s.wait(100)
            summary.click()
            s.wait(150)
            menu = card.locator('.card-menu__popover').bounding_box()
            if i == 0:
                s.shot(f'cardmenu-{kind}-{theme}')
            expect(menu['y'] >= 0 and menu['y'] + menu['height'] <= s.h and menu['x'] >= 0 and menu['x'] + menu['width'] <= s.w, f'{kind} 第 {i} 張選單超出畫面 {menu}')
            # 每一項都真的點得到（沒被別張卡片蓋住）
            hidden = card.locator('.card-menu__popover').evaluate("""m => [...m.querySelectorAll('button')].filter(b => { b.scrollIntoView({ block: 'nearest' }); const r = b.getBoundingClientRect();
              return !b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) }).map(b => b.textContent)""")
            expect(not hidden, f'{kind} 第 {i} 張選單被蓋住 {hidden}')
            summary.click()
            s.wait(80)
        s.close()


DRAG = """([type, files, related]) => { const dt = new DataTransfer(); if (files) dt.items.add(new File(['壞的'], 'a.zzz')); else dt.setData('text/plain', 'x');
  const e = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, relatedTarget: related ? document.body : null }); document.querySelector('#main-content').dispatchEvent(e) }"""


@case
def drag_file_home(browser):
    for kind, theme in (('pc', 'light'), ('pc', 'dark')):
        s = S(browser, kind, theme=theme, url='index.html')
        hint = s.page.locator('.drop-import-hint')
        s.page.evaluate(DRAG, ['dragover', False, False])
        expect(not hint.is_visible(), '拖文字也出現提示')
        for end in (['dragleave', True, False], ['drop', True, False]):
            s.page.evaluate(DRAG, ['dragenter', True, False])
            s.page.evaluate(DRAG, ['dragover', True, False])
            expect(hint.is_visible(), '拖檔案看不出可以放')
            s.shot(f'dragfile-{theme}')
            s.page.evaluate(DRAG, ['dragleave', True, True])
            expect(hint.is_visible(), '在頁面裡移動就收掉了')
            s.page.evaluate(DRAG, end)
            expect(not hint.is_visible(), f'{end[0]} 之後沒收掉')
        s.page.evaluate(DRAG, ['dragover', True, False])
        s.wait(900)
        expect(not hint.is_visible(), '拖走沒有事件時沒收掉')
        s.close()


# 7 其他
@case
def history_empty(browser):
    for theme in ('light', 'dark'):
        s = S(browser, theme=theme)
        s.page.evaluate("() => Object.keys(localStorage).filter(k => /snapshot|version|history/i.test(k)).forEach(k => localStorage.removeItem(k))")
        s.act('history')
        s.wait(300)
        s.shot(f'history-empty-{theme}')
        expect(s.page.locator('.history-list__item').count() == 0, '這份文件本來就有版本，考題要換')
        expect(not s.page.locator('.history-preview img').is_visible(), '還是破圖')
        expect('還沒有版本' in s.page.locator('.history-preview').inner_text(), '沒有寫還沒有版本')
        s.close()


@case
def font_size(browser):
    s = S(browser)
    s.click('a1')
    s.act('openStylePanel')
    size = s.page.locator('[data-node-size]')
    s.shot('fontsize')
    expect(size.input_value() == '14', f'字級是 {size.input_value()!r}')
    s.click('root')
    expect(size.input_value() == '17', f'中心主題字級 {size.input_value()!r}')
    s.select('a1', 'a3')
    expect(size.input_value() == '14', f'多選同大小 {size.input_value()!r}')
    s.select('root', 'a1')
    expect(size.input_value() == '', f'多選不同大小 {size.input_value()!r}')
    s.click('a1')
    size.select_option('24')
    s.wait(300)
    expect(size.input_value() == '24', f'改完變 {size.input_value()!r}')
    s.act('undo')
    expect(size.input_value() == '14', f'復原後 {size.input_value()!r}')
    s.close()


@case
def tab_scroll_top(browser):
    s = S(browser)
    s.act('openStylePanel')
    s.page.locator('.sidepanel-content').evaluate('e => e.scrollTop = 2000')
    s.page.locator('[data-panel-tab="layout"]').click()
    s.wait(300)
    s.shot('tab-layout')
    top = s.page.locator('.sidepanel-content').evaluate('e => e.scrollTop')
    expect(top == 0, f'換分頁沒回到最上面 {top}')
    s.close()


def main():
    server = subprocess.Popen(['node', 'tools/serve.mjs', str(PORT)], cwd=TREE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    print('server pid', server.pid, 'port', PORT)
    failed = []
    try:
        for _ in range(100):
            with contextlib.suppress(Exception):
                urllib.request.urlopen(BASE + '/index.html', timeout=1)
                break
            time.sleep(.1)
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            for fn in CASES:
                if ONLY and not any(fn.__name__.startswith(o) for o in ONLY.split(',')):
                    continue
                try:
                    fn(browser)
                    print('通過', fn.__name__)
                except Exception as e:
                    failed.append(fn.__name__)
                    print('失敗', fn.__name__, str(e).split('\n')[0][:300])
                finally:
                    for c in browser.contexts:
                        c.close()
            browser.close()
    finally:
        server.terminate()
        server.wait(10)
        print('server closed', server.pid)
    print(f'{len(failed)} 條失敗', failed)
    sys.exit(1 if failed else 0)


main()
