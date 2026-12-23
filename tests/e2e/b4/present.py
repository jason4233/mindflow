"""第 4 批 A：演示。用法：python tools/guard.py --timeout 900 -- python <樹>/tests/e2e/b4/present.py <要測的樹> <before|after> [名稱片段]
有任何一條失敗就回傳非零。截圖存 evidence/b4/present/。"""
import json, subprocess, sys, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
TREE = Path(sys.argv[1]).resolve()
LABEL = sys.argv[2]
ONLY = sys.argv[3] if len(sys.argv) > 3 else ''
EV = Path(__file__).resolve().parents[4] / 'evidence' / 'fallback' / 'e2e' / 'b4' / 'present'
EV.mkdir(parents=True, exist_ok=True)
PORT = int(__import__('os').environ.get('MF_PORT', 18981))
BASE = f'http://127.0.0.1:{PORT}'
CASES = []
IMG = 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="180" height="110"><rect width="180" height="110" fill="%23e69b45"/></svg>'


def case(fn):
    CASES.append(fn)
    return fn


def node(id, text, children=(), **extra):
    return {'id': id, 'text': text, 'children': list(children), 'collapsed': False, 'side': None, 'style': {},
            'richText': None, 'notes': None, 'link': None, 'icons': [], 'image': None, **extra}


def doc_with(children, **extra):
    return {'id': 'd1', 'title': '演示', 'createdAt': '2026-01-01T00:00:00Z', 'updatedAt': '2026-01-01T00:00:00Z',
            'root': node('root', '考試複習作戰圖', children), 'layout': 'mindmap-both', 'themeId': 'classic-blue', 'relations': [], 'summaries': [],
            'canvas': {'background': '#f4f7fb', 'watermark': {'enabled': False}, 'spacingH': 30, 'spacingV': 30}, **extra}


def branch(i, leaves, side):
    return node(f'b{i}', f'題型拆解 {i}', [node(f'b{i}-{j}', f'選擇題易錯點 {i}-{j}') for j in range(leaves)], side=side)


SMALL = doc_with([branch(1, 3, 'right'), branch(2, 2, 'left'),
                  node('lk', '附連結', link='https://example.invalid/', side='right'),
                  node('nt', '附備註', notes='備註內容甲', side='right')])
# 每支分支都大到一頁看不清楚
BIG = doc_with([node(f'b{i}', f'分支 {i}', [node(f'b{i}-{j}', f'子分支 {i}-{j}', [node(f'b{i}-{j}-{k}', f'細項 {i}-{j}-{k} 的說明文字') for k in range(5)]) for j in range(4)],
                     side='right' if i % 2 else 'left') for i in range(3)])
FLAT = doc_with([node(f'k{i}', f'同層 {i}', side='right' if i % 2 else 'left') for i in range(200)])
deep = node('d30', '第 30 層')
for depth in range(29, 0, -1):
    deep = node(f'd{depth}', f'第 {depth} 層', [deep], side='right' if depth == 1 else None)
DEEP = doc_with([deep, node('long', '很長的一段話' * 80, side='right')])
FOLD = doc_with([node('a', '收合的分支', [node('a1', '甲', [node('a2', '乙')]), node('a3', '丙')], collapsed=True, side='right'), node('c', '其他', side='right')])
RICH = doc_with([node('img', '有圖片', image={'src': IMG, 'w': 180, 'h': 110}, side='right'),
                 node('fx', '公式 ⟦formula:%5Cfrac%7Ba%7D%7Bb%7D⟧', side='right'),
                 node('s', '概要那一支', [node('s1', '項目一'), node('s2', '項目二')], side='right'),
                 node('col', '收合', [node('col1', '藏')], collapsed=True, side='right'),
                 node('float', '懸浮節點', icons=['__floating__:900,500']),
                 node('map2', '第二張圖', [node('m1', '第二張的子')], icons=['__floating__:-900,600'])],
                relations=[{'id': 'r1', 'fromId': 's1', 'toId': 's2', 'label': '關聯', 'style': {}}],
                summaries=[{'id': 'u1', 'parentId': 's', 'startNodeId': 's1', 'endNodeId': 's2', 'text': '這是概要', 'style': {}}])

STATE = """() => {
  const dots = [...document.querySelectorAll('[data-presentation-step]')]
  const counter = document.querySelector('[data-presentation-count]')
  let index = dots.findIndex(d => d.classList.contains('is-active')), count = dots.length
  if (counter && !counter.hidden && counter.textContent) [index, count] = counter.textContent.split('／').map((v, i) => Number(v) - (i ? 0 : 1))
  return { active: document.body.classList.contains('is-presentation-mode'), index, count }
}"""
# 目前這一頁：每個亮著的節點的實際字級、對比、有沒有在畫面裡
PAGE = """() => {
  const zoom = new DOMMatrix(getComputedStyle(document.querySelector('#world')).transform).a
  const rgb = value => (value.match(/[\\d.]+/g) || [0,0,0,0]).map(Number)
  const lum = ([r, g, b]) => [r, g, b].map(v => (v /= 255) <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0)
  const canvas = document.querySelector('#canvas')
  const mode = document.body.dataset.presentationBg || 'dark'
  const base = mode === 'dark' ? [11, 18, 32] : mode === 'light' ? [255, 255, 255] : rgb(getComputedStyle(canvas).backgroundColor)
  return [...document.querySelectorAll('.nodes-layer .mind-node.is-presentation-visible')].map(el => {
    const text = el.querySelector('.mind-node__text'), style = getComputedStyle(text), own = rgb(getComputedStyle(el).backgroundColor)
    const bg = own.length < 4 || own[3] > .5 ? own : base
    const [a, b] = [lum(rgb(style.color)), lum(bg)].sort((x, y) => y - x)
    const r = el.getBoundingClientRect()
    return { id: el.dataset.nodeId, need: bg === base ? 4.5 : 3, px: parseFloat(style.fontSize) * zoom, contrast: (a + .05) / (b + .05), opacity: Number(getComputedStyle(el).opacity),
      inside: r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 }
  })
}"""
CHROME = ['.editor-toolbar', '.zoom-controls', '.viewmode-control', '.minimap-panel', '.node-width-handle', '.node-toolbar', '.touch-node-actions',
          '.mobile-bottom-toolbar', '.collapse-control', '.presentation-caption', '.node-image__resize', '.relation-handles', '.summary-boundary', '.mind-node.is-selected']


def open_app(browser, doc, phone=False):
    size = {'width': 390, 'height': 844} if phone else {'width': 1440, 'height': 900}
    context = browser.new_context(viewport=size, locale='zh-TW', has_touch=phone, is_mobile=phone)
    # 不測全螢幕：一律當成瀏覽器拒絕
    context.add_init_script('Element.prototype.requestFullscreen = () => Promise.reject(new Error("no"))')
    context.route(lambda url: not url.startswith(BASE) and url.startswith('http'), lambda route: route.abort())
    page = context.new_page()
    page.set_default_timeout(8000)
    page.errors = []
    page.on('pageerror', lambda e: page.errors.append(str(e)))
    page.moves = []  # 頁面自己換頁或重新載入會記在這裡，出錯時一起印
    page.on('framenavigated', lambda frame: page.moves.append((round(time.time() % 1000, 2), 'main' if frame == page.main_frame else 'sub', frame.url)))
    page.on('crash', lambda *_: page.moves.append((round(time.time() % 1000, 2), 'crash')))
    page.on('console', lambda m: page.moves.append((round(time.time() % 1000, 2), m.text[:160])) if m.type == 'error' else None)
    page.on('requestfailed', lambda request: page.moves.append(f'{request.url} {request.failure}'))
    page.goto(BASE + '/index.html')
    page.evaluate('v => localStorage.setItem("mindflow.doc.d1", v)', json.dumps(doc))
    page.goto(BASE + '/editor.html?id=d1')
    page.wait_for_selector('.nodes-layer .mind-node')
    page.wait_for_timeout(900)
    page.phone = phone
    return page


def act(page, name):
    # 不讓工具等動作回來：大圖回收記憶體時，它等的東西會被一起收掉（原始錯誤 Promise was collected），誤報成「頁面換頁了」
    page.evaluate("""n => { window.acted = null
      import('./js/editor/actions.js').then(actions => actions.runAction(n)).then(() => { window.acted = 'ok' }, error => { window.acted = String(error) }) }""", name)
    for _ in range(400):
        done = page.evaluate('window.acted')
        if done:
            break
        page.wait_for_timeout(20)
    assert done == 'ok', f'{name}：{done}'


def state(page):
    return page.evaluate(STATE)


def enter(page):
    act(page, 'presentation')
    page.wait_for_timeout(400)


def tap(page, fx, fy=0.3):
    size = page.viewport_size
    x, y = size['width'] * fx, size['height'] * fy
    page.touchscreen.tap(x, y) if page.phone else page.mouse.click(x, y)
    page.wait_for_timeout(350)


def saved(page):
    doc = page.evaluate('JSON.parse(localStorage.getItem("mindflow.doc.d1"))')
    return json.dumps({k: doc[k] for k in ('root', 'relations', 'summaries', 'themeId', 'canvas', 'layout')}, sort_keys=True)


def shot(page, name):
    page.screenshot(path=str(EV / f'{name}-{"390" if page.phone else "1440"}-{LABEL}.png'))


def expect(cond, message):
    if not cond:
        raise AssertionError(message)


def goto_page(page, index):
    page.keyboard.press('ArrowLeft')
    for _ in range(state(page)['count']):
        if state(page)['index'] == 0:
            break
        page.keyboard.press('ArrowLeft')
    for _ in range(index):
        page.keyboard.press('ArrowRight')
    page.wait_for_timeout(350)


# 最前面是標題頁、總覽頁（6D B161/B162）：要驗畫布內容的先翻到第一張畫布頁，回傳它是第幾頁
def first_map(page):
    for _ in range(3):
        if not page.locator('.presentation-slide').is_visible():
            break
        page.keyboard.press('ArrowRight')
        page.wait_for_timeout(350)
    return state(page)['index']


@case
def leftright_desktop(browser):
    page = open_app(browser, SMALL)
    enter(page)
    shot(page, 'item1-first')
    tap(page, .2); expect(state(page) == {**state(page), 'index': 0, 'active': True}, f'第一頁點左：{state(page)}')
    tap(page, .8); expect(state(page)['index'] == 1, f'點右半要下一頁 {state(page)}')
    tap(page, .2); expect(state(page)['index'] == 0, f'點左半要上一頁 {state(page)}')
    page.keyboard.press('ArrowRight'); expect(state(page)['index'] == 1, '→')
    page.keyboard.press('ArrowLeft'); expect(state(page)['index'] == 0, '←')
    last = state(page)['count'] - 1
    goto_page(page, last)
    tap(page, .8, .15); expect(state(page)['index'] == last and state(page)['active'], f'最後一頁點右 {state(page)}')
    goto_page(page, 0)
    first_map(page)
    # 連結、備註不翻頁
    for selector in ['a.node-link', 'button.node-attachment-button']:
        before = state(page)['index']
        page.click(selector)
        page.wait_for_timeout(300)
        expect(state(page)['index'] == before and state(page)['active'], f'點 {selector} 翻頁了')
    expect(page.locator('text=備註內容甲').first.is_visible(), '點備註要看得到內容')
    expect(not page.errors, page.errors)


@case
def leftright_phone(browser):
    page = open_app(browser, SMALL, phone=True)
    enter(page)
    tap(page, .15); expect(state(page)['index'] == 0 and state(page)['active'], '第一頁點左')
    # 手指直接點在節點上：照樣照位置翻頁，不選取、不跳節點工具
    first = first_map(page)
    x, y = page.locator('.mind-node.is-presentation-visible').evaluate_all('els => els.map(e => e.getBoundingClientRect()).map(r => [r.left + 6, r.top + r.height / 2]).find(p => p[0] > 0 && (p[0] < innerWidth / 3 || p[0] > innerWidth * 2 / 3))')
    page.touchscreen.tap(x, y); page.wait_for_timeout(500)
    expect(state(page)['index'] == (first - 1 if x < 130 else first + 1) and not page.locator('.mind-node.is-selected').count() and not page.locator('.touch-node-actions').is_visible(), f'點節點要翻頁 x={x} {state(page)}')
    goto_page(page, 0)
    tap(page, .85); expect(state(page)['index'] == 1, f'右三分之一下一頁 {state(page)}')
    tap(page, .15); expect(state(page)['index'] == 0, '左三分之一上一頁')
    tap(page, .5)
    bar = page.locator('[data-presentation-menu]')
    expect(bar.is_visible() and state(page)['index'] == 0, '中間叫出工具列、不翻頁')
    for name in ['從頭', '最後', '換背景', '離開']:
        expect(bar.get_by_text(name).is_visible(), f'工具列缺 {name}')
    shot(page, 'item1-toolbar')
    bar.get_by_text('最後').tap(); page.wait_for_timeout(300)
    expect(state(page)['index'] == state(page)['count'] - 1, '最後')
    tap(page, .5); bar.get_by_text('從頭').tap(); page.wait_for_timeout(300)
    expect(state(page)['index'] == 0, '從頭')
    tap(page, .5); bar.get_by_text('換背景').tap(); page.wait_for_timeout(300)
    expect(page.evaluate('document.body.dataset.presentationBg') != 'dark' and state(page)['index'] == 0, '換背景')
    tap(page, .5); page.wait_for_timeout(4600)
    expect(not bar.is_visible(), '幾秒沒動作要自己收起')
    tap(page, .5); bar.get_by_text('離開').tap(); page.wait_for_timeout(300)
    expect(not state(page)['active'], '離開')
    expect(not page.errors, page.errors)


@case
def readable_branch(browser):
    for phone in (False, True):
        doc = json.loads(json.dumps(SMALL))
        for leaf in doc['root']['children'][0]['children']:
            leaf['style'] = {'shape': 'underline'}
        page = open_app(browser, doc, phone)
        page.click('.mind-node[data-node-id="b1-0"]') if not phone else None
        enter(page)
        print('    頁：', [sorted(page.evaluate(PAGE), key=lambda n: n['id']) and [n['id'] for n in page.evaluate(PAGE)]], state(page))
        for _ in range(state(page)['count']):
            if 'b1-0' in {n['id'] for n in page.evaluate(PAGE)} and 'b2' not in {n['id'] for n in page.evaluate(PAGE)}:
                break
            page.keyboard.press('ArrowRight'); page.wait_for_timeout(350)
        for mode_round in range(3):
            nodes = page.evaluate(PAGE)
            ids = {n['id'] for n in nodes}
            expect({'b1', 'b1-0', 'b1-1', 'b1-2'} <= ids, f'分支頁要含子節點 {ids}')
            bad = [n for n in nodes if n['contrast'] < n['need'] or n['opacity'] < 1]
            shot(page, f'item2-bg{mode_round}')
            expect(not bad, f'背景 {mode_round} 看不清楚：{[(n["id"], round(n["contrast"], 1)) for n in bad]}')
            lines = page.evaluate('[...document.querySelectorAll(".connection-path")].filter(p => /^b1-/.test(p.dataset.childId)).map(p => Number(getComputedStyle(p).opacity) * Number(getComputedStyle(p.closest("svg")).opacity))')
            expect(lines and min(lines) >= .9, f'目前分支的線太淡 {lines}')
            if LABEL == 'before':
                break
            page.evaluate('document.querySelector(\'[data-presentation-action="background"]\').click()')
            page.wait_for_timeout(300)
        # 演示中重畫（同步套用、復原等）之後亮暗不能掉
        page.evaluate('window.dispatchEvent(new Event("resize"))')
        act(page, 'expandAll')
        page.wait_for_timeout(500)
        expect(page.evaluate('[...document.querySelectorAll(".nodes-layer .mind-node")].every(e => /is-presentation-(visible|muted)/.test(e.className))'), '重畫後亮暗掉了')
        expect(not page.errors, page.errors)


@case
def clean_screen(browser):
    for phone in (False, True):
        page = open_app(browser, SMALL, phone)
        act(page, 'toggleMinimap')
        page.locator('.mind-node[data-node-id="root"]').tap() if phone else page.locator('.mind-node[data-node-id="b1"]').click()
        page.wait_for_timeout(500)
        picked = page.evaluate('[...document.querySelectorAll(".mind-node.is-selected")].map(e => e.dataset.nodeId)')
        view = page.evaluate('document.querySelector("#world").style.transform')
        before = saved(page)
        enter(page)
        first_map(page)
        shot(page, 'item5-clean')
        visible = [s for s in CHROME if any(page.locator(s).nth(i).is_visible() for i in range(page.locator(s).count()))]
        expect(not visible, f'演示中還看得到 {visible}')
        # 雙擊、拖節點、打字、刪除都不能改文件
        box = page.locator('.mind-node.is-presentation-visible').first.bounding_box()
        if not phone:
            page.mouse.dblclick(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
            page.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2); page.mouse.down(); page.mouse.move(box['x'] + 300, box['y'] + 200, steps=6); page.mouse.up()
        for key in ['a', 'Tab', 'Delete', 'Control+a', 'Control+z', 'F6']:
            page.keyboard.press(key)
        page.wait_for_timeout(900)
        expect(saved(page) == before, '演示中文件被改了')
        expect(not [s for s in CHROME if page.locator(s).count() and page.locator(s).first.is_visible()], '操作後又冒出來')
        page.keyboard.press('Escape')
        page.wait_for_timeout(600)
        expect(not state(page)['active'], 'Esc 離開')
        expect(page.evaluate('document.querySelector("#world").style.transform') == view, '檢視位置／縮放沒回原本')
        expect(page.evaluate('[...document.querySelectorAll(".mind-node.is-selected")].map(e => e.dataset.nodeId)') == picked, f'選取沒回原本 {picked}')
        if not phone:
            expect(page.locator('.viewmode-control').is_visible(), '離開後切換鈕要回來')
        expect(not page.errors, page.errors)


@case
def paging(browser):
    for phone in (False, True):
        minimum = 12 if phone else 14
        for name, doc in (('big', BIG), ('flat200', FLAT), ('deep30', DEEP)):
            page = open_app(browser, doc, phone)
            enter(page)
            count = state(page)['count']
            print(f'    {name} {"390" if phone else "1440"}：{count} 頁')
            seen, small = set(), []
            for index in range(count):
                nodes = page.evaluate(PAGE)
                seen |= {n['id'] for n in nodes}
                tiny = [n for n in nodes if n['px'] < minimum - .05 or (not n['inside'] and n['id'] != 'long')]
                if tiny:
                    small.append((index, len(nodes), round(min(n['px'] for n in tiny), 1), tiny[0]['id']))
                if index == 1:
                    shot(page, f'item3-{name}')
                page.keyboard.press('ArrowRight')
                page.wait_for_timeout(60)
            expect(not small, f'{name} 有看不清楚的頁（頁, 節點數, px, id）{small[:5]}')
            total = page.evaluate('document.querySelectorAll(".nodes-layer .mind-node").length')
            expect(len(seen) == total, f'{name} 有節點沒出現在任何一頁 {len(seen)}/{total}')
            if count > 20:
                expect(page.locator('[data-presentation-count]').is_visible() and page.locator('[data-presentation-count]').inner_text() == f'{count}／{count}', '超過 20 頁要顯示文字')
                expect(page.locator('[data-presentation-step]').count() == 0, '超過 20 頁不放小點')
            expect(not page.errors, page.errors)


@case
def start_from(browser):
    page = open_app(browser, BIG)
    for _ in range(3):
        page.click('#zoom-out-button')
    page.click('.mind-node[data-node-id="b1-1"]', button='right')
    page.locator('.context-menu').get_by_text('從這裡開始演示').click()
    page.wait_for_timeout(500)
    lit = {n['id'] for n in page.evaluate(PAGE)}
    expect('b1-1' in lit and 'b1-1-0' in lit and 'b0' not in lit, f'右鍵開始 {sorted(lit)}')
    expect(state(page)['index'] > 0, '前面的頁還在，可以往回')
    page.keyboard.press('Escape')
    # 沒選節點：後兩項不能按並說明原因
    page.mouse.click(120, 130)
    page.wait_for_timeout(200)
    page.click('#presentation-menu-button')
    menu = page.locator('.presentation-start-menu')
    shot(page, 'item4-menu-none')
    for name in ['從選取的節點開始', '只演示選取的分支']:
        expect(menu.get_by_role('menuitem', name=name).is_disabled(), f'{name} 沒選節點要不能按')
    expect('先選一個節點' in menu.inner_text(), '要說明原因')
    page.keyboard.press('Escape'); expect(not menu.is_visible(), 'Esc 關選單')
    page.click('.mind-node[data-node-id="b2"]')
    page.click('#presentation-menu-button')
    shot(page, 'item4-menu')
    menu.get_by_role('menuitem', name='只演示選取的分支').click()
    page.wait_for_timeout(500)
    count, seen = state(page)['count'], set()
    for _ in range(count):
        seen |= {n['id'] for n in page.evaluate(PAGE)}
        page.keyboard.press('ArrowRight'); page.wait_for_timeout(80)
    expect(seen and all(i.startswith('b2') for i in seen) and len(seen) == 25, f'只演示分支 {len(seen)} {sorted(seen)[:6]}')
    page.keyboard.press('Escape')
    page.click('.mind-node[data-node-id="b2"]')
    page.click('#presentation-menu-button')
    menu.get_by_role('menuitem', name='從選取的節點開始').click()
    page.wait_for_timeout(500)
    expect('b2' in {n['id'] for n in page.evaluate(PAGE)} and state(page)['index'] > 0 and state(page)['count'] > count, '從選取開始')
    page.keyboard.press('Escape')
    page.click('#presentation-menu-button')
    menu.get_by_role('menuitem', name='從頭開始').click()
    page.wait_for_timeout(400)
    expect(state(page)['index'] == 0, '從頭開始')
    expect(not page.errors, page.errors)


@case
def collapsed_note(browser):
    for phone in (False, True):
        page = open_app(browser, FOLD, phone)
        before = saved(page)
        enter(page)
        first_map(page)
        note = page.locator('[data-presentation-note]')
        expect(note.is_visible() and note.inner_text() == '這裡還有 3 個收起來的節點', f'收合提示 {note.count() and note.inner_text()}')
        shot(page, 'item6-note')
        expect(not {'a1', 'a2', 'a3'} & {n['id'] for n in page.evaluate(PAGE)}, '不展開')
        goto_page(page, state(page)['count'] - 1)
        expect(not note.is_visible(), '沒有收合的頁不顯示')
        page.keyboard.press('Escape'); page.wait_for_timeout(700)
        expect(saved(page) == before, '文件被改')


@case
def rich_document(browser):
    for phone in (False, True):
        page = open_app(browser, RICH, phone)
        before = saved(page)
        enter(page)
        count, seen, summary_seen, relation_seen = state(page)['count'], set(), False, False
        for index in range(count):
            nodes = page.evaluate(PAGE)
            ids = {n['id'] for n in nodes}
            seen |= ids
            expect(not [n for n in nodes if not n['inside']], f'第 {index + 1} 頁有節點出畫面')
            for selector, key in (('.summary-node', 'summary'), ('.relation-label', 'relation')):
                lit = page.evaluate('s => [...document.querySelectorAll(s)].some(e => Number(getComputedStyle(e).opacity) > .9 && Number(getComputedStyle(e.closest(".relation-overlay") || e).opacity) > .9)', selector)
                expect(lit == ({'s1', 's2'} <= ids), f'第 {index + 1} 頁 {key} 亮={lit} 節點={sorted(ids)}')
                if lit:
                    box = page.locator(selector).first.bounding_box()
                    expect(box['x'] >= -1 and box['x'] + box['width'] <= page.viewport_size['width'] + 1, f'{key} 出畫面 {box}')
                    summary_seen |= key == 'summary'
                    relation_seen |= key == 'relation'
            if 's1' in ids and index:
                shot(page, 'item7-summary')
            page.keyboard.press('ArrowRight'); page.wait_for_timeout(350)
        expect(summary_seen and relation_seen, '概要與關聯線至少一頁要亮')
        expect({'img', 'fx', 's', 's1', 's2', 'col', 'float', 'map2', 'm1'} <= seen, f'少了 {seen}')
        page.keyboard.press('Escape'); page.wait_for_timeout(700)
        expect(saved(page) == before, '文件被改')
        expect(not page.errors, page.errors)


@case
def compare_shots(browser):
    """只截圖（改前改後同一步驟），不做斷言"""
    for phone in (False, True):
        for name, doc, steps in (('small', SMALL, 1), ('big', BIG, 1), ('rich', RICH, 0)):
            page = open_app(browser, doc, phone)
            enter(page)
            for _ in range(steps):
                page.keyboard.press('ArrowRight')
            page.wait_for_timeout(600)
            shot(page, f'cmp-{name}')


def main():
    server = subprocess.Popen(['node', str(TREE / 'tools' / 'serve.mjs'), str(PORT)], stdout=subprocess.DEVNULL)
    failed = []
    try:
        for _ in range(50):
            try:
                urllib.request.urlopen(BASE + '/index.html', timeout=1); break
            except Exception:
                time.sleep(.1)
        print(f'樹 {TREE.name}，伺服器 PID {server.pid} 埠 {PORT}')
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            for fn in CASES:
                if ONLY not in fn.__name__:
                    continue
                try:
                    fn(browser)
                    print(f'PASS {fn.__name__}', flush=True)
                except Exception as error:
                    failed.append(fn.__name__)
                    print(f'FAIL {fn.__name__}: {str(error)[:400]}', flush=True)
                    for page in [page for context in browser.contexts for page in context.pages][:1]: page.wait_for_timeout(500)  # 讓還沒送到的事件進來
                    print('  換頁紀錄', round(time.time() % 1000, 2), [getattr(page, 'moves', None) for context in browser.contexts for page in context.pages][-2:], flush=True)
                    __import__('traceback').print_exc()
                for context in browser.contexts:
                    context.close()
            browser.close()
    finally:
        server.terminate(); server.wait()
        print(f'伺服器 PID {server.pid} 已關閉')
    print('失敗：', failed)
    sys.exit(1 if failed else 0)


main()
