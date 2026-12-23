"""第 1 批打字／鍵盤／剪貼簿：真瀏覽器情境。
用法：python tests/e2e/b1/keys.e2e.py <要測的樹> <before|after> [只跑名稱包含的字]
自己起、自己關 tools/serve.mjs（127.0.0.1，預設埠 18971，可用 MF_PORT 換）。截圖寫到 P/evidence/b1/。
"""
import base64, json, os, re, subprocess, sys, tempfile, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
TREE = Path(sys.argv[1]).resolve()
LABEL = sys.argv[2]
ONLY = sys.argv[3] if len(sys.argv) > 3 else ''
EV = Path(os.environ.get('MF_EV') or Path(__file__).resolve().parents[4] / 'evidence' / 'b1')
EV.mkdir(parents=True, exist_ok=True)
PORT = int(os.environ.get('MF_PORT', 18971))
BASE = f'http://127.0.0.1:{PORT}'
CASES = []


def case(name):
    def wrap(fn):
        CASES.append((name, fn))
        return fn
    return wrap


def node(id, text, children=(), **extra):
    return {'id': id, 'text': text, 'children': list(children), 'collapsed': False, 'side': None, 'style': {},
            'richText': None, 'notes': None, 'link': None, 'icons': [], 'image': None, **extra}


def make_doc(id):
    a = node('a', 'AAAA', [node('a1', 'a1'), node('a2', 'a2')], side='right')
    return {'id': id, 'title': id, 'createdAt': '2026-01-01T00:00:00Z', 'updatedAt': '2026-01-01T00:00:00Z',
            'root': node('root', '中心主題', [a, node('b', 'BB', side='right'), node('c', 'CC', side='right')]),
            'layout': 'mindmap-right', 'themeId': 'classic-blue', 'relations': [], 'summaries': [],
            'canvas': {'background': '#f5f5f5', 'watermark': {'enabled': False}, 'spacingH': 30, 'spacingV': 30}}


class App:
    def __init__(self, browser, **options):
        self.ctx = browser.new_context(**{'viewport': {'width': 1440, 'height': 900}, 'locale': 'zh-TW', **options})
        # 側欄現在預設收起；這份測試的步驟以開著為前提
        self.ctx.add_init_script("if (localStorage.getItem('mindflow.sidepanel.open') === null) localStorage.setItem('mindflow.sidepanel.open', '1')")
        self.page = self.ctx.new_page()
        self.page.set_default_timeout(3000)
        self.page.set_default_navigation_timeout(20000)
        self.errors = []
        self.page.on('pageerror', lambda e: self.errors.append(str(e)))
        self.cdp = self.ctx.new_cdp_session(self.page)
        self.page.goto(BASE + '/index.html')
        for id in ('d1', 'd2'):
            self.page.evaluate('([k, v]) => localStorage.setItem(k, v)', [f'mindflow.doc.{id}', json.dumps(make_doc(id))])
        self.open('d1')

    def open(self, id):
        self.page.goto(f'{BASE}/editor.html?id={id}')
        self.page.wait_for_selector('.mind-node', timeout=20000)
        self.w(350)

    def w(self, ms=80):
        self.page.wait_for_timeout(ms)

    def press(self, *keys):
        for k in keys:
            self.page.keyboard.press(k)
            self.w()

    def type(self, text):
        self.page.keyboard.type(text)
        self.w()

    def click(self, id, **kw):
        self.page.click(f'[data-node-id="{id}"]', **kw)
        self.w(120)

    def shot(self, name):
        self.page.screenshot(path=str(EV / f'{name}-{LABEL}.png'))

    def snap(self):
        """畫面上的樹（直接讀儲存檔；先收掉存檔延遲）"""
        self.w(950)
        return self.page.evaluate("JSON.parse(localStorage.getItem('mindflow.doc.' + new URLSearchParams(location.search).get('id')))")['root']

    def find(self, id, root=None):
        root = root or self.snap()
        if root['id'] == id:
            return root
        for child in root['children']:
            hit = self.find(id, child)
            if hit:
                return hit
        return None

    def count(self):
        return self.page.locator('#nodes-layer .mind-node').count()

    def texts(self, id):
        return [c['text'] for c in self.find(id)['children']]

    def selected(self):
        return self.page.eval_on_selector_all('.mind-node.is-selected', 'els => els.map(e => e.dataset.nodeId)')

    def editing(self):
        return self.page.locator('.mind-node.is-editing').count() == 1

    def zoom(self):
        return self.page.inner_text('#zoom-display')

    def focus(self):
        return self.page.evaluate("document.activeElement.tagName + '#' + document.activeElement.id")

    def set_clipboard(self, text):
        self.ctx.grant_permissions(['clipboard-read', 'clipboard-write'])
        self.page.evaluate('t => navigator.clipboard.writeText(t)', text)

    def get_clipboard(self):
        self.ctx.grant_permissions(['clipboard-read', 'clipboard-write'])
        return self.page.evaluate('navigator.clipboard.readText()').replace('\r\n', '\n')

    # ---- 輸入法模擬 ----
    def compose(self, text):
        self.cdp.send('Input.imeSetComposition', {'text': text, 'selectionStart': len(text), 'selectionEnd': len(text)})
        self.w(40)

    def ime_key(self, code, name='Process'):
        base = {'key': name, 'code': code, 'windowsVirtualKeyCode': 229, 'nativeVirtualKeyCode': 229}
        self.cdp.send('Input.dispatchKeyEvent', {'type': 'rawKeyDown', **base})
        self.cdp.send('Input.dispatchKeyEvent', {'type': 'keyUp', **base})
        self.w(40)

    def commit_ime(self, text):
        self.cdp.send('Input.insertText', {'text': text})
        self.w(60)


def eq(actual, expected, what):
    assert actual == expected, f'{what}：預期 {expected!r}，實際 {actual!r}'


@case('D-002 打字中 Tab／Enter 連打一個字都不掉')
def d002(a):
    a.click('a')
    a.type('甲'); a.shot('D-002-1typing'); a.press('Tab'); a.shot('D-002-2tab')
    a.type('乙'); a.press('Enter', 'Enter'); a.type('丙'); a.press('Tab'); a.type('丁'); a.press('Enter')
    a.shot('D-002')
    top = a.find('a')
    eq(top['text'], '甲', '原節點')
    eq([c['text'] for c in top['children']], ['a1', 'a2', '乙', '丙'], '下級')
    eq([c['text'] for c in top['children'][3]['children']], ['丁'], '丙的下級')


@case('D-002 快打（不等待）連打')
def d002fast(a):
    a.click('b')
    a.page.keyboard.type('one')
    for k, t in [('Tab', 'two'), ('Enter', None), ('Enter', 'three'), ('Tab', 'four'), ('Enter', None)]:
        a.page.keyboard.press(k)
        if t:
            a.page.keyboard.type(t)
    top = a.find('b')
    eq([top['text'], [c['text'] for c in top['children']], [c['text'] for c in top['children'][-1]['children']]],
       ['one', ['two', 'three'], ['four']], '快打結果')


@case('D-002 打字中 Shift+Tab 建上級、Insert＝Tab')
def d002b(a):
    a.click('b'); a.type('子'); a.press('Shift+Tab'); a.type('上'); a.press('Enter')
    root = a.snap()
    wrapper = root['children'][1]
    eq([wrapper['text'], [c['text'] for c in wrapper['children']]], ['上', ['子']], '上級')
    a.click('c'); a.type('丙'); a.press('Insert'); a.type('丙子'); a.press('Enter')
    eq(a.texts('c'), ['丙子'], 'Insert')


@case('D-003 空白鍵保留原文、直接打字仍取代、雙擊全選')
def d003(a):
    a.click('a'); a.press('Space'); a.shot('D-003-1space'); a.type('X'); a.press('Enter'); a.shot('D-003')
    eq(a.find('a')['text'], 'AAAAX', '空白鍵後打字')
    a.click('b'); a.type('新'); a.press('Enter')
    eq(a.find('b')['text'], '新', '直接打字取代')
    a.page.dblclick('[data-node-id="c"]'); a.w(120); a.type('雙'); a.press('Enter')
    eq(a.find('c')['text'], '雙', '雙擊全選')
    a.click('b'); a.press('Space'); a.press('Shift+Enter'); a.type('二'); a.press('Enter')
    eq(a.find('b')['text'], '新\n二', 'Space 後 Shift+Enter')


@case('D-003 空白鍵還沒放開就打下一個字')
def d003b(a):
    a.click('a')
    a.page.keyboard.down('Space'); a.page.keyboard.press('x'); a.page.keyboard.up('Space'); a.w()
    a.press('Enter')
    eq(a.find('a')['text'], 'AAAAx', '滾鍵')


FOCUS_CLICKS = {
    '縮放+': '#zoom-in-button', '重做鈕': '#redo-button', '樣式形狀': '[data-shape]:visible', '面板分頁': '[data-panel-tab="theme"]',
    '關面板': '#close-sidepanel-button', '手形工具兩下': '[data-hand-tool]',
}


@case('D-005 點過按鈕後快捷鍵照常')
def d005(a):
    failed = []
    for name, selector in FOCUS_CLICKS.items():
        a.open('d1')
        a.click('b')
        if name == '重做鈕':
            a.press('Tab', 'Control+z'); a.click('b')
        try:
            a.page.locator(selector).first.click()
        except Exception as error:
            failed.append(f'{name}：按不到'); continue
        if name == '重做鈕':
            a.press('Control+z'); a.click('b')
            a.page.locator(selector).first.click()
        before = a.count()
        if name == '手形工具兩下':
            a.page.locator(selector).first.click()
        a.w(150)
        a.press('Tab')
        if a.count() != before + 1:
            failed.append(f'{name}（焦點 {a.focus()}）')
        if name == '縮放+':
            a.shot('D-005')
        a.press('Control+z')
    eq(failed, [], '點完失效的按鈕')


@case('D-005 下拉／文字框／鍵盤操作按鈕不被搶')
def d005b(a):
    a.click('b')
    select = a.page.locator('#sidepanel select:visible').first
    select.click(); a.w(150)
    assert a.focus().startswith('SELECT'), f'下拉正在用：{a.focus()}'
    a.press('Escape')
    a.page.click('#document-title'); a.w(150)
    eq(a.focus(), 'INPUT#document-title', '文字框')
    a.open('d1'); a.click('b')
    a.page.focus('#zoom-in-button')
    z = a.zoom()
    a.press('Enter')
    assert a.zoom() != z, '鍵盤按按鈕要有效'
    eq(a.focus(), 'BUTTON#zoom-in-button', '鍵盤操作焦點留在按鈕')
    a.press('Space')
    eq([a.focus(), a.editing()], ['BUTTON#zoom-in-button', False], '空白鍵按按鈕')


@case('D-005 滑桿用滑鼠放開後快捷鍵照常')
def d005c(a):
    a.click('b')
    a.page.click('[data-panel-tab="style"]'); a.w()
    slider = a.page.locator('#sidepanel input[type="range"]:visible')
    assert slider.count() > 0, '找不到滑桿'
    slider.first.click(); a.w(200)
    before = a.count()
    a.press('Tab')
    eq(a.count(), before + 1, f'滑桿後 Tab（焦點 {a.focus()}）')


@case('D-007 收合節點按 Tab')
def d007(a):
    a.click('a'); a.press('Control+/'); a.press('Tab'); a.type('看得到'); a.press('Enter'); a.shot('D-007')
    eq(a.texts('a'), ['a1', 'a2', '看得到'], '下級')
    eq(a.find('a')['collapsed'], False, '展開')
    a.press('Control+z'); a.press('Control+z')
    eq([len(a.find('a')['children']), a.find('a')['collapsed']], [2, True], '復原')


@case('D-008 貼上多行縮排、一次復原、單行')
def d008(a):
    a.set_clipboard('- 第一\r\n\t1. 子項\r\n\t\t・孫\r\n第二\r\n')
    a.click('b'); a.press('Control+v'); a.w(200); a.shot('D-008')
    top = a.find('b')
    eq([c['text'] for c in top['children']], ['第一', '第二'], '第一層')
    eq([top['children'][0]['children'][0]['text'], top['children'][0]['children'][0]['children'][0]['text']], ['子項', '孫'], '縮排')
    a.press('Control+z')
    eq(a.texts('b'), [], '一次復原')
    a.set_clipboard('只有一行')
    a.click('c'); a.press('Control+v'); a.w(200)
    eq(a.texts('c'), ['只有一行'], '單行')


@case('D-008 打字中貼多行留在同一節點')
def d008b(a):
    a.set_clipboard('x\ny')
    a.click('c'); a.press('Space'); a.press('Control+v'); a.press('Enter')
    eq([a.find('c')['text'].replace('\r', ''), a.texts('c')], ['CCx\ny', []], '打字中貼上')


@case('D-009/010 複製到系統剪貼簿、跨文件完整子樹')
def d009(a):
    doc = a.page.evaluate("JSON.parse(localStorage.getItem('mindflow.doc.d1'))")
    png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpOyQAAAABJRU5ErkJggg=='
    doc['root']['children'][0].update({'notes': '重要備註', 'style': {'fill': '#ffdd00'}})
    doc['root']['children'][0]['children'][0]['image'] = {'src': png, 'w': 80, 'h': 60}
    a.page.goto(BASE + '/index.html')
    a.page.evaluate('v => localStorage.setItem("mindflow.doc.d1", v)', json.dumps(doc))
    a.open('d1')
    a.click('a'); a.press('Control+c')   # 此時沒有給任何剪貼簿權限
    copied = a.get_clipboard()
    a.ctx.clear_permissions()
    a.open('d2'); a.click('b'); a.press('Control+v'); a.w(200); a.shot('D-009')
    eq(copied, 'AAAA\n\ta1\n\ta2', '系統剪貼簿')
    pasted = a.find('b')['children']
    eq(len(pasted), 1, '貼上數')
    eq([pasted[0]['notes'], pasted[0]['style'].get('fill'), pasted[0]['children'][0]['image']['src'] == png, len(pasted[0]['children'])],
       ['重要備註', '#ffdd00', True, 2], '樣式備註圖片')


PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpOyQAAAABJRU5ErkJggg=='


def rich_d1(a, image=PNG):
    doc = a.page.evaluate("JSON.parse(localStorage.getItem('mindflow.doc.d1'))")
    top = doc['root']['children'][0]
    top.update({'notes': '重要備註', 'style': {'fill': '#ffdd00'}})
    top['children'][0]['image'] = {'src': image, 'w': 80, 'h': 60}
    doc['relations'] = [{'id': 'r1', 'fromId': 'a1', 'toId': 'a2', 'label': '內部線', 'cp1': {'x': 0, 'y': -20}, 'cp2': {'x': 0, 'y': 20}, 'style': {}}]
    doc['summaries'] = [{'id': 's1', 'parentId': 'a', 'startNodeId': 'a1', 'endNodeId': 'a2', 'text': '小結', 'style': {}}]
    a.page.goto(BASE + '/index.html')
    a.page.evaluate('v => localStorage.setItem("mindflow.doc.d1", v)', json.dumps(doc))
    a.open('d1')


def full_tree(a, parent, image=PNG):
    pasted = a.find(parent)['children']
    eq(len(pasted), 1, '貼上數')
    top = pasted[0]
    eq([top['notes'], top['style'].get('fill'), (top['children'][0]['image'] or {}).get('src') == image, len(top['children'])],
       ['重要備註', '#ffdd00', True, 2], '樣式備註圖片')
    saved = a.page.evaluate("JSON.parse(localStorage.getItem('mindflow.doc.d2'))")
    ids = [c['id'] for c in top['children']]
    eq([(r['fromId'], r['toId'], r['label']) for r in saved['relations']], [(ids[0], ids[1], '內部線')], '關聯線')
    eq([(m['parentId'], m['startNodeId'], m['endNodeId'], m['text']) for m in saved['summaries']], [(top['id'], *ids, '小結')], '概要')


def menu(a, id, action):
    a.page.click(f'[data-node-id="{id}"]', button='right'); a.w()
    a.page.click(f'[data-context-action="{action}"]'); a.w(350)


# 完整那份放在 sessionStorage，另一個分頁看不到（放 localStorage 會擠掉歷史版本，外審第 2 輪第 4 條）。
# 只剩文字時一定要講；正式版在這裡是什麼都貼不出來。
@case('D-009 另一個分頁 Ctrl+V：文字和階層都在，而且講明備註圖片沒有跟過來')
def d009b(a):
    rich_d1(a)
    a.click('a'); a.press('Control+c')
    first = a.page
    a.page = a.ctx.new_page()
    a.open('d2'); a.click('c'); a.press('Control+v'); a.w(250)
    pasted = a.find('c')['children']
    eq([(n['text'], [c['text'] for c in n['children']]) for n in pasted], [('AAAA', ['a1', 'a2'])], '文字和階層')
    eq('只貼上文字，備註、圖片、概要、關聯線、連結和樣式沒有跟過來' in a.page.inner_text('#feature-toast'), True, '有講')
    a.page = first
    eq(a.find('a')['notes'], '重要備註', '原本那張沒變')


@case('D-009 另一個分頁：右鍵複製、准許讀剪貼簿時是完整子樹')
def d009c(a):
    rich_d1(a)
    a.ctx.grant_permissions(['clipboard-read', 'clipboard-write'])
    a.click('a'); menu(a, 'a', 'copy'); a.w(300)
    first = a.page
    a.page = a.ctx.new_page()
    a.open('d2'); a.page.bring_to_front(); menu(a, 'c', 'paste')
    full_tree(a, 'c')
    eq('沒有跟過來' in a.page.inner_text('#feature-toast'), False, '完整就不講')
    a.page = first


@case('#5 大圖片右鍵複製、右鍵黏貼跨文件（瀏覽器給寫 web 自訂格式）')
def big_menu(a):
    big = PNG + 'A' * 400_000
    rich_d1(a, big)
    a.ctx.grant_permissions(['clipboard-read', 'clipboard-write'])
    a.click('a'); menu(a, 'a', 'copy'); a.w(300)
    types = a.page.evaluate("navigator.clipboard.read().then(items => items.flatMap(i => [...i.types]))")
    assert 'web application/x-mindflow+json' in types, f'沒寫進 web 格式：{types}'
    a.open('d2'); menu(a, 'b', 'paste')
    full_tree(a, 'b', big)
    a.shot('fix-5-menu')


@case('#5 不給寫 web 格式時右鍵黏貼仍是完整子樹')
def no_write_menu(a):
    rich_d1(a)
    a.click('a'); menu(a, 'a', 'copy')
    a.ctx.grant_permissions(['clipboard-read', 'clipboard-write'])
    a.open('d2'); menu(a, 'b', 'paste')
    full_tree(a, 'b')


@case('#5 右鍵黏貼外部截圖不會貼成舊節點')
def menu_image(a):
    a.click('a'); a.press('Control+c')
    a.ctx.grant_permissions(['clipboard-read', 'clipboard-write'])
    a.page.evaluate("""async () => {
      const c = document.createElement('canvas'); c.width = 120; c.height = 80
      c.getContext('2d').fillRect(0, 0, 120, 80)
      const blob = await new Promise(r => c.toBlob(r, 'image/png'))
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
    }""")
    menu(a, 'b', 'paste'); a.w(700)
    target = a.find('b')
    eq([bool(target['image']), len(target['children'])], [True, 0], '截圖')


@case('#4 外面重新複製同樣的字，不帶舊備註')
def same_text(a):
    rich_d1(a)
    a.click('b'); a.press('Control+c')
    a.page.evaluate("localStorage.getItem('mindflow.doc.d1')")
    a.click('a'); a.press('Control+c')
    a.set_clipboard('AAAA')
    a.open('d2'); a.click('b'); a.press('Control+v'); a.w(200)
    menu(a, 'c', 'paste')
    for id in ('b', 'c'):
        eq([(n['text'], n['notes'], len(n['children'])) for n in a.find(id)['children']], [('AAAA', None, 0)], id)


@case('#5 瀏覽器不支援 read() 只貼文字、完全讀不到就貼自己複製的那份')
def no_read(a):
    a.click('a'); a.press('Control+c')
    a.set_clipboard('純文字')
    a.page.evaluate("() => { navigator.clipboard.read = undefined }")
    menu(a, 'b', 'paste')
    eq(a.texts('b'), ['純文字'], '退回文字')
    a.page.evaluate("() => { navigator.clipboard.readText = () => Promise.reject(new Error('no')) }")
    menu(a, 'c', 'paste')
    # 完全讀不到：跟正式版一樣貼 MindFlow 自己最後複製的那份
    eq(a.texts('c'), ['AAAA'], '讀不到就貼自己複製的那份')


@case('#6 超過 2,000 個不貼並在提示列說明')
def too_many(a):
    a.set_clipboard('x\n' * 2001)
    a.click('b'); a.press('Control+v'); a.w(200); a.shot('fix-6-limit')
    eq([a.texts('b'), a.page.inner_text('#feature-toast')], [[], '太多了，最多 2,000 個'], '上限')


@case('#8 中文模式 Ctrl+V 事件順序只貼一次')
def ime_paste(a):
    a.set_clipboard('一次')
    for id in ('b', 'c'):
        a.click(id)
        if id == 'c':
            a.page.evaluate("document.querySelector('#canvas').focus()")
        send = lambda **kw: a.cdp.send('Input.dispatchKeyEvent', kw)
        send(type='rawKeyDown', key='Control', code='ControlLeft', windowsVirtualKeyCode=17, modifiers=2)
        send(type='rawKeyDown', key='Process', code='KeyV', windowsVirtualKeyCode=229, modifiers=2, commands=['paste'])
        a.w(100)
        send(type='keyUp', key='v', code='KeyV', windowsVirtualKeyCode=86, modifiers=2)
        send(type='keyUp', key='Control', code='ControlLeft', windowsVirtualKeyCode=17)
        a.w(150)
        eq(a.texts(id), ['一次'], f'{id} 只貼一次')


def unchanged_under_panel(a, name):
    before = json.dumps(a.snap(), ensure_ascii=False)
    for keys in (['Delete'], ['Tab'], ['x', 'y'], ['Delete'], ['Control+v'], ['Tab'] * 8, ['z'], ['Shift+Tab'] * 3, ['Delete']):
        a.press(*keys)
    eq(json.dumps(a.snap(), ensure_ascii=False) == before, True, f'{name}：畫布被改了（焦點 {a.focus()}）')


def more(a, action):
    a.page.click('#more-button'); a.w(120)
    a.page.click(f'.more-menu [data-more-action="{action}"]'); a.w(250)


PANELS = {
    '歷史版本': (lambda a: more(a, 'history'), '.history-panel'),
    '尋找與取代': (lambda a: more(a, 'findReplace'), '.find-replace-panel'),
    '快速鍵': (lambda a: more(a, 'shortcutHelp'), '.shortcut-dialog'),
    '分屏來源': (lambda a: more(a, 'splitScreen'), '.split-source-dialog'),
    '備註': (lambda a: (a.press('Control+Alt+m'), a.w(200)), '.feature-drawer'),
    '連結': (lambda a: (a.press('Control+Alt+k'), a.w(200)), 'dialog[open]'),
    '匯出': (lambda a: (a.page.click('#export-button'), a.w(250)), 'dialog[open]'),
}


def panel_case(name, open_it, selector):
    def run(a):
        a.click('b'); open_it(a)
        assert a.page.locator(selector).first.is_visible(), f'{name} 沒打開'
        unchanged_under_panel(a, name)
        # 點面板空白處（焦點掉到 body）之後也不能改到畫布
        box = a.page.locator(selector).first.bounding_box()
        a.page.mouse.click(box['x'] + 6, box['y'] + box['height'] - 6); a.w(150)
        if a.page.locator(selector).first.is_visible():
            unchanged_under_panel(a, name + '（點空白處）')
    return run


for name, (open_it, selector) in PANELS.items():
    CASES.append((f'#10 面板開著：{name}', panel_case(name, open_it, selector)))


@case('#10 備註面板按儲存後、面板還開著')
def note_save(a):
    a.click('b'); a.press('Control+Alt+m'); a.w(200)
    a.type('記一下'); a.page.click('[data-note-save]'); a.w(200)
    unchanged_under_panel(a, '備註儲存後')


@case('#15 中心收合時全選刪除、一次復原')
def collapsed_all(a):
    a.click('root'); a.press('Control+/', 'Control+a', 'Delete')
    eq(len(a.snap()['children']), 0, '刪掉')
    a.press('Control+z')
    eq(len(a.snap()['children']), 3, '一次復原')


@case('#17 沒選節點時，空白鍵照樣按按鈕')
def space_button(a):
    a.page.mouse.click(700, 750); a.w(200)
    eq(a.selected(), [], '沒選取')
    a.page.focus('#zoom-in-button'); z = a.zoom(); a.press('Space')
    assert a.zoom() != z, '空白鍵沒按到按鈕'


@case('貼上多行後畫面帶到新內容')
def reveal_paste(a):
    a.set_clipboard('\n'.join(f'第{i}項' for i in range(12)))
    a.click('c')
    a.page.mouse.move(700, 800); a.page.mouse.down(); a.page.mouse.move(700, 150, steps=5); a.page.mouse.up(); a.w(200)
    a.press('Control+v'); a.w(500); a.shot('fix-reveal')
    top = a.page.locator('#nodes-layer .mind-node', has_text='第0項').bounding_box()
    assert 40 <= top['y'] <= 860, f"新內容在畫面外 y={top['y']}"


@case('D-011 外面複製了新東西就貼新的')
def d011(a):
    a.click('a'); a.press('Control+c')
    a.set_clipboard('外面的新內容')
    a.click('b'); a.press('Control+v'); a.w(200); a.shot('D-011')
    eq(a.texts('b'), ['外面的新內容'], 'Ctrl+V')
    a.click('c'); a.page.click('[data-node-id="c"]', button='right'); a.w()
    a.page.click('[data-context-action="paste"]'); a.w(300)
    eq(a.texts('c'), ['外面的新內容'], '右鍵黏貼')


@case('D-009 右鍵黏貼跨文件')
def d009c(a):
    a.click('a'); a.page.click('[data-node-id="a"]', button='right'); a.w()
    a.page.click('[data-context-action="copy"]'); a.w(200)
    a.ctx.grant_permissions(['clipboard-read', 'clipboard-write'])
    a.open('d2'); a.page.click('[data-node-id="b"]', button='right'); a.w()
    a.page.click('[data-context-action="paste"]'); a.w(300)
    eq([(c['text'], len(c['children'])) for c in a.find('b')['children']], [('AAAA', 2)], '右鍵跨文件')


@case('D-011 換文件後右鍵黏貼也貼外面的新內容')
def d011b(a):
    a.click('a'); a.press('Control+c')
    a.set_clipboard('更新的內容')
    a.open('d2'); a.page.click('[data-node-id="b"]', button='right'); a.w()
    a.page.click('[data-context-action="paste"]'); a.w(300)
    eq(a.texts('b'), ['更新的內容'], '右鍵黏貼')


@case('手機 390x844 觸控：點選、雙擊編輯、拖節點、雙指縮放')
def mobile(a):
    a.ctx.close()
    a.__init__(a.browser, viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True)
    box = lambda id: a.page.locator(f'#nodes-layer [data-node-id="{id}"]').bounding_box()
    mid = lambda b: (b['x'] + b['width'] / 2, b['y'] + b['height'] / 2)
    def touch(kind, *points):
        a.cdp.send('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': [{'x': x, 'y': y, 'id': i} for i, (x, y) in enumerate(points)]})
        a.w(30)
    x, y = mid(box('b'))
    a.page.touchscreen.tap(x, y); a.w(400)
    eq([a.selected(), a.editing()], [['b'], False], '點選')
    a.page.touchscreen.tap(x, y); a.w(60); a.page.touchscreen.tap(x, y); a.w(300)
    eq(a.editing(), True, '雙擊編輯')
    a.page.keyboard.press('Enter'); a.w(300)
    z = a.zoom()
    touch('touchStart', (120, 700), (270, 700)); touch('touchMove', (80, 700), (310, 700)); touch('touchMove', (50, 700), (340, 700)); touch('touchEnd')
    a.w(300)
    assert a.zoom() != z, '雙指縮放'
    before = [c['id'] for c in a.snap()['children']]
    s, t = mid(box('c')), mid(box('b'))
    touch('touchStart', s); a.w(600)   # 第 2 批：直接滑是移動畫面，按住 0.45 秒以上才搬得動
    for i in range(1, 9):
        touch('touchMove', (s[0] + (t[0] - s[0]) * i / 8, s[1] + (t[1] - s[1]) * i / 8))
    touch('touchEnd'); a.w(500); a.shot('mobile-drag')
    eq([before, [c['id'] for c in a.snap()['children']] != before], [['a', 'b', 'c'], True], '拖節點')


@case('B108 複製過節點後截圖照樣貼得上')
def b108(a):
    a.click('a'); a.press('Control+c')
    a.ctx.grant_permissions(['clipboard-read', 'clipboard-write'])
    a.page.evaluate("""async () => {
      const c = document.createElement('canvas'); c.width = 120; c.height = 80
      const g = c.getContext('2d'); g.fillStyle = '#c00'; g.fillRect(0, 0, 120, 80)
      const blob = await new Promise(r => c.toBlob(r, 'image/png'))
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
    }""")
    a.click('b'); a.press('Control+v'); a.w(900); a.shot('B108')
    target = a.find('b')
    eq([bool(target['image']), len(target['children'])], [True, 0], '截圖')


@case('D-010 中心主題複製成文字')
def d010(a):
    a.set_clipboard('舊')
    a.click('root'); a.press('Control+c')
    eq(a.get_clipboard().split('\n')[:3], ['中心主題', '\tAAAA', '\t\ta1'], '中心主題文字')


@case('A041 剪下貼到另一份')
def a041(a):
    a.click('b'); a.press('Control+x')
    a.open('d2'); a.click('c'); a.press('Control+v'); a.w(200)
    eq(a.texts('c'), ['BB'], '剪下跨文件')


@case('D-023 Ctrl+Shift+Z 重做')
def d023(a):
    a.click('b'); a.press('Tab', 'Control+z'); n = a.count(); a.press('Control+Shift+Z'); a.shot('D-023')
    eq(a.count(), n + 1, '重做')


@case('D-024 Ctrl+加減縮放畫布')
def d024(a):
    a.click('b')
    start = a.zoom()
    for k in ['Control+Equal', 'Control+Shift+Equal', 'Control+NumpadAdd']:
        z = a.zoom(); a.press(k); a.shot('D-024'); assert a.zoom() != z, f'{k} 沒放大'
    for k in ['Control+Minus', 'Control+NumpadSubtract']:
        z = a.zoom(); a.press(k); assert a.zoom() != z, f'{k} 沒縮小'
    a.press('Space'); z = a.zoom(); a.press('Control+Equal')
    eq([a.zoom() != z, a.editing()], [True, True], f'打字中縮放（起始 {start}）')


@case('D-025 全選後 Delete')
def d025(a):
    a.click('b'); a.press('Control+a', 'Delete'); a.shot('D-025')
    eq(a.count(), 1, '只剩中心')
    a.press('Control+z')
    eq(a.count(), 6, '一次復原')


@case('D-026 刪掉後選相鄰同級')
def d026(a):
    a.click('b'); a.press('Delete'); a.shot('D-026')
    eq(a.selected(), ['c'], '下一個')
    a.press('Delete'); eq(a.selected(), ['a'], '上一個')
    a.click('a1'); a.press('Delete'); eq(a.selected(), ['a2'], '下級下一個')
    a.press('Delete'); eq(a.selected(), ['a'], '上級')


@case('D-028 按住空白鍵拖曳只平移')
def d028(a):
    a.click('b')
    for target, name in [((700, 750), '空白處'), (None, '節點上')]:
        box = a.page.locator('#nodes-layer [data-node-id="c"]').bounding_box()
        x, y = target or (box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
        a.page.keyboard.down('Space'); a.w()
        a.page.mouse.move(x, y); a.page.mouse.down(); a.page.mouse.move(x + 120, y - 60, steps=5); a.page.mouse.up()
        a.page.keyboard.up('Space'); a.w(150)
        moved = a.page.locator('#nodes-layer [data-node-id="c"]').bounding_box()
        a.shot('D-028')
        eq([round(moved['x'] - box['x']), round(moved['y'] - box['y'])], [120, -60], f'{name}平移')
        eq([a.editing(), a.find('a')['text'], len(a.find('c')['children'])], [False, 'AAAA', 0], f'{name}不進編輯')
        eq(a.selected(), ['b'], f'{name}選取不變')
    a.press('Space'); eq(a.editing(), True, '單按放開才進編輯')


@case('D-031 Esc 取消關聯線選目標與格式刷')
def d031(a):
    a.click('b'); a.page.click('#relation-button'); a.w(150); a.press('Escape'); a.click('c')
    a.w(950); a.shot('D-031-1relation')
    eq(a.page.evaluate("JSON.parse(localStorage.getItem('mindflow.doc.d1')).relations.length"), 0, '不該建線')
    a.click('b'); a.page.click('#format-painter-button'); a.w(150); a.press('Escape'); a.shot('D-031')
    eq(a.page.locator('#format-painter-button.is-active').count(), 0, '按鈕彈起')


@case('D-032 Esc 關插入與更多選單')
def d032(a):
    for button, menu in [('#insert-button', '.insert-menu'), ('#more-button', '.more-menu')]:
        a.click('b'); a.page.click(button); a.w(150)
        a.press('Escape'); a.shot('D-032' + menu.replace('.', '-'))
        eq(a.page.locator(menu).is_visible(), False, menu)
        eq([a.focus(), a.selected()], ['DIV#', ['b']] if a.focus() == 'DIV#' else ['SECTION#canvas', ['b']], f'{menu} 焦點回畫布')
        a.press('Tab'); a.press('Control+z')


@case('A001-A005 Insert／Enter／Shift+Enter／Backspace')
def a001(a):
    a.click('b'); a.press('Insert'); eq(len(a.find('b')['children']), 1, 'Insert')
    a.click('b'); a.press('Shift+Insert'); eq(a.find('root')['children'][1]['children'][0]['id'], 'b', 'Shift+Insert')
    a.press('Control+z')
    a.click('root'); a.press('Enter'); eq(len(a.snap()['children']), 4, '中心 Enter')
    a.press('Control+z')
    a.click('c'); a.press('Shift+Enter'); eq(len(a.snap()['children']), 4, 'Shift+Enter')
    a.press('Backspace'); eq(len(a.snap()['children']), 3, 'Backspace')
    a.click('a'); a.press('Control+Backspace'); eq([c['id'] for c in a.snap()['children']][:2], ['a1', 'a2'], 'Ctrl+Backspace')


IME_KEYS = ['Tab', 'Enter', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Digit1', 'Escape', 'Backspace', 'Delete']


def ime_state(a):
    return [a.count(), a.selected(), a.editing()]


def ime_case(state, code):
    def run(a):
        if state == '已選中':
            a.click('a')
            before = a.count()
            a.ime_key(code)   # 第一個鍵就是輸入法的：還沒開始組字
            eq([a.count(), a.selected(), a.editing()], [before, ['a'], False], f'{code} 第一鍵')
            a.compose('ㄋ'); a.ime_key(code)
        elif state == '編輯中':
            a.click('a'); a.press('Space'); a.compose('ㄋ'); a.ime_key(code)
        else:
            a.click('b'); a.press('Tab')   # 新節點
            a.page.keyboard.press('Space'); a.w(); a.page.keyboard.press('Control+a'); a.page.keyboard.press('Delete'); a.w()
            a.compose('ㄋ'); a.ime_key(code)
        before = ime_state(a)
        target = a.selected()[0]
        eq([before[1], before[2]], [[target], True], f'{code} 組字中仍在編輯')
        shown = a.page.inner_text(f'[data-node-id="{target}"] .mind-node__text')
        assert 'ㄋ' in shown, f'{code} 組字中的字不見了：{shown!r}'
        a.compose('你'); a.ime_key('Enter'); a.commit_ime('你')   # 組字結束那一下的 Enter
        eq(ime_state(a), before, f'{code} 之後組字結束不可收下節點')
        a.press('Enter')
        text = a.find(target)['text']
        assert text.endswith('你') and 'ㄋ' not in text, f'{code} 最後文字 {text!r}'
        eq(a.count(), before[0], f'{code} 節點數')
    return run


for state in ['已選中', '編輯中', '空節點']:
    for code in IME_KEYS:
        CASES.append((f'IME {state} {code}', ime_case(state, code)))


@case('IME 組字中帶 isComposing 的一般鍵碼（Tab／Enter／Escape）也不動作')
def ime_composing(a):
    a.click('a'); a.press('Space'); a.compose('ㄋ')
    n = a.count()
    for name in ['Tab', 'Enter', 'Escape', 'Delete']:
        a.page.evaluate("""k => document.activeElement.dispatchEvent(new KeyboardEvent('keydown',
          {key: k, code: k, isComposing: true, bubbles: true, cancelable: true}))""", name)
    a.w()
    eq([a.count(), a.editing(), a.focus()], [n, True, 'DIV#'], '不動作')


@case('IME 備註面板組字中按 Esc 不關面板')
def ime_note(a):
    a.click('a'); a.press('Control+Alt+m'); a.w(200)
    a.compose('ㄋ'); a.ime_key('Escape')
    eq(a.page.locator('.feature-drawer').first.is_visible(), True, '面板還開著')


@case('收尾1 複製帶備註的節點：剪貼簿的文字與 HTML 找不到備註，跨文件 Ctrl+V 仍完整')
def private_copy(a):
    a.page.evaluate("""() => { const d = JSON.parse(localStorage.getItem('mindflow.doc.d1'))
      d.root.children[0].notes = '內部機密'; localStorage.setItem('mindflow.doc.d1', JSON.stringify(d)) }""")
    a.open('d1')
    a.ctx.grant_permissions(['clipboard-read', 'clipboard-write'])
    a.click('a'); a.press('Control+c'); a.w(300)
    seen = a.page.evaluate("""async () => { const out = {}
      for (const item of await navigator.clipboard.read())
        for (const type of item.types) if (type.startsWith('text/')) out[type] = await (await item.getType(type)).text()
      return out }""")
    eq(sorted(seen), ['text/html', 'text/plain'], '文字格式')
    # 真的按一次 Ctrl+V，看網頁在 paste 事件裡拿得到哪些格式（攔下來不讓它貼）
    a.page.evaluate("""() => addEventListener('paste', e => { e.stopImmediatePropagation(); e.preventDefault()
      window.__seen = Object.fromEntries([...e.clipboardData.types].map(t => [t, e.clipboardData.getData(t)])) }, { once: true, capture: true })""")
    a.press('Control+v'); a.w(150)
    plain = a.page.evaluate('window.__seen')
    eq(sorted(plain), ['text/html', 'text/plain'], 'paste 事件格式')
    for name, value in [*seen.items(), *plain.items()]:
        blobs = [base64.b64decode(c + '=' * (-len(c) % 4)).decode('utf-8', 'ignore') for c in re.findall(r'[A-Za-z0-9+/=]{16,}', value)]
        assert not any('內部機密' in v for v in [value, *blobs]), f'{name} 帶出備註'
    a.open('d2'); a.click('b'); a.press('Control+v'); a.w(300)
    eq([(n['text'], n['notes']) for n in a.find('b')['children']], [('AAAA', '內部機密')], '跨文件')


@case('收尾2 Word 那種「文字＋HTML＋圖」右鍵黏貼是文字')
def word_like(a):
    a.ctx.grant_permissions(['clipboard-read', 'clipboard-write'])
    a.page.evaluate("""async () => {
      const c = document.createElement('canvas'); c.width = 120; c.height = 80
      c.getContext('2d').fillRect(0, 0, 120, 80)
      const png = await new Promise(r => c.toBlob(r, 'image/png'))
      const text = v => new Blob([v], { type: 'text/plain' }), html = v => new Blob([v], { type: 'text/html' })
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text('試算表的字'), 'text/html': html('<table><tr><td>試算表的字</td></tr></table>'), 'image/png': png })])
    }""")
    menu(a, 'b', 'paste'); a.w(700)
    a.shot('TAIL-2-menu')
    target = a.find('b')
    eq([bool(target['image']), [n['text'] for n in target['children']]], [False, ['試算表的字']], '右鍵')


def phone(a):
    a.ctx.close()
    a.__init__(a.browser, viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True)


def outline_row(a, id):
    return a.page.locator(f'[data-outline-row][data-node-id="{id}"] [data-outline-text]')


def seed_text(a, id, text):
    a.page.evaluate("""([id, text]) => { const d = JSON.parse(localStorage.getItem('mindflow.doc.d1'))
      d.root.children.find(n => n.id === id).text = text; localStorage.setItem('mindflow.doc.d1', JSON.stringify(d)) }""", [id, text])
    a.open('d1')


@case('H7 手機大綱組字中按縮排／提一層：留在框裡的照收（注音也算）、一次復原字還在')
def h7(a):
    phone(a)
    a.press('Control+o'); a.page.wait_for_selector('[data-outline-row]')
    outline_row(a, 'b').tap(); a.press('End'); a.type('X')
    a.compose('ㄋㄧ')
    a.page.tap('[data-outline-shift="indent"]'); a.w(300); a.shot('H7-indent')
    eq([a.texts('a'), a.find('b')['text']], [['a1', 'a2', 'BBXㄋㄧ'], 'BBXㄋㄧ'], '縮排')
    eq(a.page.evaluate("document.activeElement.closest('[data-outline-row]')?.dataset.nodeId"), 'b', '游標留在那一列')
    outline_row(a, 'b').tap(); a.press('End')
    a.compose('你')
    a.page.tap('[data-outline-shift="outdent"]'); a.w(300)
    eq([c['id'] for c in a.snap()['children']], ['a', 'b', 'c'], '提一層')
    eq(a.find('b')['text'], 'BBXㄋㄧ你', '已經是字的組字內容要留著')
    a.press('Escape'); a.page.locator('#undo-button').evaluate('e => e.click()'); a.w(300)
    eq([a.texts('a'), a.find('b')['text']], [['a1', 'a2', 'BBXㄋㄧ你'], 'BBXㄋㄧ你'], '一次復原退回提一層前')


@case('H7 注音當字用（ㄏㄏ、ㄎㄎ）：按縮排照留，復原一次退回縮排前、字還在')
def h7u(a):
    phone(a)
    a.press('Control+o'); a.page.wait_for_selector('[data-outline-row]')
    outline_row(a, 'b').tap(); a.press('End')
    a.compose('ㄏㄏ')
    a.page.tap('[data-outline-shift="indent"]'); a.w(300)
    eq([a.texts('a')[-1], a.find('b')['text']], ['BBㄏㄏ', 'BBㄏㄏ'], '縮排')
    a.type('！'); a.w(100)
    eq(outline_row(a, 'b').inner_text(), 'BBㄏㄏ！', '游標在剛打的字後面')
    a.press('Escape'); a.w(300)
    for expected in ('BBㄏㄏ', 'BBㄏㄏ'):
        a.page.locator('#undo-button').evaluate('e => e.click()'); a.w(300)
        eq(a.find('b')['text'], expected, '復原')
    eq([c['id'] for c in a.snap()['children']], ['a', 'b', 'c'], '第二次退回縮排前')


def select_in_row(a, id, start, end):
    outline_row(a, id).evaluate('(e, [s, t]) => { e.focus(); getSelection().setBaseAndExtent(e.firstChild, s, e.firstChild, t) }', [start, end])


@case('H7 選取原文後打字就按縮排：留在框裡的（含注音）照收，游標在後面')
def h7r(a):
    seed_text(a, 'b', '你好嗎')
    phone(a)
    a.open('d1')
    seed_text(a, 'b', '你好嗎')
    a.press('Control+o'); a.page.wait_for_selector('[data-outline-row]')
    for start, end, typed, expected in ((0, 3, 'ㄏㄏ', 'ㄏㄏ'), (1, 2, 'ㄎㄎ', '你ㄎㄎ嗎'), (1, 2, '很', '你很嗎')):
        outline_row(a, 'b').tap(); select_in_row(a, 'b', start, end)
        a.compose(typed)
        a.page.tap('[data-outline-shift="indent"]'); a.w(300)
        eq([a.texts('a')[-1], a.find('b')['text']], [expected, expected], f'{typed} 縮排')
        a.type('！')
        eq(outline_row(a, 'b').inner_text(), expected.replace(typed, typed + '！'), f'{typed} 游標')
        a.press('Escape'); a.w(300)
        for _ in range(3):
            a.page.locator('#undo-button').evaluate('e => e.click()'); a.w(200)
        eq([[c['id'] for c in a.snap()['children']], a.find('b')['text']], [['a', 'b', 'c'], '你好嗎'], f'{typed} 復原回原文')


# 有些手機輸入法是這個順序：先失焦，再送出最後給的字（取消組字就是空的）
def blur_then_end(a, start, end, typed, final):
    outline_row(a, 'b').tap(); select_in_row(a, 'b', start, end)
    outline_row(a, 'b').evaluate('''(e, [start, end, typed, final]) => {
      const text = e.textContent
      const put = data => { e.textContent = text.slice(0, start) + data + text.slice(end) }
      const send = (type, data) => e.dispatchEvent(new CompositionEvent(type, { bubbles: true, data }))
      send('compositionstart', text.slice(start, end))
      put(typed); send('compositionupdate', typed)
      e.addEventListener('blur', () => { put(final); send('compositionupdate', final); send('compositionend', final) }, { once: true, capture: true })
    }''', [start, end, typed, final])


@case('H7 選取原文後組字再取消（最後給的是空的）：原文回來，一次復原')
def h7c(a):
    seed_text(a, 'b', '你好嗎')
    phone(a)
    a.open('d1')
    seed_text(a, 'b', '你好嗎')
    a.press('Control+o'); a.page.wait_for_selector('[data-outline-row]')
    for start, end in ((1, 2), (0, 3), (3, 3)):
        blur_then_end(a, start, end, 'ㄋㄧ', '')
        a.page.tap('[data-outline-shift="indent"]'); a.w(300)
        eq([a.texts('a')[-1], a.find('b')['text']], ['你好嗎', '你好嗎'], f'{start}-{end} 縮排')
        a.press('Escape'); a.page.locator('#undo-button').evaluate('e => e.click()'); a.w(300)
        eq([[c['id'] for c in a.snap()['children']], a.find('b')['text']], [['a', 'b', 'c'], '你好嗎'], f'{start}-{end} 一次復原')


@case('H7 組字中直接點別列：最後給的是什麼就存什麼，取消就存原文，一次復原')
def h7e(a):
    seed_text(a, 'b', '你好嗎')
    phone(a)
    a.open('d1')
    seed_text(a, 'b', '你好嗎')
    a.press('Control+o'); a.page.wait_for_selector('[data-outline-row]')
    for final, expected in (('', '你好嗎'), ('很', '你很嗎'), ('ㄏㄏ', '你ㄏㄏ嗎')):
        blur_then_end(a, 1, 2, 'ㄋㄧ', final)
        outline_row(a, 'c').tap(); a.w(300)
        eq([a.find('b')['text'], outline_row(a, 'b').inner_text()], [expected, expected], f'{final!r} 存的和畫面')
        eq(a.page.evaluate("document.activeElement.closest('[data-outline-row]')?.dataset.nodeId"), 'c', '游標在點的那一列')
        a.press('Escape')
        if expected != '你好嗎':
            a.page.locator('#undo-button').evaluate('e => e.click()'); a.w(300)
            eq(a.find('b')['text'], '你好嗎', f'{final!r} 一次復原')
    # 真的輸入法：組字中點別列
    outline_row(a, 'b').tap(); a.press('End'); a.compose('ㄎㄎ')
    outline_row(a, 'c').tap(); a.w(300)
    eq(a.find('b')['text'], '你好嗎ㄎㄎ', '瀏覽器自己收尾的')


@case('H7 選取原文後組字、先取消才按縮排：原文一樣回來；空列打注音，游標在字後面')
def h7d(a):
    seed_text(a, 'b', '你好嗎'); seed_text(a, 'c', '')
    phone(a)
    a.open('d1')
    seed_text(a, 'b', '你好嗎'); seed_text(a, 'c', '')
    a.press('Control+o'); a.page.wait_for_selector('[data-outline-row]')
    outline_row(a, 'b').tap(); select_in_row(a, 'b', 1, 2)
    a.compose('ㄋㄧ'); a.compose('')
    eq(outline_row(a, 'b').inner_text(), '你好嗎', '取消當下')
    a.type('！')
    eq(outline_row(a, 'b').inner_text(), '你好！嗎', '游標在原本選取的後面')
    a.press('Backspace')
    a.page.tap('[data-outline-shift="indent"]'); a.w(300)
    eq([a.texts('a')[-1], a.find('b')['text']], ['你好嗎', '你好嗎'], '縮排')
    outline_row(a, 'c').tap(); a.w(100)
    a.compose('ㄏㄏ')
    a.page.tap('[data-outline-shift="indent"]'); a.w(300)
    a.type('！')
    eq(outline_row(a, 'c').inner_text().strip(), 'ㄏㄏ！', '空列')


@case('H7 輸入法在拿掉焦點那一刻才把字選好：選好的字留著')
def h7l(a):
    seed_text(a, 'b', '好')
    phone(a)
    a.open('d1')
    seed_text(a, 'b', '好')
    a.press('Control+o'); a.page.wait_for_selector('[data-outline-row]')
    blur_then_end(a, 0, 1, 'ㄋㄧ', '你')
    a.page.tap('[data-outline-shift="indent"]'); a.w(300)
    eq([a.texts('a')[-1], a.find('b')['text']], ['你', '你'], '縮排')
    a.press('Escape'); a.page.locator('#undo-button').evaluate('e => e.click()'); a.w(300)
    eq([[c['id'] for c in a.snap()['children']], a.find('b')['text']], [['a', 'b', 'c'], '你'], '一次復原')


@case('M6 打字中變高、打完不再變：下次鍵盤彈出照樣把節點帶進畫面')
def m6b(a):
    phone(a)
    box = lambda: a.page.locator('#nodes-layer [data-node-id="c"]').bounding_box()
    b = box(); a.page.touchscreen.tap(b['x'] + b['width'] / 2, b['y'] + b['height'] / 2); a.w(500)
    def edit():
        a.press('Space'); a.w(300)
        eq(a.editing(), True, f'編輯中（節點 {box()}）')
    # 基準停在矮的那個高度，打字中才變高，打完就不再變
    a.page.set_viewport_size({'width': 390, 'height': 500}); a.w(500)
    edit()
    a.page.set_viewport_size({'width': 390, 'height': 844}); a.w(500)
    a.press('Escape'); a.w(500)
    # 第 2 批：畫面變矮時會把選到的節點帶上來，這裡用手指把畫面滑回去，讓節點回到鍵盤會蓋住的高度
    if box()['y'] + box()['height'] <= 460:
        cdp = a.page.context.new_cdp_session(a.page)
        move = 620 - box()['y'] - box()['height']
        for kind, y in [('touchStart', 250)] + [('touchMove', 250 + move * i / 6) for i in range(1, 7)] + [('touchEnd', None)]:
            cdp.send('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': [] if y is None else [{'x': 25, 'y': y, 'id': 1}]})
            a.w(30)
        a.w(400)
    assert box()['y'] + box()['height'] > 460, f'前置：節點要在鍵盤會蓋住的高度 {box()}'
    edit()
    a.page.set_viewport_size({'width': 390, 'height': 460}); a.w(600); a.shot('M6-again')
    b = box()
    assert b['y'] + b['height'] <= 460 and b['y'] >= 0, f'節點被鍵盤蓋住 {b}'


@case('M8 大綱縮排不動文字本身')
def m8(a):
    text = '上\n\n\n\n下  '
    seed_text(a, 'b', text)
    a.press('Control+o'); a.page.wait_for_selector('[data-outline-row]')
    outline_row(a, 'b').click(); a.press('Tab'); a.w(200)
    eq([a.texts('a')[-1], a.find('b')['text']], [text, text], 'Tab')
    a.press('Shift+Tab'); a.w(200)
    eq(a.find('b')['text'], text, 'Shift+Tab')
    a.press('Control+End'); a.page.keyboard.type('尾 '); a.press('Tab'); a.w(200)
    eq(a.find('b')['text'], text + '尾 ', '改過字再 Tab（逐字元，不換行空格也算）')


@case('M6 鍵盤分段彈出 844→444：正在打字的節點仍看得到')
def m6(a):
    phone(a)
    box = lambda: a.page.locator('#nodes-layer [data-node-id="c"]').bounding_box()
    b = box(); x, y = b['x'] + b['width'] / 2, b['y'] + b['height'] / 2
    assert y > 450, f'前置：節點要在鍵盤會蓋住的高度 {b}'
    a.page.touchscreen.tap(x, y); a.w(500)
    a.page.touchscreen.tap(x, y); a.w(60); a.page.touchscreen.tap(x, y); a.w(400)
    eq(a.editing(), True, f'編輯中（節點 {b}）')
    for height in (764, 684, 604, 524, 444):
        a.page.set_viewport_size({'width': 390, 'height': height}); a.w(450)  # 每段停得比「停穩」久
    a.w(500); a.shot('M6')
    b = box()
    assert b['y'] + b['height'] <= 444 and b['y'] >= 0, f'節點被鍵盤蓋住 {b}'


@case('M5 備註欄組字中按 Tab 焦點不動')
def m5(a):
    a.click('a'); a.press('Control+Alt+m'); a.w(300)
    a.page.locator('.feature-drawer textarea, .feature-drawer [contenteditable="true"]').first.click()
    before = a.page.evaluate('document.activeElement.outerHTML.slice(0, 80)')
    a.compose('ㄋ'); a.ime_key('Tab', name='Tab')
    eq(a.page.evaluate('document.activeElement.outerHTML.slice(0, 80)'), before, '焦點')


@case('H2 寫不進系統剪貼簿：有提示；離開過視窗就不拿本頁那份')
def h2(a):
    a.page.evaluate("() => { document.execCommand = () => false; navigator.clipboard.write = () => Promise.reject(new Error('no')) }")
    a.click('a'); a.press('Control+c'); a.w(200); a.shot('H2-copy')
    assert '這個環境不讓寫剪貼簿' in a.page.inner_text('body'), '沒有提示'
    a.click('b'); a.press('Control+v'); a.w(200)
    eq(a.texts('b'), ['AAAA'], '沒離開過：用本頁那份')
    a.page.evaluate("dispatchEvent(new Event('blur'))")
    a.page.evaluate("t => { document.execCommand = Document.prototype.execCommand.bind(document) }")
    a.ctx.grant_permissions(['clipboard-read', 'clipboard-write'])
    a.page.evaluate('navigator.clipboard.writeText("外面的字")')
    a.click('c'); a.press('Control+v'); a.w(200)
    eq(a.texts('c'), ['外面的字'], '離開過：貼事件裡的內容')


@case('H2 寫不進剪貼簿、沒離開視窗：剪下後按 Ctrl+V，系統裡的舊圖片不能蓋掉照片')
def h2img(a):
    a.page.evaluate("() => { document.execCommand = () => false; navigator.clipboard.write = () => Promise.reject(new Error('no')) }")
    a.click('a'); a.press('Control+x'); a.w(200)
    a.click('b')
    a.page.evaluate("""() => { const data = new DataTransfer()
      data.items.add(new File([new Uint8Array([137, 80, 78, 71])], 'x.png', { type: 'image/png' }))
      data.setData('text/html', '<div data-mindflow-id="old1">x</div>')
      document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })) }""")
    a.w(600)
    eq([a.texts('b'), a.find('b')['image']], [['AAAA'], None], '貼回剪下的節點')


@case('M1 貼 21 MB 的圖片：先檢查大小')
def m1img(a):
    a.click('b')
    a.page.evaluate("""() => { const data = new DataTransfer()
      data.items.add(new File([new Uint8Array(21 * 1024 * 1024)], 'x.png', { type: 'image/png' }))
      document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })) }""")
    a.w(900)
    assert '最多 20 MB' in a.page.inner_text('body'), '沒有大小提示'
    eq(a.find('b')['image'], None, '沒有貼上')


def main():
    server = subprocess.Popen(['node', str(TREE / 'tools' / 'serve.mjs'), str(PORT)], stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
    print(f'server pid={server.pid} port={PORT} tree={TREE.name}')
    passed = failed = 0
    try:
        for _ in range(50):
            try:
                urllib.request.urlopen(BASE + '/index.html', timeout=1)
                break
            except OSError:
                time.sleep(0.1)
        time.sleep(0.5)
        assert server.poll() is None, '伺服器沒起來（埠被占？）'
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True)
            for name, fn in CASES:
                if ONLY not in name:
                    continue
                app = App(browser)
                app.browser = browser
                try:
                    fn(app)
                    assert not app.errors, f'頁面錯誤 {app.errors}'
                    passed += 1
                    print('PASS', name)
                except Exception as error:
                    failed += 1
                    app.shot('FAIL-' + name.split()[0]) if LABEL == 'after' else None
                    print('FAIL', name, '::', str(error).split('\n')[0][:200])
                finally:
                    app.ctx.close()
            browser.close()
    finally:
        server.terminate()
        server.wait(10)
        print(f'server pid={server.pid} 已關閉')
    print(f'{LABEL}: pass {passed} fail {failed}')
    sys.exit(1 if failed else 0)


main()
