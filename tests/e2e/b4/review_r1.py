"""第 4 批外審第 1 輪：H5–H9、M2、M3、M6、M8（M5、M7 在 node 測試）。
用法：python tools/guard.py --timeout 900 -- python <樹>/tests/e2e/b4/review_r1.py <要測的樹> <before|after> [名稱片段]"""
import json, socket, subprocess, sys, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
TREE = Path(sys.argv[1]).resolve()
LABEL = sys.argv[2]
ONLY = sys.argv[3] if len(sys.argv) > 3 else ''
PORT = int(__import__('os').environ.get('MF_PORT', 19130))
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
    return {'id': 'd1', 'title': '假資料', 'createdAt': '2026-01-01T00:00:00Z', 'updatedAt': '2026-01-01T00:00:00Z',
            'root': node('root', '中心主題', children), 'layout': 'mindmap-both', 'themeId': 'classic-blue', 'relations': [], 'summaries': [],
            'canvas': {'background': '#f4f7fb', 'watermark': {'enabled': False}, 'spacingH': 30, 'spacingV': 30}, **extra}


def plain():
    return doc_with([node('a', '甲分支', [node('a1', '甲一'), node('a2', '甲二')], side='right'), node('b', '乙分支', side='left')])


def open_app(browser, doc, phone=False):
    size = {'width': 390, 'height': 844} if phone else {'width': 1440, 'height': 900}
    context = browser.new_context(viewport=size, locale='zh-TW', has_touch=phone, is_mobile=phone)
    context.add_init_script('Element.prototype.requestFullscreen = () => Promise.reject(new Error("no"))')
    context.route(lambda url: not url.startswith(BASE) and url.startswith('http'), lambda route: route.abort())
    page = context.new_page()
    page.set_default_timeout(6000)
    page.errors = []
    page.on('pageerror', lambda e: page.errors.append(str(e)))
    page.goto(BASE + '/index.html')
    page.evaluate('v => localStorage.setItem("mindflow.doc.d1", v)', json.dumps(doc))
    page.goto(BASE + '/editor.html?id=d1')
    page.wait_for_selector('.nodes-layer .mind-node')
    page.wait_for_timeout(900)
    return page


def act(page, name, *args):
    page.evaluate('async ([n, a]) => (await import("./js/editor/actions.js")).runAction(n, ...a)', [name, list(args)])
    page.wait_for_timeout(200)


def saved(page):
    page.wait_for_timeout(900)
    doc = page.evaluate('async () => (await import("./js/store.js")).loadDocument("d1")')
    return {k: doc.get(k) for k in ('root', 'layout', 'themeId', 'canvas', 'relations', 'summaries')}


def reload(page):
    page.wait_for_timeout(900)
    page.reload()
    page.wait_for_selector('.nodes-layer .mind-node')
    page.wait_for_timeout(900)


def find(doc, id):
    stack = [doc['root']]
    while stack:
        n = stack.pop()
        if n['id'] == id:
            return n
        stack += n['children']


def presenting(page):
    return page.evaluate('document.body.classList.contains("is-presentation-mode")')


def progress(page):
    return page.evaluate("""() => { const d = [...document.querySelectorAll('[data-presentation-step]')]
      return [d.findIndex(x => x.classList.contains('is-active')), d.length] }""")


def expect(cond, message):
    if not cond:
        raise AssertionError(message)


@case
def h5_f6_in_presentation(browser):
    page = open_app(browser, plain())
    before = saved(page)
    act(page, 'presentation')
    page.keyboard.press('F6')
    act(page, 'nextTheme')
    page.keyboard.press('Escape')
    expect(saved(page) == before, f'演示中 F6 改了文件，主題={saved(page)["themeId"]}')
    expect(page.locator('#undo-button').is_disabled(), '多了一筆復原紀錄')
    page.keyboard.press('F6')
    expect(saved(page)['themeId'] != before['themeId'], '離開演示後 F6 要照常')


@case
def h6_panels_in_presentation(browser):
    for panel, opener, button in (('.find-replace-panel', 'findReplace', '[data-replace-all]'), ('.history-panel', 'history', None)):
        page = open_app(browser, plain())
        before = saved(page)
        act(page, opener)
        if button:
            page.fill('[data-find-query]', '甲')
            page.fill('[data-replace-query]', '改掉')
            page.wait_for_timeout(300)
        act(page, 'presentation')
        expect(presenting(page), '沒進演示')
        visible = page.locator(panel).is_visible()
        if button:
            page.evaluate('s => document.querySelector(s).click()', button)
        expect(saved(page) == before, f'演示中按「全部取代」改了文件')
        expect(not visible, f'演示中還看得到 {panel}')
        page.context.close()


@case
def h6_typing_kept_when_entering(browser):
    page = open_app(browser, plain())
    act(page, 'setViewMode', 'outline')
    page.locator('[data-node-id="b"] [data-outline-text]').click()
    page.keyboard.press('End')
    page.keyboard.type('XYZ')
    act(page, 'presentation')
    page.keyboard.press('Escape')
    expect(find(saved(page), 'b')['text'] == '乙分支XYZ', f'演示前打的字不見了 {find(saved(page), "b")["text"]}')


@case
def h7_hand_tool(browser):
    for phone in (False, True):
        page = open_app(browser, plain(), phone)
        page.evaluate('document.querySelector("[data-hand-tool]").click()')
        act(page, 'presentation')
        w, h = page.viewport_size['width'], page.viewport_size['height']
        tap = page.touchscreen.tap if phone else page.mouse.click
        start = progress(page)
        tap(w * .9, h * .3)
        page.wait_for_timeout(300)
        expect(progress(page)[0] == start[0] + 1, f'{w}px 手形工具開著點右邊沒翻頁 {start}->{progress(page)}')
        if phone:
            tap(w * .5, h * .3)
            page.wait_for_timeout(300)
            expect(page.locator('[data-presentation-menu]').is_visible(), '點中間叫不出工具列')
        page.keyboard.press('Escape')
        expect(page.evaluate('document.querySelector("[data-hand-tool]").getAttribute("aria-pressed")') == 'true', '離開後手形工具要還開著')
        page.context.close()


@case
def h8_focus_mode_viewer(browser):
    page = open_app(browser, doc_with([node('img', '有圖片', image={'src': IMG, 'w': 180, 'h': 110}, side='right')]))
    act(page, 'focus')
    box = page.locator('[data-node-id="img"] .node-image').bounding_box()
    page.mouse.dblclick(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
    page.wait_for_timeout(500)
    expect(page.evaluate('Boolean(document.querySelector("dialog.image-viewer")?.open)'), '沒有打開看圖')
    expect(page.locator('dialog.image-viewer').is_visible(), '對話框開著但看不到')
    page.locator('dialog.image-viewer [data-viewer-close]').click(timeout=2000)
    expect(page.locator('.focus-exit-button').is_visible(), '關掉後要回到專注模式')


def seed_version(page):
    page.evaluate("""async () => { const store = await import('./js/store.js')
      store.createDocumentSnapshot(store.loadDocument('d1'), { now: '2020-12-20T04:00:00Z' }) }""")


def restore(page):
    act(page, 'history')
    page.locator('.history-list__item', has_text='2020').click()
    page.wait_for_selector('dialog.version-preview[open]')
    page.click('[data-version-restore]')
    page.click('[data-version-confirm]')
    page.wait_for_timeout(600)


def look(page):
    """局部佈局不寫進文件，只記在本機：連同本機記錄和畫面上的節點位置一起比。"""
    doc = saved(page)
    doc['structures'] = page.evaluate('JSON.parse(localStorage.getItem("mindflow.gamma.d1") || "{}").structures || {}')
    doc['places'] = page.evaluate('Object.fromEntries([...document.querySelectorAll(".nodes-layer .mind-node")].map(e => [e.dataset.nodeId, [e.offsetLeft, e.offsetTop]]))')
    return doc


def without_look(looked):
    return {k: v for k, v in looked.items() if k not in ('structures', 'places')}


def local_structure(page):
    page.click('.mind-node[data-node-id="a"]')
    act(page, 'setStructure', 'org')


@case
def h9_restore_then_reopen(browser):
    page = open_app(browser, plain())
    old = look(page)
    seed_version(page)
    local_structure(page)
    page.click('.mind-node[data-node-id="b"]')
    act(page, 'toggleBold')
    restore(page)
    # 局部佈局只記在本機、版本裡沒有：內容回到舊版本，排法照現在的，重新打開也一樣
    for when in ('還原後', '重新開啟後'):
        expect(saved(page) == without_look(old), f'{when}內容和舊版本不一樣')
        expect(look(page)['structures'] == {'a': 'org'}, f'{when}局部佈局不見了 {look(page)["structures"]}')
        reload(page)


@case
def h9_restore_undo_undo_redo(browser):
    page = open_app(browser, plain())
    old = look(page)
    seed_version(page)
    local_structure(page)
    page.click('.mind-node[data-node-id="b"]')
    act(page, 'toggleBold')
    changed = look(page)
    expect(changed['structures'].get('a') == 'org', '前置：沒設到局部結構')
    restore(page)
    act(page, 'undo')
    expect(look(page) == changed, '復原一次要回到還原前')
    act(page, 'undo')
    act(page, 'undo')
    expect(look(page) == old, f'全部復原後局部結構還在 {look(page)["structures"]}')
    act(page, 'redo')
    act(page, 'redo')
    expect(look(page) == changed, '重做回還原前')
    act(page, 'redo')
    expect(saved(page) == without_look(old), '重做還原要回到舊版本的內容')
    act(page, 'undo')
    reload(page)
    expect(look(page) == changed, '復原還原後重新開啟，局部結構要還在')


@case
def m2_outline_long_text(browser):
    page = open_app(browser, plain())
    act(page, 'setViewMode', 'outline')
    page.locator('[data-node-id="a1"] [data-outline-text]').click()
    page.keyboard.press('End')
    page.keyboard.type('很長的一段文字' * 8)
    page.keyboard.press('Tab')
    page.wait_for_timeout(300)
    act(page, 'setViewMode', 'map')
    page.wait_for_timeout(500)
    sizes = 'Object.fromEntries([...document.querySelectorAll(".nodes-layer .mind-node")].map(e => [e.dataset.nodeId, [e.offsetWidth, e.offsetHeight]]))'
    now = page.evaluate(sizes)
    reload(page)
    act(page, 'setViewMode', 'map')
    page.wait_for_timeout(500)
    expect(now == page.evaluate(sizes), f'切回心智圖尺寸不對 {now} 重開後 {page.evaluate(sizes)}')


@case
def m3_collapsed_map_enter(browser):
    page = open_app(browser, doc_with([node('a', '甲', side='right'),
                                       node('m2', '第二張圖', [node('m1', '子')], icons=['__floating__:-600,300'], collapsed=True)]))
    act(page, 'setViewMode', 'outline')
    page.locator('[data-node-id="m2"] [data-outline-text]').click()
    page.keyboard.press('Enter')
    page.wait_for_timeout(300)
    page.keyboard.type('新列的字')
    page.locator('[data-node-id="a"] [data-outline-text]').click()
    texts = {n['text']: n['id'] for n in find(saved(page), 'm2')['children']}
    expect('新列的字' in texts, f'新列打不到字 {list(texts)}')
    expect(page.locator(f'[data-outline-row][data-node-id="{texts["新列的字"]}"]').is_visible(), '新列藏起來了')


@case
def m6_no_room_no_restore(browser):
    page = open_app(browser, plain())
    seed_version(page)
    page.click('.mind-node[data-node-id="b"]')
    act(page, 'toggleBold')
    before = saved(page)
    page.evaluate("""() => { const set = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (String(key).includes('history')) throw new DOMException('full', 'QuotaExceededError')
        return set.call(this, key, value) } }""")
    restore(page)
    expect(saved(page) == before, '留不下版本卻還是還原了')
    text = page.evaluate('document.body.innerText')
    expect('沒有還原' in text and '匯出' in text, '沒有說清楚為什麼、怎麼辦')


@case
def m8_huge_single_node(browser):
    text = '\n'.join(f'第 {i} 行' for i in range(1, 101))
    for phone in (True, False):
        page = open_app(browser, doc_with([node('long', text, side='right')]), phone)
        act(page, 'presentation')
        page.wait_for_timeout(500)
        count = progress(page)[1]
        spans = []
        for index in range(count):
            r = page.evaluate("""() => { const el = document.querySelector('[data-node-id="long"]')
              if (!el.classList.contains('is-presentation-visible')) return null
              const zoom = new DOMMatrix(getComputedStyle(document.querySelector('#world')).transform).a
              const t = el.querySelector('.mind-node__text'), b = t.getBoundingClientRect()
              return { px: parseFloat(getComputedStyle(t).fontSize) * zoom, top: b.top, height: t.scrollHeight * zoom, view: innerHeight, left: b.left, right: b.right, width: innerWidth } }""")
            if r:
                minimum = 12 if phone else 14
                expect(r['px'] >= minimum - .05, f'第 {index + 1} 頁字級 {r["px"]:.2f}px')
                expect(r['left'] >= -1 and r['right'] <= r['width'] + 1, '左右超出')
                spans.append((max(0, -r['top']) / r['height'], min(1, (r['view'] - r['top']) / r['height'])))
            page.keyboard.press('ArrowRight')
            page.wait_for_timeout(250)
        reach = 0
        for top, bottom in sorted(spans):
            if top <= reach + .001:
                reach = max(reach, bottom)
        expect(reach >= .999, f'{"手機" if phone else "電腦"}只看得到前 {reach:.0%}（{len(spans)} 頁）')
        page.context.close()


# ── 退路外審第 1 輪 ──

def compose(page, text):
    """輸入法組字中：畫面上看得到、還沒選定。"""
    page.context.new_cdp_session(page).send('Input.imeSetComposition', {'text': text, 'selectionStart': len(text), 'selectionEnd': len(text)})


def hide_app(page):
    """App 進背景再回來。"""
    page.evaluate("""() => { for (const state of ['hidden', 'visible']) {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
      if (state === 'hidden') window.dispatchEvent(new Event('pagehide')) } }""")


@case
def r1_note_then_present(browser):
    page = open_app(browser, plain())
    page.click('.mind-node[data-node-id="b"]')
    act(page, 'insertNote')
    page.locator('[data-note-editor]').click()
    page.keyboard.type('重要的備註')
    act(page, 'presentation')
    expect(presenting(page), '沒進演示')
    hide_app(page)
    act(page, 'presentation')
    page.keyboard.press('Escape')
    expect(find(saved(page), 'b')['notes'] == '重要的備註', f'備註不見了 {find(saved(page), "b")["notes"]}')
    reload(page)
    expect(find(saved(page), 'b')['notes'] == '重要的備註', '重開後備註不見了')


@case
def r2_outline_composing_then_present(browser):
    for action in ('presentation', 'duplicateDocument'):
        page = open_app(browser, plain())
        act(page, 'setViewMode', 'outline')
        page.locator('[data-node-id="b"] [data-outline-text]').click()
        page.keyboard.press('End')
        page.keyboard.type('XYZ')
        compose(page, 'ㄋㄧ')
        # 有些輸入法離開之後才送出最後的字：先不讓「組字結束」送到
        page.evaluate("""() => window.addEventListener('compositionend', event => event.stopImmediatePropagation(), { capture: true, once: true })""")
        act(page, action)
        page.wait_for_timeout(400)
        if action == 'presentation':
            page.keyboard.press('Escape')
            text = find(saved(page), 'b')['text']
        else:
            text = page.evaluate("""async () => { const store = await import('./js/store.js')
              const copy = store.listDocuments().find(meta => meta.id !== 'd1')
              return copy ? store.loadDocument(copy.id).root.children.find(node => node.text.startsWith('乙分支'))?.text : '沒有副本' }""")
        expect(text.startswith('乙分支XYZ'), f'{action}：打好的字不見了 {text}')
        page.context.close()


@case
def r6_cut_paste_undo_structure(browser):
    page = open_app(browser, plain())
    local_structure(page)
    before = look(page)
    page.context.grant_permissions(['clipboard-read', 'clipboard-write'])
    page.click('.mind-node[data-node-id="a"]')
    page.keyboard.press('Control+x')
    page.wait_for_timeout(400)
    expect(find(saved(page), 'a') is None, '前置：沒有剪下')
    page.click('.mind-node[data-node-id="root"]')
    page.keyboard.press('Control+v')
    page.wait_for_timeout(500)
    expect('org' in look(page)['structures'].values(), '貼上的那份沒有帶著排法')
    act(page, 'undo')
    act(page, 'undo')
    page.wait_for_timeout(300)
    expect(look(page)['places'] == before['places'], '復原後畫面不一樣')
    reload(page)
    expect(look(page)['structures'].get('a') == 'org' and look(page)['places'] == before['places'], f'重開後排法不見了 {look(page)["structures"]}')


@case
def r7_structure_before_version(browser):
    page = open_app(browser, plain())
    local_structure(page)
    seed_version(page)
    before = look(page)
    page.click('.mind-node[data-node-id="b"]')
    act(page, 'toggleBold')
    restore(page)
    expect(look(page) == before, '還原後不一樣')
    reload(page)
    expect(look(page) == before, f'重開後排法不見了 {look(page)["structures"]}')


@case
def r8_structure_write_fails(browser):
    for way in ('paste', 'restore'):
        page = open_app(browser, plain())
        local_structure(page)
        seed_version(page)
        page.context.grant_permissions(['clipboard-read', 'clipboard-write'])
        page.click('.mind-node[data-node-id="a"]')
        page.keyboard.press('Control+c')
        page.wait_for_timeout(300)
        page.click('.mind-node[data-node-id="b"]')
        act(page, 'toggleBold')
        before = saved(page)
        page.evaluate("""() => { const set = Storage.prototype.setItem
          Storage.prototype.setItem = function (key, value) {
            if (String(key).startsWith('mindflow.gamma.')) throw new DOMException('full', 'QuotaExceededError')
            return set.call(this, key, value) } }""")
        if way == 'paste':
            page.keyboard.press('Control+v')
            page.wait_for_timeout(500)
        else:
            restore(page)
        after = saved(page)
        expect(after != before, f'{way}：前置沒做成')
        expect(page.locator('#undo-button').is_enabled(), f'{way}：沒有復原紀錄')
        act(page, 'undo')
        expect(saved(page) == before, f'{way}：復原一次回不到之前')
        expect(not page.errors, f'{way}：{page.errors}')
        page.context.close()


@case
def open_in_outline_then_map(browser):
    page = open_app(browser, plain())
    act(page, 'setViewMode', 'outline')
    page.wait_for_timeout(900)
    page.reload()
    page.wait_for_selector('[data-outline-row]')
    page.wait_for_timeout(900)
    act(page, 'setViewMode', 'map')
    page.wait_for_timeout(500)
    expect(page.locator('#zoom-display').inner_text() == '100%', f'切回心智圖變成 {page.locator("#zoom-display").inner_text()}')
    box = page.locator('.mind-node[data-node-id="root"]').bounding_box()
    expect(0 < box['x'] < 1440 and 0 < box['y'] < 900, f'中心主題不在畫面上 {box}')


# ── 送第 2 輪之前，獨立審查找到的 ──

@case
def q1_open_zoom_stays_readable(browser):
    """打開大圖最多縮到七成，字還讀得到；小圖和手機照 100%；按「適應」才整張。"""
    tree = lambda branches: doc_with([node(f'n{i}', f'分支{i}', [node(f'n{i}-{j}', f'子{i}-{j}') for j in range(4)]) for i in range(branches)])
    percent = lambda page: page.inner_text('#zoom-display').strip()
    for branches, phone, want in ((2, False, '100%'), (20, False, '70%'), (20, True, '100%')):
        page = open_app(browser, tree(branches), phone=phone)
        page.wait_for_timeout(300)
        expect(percent(page) == want, f'{branches} 支 手機={phone}：{percent(page)}')
        if want == '70%':
            page.click('#fit-button')
            page.wait_for_timeout(300)
            expect(int(percent(page)[:-1]) < 70, f'按適應：{percent(page)}')
        page.context.close()


@case
def o1_backspace_burst(browser):
    """刪除鍵按住、退格鍵連按都只刪一個；一下一下慢慢按照樣刪；講得出怎麼拿回來。"""
    many = lambda: doc_with([node(f'n{i}', f'分支{i}', [node(f'n{i}-{j}', f'子{i}-{j}') for j in range(4)]) for i in range(8)])
    count = 'document.querySelectorAll(".mind-node").length'
    for way in ('typo', 'quick', 'hold-Backspace', 'hold-Delete'):
        page = open_app(browser, many())
        total = page.evaluate(count)
        page.click('.mind-node[data-node-id="n1-1"]')
        if way == 'typo':
            # 點完到能打字隔一格畫面（線上版也一樣），程式點得比人快，等游標進去再打
            page.wait_for_function('document.activeElement.classList.contains("mind-node__text")')
            page.keyboard.type('打錯字')
            page.keyboard.press('Enter')
        if way in ('typo', 'quick'):
            for _ in range(3):
                page.keyboard.press('Backspace')
                page.wait_for_timeout(180)
        else:
            key = way.split('-')[1]
            for _ in range(25):  # 沒放開再按＝連發
                page.keyboard.down(key)
                page.wait_for_timeout(35)
            page.keyboard.up(key)
        page.wait_for_timeout(300)
        expect(page.evaluate(count) == total - 1, f'{way}：{total} → {page.evaluate(count)}')
        said = page.evaluate('[...document.querySelectorAll("[class*=toast]")].map(e => e.textContent).join("|")')
        expect('復原' in said, f'{way}：沒講怎麼復原 {said}')
        page.keyboard.press('Control+z')
        page.wait_for_timeout(400)
        expect(page.evaluate(count) == total, f'{way}：復原一次沒回來')
        expect(not page.errors, f'{way}：{page.errors}')
        page.context.close()
    page = open_app(browser, many())
    total = page.evaluate(count)
    page.click('.mind-node[data-node-id="n1-1"]')
    for _ in range(2):
        page.keyboard.press('Backspace')
        page.wait_for_timeout(1200)
    expect(page.evaluate(count) == total - 2, '慢慢按也不刪了')
    # 打字中按退格改字，不能碰到節點
    page.keyboard.press('F2')
    page.keyboard.press('End')
    page.keyboard.type('abc')
    for _ in range(2):
        page.keyboard.press('Backspace')
    page.keyboard.press('Enter')
    page.wait_for_timeout(300)
    expect(page.evaluate(count) == total - 2, '打字中按退格刪到節點')
    page.context.close()


@case
def o3_copy_when_nearly_full(browser):
    """空間快滿時複製有圖的節點，之後打字照樣存得進去；另一張圖還貼得上就更好，貼不上也不能擋存檔。"""
    big = 'data:image/png;base64,' + 'A' * 120_000
    fill = """free => { let size = 4_000_000; let text = ''
          while (size > 500) { try { localStorage.setItem('filler', text + 'x'.repeat(size)); text += 'x'.repeat(size) } catch { size = Math.floor(size / 2) } }
          localStorage.setItem('filler', text.slice(0, Math.max(0, text.length - free))) }"""
    for free, order in ((121_000, '先滿再複製'), (230_000, '先滿再複製'), (20_000, '先複製再滿')):
        doc = plain()
        doc['root']['children'][0]['image'] = {'src': big, 'w': 48, 'h': 36}
        page = open_app(browser, doc)
        page.context.grant_permissions(['clipboard-read', 'clipboard-write'])
        # 清單、縮圖、版本紀錄佔的空間先算進去
        page.evaluate('async d => (await import("./js/store.js")).saveDocument(d, { allowCreate: true })', doc)
        reload(page)
        if order == '先滿再複製':
            page.evaluate(fill, free)
        page.click('.mind-node[data-node-id="a"]')
        size = '() => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).reduce((sum, key) => sum + key.length + localStorage.getItem(key).length, 0)'
        before = page.evaluate(size)
        page.keyboard.press('Control+c')
        page.wait_for_timeout(300)
        expect(page.evaluate(size) == before, f'{order} 剩 {free}：複製佔了文件的空間')
        if order == '先複製再滿':
            page.evaluate(fill, free)
        page.click('.mind-node[data-node-id="b"]')
        page.wait_for_timeout(300)
        page.keyboard.type('字' * 1200)
        page.keyboard.press('Enter')
        page.wait_for_timeout(1500)
        banner = page.evaluate('document.querySelector("[data-mindflow-banner]")?.textContent || ""')
        expect(not banner, f'{order} 剩 {free}：{banner}')
        expect(find(saved(page), 'b')['text'] == '字' * 1200, f'{order} 剩 {free}：沒存進去 {len(find(saved(page), "b")["text"])}')
        page.context.close()


# ── 外審第 2 輪（第 7～11 條在 tests/fix-r3.test.mjs）──

@case
def p1_note_survives_delete_and_undo(browser):
    """備註打到一半，節點被刪掉、進背景、回來復原，再關掉備註：字要在。"""
    page = open_app(browser, plain())
    page.click('.mind-node[data-node-id="b"]')
    act(page, 'insertNote')
    page.locator('[data-note-editor]').click()
    page.keyboard.type('催收日是週二')
    act(page, 'remove')
    page.wait_for_timeout(300)
    expect(page.locator('.mind-node[data-node-id="b"]').count() == 0, '節點沒刪掉，這一條沒測到')
    page.evaluate('window.dispatchEvent(new Event("beforeunload"))')  # 手機進背景時走的是同一支強制存檔
    act(page, 'undo')
    expect(page.locator('.mind-node[data-node-id="b"]').count() == 1, '復原沒回來')
    page.locator('[data-note-close]').click()
    expect(find(saved(page), 'b')['notes'] == '催收日是週二', f'備註不見了 {find(saved(page), "b")["notes"]}')
    reload(page)
    expect(find(saved(page), 'b')['notes'] == '催收日是週二', '重開後備註不見了')


@case
def p2_backspace_across_commit(browser):
    """改字時按退格、按 Enter 收下，馬上再按一下退格：不能把整個分支刪掉。"""
    page = open_app(browser, plain())
    page.dblclick('.mind-node[data-node-id="a"]')
    page.keyboard.press('End')
    expect(page.locator('.mind-node.is-editing').count() == 1, '沒進到打字狀態')
    page.keyboard.press('Backspace')
    page.keyboard.press('Enter')
    page.wait_for_timeout(100)
    page.keyboard.press('Backspace')
    kept = find(saved(page), 'a')
    expect(kept and kept['text'] == '甲分' and len(kept['children']) == 2, f'分支被刪掉了 {kept}')
    page.wait_for_timeout(1100)
    page.keyboard.press('Backspace')
    expect(find(saved(page), 'a') is None, '隔一秒以上再按，照樣要刪得掉')


@case
def p4_paste_into_another_map(browser):
    """複製留的那份不放在文件的空間裡之後，換到另一張圖照樣貼得上，備註還在。"""
    doc = plain()
    doc['root']['children'][0]['notes'] = '跟著走的備註'
    page = open_app(browser, doc)
    page.context.grant_permissions(['clipboard-read', 'clipboard-write'])
    page.click('.mind-node[data-node-id="a"]')
    page.keyboard.press('Control+c')
    page.wait_for_timeout(300)
    page.evaluate('async d => (await import("./js/store.js")).saveDocument(d, { allowCreate: true })', {**plain(), 'id': 'd2', 'title': '另一張'})
    page.goto(BASE + '/editor.html?id=d2')
    page.wait_for_selector('.nodes-layer .mind-node')
    page.wait_for_timeout(900)
    page.click('.mind-node[data-node-id="b"]')
    page.keyboard.press('Control+v')
    page.wait_for_timeout(1500)
    got = page.evaluate('async () => (await import("./js/store.js")).loadDocument("d2").root')
    pasted = find({'root': got}, 'b')['children']
    expect([(n['text'], n['notes'], len(n['children'])) for n in pasted] == [('甲分支', '跟著走的備註', 2)], f'貼到另一張圖不對 {pasted}')


@case
def p5_layout_record_unreadable(browser):
    """排法紀錄讀不到（開好圖之後才壞）：貼上和還原版本都要留得下復原那一步，畫面不能出錯。"""
    page = open_app(browser, plain())
    page.context.grant_permissions(['clipboard-read', 'clipboard-write'])
    before = saved(page)
    page.evaluate("""() => { const read = Storage.prototype.getItem
      Storage.prototype.getItem = function (key) { if (String(key).startsWith('mindflow.gamma.')) throw new DOMException('no', 'SecurityError'); return read.call(this, key) } }""")
    page.click('.mind-node[data-node-id="a"]')
    page.keyboard.press('Control+c')
    page.click('.mind-node[data-node-id="b"]')
    page.keyboard.press('Control+v')
    page.wait_for_timeout(500)
    expect(len(find(saved(page), 'b')['children']) == 1, '沒貼上')
    expect(page.locator('#undo-button').is_enabled(), '貼上之後沒有復原可以按')
    act(page, 'undo')
    expect(saved(page)['root'] == before['root'], '復原沒回到貼上之前')
    expect(not page.errors, page.errors)


@case
def p6_created_but_history_failed(browser):
    """只有版本紀錄寫不進去：圖其實已經建好、匯入好，就要打開，不能說沒有；連清單都寫不進去才說沒有，而且不留殘骸。"""
    def home(blocked):
        page = open_app(browser, plain())
        page.goto(BASE + '/index.html')
        page.wait_for_selector('#create-document')
        page.wait_for_timeout(500)
        page.evaluate("""blocked => { const write = Storage.prototype.setItem
          Storage.prototype.setItem = function (key, value) { if (String(key).startsWith(blocked)) throw new DOMException('full', 'QuotaExceededError'); return write.call(this, key, value) } }""", blocked)
        return page
    page = home('mindflow.history.')
    page.click('#create-document')
    page.wait_for_url('**/editor.html?id=doc_*')
    page = home('mindflow.history.')
    page.set_input_files('input[type=file]', {'name': '進度.txt', 'mimeType': 'text/plain', 'buffer': '進度表\n  準備\n'.encode()})
    page.wait_for_url('**/editor.html?id=doc_*')
    page.wait_for_selector('.nodes-layer .mind-node')
    expect('準備' in page.evaluate('document.querySelector(".nodes-layer").textContent'), '匯入的字沒看到')
    page = home('mindflow.docs.index')
    keys = 'Object.keys(localStorage).filter(k => k.startsWith("mindflow.doc.")).sort().join()'
    before = page.evaluate(keys)
    page.click('#create-document')
    page.wait_for_timeout(600)
    expect('沒有建立' in page.evaluate('document.querySelector("#dashboard-toast").textContent'), '沒講沒有建立')
    expect(page.evaluate(keys) == before, '說沒有建立，卻留了一份在裡面')


def main():
    server = subprocess.Popen(['node', 'tools/serve.mjs', str(PORT)], cwd=TREE, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
    failed = 0
    try:
        for _ in range(50):
            try:
                urllib.request.urlopen(BASE + '/index.html', timeout=1)
                break
            except OSError:
                time.sleep(.2)
        print(f'server pid {server.pid} port {PORT} tree {TREE}')
        with sync_playwright() as p:
            for fn in CASES:
                if ONLY not in fn.__name__:
                    continue
                browser = p.chromium.launch()
                try:
                    fn(browser)
                    print(f'PASS {fn.__name__}')
                except Exception as error:
                    failed += 1
                    print(f'FAIL {fn.__name__}: {str(error).splitlines()[0][:300]}')
                    print(__import__('traceback').format_exc()[-1500:])
                finally:
                    browser.close()
    finally:
        server.terminate()
        server.wait(10)
        print(f'server {server.pid} closed; {failed} failed')
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
