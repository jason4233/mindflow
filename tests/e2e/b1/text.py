"""B1-T 文字樣式／多選／大綱縮排的真瀏覽器檢查（headless）。

用法：python tests/e2e/b1/text.py <網址> <截圖資料夾> <before|after> [只跑的編號...]
伺服器：node tools/serve.mjs <埠>
"""
import sys, traceback
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
BASE, OUT, TAG = sys.argv[1], Path(sys.argv[2]), sys.argv[3]
ONLY = set(sys.argv[4:])
OUT.mkdir(parents=True, exist_ok=True)
CASES = []


def case(name, mobile=False):
    def wrap(fn):
        CASES.append((name, fn, mobile))
        return fn
    return wrap


def n(text, *children, **extra):
    return {'text': text, 'children': list(children), **extra}


def open_doc(page, *branches):
    page.goto(BASE + '/index.html')
    page.evaluate("""async tree => {
      localStorage.clear()
      const model = await import('/js/editor/model.js')
      const store = await import('/js/store.js')
      const make = spec => { const { text, children, ...rest } = spec; const node = model.createNode(text, { ...rest, children: children.map(make) }); node.id = text; return node }
      const doc = model.createDefaultDoc({ title: '假資料', root: make(tree) })
      doc.id = 'b1-doc'
      doc.layout = 'mindmap-both'
      store.saveDocument(doc, { allowCreate: true })
    }""", n('中心主題', *branches))
    page.goto(BASE + '/editor.html?id=b1-doc')
    page.wait_for_selector('.mind-node')
    page.wait_for_function("!document.querySelector('#world').style.transform.startsWith('translate(0px, 0px)')")
    page.wait_for_timeout(500)


THREE = lambda: (n('甲', side='right'), n('乙', side='right', style={'bold': True}), n('丙丁戊', side='right', richText='丙<b>丁</b>戊'), n('左', side='left'))


def node_el(page, node_id):
    return page.locator(f'.mind-node[data-node-id="{node_id}"]')


def click(page, node_id, **kw):
    node_el(page, node_id).click(**kw)
    page.wait_for_timeout(200)


def multi(page, *ids):
    click(page, ids[0])
    for node_id in ids[1:]:
        click(page, node_id, modifiers=['Control'])


def press(page, *keys):
    for key in keys:
        page.keyboard.press(key)
        page.wait_for_timeout(150)


def doc(page):
    page.wait_for_timeout(800)
    return page.evaluate("JSON.parse(localStorage.getItem('mindflow.doc.b1-doc'))")


def find(node, node_id):
    if node['id'] == node_id:
        return node
    for child in node['children']:
        hit = find(child, node_id)
        if hit:
            return hit


def get(page, node_id):
    return find(doc(page)['root'], node_id)


def css(page, node_id, prop):
    return node_el(page, node_id).evaluate(f'e => getComputedStyle(e).{prop}')


def bold(page, *ids):
    """畫面上每個字都是粗的"""
    return [page.eval_on_selector(f'.mind-node[data-node-id="{i}"] .mind-node__text', """e => {
      const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); let t, all = true
      while ((t = walk.nextNode())) all &&= Number(getComputedStyle(t.parentElement).fontWeight) >= 600
      return all }""") for i in ids]


def shot(page, name):
    page.screenshot(path=str(OUT / f'{name}-{TAG}.png'))


def eq(actual, expected, what):
    assert actual == expected, f'{what}：預期 {expected!r}，實際 {actual!r}'


def focus_on_canvas(page):
    return page.evaluate("(() => { const a = document.activeElement; return a?.id === 'canvas' || Boolean(a?.closest('.mind-node.is-armed')) })()")


def bar_overlaps(page):
    return page.evaluate("""() => { const b = document.querySelector('#node-toolbar').getBoundingClientRect()
      return [...document.querySelectorAll('#nodes-layer .mind-node')].filter(e => { const r = e.getBoundingClientRect()
        return r.left < b.right - 1 && b.left < r.right - 1 && r.top < b.bottom - 1 && b.top < r.bottom - 1 }).map(e => e.dataset.nodeId) }""")


@case('A025-A027')
def keys(page):
    open_doc(page, *THREE())
    click(page, '甲')
    shot(page, 'A025-1')
    press(page, 'Control+b', 'Control+i', 'Control+u')
    shot(page, 'A025-2')
    s = get(page, '甲')['style']
    eq([s.get('bold'), s.get('italic'), s.get('underline')], [True, True, True], 'Ctrl+B/I/U 後的樣式')
    press(page, 'Control+b')
    eq(get(page, '甲')['style'].get('bold'), False, '再按一次 Ctrl+B')
    press(page, 'Control+z')
    eq(get(page, '甲')['style'].get('bold'), True, '復原')
    eq(get(page, '甲')['text'], '甲', '文字沒被動到')


@case('B019-B022')
def buttons(page):
    open_doc(page, *THREE())
    eq(page.locator('#node-toolbar:visible').count(), 0, '剛開檔不跳浮動列')
    click(page, '甲')
    shot(page, 'B019-1')
    eq(page.locator('#node-toolbar:visible').count(), 1, '點節點要出現浮動列')
    eq(bar_overlaps(page), [], '浮動列蓋到節點')
    for name in ('bold', 'italic', 'underline', 'strike'):
        page.click(f'#node-toolbar [data-node-format="{name}"]')
        page.wait_for_timeout(200)
        eq(get(page, '甲')['style'].get(name), True, f'按 {name}')
        assert focus_on_canvas(page), f'按完 {name} 焦點沒回畫布'
    shot(page, 'B019-2')
    press(page, 'Delete')
    eq(get(page, '甲'), None, '按完浮動列，Delete 仍有效')
    press(page, 'Control+z')
    multi(page, '甲', '乙', '丙丁戊')
    eq(bar_overlaps(page), [], '多選浮動列蓋到節點')
    shot(page, 'B019-3multi')
    page.click('#node-toolbar [data-node-format="bold"]')
    page.wait_for_timeout(300)
    shot(page, 'B019-4multi')
    eq(bold(page, '甲', '乙', '丙丁戊'), [True, True, True], '混合時全部變粗')
    eq(get(page, '丙丁戊')['text'], '丙丁戊', '局部格式切換不掉字')
    press(page, 'Control+z')
    eq(bold(page, '甲', '乙', '丙丁戊'), [True, True, False], '一次復原')  # 甲前面已按過粗體
    multi(page, '甲', '乙', '丙丁戊')
    page.click('#node-toolbar [data-node-format="bold"]')
    page.wait_for_timeout(200)
    page.click('#node-toolbar [data-node-format="bold"]')
    page.wait_for_timeout(200)
    eq(bold(page, '甲', '乙', '丙丁戊'), [False, False, False], '全部是粗體才取消')


@case('TYPING')
def typing(page):
    open_doc(page, n('ABCDEF', side='right'))
    node_el(page, 'ABCDEF').dblclick()
    page.wait_for_timeout(300)
    eq(page.locator('#node-toolbar:visible').count(), 0, '打字中不出現節點浮動列')
    press(page, 'Home', 'Shift+ArrowRight', 'Shift+ArrowRight', 'Control+b', 'Enter')
    node = get(page, 'ABCDEF')
    eq(node['richText'], '<b>AB</b>CDEF', '打字中只粗選到的字')
    eq(node['style'].get('bold'), None, '節點樣式不動')


@case('B023')
def color(page):
    open_doc(page, *THREE())
    multi(page, '甲', '乙')
    page.click('#node-toolbar [data-node-color-toggle]', timeout=3000)
    page.wait_for_timeout(200)
    shot(page, 'B023-1')
    eq(page.locator('.node-toolbar--colors input[type=color]').count(), 1, '系統取色器還在')
    page.click('.node-toolbar--colors [data-color="#ef4444"]')
    page.wait_for_timeout(300)
    shot(page, 'B023-2')
    eq([css(page, i, 'color') for i in ('甲', '乙')], ['rgb(239, 68, 68)'] * 2, '多選換色')
    assert focus_on_canvas(page), '選完色焦點沒回畫布'
    press(page, 'Control+z')
    assert css(page, '甲', 'color') != 'rgb(239, 68, 68)' and css(page, '乙', 'color') != 'rgb(239, 68, 68)', '一次復原'
    click(page, '甲')
    page.click('#node-toolbar [data-node-color-toggle]')
    eq(page.locator('.node-toolbar--colors [data-recent-colors] [data-color="#ef4444"]').count(), 1, '最近用過')


@case('A089')
def icons(page):
    open_doc(page, *THREE())
    multi(page, '甲', '乙')
    press(page, 'Control+1')
    eq([get(page, i)['icons'] for i in ('甲', '乙')], [['priority:1']] * 2, 'Ctrl+1 多選')
    press(page, 'Alt+i')
    page.wait_for_timeout(300)
    page.click('[data-icon-category="progress"][data-icon-value="50"]')
    page.wait_for_timeout(300)
    shot(page, 'A089')
    eq([get(page, i)['icons'] for i in ('甲', '乙')], [['priority:1', 'progress:50']] * 2, '面板按進度')
    press(page, 'Control+z')
    eq([get(page, i)['icons'] for i in ('甲', '乙')], [['priority:1']] * 2, '一次復原')


def row(page, node_id):
    return page.locator(f'[data-outline-row][data-node-id="{node_id}"] [data-outline-text]')


def outline(page):
    open_doc(page, n('第一項', side='right'), n('第二項', n('孫'), side='right'), n('第三項', side='right'))
    press(page, 'Control+o')
    page.wait_for_selector('[data-outline-row]')


def kids(page, node_id):
    return [c['id'] for c in get(page, node_id)['children']]


def caret(page):
    return page.evaluate("[document.activeElement.closest('[data-outline-row]')?.dataset.nodeId, getSelection().anchorOffset]")


@case('A072-B150')
def indent(page):
    outline(page)
    row(page, '第二項').click()
    press(page, 'Home', 'ArrowRight')
    page.keyboard.type('X')
    shot(page, 'A072-1')
    press(page, 'Tab')
    shot(page, 'A072-2')
    eq(kids(page, '中心主題'), ['第一項', '第三項'], 'Tab 後最上層')
    eq(kids(page, '第一項'), ['第二項'], 'Tab 縮進上一個同級')
    eq(kids(page, '第二項'), ['孫'], '子節點跟著走')
    eq(get(page, '第二項')['text'], '第X二項', '打到一半的字留著')
    eq(caret(page), ['第二項', 2], '游標位置不變')
    press(page, 'Shift+Tab')
    eq(kids(page, '中心主題'), ['第一項', '第二項', '第三項'], 'Shift+Tab 提一層')
    eq(caret(page), ['第二項', 2], '提層後游標')
    before = doc(page)['root']
    for node_id, key in (('中心主題', 'Tab'), ('第一項', 'Tab'), ('第一項', 'Shift+Tab')):
        row(page, node_id).click()
        press(page, key)
    eq(doc(page)['root'], before, '第一列／沒有上一個同級時不動')
    row(page, '第三項').click()
    press(page, 'Enter')
    eq(len(get(page, '中心主題')['children']), 4, 'Enter 照舊新增同級')


@case('A072-IME')
def indent_ime(page):
    outline(page)
    row(page, '第二項').click()
    press(page, 'End')
    cdp = page.context.new_cdp_session(page)
    cdp.send('Input.imeSetComposition', {'text': 'ㄋㄧ', 'selectionStart': 2, 'selectionEnd': 2})
    cdp.send('Input.dispatchKeyEvent', {'type': 'rawKeyDown', 'key': 'Process', 'code': 'Tab', 'windowsVirtualKeyCode': 229})
    page.wait_for_timeout(300)
    eq(kids(page, '中心主題'), ['第一項', '第二項', '第三項'], '注音選字中的 Tab 不能縮排')
    eq(caret(page)[0], '第二項', '焦點沒跑掉')


@case('MOBILE', mobile=True)
def mobile(page):
    open_doc(page, n('甲', side='right'), n('左', side='left'))
    node_el(page, '甲').tap()
    page.wait_for_timeout(400)
    shot(page, 'T-MOBILE-1')
    eq(page.locator('#node-toolbar:visible').count(), 0, '手機點節點不另外跳一條')
    # 第 2 批：樣式列改從底部動作列的「更多 → 文字樣式」打開，動作列固定在底部、不用讓位
    page.tap('[data-touch-action="more"]', timeout=3000)
    page.tap('[data-mobile-more="text"]', timeout=3000)
    page.wait_for_timeout(400)
    shot(page, 'T-MOBILE-2')
    eq([page.locator(s + ':visible').count() for s in ('#node-toolbar', '.touch-node-actions')], [1, 1], '樣式列和底部動作列')
    bar = page.locator('.touch-node-actions').bounding_box()
    top = page.locator('#node-toolbar').bounding_box()
    assert top['y'] + top['height'] <= bar['y'], f'樣式列蓋住動作列 {top} {bar}'
    box = page.locator('#node-toolbar').bounding_box()
    assert box['x'] >= 0 and box['x'] + box['width'] <= 390 and box['y'] + box['height'] <= 844, f'樣式列超出畫面 {box}'
    page.tap('#node-toolbar [data-node-format="bold"]')
    page.wait_for_timeout(300)
    eq(get(page, '甲')['style'].get('bold'), True, '手機按粗體')
    page.tap('#node-toolbar [data-node-color-toggle]')
    page.wait_for_timeout(300)
    shot(page, 'T-MOBILE-3')
    page.tap('.node-toolbar--colors [data-color="#3b82f6"]')
    page.wait_for_timeout(300)
    eq(get(page, '甲')['style'].get('textColor'), '#3b82f6', '手機換色')
    node_el(page, '左').tap()
    page.wait_for_timeout(400)
    eq([page.locator(s + ':visible').count() for s in ('#node-toolbar', '.touch-node-actions')], [0, 1], '換節點回到原本那條')


failed = 0
with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    for name, fn, is_mobile in CASES:
        if ONLY and name not in ONLY:
            continue
        options = {'viewport': {'width': 390, 'height': 844}, 'has_touch': True, 'is_mobile': True} if is_mobile else {'viewport': {'width': 1440, 'height': 900}}
        context = browser.new_context(**options)
        context.add_init_script("if (localStorage.getItem('mindflow.sidepanel.open') === null) localStorage.setItem('mindflow.sidepanel.open', '1')")  # 側欄現在預設收起
        page = context.new_page()
        page.set_default_timeout(5000)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        try:
            fn(page)
            assert not errors, errors
            print(f'PASS {name}')
        except Exception as error:
            failed += 1
            print(f'FAIL {name}: {str(error).splitlines()[0]}')
            if not isinstance(error, AssertionError) and TAG == 'after':
                traceback.print_exc()
        context.close()
    browser.close()
print(f'--- {TAG}: {failed} 失敗')
sys.exit(1 if failed else 0)
