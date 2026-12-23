"""B6-6A 操作類小地方的真瀏覽器檢查（headless）。

用法：python tools/guard.py --browsers 1 --timeout 900 -- python tests/e2e/b6/ops.py <網址> <截圖資料夾> <before|after> [只跑的編號...]
伺服器：node tools/serve.mjs <埠>
"""
import sys, traceback
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from seed import read, wipe

sys.stdout.reconfigure(encoding='utf-8')
BASE, OUT, TAG = sys.argv[1], Path(sys.argv[2]), sys.argv[3]
ONLY = set(sys.argv[4:])
OUT.mkdir(parents=True, exist_ok=True)
CASES = []


def case(name):
    def wrap(fn):
        CASES.append((name, fn))
        return fn
    return wrap


def n(text, *children, **extra):
    return {'text': text, 'children': list(children), **extra}


BRANCHES = lambda: n('中心主題', n('甲', n('a1'), n('a2'), n('a3'), side='right'), n('BB', side='right'), n('左', n('左子'), side='left'))


def open_doc(page, tree, relations=(), summaries=(), layout='mindmap-both'):
    wipe(page, BASE)
    page.evaluate("""async ([tree, relations, summaries, layout]) => {
      const model = await import('/js/editor/model.js')
      const store = await import('/js/store.js')
      const make = spec => { const { text, children, id, ...rest } = spec; const node = model.createNode(text, { ...rest, children: children.map(make) }); node.id = id || text; return node }
      const doc = model.createDefaultDoc({ title: '假資料', root: make(tree) })
      doc.id = 'b6-doc'
      doc.relations = relations
      doc.summaries = summaries
      doc.layout = layout
      store.saveDocument(doc, { allowCreate: true })
      if (store.flushStorage && !await store.flushStorage()) throw new Error('假資料沒有寫進去')
    }""", [tree, list(relations), list(summaries), layout])
    page.goto(BASE + '/editor.html?id=b6-doc')
    page.wait_for_selector('.mind-node')
    page.wait_for_function("() => !document.querySelector('#world').style.transform.startsWith('translate(0px, 0px)')")
    page.wait_for_timeout(400)


def q(node_id):
    return f'.mind-node[data-node-id="{node_id}"]'


def box(page, node_id):
    return page.locator(q(node_id)).bounding_box()


def mid(b):
    return b['x'] + b['width'] / 2, b['y'] + b['height'] / 2


def doc(page):
    page.wait_for_timeout(700)
    return read(page, 'b6-doc')


def find(node, node_id):
    if node['id'] == node_id:
        return node
    for child in node['children']:
        hit = find(child, node_id)
        if hit:
            return hit


def selected(page):
    return sorted(page.eval_on_selector_all('.mind-node.is-selected', 'els => els.map(e => e.dataset.nodeId)'))


def view(page):
    return page.evaluate("() => document.querySelector('#world').style.transform")


def shot(page, name):
    page.screenshot(path=str(OUT / f'{name}-{TAG}.png'))


def menu(page, node_id):
    page.mouse.click(*mid(box(page, node_id)), button='right')
    page.wait_for_selector('.context-menu:not([hidden])')


def item(page, label):
    return page.locator('.context-menu button', has=page.locator(f':scope > span:text-is("{label}")')).first


@case('D-027')
def d027(page):
    open_doc(page, BRANCHES())
    for start in [(200, 700), mid(box(page, 'BB'))]:
        before = view(page)
        page.mouse.move(*start); page.mouse.down(button='middle')
        page.mouse.move(start[0] + 120, start[1] - 60, steps=5); page.mouse.up(button='middle')
        assert view(page) != before, f'中鍵拖曳畫面沒動 {start}'


@case('D-029')
def d029(page):
    open_doc(page, BRANCHES())
    canvas = page.locator('#canvas').bounding_box()
    before = view(page)
    page.mouse.move(*mid(box(page, 'BB'))); page.mouse.down()
    page.mouse.move(500, canvas['y'] + canvas['height'] - 6, steps=8)
    page.wait_for_timeout(900)
    shot(page, 'D-029')
    moved = view(page)
    page.keyboard.press('Escape'); page.mouse.up()
    assert moved != before, '停在下緣畫布沒捲'
    after = view(page); page.wait_for_timeout(500)
    assert view(page) == after, '放開後還在捲'
    # 框選
    before = view(page)
    page.keyboard.down('Control'); page.mouse.move(150, 300); page.mouse.down()
    page.mouse.move(canvas['x'] + canvas['width'] - 6, 500, steps=8); page.wait_for_timeout(900)
    page.mouse.up(); page.keyboard.up('Control')
    assert view(page) != before, '框選到右緣畫布沒捲'


@case('D-030')
def d030(page):
    open_doc(page, BRANCHES())
    page.mouse.click(*mid(box(page, '左')))
    handle = page.locator(q('左') + ' .node-width-handle')
    assert handle.count() == 1, f'把手 {handle.count()} 個'
    h = mid(handle.bounding_box()); start = box(page, '左')
    page.mouse.move(*h); page.mouse.down(); page.mouse.move(h[0] - 100, h[1], steps=6)
    during = box(page, '左')
    assert abs(during['x'] - (start['x'] - 100)) < 6, ('拖的邊沒跟著游標', start, during)
    page.mouse.up(); page.wait_for_timeout(600)
    end = box(page, '左')
    assert end['width'] > start['width'] + 80 and abs((end['x'] + end['width']) - (start['x'] + start['width'])) < 4, (start, end)


@case('D-034')
def d034(page):
    open_doc(page, BRANCHES())
    page.mouse.click(*mid(box(page, 'a1')))
    page.keyboard.press('Control+Alt+t')
    page.wait_for_timeout(200)
    page.keyboard.type('本週重點'); page.keyboard.press('Enter')
    assert doc(page)['summaries'][0]['text'] == '本週重點', doc(page)['summaries']
    shot(page, 'D-034')
    page.keyboard.press('Control+z'); assert doc(page)['summaries'][0]['text'] == '概要'
    page.keyboard.press('Control+z'); assert doc(page)['summaries'] == []


ICONS = lambda: n('中心主題', n('上面', side='right'), n('甲', side='right', icons=['priority:1', 'progress:50', 'flag:red']), n('左', side='left'))


@case('D-036')
def d036(page):
    open_doc(page, ICONS())
    node, strip = box(page, '甲'), page.locator(q('甲') + ' .node-icon-strip').bounding_box()
    text = page.locator(q('甲') + ' .mind-node__text').bounding_box()
    shot(page, 'D-036')
    assert node['x'] <= strip['x'] and strip['x'] + strip['width'] <= node['x'] + node['width'], ('圖示超出節點', node, strip)
    assert node['y'] <= strip['y'] + 1 and strip['y'] + strip['height'] <= node['y'] + node['height'] + 1, (node, strip)
    assert strip['x'] + strip['width'] <= text['x'] + 1, ('圖示壓到文字', strip, text)


@case('D-035')
def d035(page):
    open_doc(page, ICONS())
    page.locator(q('甲') + ' [data-icon-token="priority:1"]').click(timeout=3000)
    page.wait_for_selector('.icon-menu:not([hidden])', timeout=2000)
    shot(page, 'D-035')
    page.locator('.icon-menu [data-icon-choice="3"]').click()
    assert find(doc(page)['root'], '甲')['icons'] == ['priority:3', 'progress:50', 'flag:red']
    page.locator(q('甲') + ' [data-icon-token="flag:red"]').click()
    page.locator('.icon-menu__remove').click()
    assert find(doc(page)['root'], '甲')['icons'] == ['priority:3', 'progress:50']
    page.keyboard.press('Control+z')
    assert find(doc(page)['root'], '甲')['icons'] == ['priority:3', 'progress:50', 'flag:red']
    page.locator(q('甲') + ' [data-icon-token="flag:red"]').click(); page.keyboard.press('Escape')
    assert page.locator('.icon-menu:not([hidden])').count() == 0


@case('D-041')
def d041(page):
    open_doc(page, BRANCHES())
    size = page.viewport_size
    if page.locator('#sidepanel:not(.is-collapsed) #close-sidepanel-button').count():
        page.locator('#close-sidepanel-button').click()
        page.wait_for_timeout(400)
    page.mouse.click(size['width'] - 40, size['height'] - 260, button='right')
    shot(page, 'D-041')
    item(page, '更多').hover()
    sub = page.locator('.context-menu button.has-submenu:hover > .context-submenu').bounding_box()
    assert sub and sub['x'] >= 0 and sub['x'] + sub['width'] <= size['width'] and sub['y'] + sub['height'] <= size['height'], sub


@case('D-042')
def d042(page):
    open_doc(page, BRANCHES())
    menu(page, '甲'); shot(page, 'D-042')
    page.set_viewport_size({'width': 1366, 'height': 640})
    page.wait_for_timeout(300)
    page.keyboard.press('Escape')
    menu(page, '甲')
    fit = page.locator('.context-menu:not([hidden])').bounding_box()
    assert fit['y'] >= 0 and fit['y'] + fit['height'] <= 640, fit
    for label in ['編輯文字', '收合', '剪下']:
        assert item(page, label).count() == 1, f'缺 {label}'
    item(page, '收合').click()
    assert find(doc(page)['root'], '甲')['collapsed'] is True
    menu(page, '甲'); item(page, '展開').click()
    assert find(doc(page)['root'], '甲')['collapsed'] is False
    menu(page, 'BB'); assert item(page, '收合').count() == 0
    item(page, '剪下').click()
    assert find(doc(page)['root'], 'BB') is None
    page.keyboard.press('Control+z'); assert find(doc(page)['root'], 'BB')
    menu(page, 'a1'); item(page, '編輯文字').click()
    page.wait_for_selector(q('a1') + '.is-editing', timeout=2000)


@case('D-049')
def d049(page):
    open_doc(page, n('中心主題', n('甲', n('藏起來的字'), collapsed=True, side='right'), n('左', side='left')))
    page.keyboard.press('Control+f'); page.keyboard.type('藏起來'); page.wait_for_timeout(300); page.keyboard.press('Enter')
    page.wait_for_selector(q('藏起來的字'), timeout=2000)
    assert selected(page) == ['藏起來的字']


@case('A013')
def a013(page):
    open_doc(page, BRANCHES())
    page.mouse.click(*mid(box(page, 'a1')))
    page.keyboard.press('Shift+ArrowDown'); page.keyboard.press('Shift+ArrowDown')
    assert selected(page) == ['a1', 'a2', 'a3'], selected(page)
    page.keyboard.press('Shift+ArrowUp')
    assert selected(page) == ['a1', 'a2'], selected(page)


@case('A090')
def a090(page):
    open_doc(page, BRANCHES())
    menu(page, 'a2'); item(page, '選擇').hover(); item(page, '選擇同級').click(timeout=2000)
    assert selected(page) == ['a1', 'a2', 'a3'], selected(page)


@case('A099')
def a099(page):
    open_doc(page, BRANCHES())
    page.evaluate("() => navigator.clipboard.writeText('外面的字')")
    menu(page, 'BB'); item(page, '僅貼上文字').click(timeout=2000)
    page.wait_for_timeout(400)
    assert [c['text'] for c in find(doc(page)['root'], 'BB')['children']] == ['外面的字']


@case('A109')
def a109(page):
    open_doc(page, n('中心主題', n('甲', n('a1', style={'fill': '#ff0000', 'bold': True}), n('a2'), n('a3'), side='right')))
    menu(page, 'a1'); item(page, '樣式套用到同級').click(timeout=2000)
    root = doc(page)['root']
    assert [find(root, i)['style'].get('fill') for i in ['a2', 'a3']] == ['#ff0000'] * 2
    page.keyboard.press('Control+z')
    assert find(doc(page)['root'], 'a2')['style'] == {}


@case('A085')
def a085(page):
    open_doc(page, n('中心主題', n('甲', n('a1', style={'fill': '#ff0000', 'shape': 'pill'}), side='right')))
    page.mouse.click(*mid(box(page, 'a1'))); page.keyboard.press('Enter'); page.wait_for_timeout(200); page.keyboard.press('Escape')
    kids = find(doc(page)['root'], '甲')['children']
    assert len(kids) == 2 and kids[1]['style'].get('fill') == '#ff0000' and kids[1]['style'].get('shape') == 'pill', kids


REL = {'id': 'r1', 'fromId': 'a1', 'toId': 'BB', 'label': '', 'cp1': {'x': 90, 'y': -40}, 'cp2': {'x': 90, 'y': 40},
       'style': {'color': '#2563eb', 'width': 4, 'lineStyle': 'solid'}}


def on_line(page):
    return page.evaluate("""() => { const p = document.querySelector('.relation-path'); const at = p.getPointAtLength(p.getTotalLength() / 2).matrixTransform(p.getScreenCTM()); return [at.x, at.y] }""")


@case('A121')
def a121(page):
    open_doc(page, BRANCHES(), [REL])
    assert page.locator('.relation-arrow').count() == 1, '沒有箭頭'
    shot(page, 'A281')
    page.mouse.click(*on_line(page), button='right')
    item(page, '清除樣式').click(timeout=2000)
    assert doc(page)['relations'][0]['style']['color'] == '#f17e2e'
    page.mouse.click(*on_line(page), button='right')
    item(page, '刪除關聯線').click()
    assert doc(page)['relations'] == []
    page.keyboard.press('Control+z'); assert len(doc(page)['relations']) == 1


@case('B320')
def b320(page):
    open_doc(page, n('中心主題', n('預算表', side='right'), n('會議', notes='記得帶預算', side='right'), n('左', n('預算上限'), collapsed=True, side='left')))
    page.keyboard.press('Control+f'); page.keyboard.type('預算'); page.wait_for_timeout(300)
    rows = page.locator('[data-find-result]')
    assert rows.count() == 3, rows.count()
    assert page.locator('.find-results mark').count() == 3
    shot(page, 'B320')
    page.locator('[data-find-result="預算上限"]').click()
    page.wait_for_selector(q('預算上限'), timeout=2000)
    assert selected(page) == ['預算上限']
    page.locator('[data-find-query]').fill('沒有這個'); page.wait_for_timeout(300)
    assert page.locator('.find-empty').count() == 1


@case('A136')
def a136(page):
    open_doc(page, BRANCHES())
    page.mouse.move(*mid(box(page, 'a1'))); page.mouse.down(); page.mouse.move(*mid(box(page, 'BB')), steps=8)
    shot(page, 'A136')
    assert page.locator('.drop-slot:not([hidden])').count() == 1
    page.mouse.up(); page.wait_for_timeout(300)
    assert page.locator('.drop-slot:not([hidden])').count() == 0


@case('A138')
def a138(page):
    open_doc(page, n('中心主題', n('一'), n('二'), n('三')), layout='org')
    target = box(page, '一')
    page.mouse.move(*mid(box(page, '三'))); page.mouse.down()
    page.mouse.move(target['x'] + 3, target['y'] + target['height'] / 2, steps=8)
    shot(page, 'A138')
    page.mouse.up()
    assert [c['id'] for c in doc(page)['root']['children']] == ['三', '一', '二']


@case('K1')
def k1(page):
    summary = {'id': 's', 'parentId': '中心主題', 'startIndex': 0, 'endIndex': 1, 'text': '舊', 'style': {}}
    open_doc(page, n('中心主題', n('一', side='right'), n('二', side='right'), n('三', side='left')), summaries=[summary])
    target = box(page, '三')
    page.mouse.move(*mid(box(page, '一'))); page.mouse.down()
    page.mouse.move(mid(target)[0], target['y'] + target['height'] + 40, steps=8); page.mouse.up()
    d = doc(page)
    got = d['summaries'][0]
    order = [c['id'] for c in d['root']['children']]
    ids = [got.get('startNodeId'), got.get('endNodeId')]
    assert set(ids) == {'一', '二'}, (ids, order)


@case('K2')
def k2(page):
    open_doc(page, BRANCHES())
    page.mouse.click(*mid(box(page, 'a1')))
    page.keyboard.down('Control'); page.mouse.click(*mid(box(page, 'a3'))); page.mouse.click(*mid(box(page, 'a2'))); page.keyboard.up('Control')
    page.keyboard.press('Control+Alt+t'); page.wait_for_timeout(200); page.keyboard.press('Escape')
    before = doc(page)['summaries']
    control = page.locator('.summary-boundary[data-summary-edge="endNodeId"]').bounding_box()
    page.mouse.click(*mid(control))
    assert doc(page)['summaries'] == before


@case('K3')
def k3(page):
    summary = {'id': 's', 'parentId': '甲', 'startNodeId': 'a1', 'endNodeId': 'a2', 'text': '頭尾', 'style': {}}
    open_doc(page, BRANCHES(), summaries=[summary])
    page.mouse.click(*mid(box(page, 'a1'))); page.keyboard.press('Shift+Tab'); page.wait_for_timeout(300); page.keyboard.press('Escape')
    assert page.locator('.summary-node').count() == 1, '概要看不到'
    page.keyboard.press('Control+z')
    assert doc(page)['summaries'][0]['startNodeId'] == 'a1'


with sync_playwright() as pw:
    browser = pw.chromium.launch(headless=True)
    failed = []
    for name, fn in CASES:
        if ONLY and name not in ONLY:
            continue
        context = browser.new_context(viewport={'width': 1440, 'height': 900}, permissions=['clipboard-read', 'clipboard-write'])
        page = context.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        try:
            fn(page)
            assert not errors, errors
            print('PASS', name, flush=True)
        except Exception as error:
            failed.append(name)
            print('FAIL', name, str(error).split('\n')[0][:300] or traceback.format_exc()[-300:], flush=True)
        context.close()
    browser.close()
    print(f'{len(failed)} 條失敗：{failed}')
    sys.exit(1 if failed else 0)
