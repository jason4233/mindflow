"""B8-2～9：打字中、操作中看不看得到。電腦、手機、手機橫放，headless、假資料。

用法：python tools/guard.py --browsers 1 --timeout 900 -- python <樹>/tests/e2e/b8/during.py <截圖資料夾> <before|after> [名稱片段]
自己開 tools/serve.mjs（埠 20224，可用 B8_PORT 換）、自己關。
"""
import contextlib, json, os, subprocess, sys, time, traceback, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
TREE = Path(__file__).resolve().parents[3]
SHOTS, TAG = Path(sys.argv[1]), sys.argv[2]
ONLY = sys.argv[3] if len(sys.argv) > 3 else ''
SHOTS.mkdir(parents=True, exist_ok=True)
PORT = int(os.environ.get('B8_PORT', 20224))
URL = f'http://127.0.0.1:{PORT}'
LONG = '靠邊打字接著打很多很多很多很多字看得到自己在打什麼才算數'
SIZES = {'pc': (1280, 800), 'phone': (390, 844), 'land': (844, 390)}
PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
SEED = """async (png) => {
  const store = await import('/js/store.js')
  const node = (id, text, children = [], more = {}) => ({ id, text, children, ...more })
  const root = node('root', '中心主題', [
    node('a', '甲', [node('a1', 'alpha'), node('a2', '甲二')], { side: 'right' }),
    node('b', '乙', [], { side: 'right' }),
    node('w', '定寬', [], { side: 'left' }),
    node('img', '有圖', [], { side: 'left', image: { src: png, w: 120, h: 80 } })
  ])
  store.createDocument({ id: 'doc', title: '假資料', layout: 'mindmap-both', root,
    summaries: [{ id: 's2', parentId: 'root', startNodeId: 'w', endNodeId: 'img', text: '左邊的概要文字' }] })
  await store.flushStorage?.()
}"""
# 游標那一行：中心點打下去要打到正在打的元素、整行在畫面裡
CARET = """() => {
  const a = document.activeElement, s = getSelection()
  if (!a?.isContentEditable || !s.rangeCount) return null
  const range = s.getRangeAt(0).cloneRange()
  let r = range.getClientRects()[0]
  if (!r?.height) { const n = s.focusNode.childNodes?.[s.focusOffset] ?? s.focusNode; range.selectNodeContents(n); r = [...range.getClientRects()].at(-1) }
  const x = Math.min(Math.max(r.left - 3, a.getBoundingClientRect().left + 2), innerWidth - 2)
  const hits = [r.top + 2, (r.top + r.bottom) / 2, r.bottom - 2].map(y => document.elementFromPoint(x, y))
  // 浮在畫面下方的東西不能蓋到正在打的那幾行
  const lines = document.createRange(); lines.selectNodeContents(a)
  const ink = [...lines.getClientRects()].filter(b => b.width && b.height && b.bottom > 0 && b.top < visualViewport.height)
  const covered = [...document.querySelectorAll('.viewmode-control, .outline-indent-bar button, .mobile-bottom-toolbar')]
    .filter(e => e.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true }))
    .filter(e => { const f = e.getBoundingClientRect(); return f.width && ink.some(b => Math.min(b.right, f.right) - Math.max(b.left, f.left) > 1 && Math.min(b.bottom, f.bottom) - Math.max(b.top, f.top) > 1) })
    .map(e => String(e.className).slice(0, 30))
  return { covered, top: Math.round(r.top), bottom: Math.round(r.bottom), x: Math.round(x), vh: Math.round(visualViewport.height),
    clear: hits.every(h => h && (h === a || a.contains(h) || (h.contains(a) && h.closest('.mind-node, .outline-row')))),
    hit: hits.map(h => h && String(h.className).slice(0, 30)) }
}"""
failed = []


def check(name, ok, detail=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  {detail}'[:300] if detail and not ok else ''))
    if not ok:
        failed.append(name)


class Page:
    def __init__(self, browser, kind):
        self.kind = kind
        w, h = SIZES[kind]
        self.w, self.h = w, h
        options = dict(viewport={'width': w, 'height': h})
        if kind != 'pc':
            options.update(has_touch=True, is_mobile=True)
        self.context = browser.new_context(**options)
        self.page = self.context.new_page()
        self.errors = []
        self.page.on('pageerror', lambda error: self.errors.append(str(error)))
        self.page.set_default_timeout(8000)
        self.page.goto(URL + '/index.html')
        self.page.evaluate(SEED, PNG)
        self.page.goto(URL + '/editor.html?id=doc')
        self.page.wait_for_selector('.mind-node[data-node-id="img"]')
        self.page.wait_for_timeout(900)

    def q(self, node_id):
        return f'.mind-node[data-node-id="{node_id}"]'

    def box(self, selector):
        return self.page.locator(selector).bounding_box()

    def wait(self, ms=500):
        self.page.wait_for_timeout(ms)

    def shot(self, name):
        self.page.screenshot(path=str(SHOTS / f'{TAG}-{self.kind}-{name}.png'))

    def place(self, selector, x=None, y=None):
        """滾畫布，讓元素左上角到指定的畫面位置（None＝不動那一軸）"""
        b = self.box(selector)
        dx = 0 if x is None else b['x'] - x
        dy = 0 if y is None else b['y'] - y
        self.page.evaluate("([dx, dy]) => document.querySelector('#canvas').dispatchEvent(new WheelEvent('wheel', { deltaX: dx, deltaY: dy, bubbles: true, cancelable: true, clientX: 200, clientY: 200 }))", [dx, dy])
        self.wait(500)

    def dblclick_event(self, selector):
        self.page.evaluate("s => document.querySelector(s).dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))", selector)
        self.wait(700)

    def edit(self, node_id):
        self.dblclick_event(self.q(node_id))
        self.page.wait_for_selector(self.q(node_id) + '.is-editing')

    def keyboard(self, height):
        self.page.set_viewport_size({'width': self.w, 'height': self.h - height})
        self.wait(1200)

    def act(self, name, *args):
        r = self.page.evaluate("async ([n, a]) => (await import('/js/editor/actions.js')).runAction(n, ...a)", [name, list(args)])
        self.wait(500)
        return r

    def saved(self, node_id):
        self.wait(900)
        return self.page.evaluate("""async id => { const s = await import('/js/store.js'); const find = n => n.id === id ? n : n.children.map(find).find(Boolean)
          return find(s.loadDocument('doc').root)?.text }""", node_id)


def inside_screen(p, box):
    # 頂列的下緣
    top = p.page.evaluate("document.querySelector('#editor-toolbar').getBoundingClientRect().bottom")
    return box['x'] >= -1 and box['y'] >= top - 1 and box['x'] + box['width'] <= p.w + 1 and box['y'] + box['height'] <= p.page.viewport_size['height'] + 1


def edge_nodes(p, label):
    """6：畫面邊緣的節點進打字就平移進看得到的範圍，打字中也跟著"""
    for where, node_id, x, y in (('top', 'a1', None, 12), ('left', 'img', -70, None), ('right', 'a2', p.w - 20, None), ('bottom', 'b', None, p.h - 14)):
        p.page.locator('#fit-button').evaluate('button => button.click()')
        p.wait(600)
        p.place(p.q(node_id), x, y)
        p.edit(node_id)
        b = p.box(p.q(node_id))
        check(f'{label}_{where}_visible_on_enter', inside_screen(p, b), b)
        p.page.keyboard.press('End')
        p.page.keyboard.insert_text(LONG)
        p.wait()
        b, caret = p.box(p.q(node_id)), p.page.evaluate(CARET)
        p.shot(f'edge-{where}')
        check(f'{label}_{where}_visible_while_typing', inside_screen(p, b) and caret['clear'], (b, caret))
        p.page.keyboard.press('Escape')
        p.wait(600)


def visible_not_moved(p, label):
    """6：本來就看得到的不要動（含貼著邊、但整顆看得到）"""
    p.place(p.q('img'), 3, None)
    before = p.box(p.q('img'))
    p.edit('img')
    after = p.box(p.q('img'))
    check(f'{label}_no_pan_when_visible', abs(after['x'] - before['x']) <= 1 and abs(after['y'] - before['y']) <= 1, (before, after))


def outline_keyboard(p, label):
    """7：手機大綱打字，正在打的那一行不能在工具列或浮鈕後面"""
    p.act('toggleOutline')
    p.page.get_by_text('alpha', exact=True).filter(visible=True).first.tap()
    p.wait()
    p.page.keyboard.press('End')
    for _ in range(9):
        p.page.keyboard.press('Enter')
        p.page.keyboard.insert_text('很多列')
    p.keyboard(300)
    p.page.keyboard.insert_text('正在打的字')
    p.wait(800)
    caret = p.page.evaluate(CARET)
    p.shot('outline-short')
    check(f'{label}_short_row_clear', bool(caret) and caret['clear'] and not caret['covered'] and caret['bottom'] <= caret['vh'], caret)
    p.page.keyboard.press('Enter')
    p.page.keyboard.insert_text(LONG * 5)
    p.wait(800)
    caret = p.page.evaluate(CARET)
    p.shot('outline-long')
    check(f'{label}_long_row_caret_clear', bool(caret) and caret['clear'] and not caret['covered'] and caret['bottom'] <= caret['vh'], caret)


def landscape_image(p, label):
    """8：手機橫放加鍵盤，圖片節點打的字看得到"""
    for node_id in ('img', 'b'):
        p.page.set_viewport_size({'width': p.w, 'height': p.h})
        p.wait(900)
        p.edit(node_id)
        p.keyboard(180)
        p.page.keyboard.press('Control+a')
        p.page.keyboard.insert_text(LONG)
        p.wait(800)
        caret = p.page.evaluate(CARET)
        p.shot(f'land-{node_id}')
        check(f'{label}_{node_id}_caret_clear', bool(caret) and caret['clear'] and not caret['covered'] and caret['bottom'] <= caret['vh'], caret)
        p.page.keyboard.press('Escape')
        p.wait(600)


def emptied(p, label):
    """9：字刪光的節點看得到、點得到；存的內容還是空的"""
    p.edit('b')
    p.page.keyboard.press('Control+a')
    p.page.keyboard.press('Delete')
    p.wait()
    live = p.box(p.q('b'))
    check(f'{label}_visible_while_empty', live['width'] >= 40 and live['height'] >= 24, live)
    p.page.keyboard.press('Enter')
    p.wait(900)
    b = p.box(p.q('b'))
    p.shot('empty')
    check(f'{label}_visible_after_enter', b['width'] >= 40 and b['height'] >= 24, b)
    check(f'{label}_saved_text_still_empty', p.saved('b') == '', repr(p.saved('b')))
    p.page.mouse.click(5, p.h / 2)
    p.wait()
    x, y = b['x'] + b['width'] / 2, b['y'] + b['height'] / 2
    p.page.touchscreen.tap(x, y) if p.kind != 'pc' else p.page.mouse.click(x, y)
    p.wait()
    check(f'{label}_clickable', p.page.evaluate("s => document.querySelector(s).matches('.is-selected, .is-editing')", p.q('b')))


def double_click_word(p, label):
    """2：打字中點兩下選一個詞；還沒進打字時點兩下照舊全選"""
    target = p.box(p.q('b'))
    p.page.mouse.dblclick(target['x'] + target['width'] / 2, target['y'] + target['height'] / 2)
    p.page.wait_for_selector(p.q('b') + '.is-editing')
    check(f'{label}_first_double_click_selects_all', p.page.evaluate("getSelection().toString()") == '乙')
    p.page.keyboard.insert_text('alpha beta gamma')
    p.wait(900)
    x, y = p.page.evaluate("""() => { const t = document.querySelector('.is-editing .mind-node__text').firstChild; const r = document.createRange()
      r.setStart(t, 6); r.setEnd(t, 10); const b = r.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2] }""")
    p.page.mouse.dblclick(x, y)
    p.wait()
    p.shot('dblclick-word')
    selected = p.page.evaluate("getSelection().toString()")
    check(f'{label}_selects_one_word', selected.strip() == 'beta', repr(selected))


def summary_left_edge(p, label):
    """3：概要靠左邊緣，輸入框整個在畫面裡"""
    for x in (2, -40):
        p.place('[data-summary-node="s2"]', x, None)
        p.dblclick_event('[data-summary-node="s2"]')
        b = p.box('.summary-editor')
        p.shot(f'summary-left{x}')
        check(f'{label}_input_on_screen_at_{x}', b['x'] >= 0 and b['x'] + b['width'] <= p.w, b)
        p.page.keyboard.insert_text(LONG[:14])
        p.wait()
        b = p.box('.summary-editor')
        check(f'{label}_input_on_screen_typing_at_{x}', b['x'] >= 0 and b['x'] + b['width'] <= p.w, b)
        p.page.keyboard.press('Escape')
        p.wait()


def drawer_shadow(p, label):
    """4：收起來的側欄不露陰影；打開時照舊"""
    p.page.goto(URL + '/index.html')
    p.page.wait_for_selector('.dashboard-sidebar', state='attached')
    p.wait(900)
    shadow = "getComputedStyle(document.querySelector('.dashboard-sidebar')).boxShadow"
    p.shot('home')
    check(f'{label}_closed_no_shadow', p.page.evaluate(shadow) == 'none', p.page.evaluate(shadow))
    p.page.evaluate("document.body.classList.add('is-dashboard-drawer-open')")
    p.wait()
    check(f'{label}_open_has_shadow', p.page.evaluate(shadow) != 'none')


def version_preview(p, label):
    """5：版本預覽圖照那個版本的分支排法畫"""
    p.page.locator(p.q('a')).click()
    p.act('setStructure', 'org')
    p.act('history')
    p.page.fill('.history-save input', '組織圖版')
    p.page.click('.history-save button')
    p.wait()
    p.page.click('.history-panel button[aria-label="關閉歷史版本"]')
    p.page.locator(p.q('a')).click()
    p.act('setStructure', 'mindmap-right')
    p.act('history')
    p.page.locator('.history-list__item').filter(has_text='組織圖版').first.click()
    if not p.page.locator('.version-preview[open]').count():
        p.page.click('.history-preview__view')
    p.page.wait_for_selector('.version-preview__stage svg')
    p.wait()
    a, b = (p.box(f'.version-preview__stage g[data-node-id="{i}"]') for i in ('a1', 'a2'))
    p.shot('version-preview')
    summary = p.page.locator('[data-version-summary]').text_content()
    check(f'{label}_difference_counts_layout', '改了 1 個' in summary, summary)
    check(f'{label}_children_side_by_side', abs(a['y'] - b['y']) < 5 and abs(a['x'] - b['x']) > 20, (a, b))


RELATE = """async () => {
  const store = await import('/js/store.js')
  const doc = store.loadDocument('doc')
  doc.relations = [{ id: 'r1', fromId: 'a2', toId: 'b', label: '甲\\n乙' }]
  doc.summaries[0].text = '丙\\n丁'
  doc.root.children.find(n => n.id === 'w').text = ''
  doc.root.children.find(n => n.id === 'a').children[1].text = '尾巴換行\\n'
  store.saveDocument(doc)
  await store.flushStorage?.()
}"""
DOC = """async () => { const s = await import('/js/store.js'); const d = s.loadDocument('doc')
  const find = (n, id) => n.id === id ? n : n.children.map(c => find(c, id)).find(Boolean)
  return { b: find(d.root, 'b').text, w: find(d.root, 'w').text, a2: find(d.root, 'a2').text, summary: d.summaries[0].text, relation: d.relations[0]?.label } }"""


def reload_with(p, script):
    p.page.evaluate(script)
    p.page.reload()
    p.page.wait_for_selector(p.q('img'))
    p.wait(900)


def document(p):
    p.wait(900)
    return p.page.evaluate(DOC)


def esc_with_panels(p, label):
    """10：面板開著時打字按 Esc，先取消打字；第二下才關面板"""
    reload_with(p, RELATE)
    hidden = "document.querySelector('.history-panel').hidden"
    for name, selector, field in (('node', p.q('b'), None), ('summary', '[data-summary-node="s2"]', '.summary-editor'), ('relation', '[data-relation-label="r1"]', '.relation-editor')):
        before = document(p)
        p.act('history')
        p.dblclick_event(selector)
        p.page.keyboard.insert_text('TEMP')
        p.wait()
        p.page.keyboard.press('Escape')
        check(f'{label}_{name}_esc_cancels', document(p) == before, (before, document(p)))
        check(f'{label}_{name}_panel_stays', not p.page.evaluate(hidden))
        p.page.keyboard.press('Escape')
        p.wait()
        check(f'{label}_{name}_second_esc_closes', p.page.evaluate(hidden))
    before = document(p)
    p.edit('b')
    p.page.keyboard.insert_text('TEMP')
    p.page.evaluate("document.querySelector('.insert-menu, .more-menu').hidden = false")
    p.page.keyboard.press('Escape')
    check(f'{label}_menu_esc_cancels_typing', document(p) == before, document(p))
    p.act('toggleFocusMode')
    p.edit('b')
    p.page.keyboard.insert_text('TEMP')
    p.page.keyboard.press('Escape')
    check(f'{label}_focus_mode_esc_cancels_typing', document(p) == before, document(p))


def replace_word(p, label):
    """11：打字中雙擊選詞後打字只換那個詞；Esc 退回點兩下的那一刻"""
    p.edit('b')
    p.page.keyboard.insert_text('alpha beta gamma')
    p.wait(900)
    x, y = p.page.evaluate("""() => { const t = document.querySelector('.is-editing .mind-node__text').firstChild; const r = document.createRange()
      r.setStart(t, 6); r.setEnd(t, 10); const b = r.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2] }""")
    p.page.mouse.dblclick(x, y)
    p.wait()
    p.page.keyboard.type('ZZ')
    text = p.page.evaluate("document.querySelector('.is-editing .mind-node__text').textContent")
    check(f'{label}_only_word_replaced', text.replace('\xa0', ' ').split() == ['alpha', 'ZZ', 'gamma'], repr(text))
    p.page.keyboard.press('Escape')
    p.wait(900)
    check(f'{label}_esc_restores_all', p.saved('b') == 'alpha beta gamma', repr(p.saved('b')))


def untouched(p, label):
    """12：沒改字就離開：看得到的字都不變。空的一格存成墊著的那個字、結尾的換行收掉、標籤裡的換行拿掉，都跟線上版同一套
    （外審 5 輪的結論：這裡只要跟線上版走不同的路，存檔的時間點就會不一樣）"""
    seen = lambda d: {k: ''.join((v or '').replace('\u200b', '').split()) for k, v in d.items()}
    reload_with(p, RELATE)
    before = document(p)
    for name, node_id in (('empty', 'w'), ('newline', 'a2'), ('plain', 'b')):
        p.edit(node_id)
        p.page.keyboard.press('Enter')
        check(f'{label}_{name}_unchanged', seen(document(p)) == seen(before), (before, document(p)))
    for name, selector in (('summary', '[data-summary-node="s2"]'), ('relation', '[data-relation-label="r1"]')):
        p.dblclick_event(selector)
        p.page.evaluate("document.activeElement.blur()")
        check(f'{label}_{name}_unchanged', seen(document(p)) == seen(before), (before, document(p)))
    for _ in range(4):
        p.act('undo')
    check(f'{label}_undo_restores', document(p) == before, document(p))


def paste_undo(p, label):
    """13：手機先打字再貼上：都收下，復原一次退回打字之前（跟線上版一樣）"""
    p.edit('b')
    p.page.keyboard.insert_text('APRE')
    p.page.evaluate("""() => { const data = new DataTransfer(); data.setData('text/plain', 'PASTED')
      document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })) }""")
    p.wait()
    p.page.keyboard.press('Enter')
    check(f'{label}_committed', (p.saved('b') or '').endswith('APREPASTED'), repr(p.saved('b')))
    p.act('undo')
    check(f'{label}_undo_original', p.saved('b') == '乙', repr(p.saved('b')))


def write_failure(p, label):
    """15：排法寫不進去時，還原版本補回去的是畫面上那一套，不是磁碟上舊的"""
    p.page.locator(p.q('a')).click()
    p.act('setStructure', 'org')
    p.page.evaluate("() => { const set = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (String(k).startsWith('mindflow.gamma.')) throw new DOMException('full', 'QuotaExceededError'); return set.call(this, k, v) } }")
    p.act('setStructure', 'mindmap-right')
    p.wait()
    got = p.page.evaluate("""async () => { const root = { id: 'root', children: [{ id: 'a', children: [] }] }
      ;(await import('/js/editor/actions.js')).runAction('fillStructures', root); return root.children[0].style?.structure }""")
    check(f'{label}_current_structure', got == 'mindmap-right', got)


def padding_press(p, label):
    """16：手機按在打字框的內距上，不是搬節點的手勢"""
    p.edit('b')
    p.page.keyboard.insert_text('打到一半')
    p.wait()
    b = p.box(p.q('b'))
    cdp = p.context.new_cdp_session(p.page)
    point = {'x': b['x'] + 4, 'y': b['y'] + b['height'] / 2}
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [point]})
    p.wait(800)
    held = p.page.evaluate("Boolean(document.querySelector('.is-touch-held'))")
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
    p.wait()
    check(f'{label}_not_held', not held)


def moving_lines(p, label):
    """16：大圖剛收合完、滑動還沒走完就打字，框和線不能分家"""
    reload_with(p, """async () => { const s = await import('/js/store.js'); const d = s.loadDocument('doc')
      for (let i = 0; i < 320; i += 1) d.root.children[1].children.push({ id: `x${i}`, text: `多${i}`, children: [] })
      s.saveDocument(d); await s.flushStorage?.() }""")
    p.page.locator('#fit-button').evaluate('button => button.click()')
    p.wait(900)
    gaps = p.page.evaluate("""async () => {
      const { runAction } = await import('/js/editor/actions.js')
      const node = id => document.querySelector(`.mind-node[data-node-id="${id}"]`)
      node('a').click()
      runAction('toggleCollapse')
      window.__moving = [...document.querySelectorAll('.is-layout-moving')].map(e => e.dataset.nodeId)
      node('x0').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
      document.execCommand('insertText', false, '剛收合完就打字打很長一段')
      const read = () => [...document.querySelectorAll('.connection-path')].filter(path => path.dataset.childId === 'x0').map(path => path.getAttribute('d'))
      const first = read()
      await new Promise(done => setTimeout(done, 80))
      return [first, read(), window.__moving]
    }""")
    check(f'{label}_was_moving', 'x0' in gaps[2], gaps[2][:8])
    check(f'{label}_line_still', gaps[0] == gaps[1], gaps)


# 外審第 2 輪（astra-ui-r2）1、2、3、4、10
TAILED = """async () => { const s = await import('/js/store.js'); const d = s.loadDocument('doc')
  d.root.children.find(n => n.id === 'a').children[1].text = 'A\\n'
  d.root.children.find(n => n.id === 'w').text = ''
  s.saveDocument(d); await s.flushStorage?.() }"""
PASTE = """t => { const data = new DataTransfer(); data.setData('text/plain', t)
  document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })) }"""


def pending_autosave_keeps_newline(p, label):
    """r2-1：前一步排定的自動存檔，打開中的那一格字都還在（結尾的換行收掉，跟線上版一樣）"""
    reload_with(p, TAILED)
    p.edit('b')
    p.page.keyboard.insert_text('改過')
    p.page.keyboard.press('Enter')
    p.page.evaluate("s => document.querySelector(s).dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))", p.q('a2'))
    p.wait(1200)
    p.page.keyboard.press('Enter')
    p.wait(900)
    check(f'{label}_letters_kept', p.saved('a2').rstrip('\n') == 'A', repr(p.saved('a2')))


def paste_then_delete(p, label):
    """r2-2：貼上後刪回貼上前的樣子，收下後字還在（重開也在）"""
    # plain 是對照組：沒貼上的普通打字
    for name, pastes in (('plain', 0), ('erase', -1), ('once', 1), ('twice', 2)):
        p.page.reload()
        p.page.wait_for_selector(p.q('img'))
        p.wait(900)
        before = p.saved('b')
        p.edit('b')
        p.page.keyboard.press('End')
        p.page.keyboard.insert_text('PREQ' if pastes < 0 else 'PRE')
        for _ in range(max(0, pastes)):
            p.page.evaluate(PASTE, 'P')
            p.wait(100)
        p.wait(350)
        if pastes:
            p.page.keyboard.press('Backspace')
        p.page.keyboard.press('Enter')
        want = before + 'PRE' + 'P' * max(0, pastes - 1)
        p.wait(900)
        check(f'{label}_{name}_saved', p.saved('b') == want, (want, p.saved('b')))


def zero_width_space(p, label):
    """r2-3：自己貼進來的看不見字元一個都不少。墊著的那個跟線上版一樣留在原來的地方（拿掉的話，存檔的時間點就對不齊）"""
    for name, collapse in (('replace', None), ('caret_end', 'End'), ('caret_start', 'Home')):
        reload_with(p, TAILED)
        p.edit('w')
        if collapse:
            p.page.evaluate("end => { const s = getSelection(); end ? s.collapseToEnd() : s.collapseToStart() }", collapse == 'End')
            p.wait(200)
        if p.kind == 'pc':
            p.page.keyboard.insert_text('a\u200bb')
        else:
            p.page.evaluate(PASTE, 'a\u200bb')
        p.wait(200)
        p.page.keyboard.press('Enter')
        check(f'{label}_{name}', p.saved('w') == {'End': '\u200ba\u200bb', 'Home': 'a\u200bb\u200b', None: 'a\u200bb'}[collapse], repr(p.saved('w')))


FILL = """left => { // 把儲存空間塞到只剩 left 個字
  localStorage.removeItem('mindflow.zz.fill'); let size = 6e6, text = ''
  for (; size >= 1; size = Math.floor(size / 2)) { try { localStorage.setItem('mindflow.zz.fill', text + 'x'.repeat(size)); text += 'x'.repeat(size) } catch {} }
  localStorage.setItem('mindflow.zz.fill', text.slice(left)) }"""


def only_zero_width(p, label):
    """丙版外審 5：全選後只留一個看不見的字元，不能當成空的"""
    p.edit('b')
    p.page.keyboard.press('Control+a')
    # 電腦上的貼上是瀏覽器自己做的，假的貼上事件不會有字
    if p.kind == 'pc':
        p.page.keyboard.insert_text('\u200b')
    else:
        p.page.evaluate(PASTE, '\u200b')
    p.wait(1200)
    check(f'{label}_live', p.saved('b') == '\u200b', repr(p.saved('b')))
    p.page.keyboard.press('Enter')
    p.wait(900)
    check(f'{label}_kept', p.saved('b') == '\u200b', repr(p.saved('b')))


def zero_width_again(p, label):
    """丙版複審 5：內容本來就只有一個看不見的字元（他自己貼的），再接著打，那個字元還在；真的空的節點看起來就是打的那個字"""
    reload_with(p, """async () => { const s = await import('/js/store.js'); const d = s.loadDocument('doc')
      d.root.children.find(n => n.id === 'b').text = '\\u200b'; d.root.children.find(n => n.id === 'w').text = ''
      s.saveDocument(d); await s.flushStorage?.() }""")
    p.edit('b')
    p.page.keyboard.press('End')
    p.page.keyboard.insert_text('x')
    p.wait(1200)
    p.page.keyboard.press('Enter')
    check(f'{label}_kept', p.saved('b') == '\u200bx', repr(p.saved('b')))
    p.edit('w')
    p.page.keyboard.press('End')
    p.page.keyboard.insert_text('y')
    p.page.keyboard.press('Enter')
    check(f'{label}_seen_right', p.saved('w').replace('\u200b', '') == 'y', repr(p.saved('w')))


def zero_width_into_empty(p, label):
    """丙版複審 5：空節點裡只貼一個看不見的字元；先打字再全選改貼也一樣"""
    reload_with(p, TAILED)
    p.edit('w')
    p.page.keyboard.press('Control+a')
    if p.kind == 'pc':
        p.page.keyboard.insert_text('\u200b')
    else:
        p.page.evaluate(PASTE, '\u200b')
    p.wait(1200)
    p.page.keyboard.press('Enter')
    check(f'{label}_only', p.saved('w') == '\u200b', repr(p.saved('w')))
    reload_with(p, TAILED)
    p.edit('w')
    p.page.keyboard.press('End')
    p.page.keyboard.insert_text('打')
    p.page.keyboard.press('Control+a')
    p.page.keyboard.insert_text('a\u200bb')
    p.page.keyboard.press('Enter')
    check(f'{label}_after_typing', p.saved('w') == 'a\u200bb', repr(p.saved('w')))
    # 選到節點直接打（沒有先進打字框）、打了又刪光，都不能留下墊的那個
    reload_with(p, TAILED)
    p.page.locator(p.q('w')).click()
    p.wait(300)
    p.page.keyboard.type('zz')
    p.page.keyboard.press('Enter')
    check(f'{label}_direct', p.saved('w') == 'zz', repr(p.saved('w')))
    reload_with(p, TAILED)
    p.edit('w')
    p.page.keyboard.press('End')
    p.page.keyboard.insert_text('打')
    p.page.keyboard.press('Backspace')
    p.page.keyboard.press('Enter')
    check(f'{label}_erased', p.saved('w') in ('', '\u200b'), repr(p.saved('w')))


def zero_width_after_erase(p, label):
    """丙版複審 5：空節點先按刪除鍵、再貼進含看不見字元的字；從哪一端刪、貼幾次、復原都不會少掉他貼的"""
    put = (lambda text: p.page.keyboard.insert_text(text)) if p.kind == 'pc' else (lambda text: p.page.evaluate(PASTE, text))
    for name, keys, text in (('end', ('End', 'Backspace'), 'A\u200bB'), ('home', ('Home', 'Delete'), '\u200b'), ('both', ('End', 'Backspace', 'Home', 'Delete'), '\u200bA\u200b')):
        reload_with(p, TAILED)
        p.edit('w')
        for key in keys:
            p.page.keyboard.press(key)
        put(text)
        p.wait(1200)
        live = p.saved('w')
        p.page.keyboard.press('Enter')
        check(f'{label}_{name}', live == p.saved('w') == text, (repr(live), repr(p.saved('w'))))
    # 沒打字就離開、打了按 Esc：還是空的，再點進去打也正常
    reload_with(p, TAILED)
    for leave in ('Enter', 'Escape'):
        p.edit('w')
        if leave == 'Escape':
            p.page.keyboard.insert_text('不要了')
        p.page.keyboard.press(leave)
        p.wait(900)
        shown = p.page.evaluate("s => document.querySelector(s + ' .mind-node__text').textContent", p.q('w'))
        check(f'{label}_leave_{leave}', p.saved('w') in ('', '\u200b') and shown == '\u200b', (repr(p.saved('w')), repr(shown)))
    p.edit('w')
    p.page.keyboard.insert_text('好')
    p.page.keyboard.press('Enter')
    check(f'{label}_again', p.saved('w') == '好', repr(p.saved('w')))
    p.page.keyboard.press('Control+z')
    p.wait(300)
    check(f'{label}_undo', p.saved('w') in ('', '\u200b'), repr(p.saved('w')))


def history_write_fails(p, label):
    """丙版複審 12：內容寫好了、只有版本紀錄沒寫成，不能說成還沒存好，也不能把他關在編輯器裡"""
    p.page.evaluate("""() => { const set = Storage.prototype.setItem
      Storage.prototype.setItem = function (k, v) { if (String(k).startsWith('mindflow.history.')) throw new DOMException('full', 'QuotaExceededError'); return set.call(this, k, v) }
      for (const k of Object.keys(localStorage)) if (k.startsWith('mindflow.history.')) localStorage.removeItem(k) }""")
    p.edit('b')
    p.page.keyboard.press('Control+a')
    p.page.keyboard.insert_text('打了')
    p.wait(1500)
    p.page.keyboard.press('Escape')
    p.wait(300)
    got = p.page.evaluate("async () => window.__mindflowFlushLocal()")
    check(f'{label}_stored', got == {'ok': True} and p.saved('b') == '乙', (got, repr(p.saved('b'))))


def leave_with_drafts(p, label):
    """拆開版外審 7-2、7-3：雙擊別的 .mindflow 檔要換頁之前，框裡還沒收下的字不能丟掉"""
    ask = "async () => window.__mindflowFlushLocal()"
    p.page.locator(p.q('b')).click()
    p.act('insertChild')
    p.page.keyboard.insert_text('子')
    p.page.keyboard.press('Enter')
    p.wait()
    p.act('insertNote')
    p.page.locator('[data-note-editor]').fill('DRAFT871')
    p.act('undo'); p.act('undo')
    got = p.page.evaluate(ask)
    check(f'{label}_note_of_removed_node_stays', got == {'ok': False, 'why': 'note'}, got)
    p.act('redo'); p.act('redo')
    got = p.page.evaluate(ask)
    kept = p.page.evaluate("() => localStorage.getItem('mindflow.doc.doc').includes('DRAFT871')")
    check(f'{label}_note_saved_once_back', got == {'ok': True} and kept, (got, kept))
    p.page.locator('[data-note-editor]').fill('不要了')
    for _ in range(4):
        p.act('undo')
    p.page.locator('[data-note-close]').click()
    got = p.page.evaluate(ask)
    check(f'{label}_closed_note_does_not_trap', got == {'ok': True}, got)
    # 打了又清空、節點也復原掉：沒有東西會不見，不能擋
    p.page.locator(p.q('b')).click()
    p.act('insertChild')
    p.page.keyboard.insert_text('子')
    p.page.keyboard.press('Enter')
    p.wait()
    p.act('insertNote')
    p.page.locator('[data-note-editor]').fill('打了')
    p.page.locator('[data-note-editor]').fill('')
    p.act('undo'); p.act('undo')
    got = p.page.evaluate(ask)
    check(f'{label}_emptied_note_does_not_block', got == {'ok': True}, got)
    drafts = "() => [...document.querySelectorAll('[data-draft]')].filter(box => box.value && box.getClientRects().length).length"
    p.act('findReplace')
    p.page.locator('[data-replace-query]').fill('DRAFT871')
    shown = p.page.evaluate(drafts)
    p.page.locator('[data-find-close]').click()
    check(f'{label}_replace_text_is_a_draft', (shown, p.page.evaluate(drafts)) == (1, 0), (shown, p.page.evaluate(drafts)))
    p.act('formula')
    p.wait()
    check(f'{label}_formula_is_a_dialog', p.page.locator('dialog[open]').count() == 1)


def nearly_full(p, label):
    """丙版外審 1：空間快滿時開圖不能多寫東西，擠掉接著打的字或歷史版本"""
    p.page.goto(URL + '/index.html')
    p.page.evaluate("localStorage.removeItem('mindflow.gamma.doc')")  # 還沒用這版開過的圖
    p.page.evaluate(FILL, 900)
    used = "Object.entries(localStorage).reduce((n, [k, v]) => n + k.length + v.length, 0)"
    before = p.page.evaluate(used)
    p.page.goto(URL + '/editor.html?id=doc')
    p.page.wait_for_selector(p.q('b'))
    p.wait(1200)
    check(f'{label}_open_writes_nothing', p.page.evaluate(used) == before, (before, p.page.evaluate(used)))


def esc_when_full(p, label):
    """丙版外審 3：刪短、快照存了、空間滿了才按 Esc——原文蓋不回去，不能說存好了讓別人換頁"""
    long = '原文' * 1500
    p.edit('b')
    p.page.keyboard.press('Control+a')
    p.page.keyboard.insert_text(long)
    p.page.keyboard.press('Enter')
    p.wait(1200)
    p.edit('b')
    p.page.keyboard.press('Control+a')
    p.page.keyboard.insert_text('短')
    p.wait(1500)
    check(f'{label}_snapshot_stored', p.saved('b') == '短', repr(p.saved('b'))[:40])
    p.page.evaluate(FILL, 300)
    p.page.keyboard.press('Escape')
    p.wait(300)
    got = p.page.evaluate("async () => window.__mindflowFlushLocal()")
    check(f'{label}_not_reported_as_stored', got == {'ok': False}, got)
    p.page.evaluate("localStorage.removeItem('mindflow.zz.fill')")
    got = p.page.evaluate("async () => window.__mindflowFlushLocal()")
    check(f'{label}_stored_after_room', got == {'ok': True} and p.saved('b') == long, (got, repr(p.saved('b'))[:40]))


def undone_then_enter(p, label):
    """拆開版外審 1：刪掉一個字、已經自動存了，補回來再按 Enter：補回來的那次存檔照原來的時間，不因為 Enter 往後推"""
    for gap in (400, 600, 790):
        p.page.clock.install()
        reload_with(p, TAILED)
        whole = p.saved('b')
        p.edit('b')
        p.page.keyboard.press('End')
        p.page.clock.pause_at(p.page.evaluate('Date.now()') / 1000 + 1)
        p.page.keyboard.press('Backspace')
        p.page.clock.run_for(1000)
        check(f'{label}_{gap}_shorter_saved', p.saved('b') == whole[:-1], repr(p.saved('b')))
        p.page.keyboard.insert_text(whole[-1])
        p.page.clock.run_for(gap)
        p.page.keyboard.press('Enter')
        p.page.clock.run_for(810 - gap)
        check(f'{label}_{gap}_whole_saved', p.saved('b') == whole, repr(p.saved('b')))
        p.page.clock.resume()


def paused(p, script=TAILED):
    """假時鐘停住：之後每一步相隔幾毫秒都照考題寫的"""
    p.page.clock.install()
    reload_with(p, script)
    p.page.clock.pause_at(p.page.evaluate('Date.now()') / 1000 + 5)
    p.page.clock.run_for(5000)


def enter_does_not_push_back(p, label):
    """拆開版外審 2-1、3-1：補回來的字存好了（或空間滿、沒存成）才按 Enter，補存的那一次不能把下一段字往後推"""
    for name in ('saved', 'full'):
        paused(p)
        first = p.saved('b')
        p.edit('b')
        p.page.keyboard.press('End')
        p.page.keyboard.press('Backspace')
        p.page.clock.run_for(1000)
        p.page.keyboard.insert_text(first[-1])
        if name == 'full':
            p.page.evaluate("""() => { const set = Storage.prototype.setItem; window.__full = true
              Storage.prototype.setItem = function (k, v) { if (window.__full) throw new DOMException('full', 'QuotaExceededError'); return set.call(this, k, v) } }""")
        p.page.clock.run_for(1000)
        p.page.keyboard.press('Enter')
        p.page.clock.run_for(500)
        p.page.evaluate("() => { window.__full = false }")
        p.page.clock.run_for(100)
        p.page.evaluate("n => { const t = document.querySelector('#document-title'); t.focus(); document.execCommand('selectAll'); document.execCommand('insertText', false, n); t.blur() }", f'新的檔名 {name}')
        p.page.clock.run_for(100)
        p.edit('b')
        p.page.keyboard.press('End')
        p.page.clock.run_for(200)
        p.page.keyboard.insert_text('丙')
        p.page.clock.run_for(300)
        check(f'{label}_{name}_next_words_saved', p.saved('b') == first + '丙', repr(p.saved('b')))
        p.page.clock.resume()


def unchanged_does_not_delay(p, label):
    """拆開版外審 3-3：打開空的、結尾有換行的、概要、關聯線，沒改就離開，0.2 秒後在別格打的字，照線上版的時間存到"""
    for name, target in (('empty', p.q('w')), ('newline', p.q('a2')), ('summary', '[data-summary-node="s2"]'), ('relation', '[data-relation-label="r1"]')):
        paused(p, RELATE)
        p.dblclick_event(target)
        p.page.keyboard.press('Enter')
        p.page.clock.run_for(200)
        p.edit('b')
        p.page.keyboard.press('End')
        p.page.clock.run_for(150)
        p.page.keyboard.insert_text(f'XYZ{name}')
        p.page.clock.run_for(200)
        check(f'{label}_{name}_next_words_saved', (p.saved('b') or '').endswith(f'XYZ{name}'), repr(p.saved('b')))
        p.page.clock.resume()


def no_extra_save(p, label):
    """拆開版外審 4：沒改就離開不能多存、不能取消別人排好的、也不能被預覽擋住。每一格都要跟線上版同一刻存到同一份字"""
    now = "() => { const d = JSON.parse(localStorage.getItem('mindflow.doc.doc')); return d.root.children.find(n => n.id === 'b').text }"
    # 4-3：普通的字沒改就離開，接著把另一格刪空再按 Esc：刪空的不能被存進去
    paused(p)
    p.edit('a1')
    p.page.keyboard.press('Enter')
    p.page.clock.run_for(200)
    before = p.page.evaluate(now)
    p.edit('b')
    p.page.keyboard.press('Control+a')
    p.page.keyboard.press('Backspace')
    p.page.clock.run_for(400)
    p.page.keyboard.press('Escape')
    p.page.clock.run_for(100)
    check(f'{label}_erased_not_saved', p.page.evaluate(now) == before, repr(p.page.evaluate(now)))
    p.page.clock.resume()
    # 4-1：空節點沒改就離開，隔一下在別格打字收下，再換一格打：第二段字照線上版的時間存到
    paused(p)
    p.edit('w')
    p.page.keyboard.press('Enter')
    p.page.clock.run_for(200)
    p.edit('a1')
    p.page.keyboard.press('End')
    p.page.keyboard.insert_text('Z')
    p.page.clock.run_for(500)
    p.page.keyboard.press('Enter')
    p.page.clock.run_for(350)
    p.edit('b')
    p.page.keyboard.press('End')
    p.page.keyboard.insert_text('XYZ')
    p.page.clock.run_for(160)
    check(f'{label}_second_words_saved', p.page.evaluate(now).endswith('XYZ'), repr(p.page.evaluate(now)))
    p.page.clock.resume()
    # 4-2：拖過間距又拖回原位，接著空節點沒改就離開：後面打的字不能被預覽擋十秒
    paused(p)
    p.page.evaluate("""async () => { const { runAction } = await import('/js/editor/actions.js'); runAction('previewDocumentSpacing', 'x', { horizontal: 40 }); runAction('previewDocumentSpacing', 'x', { horizontal: 30 }) }""")
    p.page.clock.run_for(800)
    p.edit('w')
    p.page.keyboard.press('Enter')
    p.page.clock.run_for(300)
    p.edit('b')
    p.page.keyboard.press('End')
    p.page.keyboard.insert_text('PQR')
    p.page.clock.run_for(210)
    check(f'{label}_preview_does_not_block', p.page.evaluate(now).endswith('PQR'), repr(p.page.evaluate(now)))
    p.page.clock.resume()
    # 5-1：同一個空節點打過字、再刪光之後，又打開沒改就離開：下一格的字照線上版的時間存到
    paused(p)
    for typed, gap in (('', 1000), ('X', 1000), (None, 1000), ('', 200)):
        p.edit('w')
        if typed:
            p.page.keyboard.insert_text(typed)
        elif typed is None:
            p.page.keyboard.press('Control+a')
            p.page.keyboard.press('Backspace')
        p.page.keyboard.press('Enter')
        p.page.clock.run_for(gap)
    p.edit('b')
    p.page.keyboard.press('End')
    p.page.keyboard.insert_text('末')
    p.page.clock.run_for(310)
    check(f'{label}_after_erasing_again', p.page.evaluate(now).endswith('末'), repr(p.page.evaluate(now)))
    p.page.clock.resume()
    # 5-2：空節點打了又刪光、離開，接著把另一格刪空再按 Esc：刪空的不能被存進去
    paused(p)
    before = p.page.evaluate(now)
    p.edit('w')
    p.page.keyboard.press('Enter')
    p.page.clock.run_for(200)
    p.edit('w')
    p.page.keyboard.insert_text('K')
    p.page.keyboard.press('Backspace')
    p.page.keyboard.press('Enter')
    p.page.clock.run_for(200)
    p.edit('b')
    p.page.keyboard.press('Control+a')
    p.page.keyboard.press('Backspace')
    p.page.clock.run_for(200)
    p.page.keyboard.press('Escape')
    p.page.clock.run_for(200)
    check(f'{label}_erased_not_saved_again', p.page.evaluate(now) == before, repr(p.page.evaluate(now)))


def double_click_after_first_key(p, label):
    """拆開版外審 3-2：選好幾個、直接打字進去的第一個字，點兩下再按 Esc 也要留著；點兩下之後打的照線上版的時間存"""
    for how, first_key in (('esc', 'B'), ('type', 'D')):
        paused(p)
        p.page.locator(p.q('b')).click()
        p.page.keyboard.press('Control+a')
        p.page.keyboard.press(first_key)
        node_id = p.page.evaluate("() => document.querySelector('.mind-node.is-editing').dataset.nodeId")
        at = p.box(p.q(node_id) + ' .mind-node__text')
        p.page.mouse.dblclick(at['x'] + 5, at['y'] + at['height'] / 2)
        find = "id => { const d = JSON.parse(localStorage.getItem('mindflow.doc.doc')); const f = n => n.id === id ? n : n.children.map(f).find(Boolean); return f(d.root).text }"
        if how == 'esc':
            p.page.keyboard.press('Escape')
            p.page.clock.run_for(2000)
            check(f'{label}_esc_keeps_first_key', p.page.evaluate(find, node_id) == 'B', repr(p.page.evaluate(find, node_id)))
        else:
            p.page.keyboard.insert_text('C')
            p.page.clock.run_for(500)
            check(f'{label}_typed_saved', p.page.evaluate(find, node_id) == 'C', repr(p.page.evaluate(find, node_id)))
        p.page.clock.resume()


def double_click_keeps(p, label):
    """拆開版外審 2-2：打字中點兩下，之前打的先收下。接著打的照線上版的時間存；按 Esc 只退到點兩下的那一刻；選到的詞還選著"""
    p.page.clock.install()
    for how in ('type', 'esc'):
        reload_with(p, TAILED)
        first = p.saved('b')
        p.edit('b')
        p.page.keyboard.press('End')
        p.page.clock.pause_at(p.page.evaluate('Date.now()') / 1000 + 1)
        p.page.keyboard.insert_text(' beta\ngamma')
        p.page.clock.run_for(1000)
        x, y = p.page.evaluate("""() => { const t = [...document.querySelectorAll('.is-editing .mind-node__text')].flatMap(e => { const w = document.createTreeWalker(e, 4), all = []; for (let n; (n = w.nextNode());) all.push(n); return all })
          const node = t.find(n => n.data.includes('beta')); const r = document.createRange(); const at = node.data.indexOf('beta'); r.setStart(node, at); r.setEnd(node, at + 4); const b = r.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2] }""")
        p.page.mouse.dblclick(x, y)
        check(f'{label}_{how}_word_selected', p.page.evaluate("getSelection().toString()") == 'beta', repr(p.page.evaluate("getSelection().toString()")))
        p.page.clock.run_for(200)
        if how == 'type':
            p.page.keyboard.insert_text('BETA')
            p.page.clock.run_for(310)
            check(f'{label}_typed_saved', p.saved('b') == first + ' BETA\ngamma', repr(p.saved('b')))
        else:
            p.page.keyboard.press('Escape')
            p.page.clock.run_for(1500)
            check(f'{label}_esc_keeps', p.saved('b') == first + ' beta\ngamma', repr(p.saved('b')))
        p.page.clock.resume()


def double_click_whole(p, label):
    """拆開版外審 6-3：整格就一個詞時，點兩下選的是整格，連墊著的那個看不見的字一起換掉"""
    for stored in ('', '\u200b'):
        reload_with(p, "async () => { const s = await import('/js/store.js'); const d = s.loadDocument('doc'); d.root.children.find(n => n.id === 'w').text = %s; s.saveDocument(d); await s.flushStorage?.() }" % json.dumps(stored))
        p.edit('w')
        p.page.keyboard.press('End')
        p.page.keyboard.insert_text('K')
        p.wait(100)
        at = p.box('.is-editing .mind-node__text')
        p.page.mouse.dblclick(at['x'] + at['width'] / 2, at['y'] + at['height'] / 2)
        p.page.keyboard.insert_text('K')
        p.page.keyboard.press('Enter')
        p.wait(900)
        check(f'{label}_{"stored" if stored else "empty"}', p.saved('w') == 'K', repr(p.saved('w')))


def padding_drag(p, label):
    """r2-4：打字中的節點從內距按下滑到別的節點，不能搬節點"""
    shape = "async () => { const s = await import('/js/store.js'); const walk = n => [n.id, n.children.map(walk)]; return JSON.stringify(walk(s.loadDocument('doc').root)) }"
    before = p.page.evaluate(shape)
    p.edit('b')
    p.wait(600)
    a, b = p.box(p.q('a')), p.box(p.q('b'))
    cdp = p.context.new_cdp_session(p.page)
    start = (b['x'] + 4, b['y'] + b['height'] / 2)
    end = (a['x'] + a['width'] / 2, a['y'] + a['height'] / 2)
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': start[0], 'y': start[1]}]})
    for step in range(1, 9):
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': start[0] + (end[0] - start[0]) * step / 8, 'y': start[1] + (end[1] - start[1]) * step / 8}]})
        p.wait(30)
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
    p.wait(1200)
    check(f'{label}_not_moved', p.page.evaluate(shape) == before, p.page.evaluate(shape))


CASES = [(undone_then_enter, ('pc', 'phone')), (enter_does_not_push_back, ('pc',)), (unchanged_does_not_delay, ('pc',)), (no_extra_save, ('pc',)), (double_click_after_first_key, ('pc',)), (double_click_keeps, ('pc',)), (zero_width_again, ('pc', 'phone')), (zero_width_into_empty, ('pc', 'phone')), (zero_width_after_erase, ('pc', 'phone')), (history_write_fails, ('pc',)), (only_zero_width, ('pc', 'phone')), (leave_with_drafts, ('pc',)), (nearly_full, ('pc', 'phone')), (esc_when_full, ('pc',)), (pending_autosave_keeps_newline, ('pc', 'phone')), (paste_then_delete, ('phone',)), (zero_width_space, ('pc', 'phone')), (padding_drag, ('phone',)), (moving_lines, ('pc',)), (esc_with_panels, ('pc',)), (replace_word, ('pc',)), (untouched, ('pc', 'phone')), (paste_undo, ('phone',)), (write_failure, ('pc',)), (padding_press, ('phone',)), (edge_nodes, ('pc', 'phone')), (visible_not_moved, ('pc', 'phone')), (outline_keyboard, ('phone',)), (landscape_image, ('land',)),
         (emptied, ('pc', 'phone')), (double_click_word, ('pc',)), (double_click_whole, ('pc',)), (summary_left_edge, ('phone',)), (drawer_shadow, ('phone',)), (version_preview, ('pc', 'phone'))]


def main():
    server = subprocess.Popen(['node', 'tools/serve.mjs', str(PORT)], cwd=TREE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    print('server pid', server.pid, 'port', PORT)
    try:
        for _ in range(100):
            with contextlib.suppress(Exception):
                urllib.request.urlopen(URL + '/index.html', timeout=1)
                break
            time.sleep(.1)
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            for case, kinds in CASES:
                for kind in kinds:
                    label = f'{kind}_{case.__name__}'
                    if ONLY and ONLY not in label:
                        continue
                    page = Page(browser, kind)
                    try:
                        case(page, label)
                        check(f'{label}_no_page_errors', not page.errors, page.errors)
                    except Exception as error:
                        traceback.print_exc(limit=2)
                        check(label, False, str(error).split('\n')[0])
                    page.context.close()
            browser.close()
    finally:
        server.terminate()
        server.wait(10)
        print('server closed', server.pid, server.returncode is not None)
    print(f'{len(failed)} FAILED:' if failed else 'ALL PASS', ' '.join(failed))
    sys.exit(1 if failed else 0)


main()
