"""B1-M 排版／滑鼠／畫面的真瀏覽器檢查（headless）。

用法：python tests/e2e/b1/mouse.py <網址> <截圖資料夾> <before|after> [只跑的編號...]
伺服器：node tools/serve.mjs <埠>
"""
import re, sys, json, traceback
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
BASE, OUT, TAG = sys.argv[1], Path(sys.argv[2]), sys.argv[3]
ONLY = set(sys.argv[4:])
OUT.mkdir(parents=True, exist_ok=True)
CASES = []
PNG = 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160"><rect width="240" height="160" fill="%23f4a261"/><circle cx="120" cy="80" r="56" fill="%23264653"/></svg>'


def case(name):
    def wrap(fn):
        CASES.append((name, fn))
        return fn
    return wrap


def n(text, *children, **extra):
    return {'text': text, 'children': list(children), **extra}


def open_doc(page, tree, relations=(), summaries=(), layout='mindmap-both'):
    page.goto(BASE + '/index.html')
    page.evaluate("""async ([tree, relations, summaries, layout]) => {
      localStorage.clear()
      const model = await import('/js/editor/model.js')
      const store = await import('/js/store.js')
      const make = spec => { const { text, children, id, ...rest } = spec; const node = model.createNode(text, { ...rest, children: children.map(make) }); node.id = id || text; return node }
      const doc = model.createDefaultDoc({ title: '假資料', root: make(tree) })
      doc.id = 'b1-doc'
      doc.relations = relations
      doc.summaries = summaries
      doc.layout = layout
      store.saveDocument(doc, { allowCreate: true })
    }""", [tree, list(relations), list(summaries), layout])
    page.goto(BASE + '/editor.html?id=b1-doc')
    page.wait_for_selector('.mind-node')
    # 開檔置中排在下一個畫格；無頭瀏覽器偶爾很晚才給第一格，沒等到就操作會量到置中前的位置。
    page.wait_for_function("() => !document.querySelector('#world').style.transform.startsWith('translate(0px, 0px)')")
    page.wait_for_timeout(500)


def rel(a, b, **extra):
    return {'id': 'r1', 'fromId': a, 'toId': b, 'label': '', 'cp1': {'x': 0, 'y': -48}, 'cp2': {'x': 0, 'y': 48},
            'style': {'color': '#f17e2e', 'width': 2, 'lineStyle': 'dashed'}, **extra}


def box(page, node_id):
    return page.locator(f'.mind-node[data-node-id="{node_id}"]').bounding_box()


def mid(b):
    return b['x'] + b['width'] / 2, b['y'] + b['height'] / 2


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


def kids(page, node_id):
    return [c['id'] for c in find(doc(page)['root'], node_id)['children']]


def selected(page):
    return sorted(page.eval_on_selector_all('.mind-node.is-selected', 'els => els.map(e => e.dataset.nodeId)'))


def overlaps(page):
    return page.evaluate("""() => { const a = [...document.querySelectorAll('#nodes-layer .mind-node')].map(e => [e.dataset.nodeId, e.getBoundingClientRect()]); const out = []
      for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) { const [p, r] = a[i], [q, s] = a[j]
        if (r.left < s.right - 1 && s.left < r.right - 1 && r.top < s.bottom - 1 && s.top < r.bottom - 1) out.push(p + ' x ' + q) }
      return out }""")


def drag(page, start, end, steps=8):
    page.mouse.move(*start)
    page.mouse.down()
    page.mouse.move(*end, steps=steps)


def shot(page, name):
    page.screenshot(path=str(OUT / f'{name}-{TAG}.png'))


BRANCHES = lambda: n('中心主題', n('甲', n('a1'), n('a2'), n('a3'), side='right'), n('BB', side='right'), n('左', side='left'))


@case('D-001')
def d001(page):
    open_doc(page, n('中心主題', n('預算', n('長一點的子節點文字內容示範'), n('第二項'), side='right'), n('左邊', n('左子一'), n('左子二'), side='left')))
    shot(page, 'D-001')
    p, c = box(page, '預算'), box(page, '長一點的子節點文字內容示範')
    l, lc = box(page, '左邊'), box(page, '左子一')
    assert c['x'] >= p['x'] + p['width'], f"右側下級沒有往右：上級右緣 {p['x'] + p['width']:.0f} 下級左緣 {c['x']:.0f}"
    assert lc['x'] + lc['width'] <= l['x'], '左側下級沒有往左'
    assert not overlaps(page), overlaps(page)


@case('D-016')
def d016(page):
    open_doc(page, n('中心主題', n('行銷', n('貼文', image={'src': PNG, 'w': 240, 'h': 160}), side='right'), n('客服', side='right')))
    shot(page, 'D-016')
    assert not overlaps(page), overlaps(page)


@case('D-012')
def d012(page):
    open_doc(page, BRANCHES())
    page.mouse.click(*mid(box(page, 'a1')))
    page.keyboard.down('Control'); page.mouse.click(*mid(box(page, 'a3'))); page.keyboard.up('Control')
    assert selected(page) == ['a1', 'a3']
    shot(page, 'D-012-1')
    drag(page, mid(box(page, 'a3')), mid(box(page, 'BB')))
    shot(page, 'D-012-2')
    page.mouse.up()
    page.wait_for_timeout(500)
    shot(page, 'D-012-3')
    assert kids(page, 'BB') == ['a1', 'a3'], f"BB 下級 {kids(page, 'BB')}"
    assert selected(page) == ['a1', 'a3'], f'放開後選取 {selected(page)}'
    page.keyboard.press('Control+z')
    assert kids(page, '甲') == ['a1', 'a2', 'a3'] and kids(page, 'BB') == [], '一次復原沒有回到原狀'


@case('A142')
def a142(page):
    open_doc(page, BRANCHES())
    a, b = box(page, 'a1'), box(page, 'a2')
    page.keyboard.down('Control')
    drag(page, (a['x'] + a['width'] + 30, a['y'] - 6), (b['x'] + 4, b['y'] + b['height'] - 4))
    page.mouse.up(); page.keyboard.up('Control')
    assert {'a1', 'a2'} <= set(selected(page)), selected(page)
    drag(page, mid(box(page, 'a1')), mid(box(page, 'BB'))); page.mouse.up()
    page.wait_for_timeout(400)
    assert kids(page, 'BB') == ['a1', 'a2'], kids(page, 'BB')
    # 上級和下級同時被選：只搬上級那棵
    open_doc(page, BRANCHES())
    page.mouse.click(*mid(box(page, '甲')))
    page.keyboard.down('Control'); page.mouse.click(*mid(box(page, 'a2'))); page.keyboard.up('Control')
    drag(page, mid(box(page, 'a2')), mid(box(page, 'BB'))); page.mouse.up()
    page.wait_for_timeout(400)
    assert kids(page, 'BB') == ['甲'] and kids(page, '甲') == ['a1', 'a2', 'a3'], (kids(page, 'BB'), kids(page, '甲'))


@case('D-013')
def d013(page):
    open_doc(page, BRANCHES())
    before = json.dumps(doc(page)['root'])
    drag(page, mid(box(page, 'BB')), mid(box(page, '甲')))
    shot(page, 'D-013-1')
    page.keyboard.press('Escape')
    shot(page, 'D-013-2')
    assert page.locator('.drag-ghost').count() == 0, '按 Esc 後拖影還在'
    page.mouse.up()
    assert json.dumps(doc(page)['root']) == before, '按 Esc 後放開還是搬了'
    assert selected(page) == ['BB'], selected(page)
    # 拖寬度
    page.mouse.click(*mid(box(page, 'BB')))
    width = box(page, 'BB')['width']
    h = page.locator('.mind-node[data-node-id="BB"] .node-width-handle--right').bounding_box()
    drag(page, mid(h), (mid(h)[0] + 120, mid(h)[1])); page.keyboard.press('Escape'); page.mouse.up()
    page.wait_for_timeout(400)
    assert abs(box(page, 'BB')['width'] - width) < 2, '拖寬度按 Esc 沒有還原'
    # 拖控制點
    open_doc(page, BRANCHES(), [rel('a1', 'BB', cp1={'x': 90, 'y': -70}, cp2={'x': 90, 'y': 70})])
    page.locator('.relation-hitarea').dispatch_event('click')
    saved = doc(page)['relations'][0]
    h = page.locator('.relation-control[data-handle="cp1"]').bounding_box()
    drag(page, mid(h), (mid(h)[0] + 60, mid(h)[1] - 40)); page.keyboard.press('Escape'); page.mouse.up()
    assert doc(page)['relations'][0] == saved, '拖控制點按 Esc 沒有還原'


def line_point(page, t, off):
    return page.evaluate("""([t, off]) => { const path = document.querySelector('.relation-path'); const L = path.getTotalLength()
      const m = path.getScreenCTM(); const at = d => { const p = path.getPointAtLength(d); return new DOMPoint(p.x, p.y).matrixTransform(m) }
      const a = at(L * t), b = at(L * t + 1); const len = Math.hypot(b.x - a.x, b.y - a.y)
      return [a.x - (b.y - a.y) / len * off, a.y + (b.x - a.x) / len * off] }""", [t, off])


@case('D-014')
def d014(page):
    tree = n('中心主題', n('甲', side='right'), n('乙', side='right'), n('丙', side='right'), n('丁', side='right'))
    open_doc(page, tree, [rel('甲', '丁', cp1={'x': 120, 'y': 0}, cp2={'x': 120, 'y': 0})])
    nodes = len(doc(page)['root']['children'])
    page.mouse.click(*line_point(page, .4, 7))
    page.wait_for_timeout(300)
    shot(page, 'D-014')
    assert page.locator('.relation-overlay.is-selected').count() == 1, '點線旁 7px 沒有選到'
    page.mouse.click(120, 500)
    page.wait_for_timeout(200)
    assert page.locator('.relation-overlay.is-selected').count() == 0
    page.mouse.click(*line_point(page, .3, -7))
    page.wait_for_timeout(200)
    assert page.locator('.relation-overlay.is-selected').count() == 1, '取消選取後點不回來'
    swatch = page.locator('[data-panel-view="style"] [data-picker="line"] .color-trigger')
    print('    線條色按鈕可按：', swatch.is_visible() and swatch.is_enabled())
    swatch.click()
    page.locator('.color-popover:visible .color-swatch').nth(2).click()
    color = doc(page)['relations'][0]['style']['color']
    assert color != '#f17e2e', '改線色沒有存到關聯線'
    page.mouse.click(120, 500)
    page.mouse.dblclick(*line_point(page, .35, 3))
    page.wait_for_timeout(300)
    assert page.locator('textarea.feature-inline-editor').count() == 1, '雙擊線沒有出現改字框'
    page.keyboard.type('先後關係'); page.keyboard.press('Enter')
    assert doc(page)['relations'][0]['label'] == '先後關係'
    assert len(doc(page)['root']['children']) == nodes, '雙擊線建出了節點'
    page.mouse.click(120, 500)
    page.mouse.click(*line_point(page, .25, 0))
    page.keyboard.press('Delete')
    assert doc(page)['relations'] == [], 'Delete 沒刪掉關聯線'
    page.keyboard.press('Control+z')
    assert len(doc(page)['relations']) == 1


@case('D-015')
def d015(page):
    open_doc(page, n('中心主題', n('甲', side='right'), n('乙', side='right'), n('丙', side='right')), [rel('甲', '丙')])
    # 把兩個控制點擺到節點正中央
    cp = page.evaluate("""async () => { const { relationGeometry } = await import('/js/editor/relations.js')
      const pos = new Map([...document.querySelectorAll('.mind-node')].map(e => [e.dataset.nodeId, { x: parseFloat(e.style.left), y: parseFloat(e.style.top), w: parseFloat(e.style.width), h: parseFloat(e.style.height) }]))
      const g = relationGeometry(pos, { fromId: '甲', toId: '丙', cp1: { x: 0, y: 0 }, cp2: { x: 0, y: 0 } })
      const c = id => { const p = pos.get(id); return { x: p.x + p.w / 2, y: p.y + p.h / 2 } }
      return [{ x: c('中心主題').x - g.baseCp1.x, y: c('中心主題').y - g.baseCp1.y }, { x: c('乙').x - g.baseCp2.x, y: c('乙').y - g.baseCp2.y }] }""")
    open_doc(page, n('中心主題', n('甲', side='right'), n('乙', side='right'), n('丙', side='right')), [rel('甲', '丙', cp1=cp[0], cp2=cp[1])])
    page.locator('.relation-hitarea').dispatch_event('click')
    page.wait_for_timeout(300)
    shot(page, 'D-015')
    before = doc(page)['relations'][0]
    for key in ('cp1', 'cp2'):
        point = mid(page.locator(f'.relation-control[data-handle="{key}"]').bounding_box())
        top = page.evaluate('([x, y]) => document.elementFromPoint(x, y).getAttribute("class")', list(point))
        assert top == 'relation-control', f'{key} 被蓋住：最上層是 {top}'
        drag(page, point, (point[0] + 80, point[1] - 90)); page.mouse.up()
        page.wait_for_timeout(300)
    after = doc(page)['relations'][0]
    assert after['cp1'] != before['cp1'] and after['cp2'] != before['cp2'], '拖完沒有改變'
    page.reload(); page.wait_for_selector('.mind-node')
    assert doc(page)['relations'][0] == after
    # 端點拖到另一個節點上
    page.locator('.relation-hitarea').dispatch_event('click')
    end = mid(page.locator('.relation-endpoint[data-handle="toId"]').bounding_box())
    drag(page, end, mid(box(page, '乙'))); page.mouse.up()
    assert doc(page)['relations'][0]['toId'] == '乙', '端點拖不動'


@case('D-006')
def d006(page):
    open_doc(page, n('中心主題', n('清單', n('第一個'), side='right')), layout='mindmap-right')
    zoom_before = page.locator('.zoom-controls').bounding_box()
    page.mouse.click(*mid(box(page, '第一個')))
    for _ in range(22):
        page.keyboard.press('Enter'); page.keyboard.type('x'); page.keyboard.press('Enter')
    page.wait_for_timeout(700)
    shot(page, 'D-006')

    def check(label):
        scroll = page.evaluate("[document.querySelector('#canvas').scrollLeft, document.querySelector('#canvas').scrollTop]")
        assert scroll == [0, 0], f'{label}：畫布被原生捲動 {scroll}'
        now = page.locator('.zoom-controls').bounding_box()
        assert abs(now['y'] - zoom_before['y']) < 1, f'{label}：控制列被捲走'
        node = page.locator('.mind-node.is-selected').bounding_box()
        assert node['y'] >= 0 and node['y'] + node['height'] <= 900 and node['x'] >= 0 and node['x'] + node['width'] <= 1440, f'{label}：選取的節點在畫面外 {node}'

    check('連按 Enter 22 次')
    for _ in range(22):
        page.keyboard.press('ArrowUp')
    page.wait_for_timeout(500)
    check('方向鍵往上')


@case('D-019')
def d019(page):
    open_doc(page, n('中心主題', n('甲', side='right')))
    page.goto(BASE + '/index.html'); page.wait_for_selector('.document-card')
    shot(page, 'D-019')
    page.locator('.favorite-toggle').click()
    page.locator('.card-menu summary').click()
    assert page.url.endswith('index.html'), '收藏／更多誤開文件'
    preview = page.locator('.document-card__preview').bounding_box()
    page.mouse.click(preview['x'] + 30, preview['y'] + preview['height'] - 20)
    page.wait_for_timeout(300)
    assert page.url.endswith('index.html'), '選單開著時點卡片應該只關選單'
    page.mouse.click(preview['x'] + 30, preview['y'] + preview['height'] - 20)
    page.wait_for_url('**/editor.html?id=b1-doc', timeout=3000)


@case('FIX13')
def fix13(page):
    open_doc(page, BRANCHES())
    page.mouse.click(*mid(box(page, '甲')))
    page.keyboard.down('Control'); page.mouse.click(*mid(box(page, 'a2'))); page.keyboard.up('Control')
    drag(page, mid(box(page, 'a2')), mid(box(page, 'BB'))); page.mouse.up()
    page.wait_for_timeout(500)
    shot(page, 'FIX13')
    assert kids(page, 'BB') == ['甲'], kids(page, 'BB')
    assert selected(page) == sorted(['甲', 'a2']), f'放開後選取 {selected(page)}'


@case('FIX14')
def fix14(page):
    tree = n('中心主題', n('甲', n('a1'), side='right', collapsed=True), n('乙', side='right'), n('丙', side='right'))
    open_doc(page, tree)
    page.mouse.click(*mid(box(page, '乙')))
    page.keyboard.down('Control'); page.mouse.click(*mid(box(page, '丙'))); page.keyboard.up('Control')
    drag(page, mid(box(page, '乙')), mid(box(page, '甲'))); page.mouse.up()
    page.wait_for_timeout(600)
    shot(page, 'FIX14')
    assert kids(page, '甲') == ['a1', '乙', '丙'], kids(page, '甲')
    assert selected(page) == sorted(['乙', '丙']), f'放開後選取 {selected(page)}'
    page.keyboard.press('Control+z')
    assert kids(page, '甲') == ['a1'] and find(doc(page)['root'], '甲')['collapsed'], '一次復原要回到收合'


@case('FIX-REVEAL')
def fix_reveal(page):
    tree = n('中心主題', n('目標', *[n(f't{i}') for i in range(30)], side='right'), n('甲', side='left'), n('乙', side='left'))
    open_doc(page, tree)
    page.keyboard.press('Escape')
    # 把畫布平移到目標節點靠近畫面下緣，接在它下級尾端的落點就在畫面外
    page.mouse.move(700, 450)
    target = box(page, '目標')
    page.mouse.wheel(0, target['y'] - 700)
    page.wait_for_timeout(500)
    page.mouse.click(*mid(box(page, '甲')))
    page.keyboard.down('Control'); page.mouse.click(*mid(box(page, '乙'))); page.keyboard.up('Control')
    drag(page, mid(box(page, '甲')), mid(box(page, '目標'))); page.mouse.up()
    page.wait_for_timeout(900)
    shot(page, 'FIX-REVEAL')
    for node_id in ('甲', '乙'):
        b = box(page, node_id)
        assert 0 <= b['y'] and b['y'] + b['height'] <= 900, f'{node_id} 在畫面外 {b}'


def cancel_drag(page, start, end):
    page.evaluate("window.__pid = null; window.addEventListener('pointerdown', e => { window.__pid = e.pointerId }, { capture: true, once: true })")
    drag(page, start, end)
    page.evaluate("window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: window.__pid }))")
    page.mouse.up()
    page.wait_for_timeout(300)


@case('FIX19')
def fix19(page):
    tree = n('中心主題', n('甲', side='right'), n('乙', side='right'), n('圖', image={'src': PNG, 'w': 240, 'h': 160}, side='left'), n('自由', icons=['__floating__:-100,260']))
    summaries = [{'id': 's1', 'parentId': '中心主題', 'startNodeId': '甲', 'endNodeId': '甲', 'text': '概要', 'style': {}}]
    open_doc(page, tree, summaries=summaries)
    before = doc(page)
    failed = []
    cancel_drag(page, mid(box(page, '自由')), (mid(box(page, '自由'))[0] + 120, mid(box(page, '自由'))[1] + 40))
    if doc(page)['root'] != before['root']:
        failed.append('懸浮圖')
    open_doc(page, tree, summaries=summaries)
    page.locator('[data-summary-node="s1"]').click()
    handle = page.locator('.summary-boundary[data-summary-edge="endNodeId"]').bounding_box()
    cancel_drag(page, mid(handle), mid(box(page, '乙')))
    if doc(page)['summaries'] != before['summaries']:
        failed.append('概要')
    open_doc(page, tree, summaries=summaries)
    page.mouse.click(*mid(box(page, '圖')))
    page.keyboard.press('Control+1'); page.wait_for_timeout(200); page.keyboard.press('Control+1'); page.wait_for_timeout(500)  # 把手要重繪後才出現（原本就這樣）
    handle = page.locator('.mind-node[data-node-id="圖"] .node-image__resize--se').bounding_box()
    cancel_drag(page, mid(handle), (mid(handle)[0] - 90, mid(handle)[1] - 60))
    if find(doc(page)['root'], '圖')['image'] != find(before['root'], '圖')['image']:
        failed.append('圖片')
    assert not failed, f'pointercancel 仍寫入：{failed}'


@case('FIX-REL')
def fix_rel(page):
    tree = n('中心主題', n('甲', side='right'), n('中間很長很長的節點文字示範', side='right'), n('丙', side='right'), n('丁', side='right'))
    open_doc(page, tree)
    page.mouse.click(*mid(box(page, '甲')))
    page.evaluate("import('/js/editor/actions.js').then(m => m.runAction('insertRelation'))")
    page.wait_for_timeout(200)
    page.mouse.click(*mid(box(page, '丁')))
    page.wait_for_timeout(500)
    shot(page, 'FIX-REL')
    hits = page.evaluate("""() => { const path = document.querySelector('.relation-path'); const L = path.getTotalLength(); const m = path.getScreenCTM(); const out = new Set()
      const rects = [...document.querySelectorAll('#nodes-layer .mind-node')].map(e => [e.dataset.nodeId, e.getBoundingClientRect()])
      for (let i = 1; i < 100; i++) { const p = path.getPointAtLength(L * i / 100).matrixTransform(m)
        for (const [id, r] of rects) if (p.x > r.left + 2 && p.x < r.right - 2 && p.y > r.top + 2 && p.y < r.bottom - 2) out.add(id) }
      return [...out] }""")
    assert not hits, f'關聯線穿過 {hits}'


@case('FIX-ICON')
def fix_icon(page):
    icons = ['priority:1', 'progress:50', 'flag:red']
    tree = n('中心主題', n('甲', side='right', icons=icons), n('乙', side='right', icons=icons), n('丙', n('丙一', icons=icons), n('丙二', icons=icons), side='right'))
    open_doc(page, tree)
    page.wait_for_selector('.node-icon-strip')
    shot(page, 'FIX-ICON')
    hits = page.evaluate("""() => { const out = []; const nodes = [...document.querySelectorAll('#nodes-layer .mind-node')]
      for (const strip of document.querySelectorAll('.node-icon-strip')) { const s = strip.getBoundingClientRect()
        for (const node of nodes) { if (node.contains(strip)) continue; const r = node.getBoundingClientRect()
          if (r.left < s.right - 1 && s.left < r.right - 1 && r.top < s.bottom - 1 && s.top < r.bottom - 1) out.push(strip.parentElement.dataset.nodeId + ' 蓋到 ' + node.dataset.nodeId) } }
      return out }""")
    assert not hits, hits


@case('FIX18')
def fix18(page):
    big = {'src': PNG, 'w': 240, 'h': 160}
    tree = n('中心主題', n('右', n('大圖', image=big), n('小'), side='right', style={'structure': 'org', 'lineStyle': 'solid|spacingH=10'}), n('左', side='left'))
    open_doc(page, tree)
    page.evaluate("""async () => { const t = await import('/js/editor/themes.js'); const d = JSON.parse(localStorage.getItem('mindflow.doc.b1-doc'))
      d.root.children[0].style.lineStyle = t.withScopedSpacing('solid', { spacingH: 10 }); localStorage.setItem('mindflow.doc.b1-doc', JSON.stringify(d)) }""")
    page.reload(); page.wait_for_selector('.mind-node'); page.wait_for_timeout(800)
    shot(page, 'FIX18')
    assert not overlaps(page), overlaps(page)


@case('FIX12')
def fix12(page):
    open_doc(page, BRANCHES())
    page.mouse.dblclick(*mid(box(page, 'BB')))
    page.wait_for_selector('.mind-node.is-editing')
    page.wait_for_timeout(500)
    left = lambda: page.evaluate("document.querySelector('#text-toolbar').style.left")
    page.evaluate("document.querySelector('#text-toolbar').style.left = '123px'")
    page.keyboard.press('End'); page.keyboard.type('abcdef'); page.wait_for_timeout(300)
    assert left() == '123px', f'位置沒必要變，打字卻重擺了 {left()}'
    page.mouse.wheel(0, 40); page.wait_for_timeout(300)
    assert left() != '123px', '畫面平移後工具列沒有跟著'


def phone_page(page):
    context = page.context.browser.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True, locale='zh-TW')
    phone = context.new_page()
    phone.set_default_timeout(20000)
    errors = []
    phone.on('pageerror', lambda e: errors.append(str(e)))
    return context, phone, errors


@case('FIX20')
def fix20(page):
    context, phone, errors = phone_page(page)
    open_doc(phone, n('中心主題', n('甲', side='right')))
    target = phone.locator('.mind-node[data-node-id="甲"]')
    # 平移畫布讓節點落在 y≈650
    phone.evaluate("""() => { const c = document.querySelector('#canvas'); const r = document.querySelector('[data-node-id="甲"]').getBoundingClientRect()
      c.dispatchEvent(new WheelEvent('wheel', { deltaY: r.top - 640, bubbles: true, cancelable: true, clientX: 200, clientY: 400 })) }""")
    phone.wait_for_timeout(500)
    point = mid(target.bounding_box())
    assert point[1] > 560, f'節點沒移到下方 {point}'
    phone.touchscreen.tap(*point); phone.wait_for_timeout(120); phone.touchscreen.tap(*point)
    phone.wait_for_selector('.mind-node.is-editing')
    phone.wait_for_timeout(500)
    keyboard = lambda h: phone.evaluate("h => { Object.defineProperty(window.visualViewport, 'height', { get: () => h, configurable: true }); window.visualViewport.dispatchEvent(new Event('resize')) }", h)
    keyboard(444)
    phone.wait_for_timeout(900)
    shot(phone, 'FIX20')
    b = phone.locator('.mind-node.is-editing').bounding_box()
    assert b['y'] >= 0 and b['y'] + b['height'] <= 444, f'鍵盤彈出後編輯中的節點看不到 {b}'
    toolbar = phone.locator('#text-toolbar').bounding_box()
    assert b['y'] + b['height'] <= toolbar['y'] + 1, f'被文字工具列蓋住 {b} {toolbar}'
    world = phone.locator('#world').get_attribute('style')
    keyboard(844)
    phone.wait_for_timeout(600)
    assert phone.locator('#world').get_attribute('style') == world, '鍵盤收起時畫面亂跳'
    assert not errors, errors
    context.close()


@case('FIX-OUTLINE')
def fix_outline(page):
    context, phone, errors = phone_page(page)
    open_doc(phone, n('中心主題', n('第一項', side='right'), n('第二項', side='right')))
    phone.keyboard.press('Control+o')
    phone.wait_for_selector('[data-outline-row]')
    row = phone.locator('[data-outline-row][data-node-id="第二項"] [data-outline-text]')
    row.tap()
    phone.evaluate("""() => { const e = document.querySelector('[data-node-id="第二項"] [data-outline-text]'); e.focus(); getSelection().collapse(e.firstChild, 3) }""")
    phone.keyboard.type('X')
    state = lambda: phone.evaluate("[document.activeElement.closest('[data-outline-row]')?.dataset.nodeId, document.activeElement.textContent, getSelection().anchorOffset]")
    shot(phone, 'FIX-OUTLINE-1')
    phone.locator('[data-outline-shift="indent"]').tap()
    phone.wait_for_timeout(500)
    shot(phone, 'FIX-OUTLINE-2')
    assert kids(phone, '第一項') == ['第二項'], kids(phone, '第一項')
    assert state() == ['第二項', '第二項X', 4], state()
    phone.locator('[data-outline-shift="outdent"]').tap()
    phone.wait_for_timeout(500)
    assert kids(phone, '中心主題') == ['第一項', '第二項'], kids(phone, '中心主題')
    assert state() == ['第二項', '第二項X', 4], state()
    assert not errors, errors
    context.close()
    # 電腦版不顯示
    open_doc(page, n('中心主題', n('第一項', side='right')))
    page.keyboard.press('Control+o'); page.wait_for_selector('[data-outline-row]')
    page.locator('[data-outline-row][data-node-id="第一項"] [data-outline-text]').click()
    assert page.locator('[data-outline-shift]').count() == 0, '電腦版出現縮排鈕'


def toolbar_check(page, label):
    page.wait_for_timeout(500)
    hit = page.evaluate("""() => { const t = document.querySelector('#text-toolbar').getBoundingClientRect(); return { out: t.left < 0 || t.right > innerWidth || t.top < 0 || t.bottom > innerHeight,
      nodes: [...document.querySelectorAll('.mind-node')].filter(e => { const r = e.getBoundingClientRect(); return r.left < t.right && t.left < r.right && r.top < t.bottom && t.top < r.bottom }).map(e => e.dataset.nodeId) } }""")
    assert not hit['nodes'] and not hit['out'], f'{label}：工具列蓋住 {hit["nodes"]} 超出畫面={hit["out"]}'


@case('D-020')
def d020(page):
    tree = n('中心主題', n('甲', n('a1'), side='right'), n('乙', side='right'), n('丙', side='left'), n('丁', side='left'))
    for width, height in ((1440, 900), (820, 700)):
        page.set_viewport_size({'width': width, 'height': height})
        open_doc(page, tree)
        if width < 1000:
            page.locator('#close-sidepanel-button').click()  # 窄視窗側欄本來就蓋住節點
            page.wait_for_timeout(300)
        for node_id in ('甲', '乙', '中心主題'):
            page.mouse.click(30, height - 120)
            page.mouse.dblclick(*mid(box(page, node_id)))
            page.wait_for_selector('.mind-node.is-editing')
            if node_id == '乙':
                shot(page, f'D-020-{width}')
            toolbar_check(page, f'{width} 編輯 {node_id}')


@case('MOBILE')
def mobile(page):
    context = page.context.browser.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True, locale='zh-TW')
    phone = context.new_page()
    errors = []
    phone.on('pageerror', lambda e: errors.append(str(e)))
    open_doc(phone, n('中心主題', n('甲', side='right'), n('右邊很長很長的節點文字示範內容', side='right'), n('左', side='left')), [rel('中心主題', '甲', cp1={'x': 0, 'y': -90}, cp2={'x': 0, 'y': -90})])
    world = lambda: phone.locator('#world').get_attribute('style')
    before = world()
    phone.touchscreen.tap(385, mid(box(phone, '右邊很長很長的節點文字示範內容'))[1])
    phone.wait_for_timeout(500)
    assert selected(phone) == ['右邊很長很長的節點文字示範內容'], selected(phone)
    assert world() == before, '手指點節點讓畫布跳動'
    shot(phone, 'MOBILE-tap')
    phone.locator('[data-touch-action="insertChild"]').tap()
    phone.wait_for_timeout(700)
    new = phone.locator('.mind-node.is-selected').bounding_box()
    assert new['x'] >= 0 and new['x'] + new['width'] <= 390, f'新節點在畫面外 {new}'
    shot(phone, 'MOBILE-new')
    assert not errors, errors
    context.close()


@case('TAIL3')
def tail3(page):
    context = page.context.browser.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True, locale='zh-TW')
    phone = context.new_page()
    errors = []
    phone.on('pageerror', lambda e: errors.append(str(e)))
    open_doc(phone, n('中心主題', n('甲', side='right')))
    bar = phone.locator('.touch-node-actions')
    # 每個畫格都看一次：打字中那條只要畫出來過一次就記下來
    phone.evaluate("""() => { window.__flash = 0; const tick = () => { const b = document.querySelector('.touch-node-actions')
      if (document.querySelector('.mind-node.is-editing') && !b.hidden && getComputedStyle(b).visibility !== 'hidden' && b.getClientRects().length) window.__flash++
      requestAnimationFrame(tick) }; tick() }""")
    centred = lambda: phone.evaluate("""() => { const b = document.querySelector('.touch-node-actions').getBoundingClientRect()
      const t = document.querySelector('.mind-node.is-selected').getBoundingClientRect()
      return Math.abs(Math.min(innerWidth - 8, Math.max(8 + b.width, t.left + t.width / 2 + b.width / 2)) - b.right) }""")
    point = mid(box(phone, '甲'))
    phone.touchscreen.tap(*point); phone.wait_for_timeout(600)
    assert bar.is_visible(), '選取節點時那條應該在'
    phone.touchscreen.tap(*point); phone.wait_for_timeout(80); phone.touchscreen.tap(*point)
    phone.wait_for_selector('.mind-node.is-editing'); phone.wait_for_timeout(500)
    shot(phone, 'TAIL-3-typing')
    assert not bar.is_visible(), '打字中「＋子節點」那條沒收起來'
    hidden = phone.evaluate("""() => [...document.querySelectorAll('#text-toolbar button')].filter(e => { const r = e.getBoundingClientRect()
      return r.right <= innerWidth && r.left >= 0 && !document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('#text-toolbar') }).length""")
    assert hidden == 0, f'文字工具列有 {hidden} 顆按鈕被蓋住'
    # 打字中觸發重擺（鍵盤高度、視窗改變），結束後位置仍要對
    phone.evaluate("window.dispatchEvent(new Event('resize'))"); phone.wait_for_timeout(300)
    phone.keyboard.press('Enter'); phone.wait_for_timeout(600)
    assert bar.is_visible(), '打完字那條沒回來'
    assert centred() < 2, f'回來後位置偏了 {centred()}px'
    shot(phone, 'TAIL-3-done')
    # 雙擊空白處＝新增節點並直接進入打字，一格都不能閃
    count = phone.locator('.mind-node').count()
    phone.evaluate('window.__flash = 0')
    phone.touchscreen.tap(200, 250); phone.wait_for_timeout(60); phone.touchscreen.tap(200, 250)
    phone.wait_for_selector('.mind-node.is-editing', timeout=3000); phone.wait_for_timeout(700)
    assert phone.locator('.mind-node').count() == count + 1, '沒有新增節點'
    shot(phone, 'TAIL-3-new')
    assert phone.evaluate('window.__flash') == 0, f"新增後打字時那條閃了 {phone.evaluate('window.__flash')} 格"
    assert not errors, errors
    context.close()


@case('TAIL4')
def tail4(page):
    tree = n('中心主題',
             n('預算規劃與年度目標', n('一月的工作項目內容比較長一點'), n('二月', icons=['priority:1']), n('三月'), side='right'),
             n('舊線起點', side='right'), n('舊線終點', side='right'),
             n('左邊分支', n('左上'), n('左中'), n('左下'), side='left'))
    # 左邊那條帶 outer:right＝當初在右側畫、節點後來換到左側；「舊」那條沒有 outer
    relations = [rel('舊線起點', '舊線終點'),
                 {**rel('左上', '左下', outer='right', cp1={'x': 90, 'y': 0}, cp2={'x': 90, 'y': 0}), 'id': 'r2', 'label': '換側'}]
    open_doc(page, tree, relations)
    # 新畫一條（F4 → 點目標），再拖它的控制點
    page.click('[data-node-id="一月的工作項目內容比較長一點"]'); page.keyboard.press('F4'); page.click('[data-node-id="三月"]'); page.wait_for_timeout(400)
    page.click('[data-node-id="二月"]'); page.keyboard.press('F4'); page.click('[data-node-id="舊線終點"]'); page.wait_for_timeout(400)
    handle = page.locator('.relation-control[data-handle="cp1"]')
    start = mid(handle.bounding_box())
    drag(page, start, (start[0] + 150, start[1] - 90)); page.mouse.up(); page.wait_for_timeout(500)
    page.mouse.click(1000, 850); page.wait_for_timeout(500)
    shot(page, 'TAIL-4-screen')
    screen = page.eval_on_selector_all('#connections-layer .relation-overlay', 'els => els.map(e => [e.dataset.relationId, e.querySelector(".relation-path").getAttribute("d")])')
    assert len(screen) == 4, screen
    page.evaluate("""() => { const make = URL.createObjectURL.bind(URL); window.__svg = null
      URL.createObjectURL = blob => { if (blob.type.startsWith('image/svg')) blob.text().then(t => { window.__svg = t }); return make(blob) } }""")
    page.click('#export-button')
    page.click('[data-export-format="png"]')
    with page.expect_download() as info:
        page.click('[data-export-submit]')
    info.value.save_as(str(OUT / f'TAIL-4-export-{TAG}.png'))
    page.wait_for_function('() => window.__svg')
    svg = page.evaluate('window.__svg')
    paths = dict(re.findall(r'<path data-relation-id="([^"]+)" d="([^"]+)"', svg))
    if not paths:  # 改前的匯出沒有編號，照順序認
        paths = dict(zip([i for i, _ in screen], re.findall(r'<path d="([^"]+)"[^>]*stroke-dasharray="7 5"', svg)))
    nums = lambda d: [float(v) for v in re.findall(r'-?\d+(?:\.\d+)?', d)]
    worst = {i: max(abs(a - b) for a, b in zip(nums(d), nums(paths[i]))) for i, d in screen}
    print('  匯出與畫面最大座標差(px)', {k[:8]: round(v, 2) for k, v in worst.items()})
    assert max(worst.values()) < 1, worst


def run():
    failed = 0
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        for name, fn in CASES:
            if ONLY and name not in ONLY:
                continue
            context = browser.new_context(viewport={'width': 1440, 'height': 900}, locale='zh-TW')
            context.add_init_script("if (localStorage.getItem('mindflow.sidepanel.open') === null) localStorage.setItem('mindflow.sidepanel.open', '1')")  # 側欄現在預設收起
            page = context.new_page()
            page.set_default_timeout(20000)
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            try:
                fn(page)
                assert not errors, errors
                print(f'PASS {name}')
            except Exception as error:
                failed += 1
                print(f'FAIL {name}: {str(error).splitlines()[0] if str(error) else traceback.format_exc()[-300:]} (行 {[f.lineno for f in traceback.extract_tb(error.__traceback__) if f.filename.endswith("mouse.py")]})')
                try:
                    page.screenshot(path=str(OUT / f'{name}-{TAG}-fail.png'))
                except Exception:
                    pass
            context.close()
        browser.close()
    print(f'{failed} failed')
    return failed


sys.exit(1 if run() else 0)
