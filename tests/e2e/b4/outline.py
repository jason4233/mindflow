"""B4-C 大綱的真瀏覽器檢查（headless）。注音只用合成事件，真的輸入法沒有測。

用法：python tools/guard.py --timeout 600 -- python tests/e2e/b4/outline.py <網址> <截圖資料夾> <before|after> [只跑的編號...]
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
PNG = 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="%23f4a261"/></svg>'
LONG = '這是一個很長的主題文字，用來確認換行之後第二行要對齊文字而不是對齊前面的圓點。' * 3


def case(name):
    def wrap(fn):
        CASES.append((name, fn))
        return fn
    return wrap


def n(text, *children, **extra):
    return {'text': text, 'children': list(children), **extra}


TREE = lambda: n('中心主題',
                 n('行銷', n('貼文', n('週一', n('早上'))), n('廣告'), side='right'),
                 n(LONG, side='right'),
                 n('客服', n('回覆範本'), side='left'))


def open_doc(page, tree, theme='classic-blue', relations=()):
    wipe(page, BASE)
    page.evaluate("""async ([tree, theme, relations]) => {
      const model = await import('/js/editor/model.js')
      const store = await import('/js/store.js')
      const make = spec => { const { text, children, id, ...rest } = spec; const node = model.createNode(text, { ...rest, children: children.map(make) }); node.id = id || text; return node }
      const doc = model.createDefaultDoc({ title: '假資料', root: make(tree) })
      doc.id = 'b4-doc'
      doc.themeId = theme
      doc.relations = relations
      store.saveDocument(doc, { allowCreate: true })
      if (store.flushStorage && !await store.flushStorage()) throw new Error('假資料沒有寫進去')
    }""", [tree, theme, list(relations)])
    page.goto(BASE + '/editor.html?id=b4-doc')
    page.wait_for_selector('.mind-node')
    page.wait_for_timeout(400)
    page.keyboard.press('Control+o')
    page.wait_for_selector('[data-outline-row]')
    page.wait_for_timeout(200)


def text_of(page, node_id):
    return page.locator(f'[data-outline-row][data-node-id="{node_id}"] [data-outline-text]')


def ids(page):
    return page.eval_on_selector_all('[data-outline-row]', 'els => els.map(e => e.dataset.nodeId)')


def depths(page):
    return page.eval_on_selector_all('[data-outline-row]', 'els => els.map(e => +e.dataset.depth)')


def focus(page, node_id, offset=None):
    page.evaluate("""([id, offset]) => {
      const e = document.querySelector(`[data-outline-row][data-node-id="${CSS.escape(id)}"] [data-outline-text]`)
      e.focus()
      const t = e.firstChild
      getSelection().collapse(t || e, t ? Math.min(offset ?? t.length, t.length) : 0)
    }""", [node_id, offset])


def state(page):
    return page.evaluate("[document.activeElement.closest?.('[data-outline-row]')?.dataset.nodeId ?? null, document.activeElement.textContent, getSelection().anchorOffset]")


def saved(page):
    page.wait_for_timeout(800)
    return read(page, 'b4-doc')


def find(node, node_id):
    if node['id'] == node_id:
        return node
    for child in node['children']:
        hit = find(child, node_id)
        if hit:
            return hit


def clear_row(page, node_id):
    focus(page, node_id)
    page.keyboard.press('Control+a')
    page.keyboard.press('Backspace')


CONTRAST = """() => {
  const rgba = v => { const m = v.match(/[\\d.]+/g).map(Number); return [m[0], m[1], m[2], m[3] ?? 1] }
  const over = (top, base) => top.slice(0, 3).map((c, i) => c * top[3] + base[i] * (1 - top[3]))
  const lum = c => { const [r, g, b] = c.map(x => { x /= 255; return x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4 }); return .2126 * r + .7152 * g + .0722 * b }
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + .05) / (y + .05) }
  const background = element => { const chain = []; for (let e = element; e; e = e.parentElement) chain.push(rgba(getComputedStyle(e).backgroundColor))
    return chain.reverse().reduce((base, c) => over(c, base), [255, 255, 255]) }
  const out = {}
  const measure = (name, element, pseudo) => { if (!element) return; const bg = background(element); const style = getComputedStyle(element, pseudo)
    const color = rgba(pseudo ? style.backgroundColor : style.color); const value = ratio(over(color, bg), bg); out[name] = Math.min(out[name] ?? 99, Math.round(value * 100) / 100) }
  for (const row of document.querySelectorAll('[data-outline-row]')) {
    const where = (row.classList.contains('is-selected') ? '選取列' : '一般列')
    measure(where + '文字', row.querySelector('[data-outline-text]'))
    if (+row.dataset.depth > 0) measure(where + '圓點', row.querySelector('.outline-marker'), '::after')
  }
  measure('標頭小字', document.querySelector('[data-outline-count]'))
  return out
}"""


@case('B146')
def hierarchy(page):
    open_doc(page, TREE())
    style = lambda i: page.evaluate("""id => { const e = document.querySelector(`[data-node-id="${CSS.escape(id)}"].outline-row [data-outline-text]`); const s = getComputedStyle(e)
      return [parseFloat(s.fontSize), +s.fontWeight] }""", i)
    page.screenshot(path=str(OUT / f'B146-desktop-{TAG}.png'))
    root, first, deep = style('中心主題'), style('行銷'), style('週一')
    assert root[0] >= 18 and root[0] > first[0], f'中心主題不像標題 {root} {first}'
    assert first[1] >= 700 and deep[1] < 600, f'第一層沒有比較粗 {first} {deep}'
    guides = page.evaluate("""() => Object.fromEntries([...document.querySelectorAll('[data-outline-row]')].map(r => [r.dataset.nodeId, getComputedStyle(r, '::before').backgroundImage.includes('gradient') ? parseFloat(getComputedStyle(r, '::before').width) : 0]))""")
    assert guides['中心主題'] == 0 and guides['行銷'] == 0 and guides['貼文'] >= 24 and guides['早上'] >= 72, guides
    lines = page.evaluate("""id => { const e = document.querySelector(`[data-node-id="${CSS.escape(id)}"].outline-row [data-outline-text]`); const r = document.createRange(); r.selectNodeContents(e)
      const marker = e.parentElement.querySelector('.outline-marker').getBoundingClientRect()
      return { lefts: [...r.getClientRects()].map(x => Math.round(x.left)), marker: marker.right } }""", LONG)
    assert len(lines['lefts']) > 1 and len(set(lines['lefts'])) == 1 and lines['lefts'][0] > lines['marker'], lines
    themes = page.evaluate("async () => (await import('/js/editor/themes.js')).themeIds")
    worst = {}
    for theme in themes:
        open_doc(page, TREE(), theme)
        focus(page, '貼文')
        page.wait_for_timeout(100)
        for key, value in page.evaluate(CONTRAST).items():
            worst[key] = min(worst.get(key, 99), value)
    print(f'     {len(themes)} 個主題最低對比：{worst}')
    open_doc(page, TREE(), 'deep-space')
    page.screenshot(path=str(OUT / f'B146-deepspace-{TAG}.png'))
    assert all(v >= 4.5 for v in worst.values()), worst


@case('B146-phone')
def hierarchy_phone(page):
    context, phone, errors = phone_page(page)
    open_doc(phone, TREE())
    phone.screenshot(path=str(OUT / f'B146-phone-{TAG}.png'))
    assert phone.evaluate("document.querySelector('.outline-pane').scrollWidth <= document.querySelector('.outline-pane').clientWidth"), '手機大綱出現左右捲動'
    assert not errors, errors
    context.close()


def phone_page(page):
    context = page.context.browser.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True, device_scale_factor=2)
    phone = context.new_page()
    errors = []
    phone.on('pageerror', lambda e: errors.append(str(e)))
    return context, phone, errors


@case('D-048')
def backspace(page):
    open_doc(page, n('中心主題', n('甲', n('甲一'), side='right'), n('乙', side='right'), n('丙', side='right')),
             relations=[{'id': 'r1', 'fromId': '乙', 'toId': '丙', 'label': '', 'cp1': {'x': 0, 'y': -40}, 'cp2': {'x': 0, 'y': 40}, 'style': {}}])
    clear_row(page, '乙')
    assert ids(page) == ['中心主題', '甲', '甲一', '乙', '丙'], '清空那一下就把列刪了'
    page.screenshot(path=str(OUT / f'D-048-1-{TAG}.png'))
    page.keyboard.press('Backspace')
    page.wait_for_timeout(200)
    page.screenshot(path=str(OUT / f'D-048-2-{TAG}.png'))
    assert ids(page) == ['中心主題', '甲', '甲一', '丙'], ids(page)
    assert state(page) == ['甲一', '甲一', 2], state(page)
    after = saved(page)
    assert find(after['root'], '乙') is None and after['relations'] == [], after['relations']
    page.keyboard.press('Control+z')
    page.wait_for_timeout(200)
    page.screenshot(path=str(OUT / f'D-048-3-{TAG}.png'))
    assert ids(page) == ['中心主題', '甲', '甲一', '乙', '丙'] and text_of(page, '乙').text_content() == '乙', [ids(page), text_of(page, '乙').text_content()]
    assert [r['id'] for r in saved(page)['relations']] == ['r1']
    assert state(page)[0] == '乙', state(page)
    page.keyboard.press('Control+y')
    page.wait_for_timeout(200)
    assert ids(page) == ['中心主題', '甲', '甲一', '丙'], ids(page)


@case('D-048-guard')
def backspace_guard(page):
    open_doc(page, n('中心主題', n('甲', n('甲一'), side='right'), n('乙', side='right')))
    for node_id in ('甲', '中心主題'):
        clear_row(page, node_id)
        page.keyboard.press('Backspace')
        page.wait_for_timeout(150)
        assert ids(page) == ['中心主題', '甲', '甲一', '乙'], (node_id, ids(page))
        assert state(page)[0] == node_id, state(page)
    # 按住不放：刪完字不能一路把列也刪掉
    focus(page, '乙')
    for _ in range(4):
        page.keyboard.down('Backspace')
    page.keyboard.up('Backspace')
    page.wait_for_timeout(150)
    assert '乙' in ids(page) and text_of(page, '乙').text_content() == '', ids(page)


@case('UNDO')
def undo(page):
    open_doc(page, n('中心主題', n('甲', side='right'), n('乙', side='right')))
    focus(page, '乙')
    page.keyboard.press('Tab')
    page.wait_for_timeout(150)
    assert depths(page) == [0, 1, 2]
    page.keyboard.press('Control+z')
    page.wait_for_timeout(200)
    assert depths(page) == [0, 1, 1] and state(page)[0] == '乙', [depths(page), state(page)]
    page.keyboard.press('Control+Shift+Z')
    page.wait_for_timeout(200)
    assert depths(page) == [0, 1, 2], depths(page)
    # 正在打的字：Ctrl+Z 先退掉字，不退上一個動作
    focus(page, '乙')
    page.keyboard.type('X')
    page.keyboard.press('Control+z')
    page.wait_for_timeout(200)
    assert depths(page) == [0, 1, 2] and text_of(page, '乙').text_content() == '乙', [depths(page), text_of(page, '乙').text_content()]


@case('MOVE')
def move(page):
    open_doc(page, n('中心主題', n('甲', n('甲一'), side='right'), n('乙', side='right')))
    focus(page, '乙', 1)
    page.keyboard.type('X')
    page.keyboard.press('Alt+ArrowUp')
    page.wait_for_timeout(200)
    assert ids(page) == ['中心主題', '乙', '甲', '甲一'], ids(page)
    assert state(page) == ['乙', '乙X', 2], state(page)
    page.keyboard.press('Alt+ArrowUp')
    assert ids(page) == ['中心主題', '乙', '甲', '甲一']
    page.keyboard.press('Alt+ArrowDown')
    page.wait_for_timeout(200)
    assert ids(page) == ['中心主題', '甲', '甲一', '乙'] and state(page)[0] == '乙', [ids(page), state(page)]
    page.keyboard.press('Control+z')
    page.wait_for_timeout(200)
    assert ids(page) == ['中心主題', '乙', '甲', '甲一'], ids(page)


@case('ARROWS')
def arrows(page):
    open_doc(page, n('中心主題', n('上一列', side='right'), n(LONG, side='right'), n('下一列', side='right')))
    focus(page, '上一列', 1)
    page.keyboard.press('ArrowDown')
    assert state(page)[0] == LONG, state(page)
    first = state(page)[2]
    assert 0 <= first < 8, f'落點沒有對齊原本的水平位置 {first}'
    page.keyboard.press('ArrowDown')
    assert state(page)[0] == LONG and state(page)[2] > first + 10, f'長文字沒有先走行 {state(page)[0][:4]} {state(page)[2]}'
    for _ in range(12):
        if state(page)[0] != LONG:
            break
        page.keyboard.press('ArrowDown')
    assert state(page)[0] == '下一列', state(page)
    page.keyboard.press('ArrowUp')
    assert state(page)[0] == LONG and state(page)[2] > len(LONG) - 60, ('往上應落在最後一行', state(page)[2], len(LONG))
    focus(page, '上一列', 1)
    page.keyboard.press('ArrowUp')
    assert state(page)[0] == '中心主題', state(page)
    page.keyboard.press('ArrowUp')
    assert state(page)[0] == '中心主題'
    page.keyboard.press('Shift+ArrowDown')
    assert state(page)[0] == '中心主題', 'Shift+下不該跳列'


@case('IME')
def ime(page):
    open_doc(page, n('中心主題', n('甲', side='right'), n('乙', side='right'), n('丙', side='right')))
    clear_row(page, '乙')
    fire = """([key, code, flags]) => { const e = document.activeElement
      e.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))
      const out = []
      for (const extra of flags) out.push(e.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true, ...extra })))
      e.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }))
      return out }"""
    for key in ('Backspace', 'Enter', 'Tab', 'ArrowUp', 'ArrowDown'):
        # isComposing、keyCode 229、以及只有 compositionstart 沒有旗標三種
        page.evaluate(fire, [key, key, [{'isComposing': True}, {'keyCode': 229}, {}, {'altKey': True, 'isComposing': True}]])
        page.wait_for_timeout(50)
        assert ids(page) == ['中心主題', '甲', '乙', '丙'] and depths(page) == [0, 1, 1, 1] and state(page)[0] == '乙', (key, ids(page), depths(page), state(page))


@case('IME-LATE')
def ime_late(page):
    open_doc(page, n('中心主題', n('甲', side='right'), n('乙', side='right')))
    # 組字中直接切到別列：選好的字晚一步才到（compositionend），或根本不送
    for late, row, other in ((True, '甲', '乙'), (False, '乙', '甲')):
        focus(page, row)
        page.evaluate("""([other, late]) => new Promise(done => {
          const e = document.activeElement
          e.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))
          e.textContent += 'ㄓ'
          e.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }))
          document.querySelector(`[data-outline-row][data-node-id="${other}"] [data-outline-text]`).focus()
          if (!late) return done()
          setTimeout(() => {
            e.textContent = e.textContent.replace('ㄓ', '中')
            e.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }))
            e.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '中' }))
            done()
          }, 40)
        })""", [other, late])
        page.wait_for_timeout(300)
        texts = [node['text'] for node in saved(page)['root']['children']]
        assert texts == (['甲中', '乙'] if late else ['甲中', '乙ㄓ']), (late, texts)
        assert state(page)[0] == other, state(page)


@case('BIG')
def big(page):
    groups = [n(f'群{g}', *[n(f'項{g}-{i}') for i in range(19)], side='right') for g in range(50)]
    open_doc(page, n('中心主題', *groups))
    assert len(ids(page)) == 1001
    page.evaluate("""() => { window.__dom = { added: 0, removed: 0 }
      new MutationObserver(list => { for (const m of list) { for (const x of m.addedNodes) if (x.nodeType === 1 && x.matches('.outline-row')) window.__dom.added++
        for (const x of m.removedNodes) if (x.nodeType === 1 && x.matches('.outline-row')) window.__dom.removed++ } })
        .observe(document.querySelector('[data-outline-list]'), { childList: true, subtree: true }) }""")
    def counts():
        value = page.evaluate('window.__dom')
        page.evaluate('window.__dom.added = 0, window.__dom.removed = 0')
        return (value['added'], value['removed'])
    top = lambda: page.evaluate("document.querySelector('.outline-pane').scrollTop")
    page.locator('[data-node-id="項25-5"].outline-row').evaluate("e => e.scrollIntoView({ block: 'center' })")
    focus(page, '項25-5')
    page.wait_for_timeout(200)
    start = top()
    counts()
    page.keyboard.type('abc')
    assert counts() == (0, 0) and top() == start, ('打字', top(), start)
    page.keyboard.press('Tab'); page.wait_for_timeout(300)
    assert counts() == (0, 0) and abs(top() - start) < 5, ('縮排', top(), start)
    page.keyboard.press('Shift+Tab'); page.wait_for_timeout(300)
    got = counts()
    assert got[0] <= 1 and got[1] <= 1, ('退縮排', got)
    assert state(page)[0] == '項25-5' and state(page)[1] == '項25-5abc', state(page)
    page.keyboard.press('Alt+ArrowUp'); page.wait_for_timeout(300)
    got = counts()
    assert got[0] <= 2 and got[1] <= 2 and abs(top() - start) < 60, ('上移', got, top(), start)
    page.keyboard.press('Enter'); page.wait_for_timeout(300)
    got = counts()
    assert got == (1, 0) and abs(top() - start) < 60, ('Enter', got, top(), start)
    page.keyboard.press('Control+a'); page.keyboard.press('Backspace'); page.keyboard.press('Backspace'); page.wait_for_timeout(300)
    got = counts()
    assert got == (0, 1) and state(page)[0] == '項25-5' and abs(top() - start) < 60, ('刪列', got, state(page), top(), start)
    # 點的三角要先在畫面裡，游標那一列留在畫面裡或外都不能讓畫面跳
    page.locator('[data-node-id="群26"].outline-row').evaluate("e => e.scrollIntoView({ block: 'center' })")
    before = top()
    toggle(page, '群26')
    assert counts() == (0, 0) and top() == before and state(page)[0] == '項25-5', ('收合', top(), before, state(page))


@case('SPLIT')
def split(page):
    open_doc(page, n('中心主題', n('甲', side='right'), n('乙', side='right'), n('丙', side='right')))
    page.locator('.viewmode-button').click()
    page.locator('button[data-view-mode="split"]').click()
    page.wait_for_timeout(300)
    assert page.evaluate("!document.querySelector('#canvas').hidden && !document.querySelector('.outline-pane').hidden")
    clear_row(page, '乙')
    page.keyboard.press('Backspace')
    page.wait_for_timeout(300)
    assert ids(page) == ['中心主題', '甲', '丙'] and state(page) == ['甲', '甲', 1], [ids(page), state(page)]
    page.keyboard.press('Control+z')
    page.wait_for_timeout(300)
    assert ids(page) == ['中心主題', '甲', '乙', '丙'] and state(page)[0] == '乙', [ids(page), state(page)]
    page.keyboard.press('Alt+ArrowDown')
    page.wait_for_timeout(300)
    assert ids(page) == ['中心主題', '甲', '丙', '乙'] and state(page)[0] == '乙', [ids(page), state(page)]
    page.keyboard.press('ArrowUp')
    page.keyboard.type('Y')
    page.wait_for_timeout(300)
    assert state(page)[0] == '丙' and 'Y' in state(page)[1] and ids(page) == ['中心主題', '甲', '丙', '乙'], state(page)


@case('SOFT-KEY')
def soft_keyboard(page):
    # 手機軟鍵盤的退格：keydown 認不出是哪個鍵，只靠 beforeinput（合成事件，沒有真機測）
    open_doc(page, n('中心主題', n('甲', side='right'), n('乙', side='right')))
    clear_row(page, '乙')
    page.evaluate("document.activeElement.dispatchEvent(new InputEvent('beforeinput', { inputType: 'deleteContentBackward', bubbles: true, cancelable: true }))")
    page.wait_for_timeout(200)
    assert ids(page) == ['中心主題', '甲'] and state(page)[0] == '甲', [ids(page), state(page)]


def shown(page):
    return page.eval_on_selector_all('[data-outline-row]', 'els => els.filter(e => e.getClientRects().length).map(e => e.dataset.nodeId)')


def toggle(page, node_id, **kw):
    page.locator(f'[data-outline-row][data-node-id="{node_id}"] [data-outline-toggle]').click(timeout=3000, **kw)
    page.wait_for_timeout(150)


FOLD = lambda: n('中心主題', n('甲', n('甲一', n('甲一一')), n('甲二'), side='right'), n('乙', n('乙一'), side='right'), n('丙', side='right'))
ALL = ['中心主題', '甲', '甲一', '甲一一', '甲二', '乙', '乙一', '丙']


@case('B147')
def fold(page):
    open_doc(page, FOLD())
    have = page.eval_on_selector_all('[data-outline-toggle]', "els => els.map(e => e.closest('[data-outline-row]').dataset.nodeId)")
    assert have == ['甲', '甲一', '乙'], have
    page.screenshot(path=str(OUT / f'B147-1-{TAG}.png'))
    toggle(page, '甲')
    page.screenshot(path=str(OUT / f'B147-2-{TAG}.png'))
    assert shown(page) == ['中心主題', '甲', '乙', '乙一', '丙'], shown(page)
    assert find(saved(page)['root'], '甲')['collapsed'] is True
    page.keyboard.press('Control+z')
    page.wait_for_timeout(200)
    assert shown(page) == ALL and find(saved(page)['root'], '甲')['collapsed'] is False, shown(page)
    toggle(page, '甲', modifiers=['Alt'])
    tree = saved(page)['root']
    assert [find(tree, i)['collapsed'] for i in ('甲', '甲一', '乙')] == [True, True, False]
    toggle(page, '甲')
    assert shown(page) == ['中心主題', '甲', '甲一', '甲二', '乙', '乙一', '丙'], shown(page)
    toggle(page, '甲')
    toggle(page, '甲', modifiers=['Alt'])
    assert shown(page) == ALL, shown(page)
    page.keyboard.press('Control+z')
    page.wait_for_timeout(200)
    assert shown(page) == ['中心主題', '甲', '乙', '乙一', '丙'], ('整枝展開一次復原', shown(page))


@case('B147-all')
def fold_all(page):
    open_doc(page, FOLD())
    page.get_by_role('button', name='全部收起').click(timeout=3000)
    page.wait_for_timeout(150)
    page.screenshot(path=str(OUT / f'B147-all-{TAG}.png'))
    assert shown(page) == ['中心主題', '甲', '乙', '丙'], shown(page)
    page.keyboard.press('Control+z')
    page.wait_for_timeout(200)
    assert shown(page) == ALL, shown(page)
    open_doc(page, {**FOLD(), 'collapsed': True})
    assert shown(page) == ['中心主題'], shown(page)
    page.get_by_role('button', name='全部展開').click(timeout=3000)
    page.wait_for_timeout(150)
    assert shown(page) == ALL, shown(page)
    page.keyboard.press('Control+z')
    page.wait_for_timeout(200)
    assert shown(page) == ['中心主題'], shown(page)


@case('B147-center')
def fold_center(page):
    island = lambda **extra: n('獨立', n('獨一', n('獨一一')), icons=['__floating__:900,900'], **extra)
    tree = lambda **extra: n('中心主題', n('甲', n('甲一'), side='right'), island(**extra.get('island', {})), **extra.get('root', {}))
    triangles = lambda: page.eval_on_selector_all('[data-outline-toggle]', "els => els.map(e => e.closest('[data-outline-row]').dataset.nodeId)")
    flags = lambda: [find(saved(page)['root'], i)['collapsed'] for i in ('中心主題', '獨立', '甲', '獨一')]
    open_doc(page, tree())
    assert triangles() == ['甲', '獨一'], triangles()
    page.get_by_role('button', name='全部收起').click(timeout=3000)
    page.wait_for_timeout(150)
    assert flags() == [False, False, True, True], flags()
    assert shown(page) == ['中心主題', '甲', '獨立', '獨一'], shown(page)
    toggle(page, '甲', modifiers=['Alt'])
    assert flags()[:2] == [False, False], flags()
    # 本來就收著（在心智圖收的）：給三角讓人展開，展開後三角拿掉
    open_doc(page, tree(root={'collapsed': True}, island={'collapsed': True}))
    assert triangles() == ['中心主題', '甲', '獨立', '獨一'] and shown(page) == ['中心主題', '獨立'], (triangles(), shown(page))
    page.screenshot(path=str(OUT / f'B147-center-{TAG}.png'))
    toggle(page, '中心主題')
    toggle(page, '獨立', modifiers=['Alt'])
    assert triangles() == ['甲', '獨一'] and flags()[:2] == [False, False], (triangles(), flags())


@case('B147-caret')
def fold_caret(page):
    open_doc(page, FOLD())
    focus(page, '甲一一')
    page.keyboard.type('X')
    toggle(page, '甲')
    assert state(page) == ['甲', '甲', 1], state(page)
    assert find(saved(page)['root'], '甲一一')['text'] == '甲一一X'
    page.keyboard.press('Control+z')
    page.wait_for_timeout(200)
    assert shown(page) == ALL and text_of(page, '甲一一').text_content() == '甲一一X', ('一次復原只退收合', shown(page))
    # 收別枝：游標留在原地
    focus(page, '丙', 0)
    toggle(page, '乙')
    assert state(page)[0] == '丙' and state(page)[2] == 0, state(page)
    # 組字中收合：留在框裡的注音照留，存的跟畫面一樣（合成事件）
    focus(page, '甲二')
    page.evaluate("document.activeElement.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))")
    page.keyboard.type('ㄅ')
    page.evaluate("""() => { const e = document.activeElement
      e.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: 'ㄅ' })) }""")
    toggle(page, '甲')
    kept = find(saved(page)['root'], '甲二')['text']
    assert state(page)[0] == '甲' and kept == '甲二ㄅ' == text_of(page, '甲二').text_content(), (state(page), kept, text_of(page, '甲二').text_content())
    # 上下鍵、退格不會走進收起來的列
    focus(page, '甲')
    page.keyboard.press('ArrowDown')
    assert state(page)[0] == '乙', state(page)
    page.keyboard.press('ArrowUp')
    assert state(page)[0] == '甲', state(page)
    # 收著的中心主題按 Enter：新列要看得到
    open_doc(page, {**FOLD(), 'collapsed': True})
    focus(page, '中心主題')
    page.keyboard.press('Enter')
    page.wait_for_timeout(200)
    assert state(page)[1] == '新主題' and state(page)[0] in shown(page), (state(page), shown(page))


@case('B147-split')
def fold_split(page):
    open_doc(page, FOLD())
    page.locator('.viewmode-button').click()
    page.locator('button[data-view-mode="split"]').click()
    page.wait_for_timeout(400)
    toggle(page, '甲')
    assert page.locator('.mind-node[data-node-id="甲一"]').count() == 0, '心智圖沒跟著收'
    # 在心智圖那邊展開、收合，大綱跟著（游標停在大綱某一列時也要）
    for expect in (True, False):
        focus(page, '丙')
        page.evaluate("""() => { const c = document.querySelector('.collapse-control[data-node-id="甲"]') || document.querySelector('.mind-node[data-node-id="甲"] .collapse-control'); c.click() }""")
        page.wait_for_timeout(200)
        assert ('甲一' in shown(page)) is expect, (expect, shown(page))


@case('B147-extras')
def extras(page):
    open_doc(page, n('中心主題', n('甲', side='right'), n('圖', side='right', image={'src': PNG, 'w': 40, 'h': 30}), n('記', side='right', notes='備忘'),
                     n('連', side='right', link='https://example.com'), n('標', side='right', icons=['priority:1'])))
    for node_id, label in (('圖', '圖片'), ('記', '備註'), ('連', '連結'), ('標', '圖示')):
        clear_row(page, node_id)
        page.keyboard.press('Backspace')
        page.wait_for_timeout(100)
        assert node_id in ids(page), f'{label}列被刪了'
        tag = page.locator(f'[data-node-id="{node_id}"].outline-row .outline-extras')
        assert tag.is_visible() and label in tag.text_content(), label
    page.screenshot(path=str(OUT / f'B147-extras-{TAG}.png'))
    focus(page, '圖')
    page.keyboard.type('有字')
    assert not page.locator('[data-node-id="圖"].outline-row .outline-extras').is_visible(), '有字了還顯示'
    assert find(saved(page)['root'], '圖')['image']['src'] == PNG


@case('B147-phone')
def fold_phone(page):
    context, phone, errors = phone_page(page)
    open_doc(phone, FOLD())
    phone.screenshot(path=str(OUT / f'B147-phone-1-{TAG}.png'))
    problems = phone.evaluate("""() => { const out = []; const rows = [...document.querySelectorAll('[data-outline-row]')]
      const toggles = [...document.querySelectorAll('[data-outline-toggle]')]
      if (!toggles.length) out.push('沒有三角')
      for (const t of toggles) { const r = t.getBoundingClientRect(); const own = t.closest('[data-outline-row]')
        if (r.width < 44 || r.height < 44) out.push(`${own.dataset.nodeId} ${r.width}x${r.height}`)
        for (const x of [r.left + 1, r.right - 1]) for (const y of [r.top + 1, r.bottom - 1]) if (document.elementFromPoint(x, y) !== t) out.push(`${own.dataset.nodeId} 角落點不到`)
        for (const row of rows) { if (row === own) continue; const b = row.getBoundingClientRect(); if (b.top < r.bottom && r.top < b.bottom) out.push(`${own.dataset.nodeId} 壓到 ${row.dataset.nodeId}`) } }
      for (const b of document.querySelectorAll('[data-outline-all]')) { const r = b.getBoundingClientRect(); if (r.width < 44 || r.height < 44 || r.right > innerWidth) out.push(`按鈕 ${r.width}x${r.height}`) }
      return out }""")
    assert not problems, problems
    phone.locator('[data-node-id="甲"].outline-row [data-outline-toggle]').tap()
    phone.wait_for_timeout(200)
    phone.screenshot(path=str(OUT / f'B147-phone-2-{TAG}.png'))
    assert shown(phone) == ['中心主題', '甲', '乙', '乙一', '丙'], shown(phone)
    assert phone.evaluate("!document.activeElement.closest?.('[data-outline-row]')"), '點三角不該叫出鍵盤'
    text_of(phone, '丙').tap()
    phone.locator('[data-node-id="乙"].outline-row [data-outline-toggle]').tap()
    phone.wait_for_timeout(200)
    assert state(phone)[0] == '丙', ('點三角游標要留著', state(phone))
    assert not errors, errors
    context.close()


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(headless=True)
    failed = []
    for name, fn in CASES:
        if ONLY and name not in ONLY:
            continue
        context = browser.new_context(viewport={'width': 1440, 'height': 900})
        page = context.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        try:
            fn(page)
            assert not errors, errors
            print(f'PASS {name}')
        except Exception as error:
            failed.append(name)
            print(f'FAIL {name}: {str(error)[:400] or traceback.format_exc()[-600:]}')
        context.close()
    browser.close()
    print(f'{len([c for c in CASES if not ONLY or c[0] in ONLY]) - len(failed)} passed, {len(failed)} failed')
    sys.exit(1 if failed else 0)
