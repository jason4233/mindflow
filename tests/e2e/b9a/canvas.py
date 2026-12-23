"""B9a：畫布動畫和拖曳。
用法：python tools/guard.py --browsers 1 --timeout 900 -- python -u <樹>/tests/e2e/b9a/canvas.py <要測的樹> <before|after> [名稱片段,...]
自己開靜態伺服器（埠 MF_PORT，預設 20250）、自己關。全部假資料。有任何一條失敗就回傳非零。"""
import base64, contextlib, json, os, struct, subprocess, sys, time, traceback, urllib.request, zlib
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
TREE = Path(sys.argv[1]).resolve()
LABEL = sys.argv[2]
ONLY = [s for s in (sys.argv[3] if len(sys.argv) > 3 else '').split(',') if s]
PORT = int(os.environ.get('MF_PORT', 20250))
BASE = f'http://127.0.0.1:{PORT}'
P = next(p for p in Path(__file__).resolve().parents if (p / 'briefs').is_dir())
EV = P / 'evidence' / 'b9a' / 'shots'
CASES = []


def case(fn):
    CASES.append(fn)
    return fn


def expect(cond, message):
    if not cond:
        raise AssertionError(message)


def png(w=160, h=100, rgb=(80, 140, 220)):
    raw = b''.join(b'\x00' + bytes(rgb) * w for _ in range(h))
    def chunk(t, d):
        return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    data = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b'')
    return 'data:image/png;base64,' + base64.b64encode(data).decode()


def node(id, text, children=(), **extra):
    return {'id': id, 'text': text, 'children': list(children), 'collapsed': False, 'side': None, 'style': {},
            'richText': None, 'notes': None, 'link': None, 'icons': [], 'image': None, **extra}


def make_doc(layout='mindmap-both', root=None, theme='classic-blue'):
    root = root or node('root', '中心主題', [
        node('a', '分支甲', [node('a1', '甲一'), node('a2', '甲二', [node('a21', '最外層')]), node('a3', '甲三')], side='right'),
        node('b', '分支乙', [node('b1', '有圖片', image={'src': png(), 'w': 160, 'h': 100}), node('b2', '乙二')], side='right'),
        node('c', '分支丙', [node('c1', '丙一'), node('c2', '丙二'), node('c3', '丙三')], side='left'),
        node('d', '分支丁', side='left')])
    return {'id': 'd1', 'title': '假資料', 'createdAt': '2026-01-01T00:00:00Z', 'updatedAt': '2026-01-01T00:00:00Z', 'root': root,
            'layout': layout, 'themeId': theme, 'relations': [], 'summaries': [],
            'canvas': {'background': '#f4f7fb', 'watermark': {'enabled': False}, 'spacingH': 30, 'spacingV': 30}}


def big_doc(count=30):
    return make_doc(root=node('root', '中心主題', [
        node(f'n{i}', f'分支 {i}', [node(f'n{i}-{j}', f'子節點 {i}-{j}') for j in range(6)], side='left' if i % 2 else 'right')
        for i in range(count)]))


class S:
    def __init__(self, browser, name, doc=None, phone=False, theme='light', motion=None):
        size = {'width': 390, 'height': 844} if phone else {'width': 1280, 'height': 800}
        self.name, self.phone, self.theme = name, phone, theme
        self.context = browser.new_context(viewport=size, locale='zh-TW', has_touch=phone, is_mobile=phone, color_scheme=theme,
                                           reduced_motion=motion)
        self.page = page = self.context.new_page()
        page.set_default_timeout(5000)
        self.errors = []
        page.on('pageerror', lambda e: self.errors.append(str(e)))
        page.goto(BASE + '/css/base.css')
        page.evaluate('([t, d]) => { localStorage.setItem("mindflow.ui-theme", t); localStorage.setItem("mindflow.doc.d1", d) }',
                      [theme, json.dumps(doc or make_doc(), ensure_ascii=False)])
        page.goto(BASE + '/editor.html?id=d1')
        page.wait_for_selector('.nodes-layer .mind-node')
        page.wait_for_timeout(700)
        self.cdp = self.context.new_cdp_session(page)

    def wait(self, ms=450):
        self.page.wait_for_timeout(ms)

    def q(self, id):
        return f'.nodes-layer .mind-node[data-node-id="{id}"]'

    def box(self, id):
        return self.page.locator(self.q(id)).bounding_box()

    def c(self, id):
        b = self.box(id)
        return b['x'] + b['width'] / 2, b['y'] + b['height'] / 2

    def click(self, id):
        b = self.box(id)
        x, y = b['x'] + 6, b['y'] + b['height'] / 2
        if self.phone:
            self.page.touchscreen.tap(x, y)
        else:
            self.page.mouse.click(x, y)
        self.wait(250)

    def act(self, name, *args):
        return self.page.evaluate("async ([n, a]) => (await import('/js/editor/actions.js')).runAction(n, ...a)", [name, list(args)])

    def touch(self, type, points):
        self.cdp.send('Input.dispatchTouchEvent', {'type': type, 'touchPoints': [{'x': x, 'y': y, 'id': i} for i, (x, y) in enumerate(points)]})

    def kids(self, id):
        self.wait(700)
        return self.page.evaluate("""id => { const find = n => n.id === id ? n : (n.children || []).map(find).find(Boolean)
          return find(JSON.parse(localStorage.getItem('mindflow.doc.d1')).root).children.map(c => c.id) }""", id)

    def view(self):
        return self.page.evaluate("() => { const m = new DOMMatrix(document.querySelector('#world').style.transform); return [m.e, m.f, m.a] }")

    def visible(self):
        """畫布裡看得到的節點編號。"""
        return self.page.evaluate("""() => { const c = document.querySelector('#canvas').getBoundingClientRect()
          return [...document.querySelectorAll('.nodes-layer .mind-node')].filter(e => { const r = e.getBoundingClientRect()
            return r.right > c.left + 8 && r.left < c.right - 8 && r.bottom > c.top + 8 && r.top < c.bottom - 8 }).map(e => e.dataset.nodeId) }""")

    def shot(self, tag):
        EV.mkdir(parents=True, exist_ok=True)
        self.page.screenshot(path=str(EV / f'{self.name}-{tag}-{self.theme}-{LABEL}.png'))

    def close(self):
        errors = self.errors
        self.context.close()
        expect(not errors, f'頁面錯誤 {errors[:3]}')


# 在頁面裡逐格看：每一條線的兩端是不是貼在節點上、原本就有的線有沒有變淡
RECORD = """async ([action, args, frames]) => {
  const actions = await import('/js/editor/actions.js')
  const layer = document.querySelector('#connections-layer'), nodes = document.querySelector('#nodes-layer')
  const paths = () => [...layer.querySelectorAll(':scope > .connection-path')]
  const before = new Set(paths().map(p => p.dataset.childId))
  const ids = () => new Map([...nodes.querySelectorAll('.mind-node')].map(e => [e.dataset.nodeId, e]))
  const out = []
  const sample = () => {
    const map = ids()
    const rects = [...map.values()].map(e => [e.offsetLeft, e.offsetTop, e.offsetWidth, e.offsetHeight])
    const off = (pt, r) => Math.hypot(Math.max(r[0] - pt.x, 0, pt.x - r[0] - r[2]), Math.max(r[1] - pt.y, 0, pt.y - r[1] - r[3]))
    let dim = 0, loose = 0, fresh = 1, missing = 0
    const now = new Set()
    for (const path of paths()) {
      const id = path.dataset.childId; now.add(id)
      const opacity = +getComputedStyle(path).opacity
      if (before.has(id)) { if (opacity < .99) dim++ } else fresh = Math.min(fresh, opacity)
      const child = map.get(id); if (!child) { missing++; continue }
      // CSS 過渡中的 d 要讀計算後的值
      const css = getComputedStyle(path).d
      const probe = document.createElementNS('http://www.w3.org/2000/svg', 'path')
      probe.setAttribute('d', css && css !== 'none' ? css.slice(6, -2) : path.getAttribute('d'))
      const start = probe.getPointAtLength(0), end = probe.getPointAtLength(probe.getTotalLength())
      const c = [child.offsetLeft, child.offsetTop, child.offsetWidth, child.offsetHeight]
      if (off(end, c) > 2.5 || Math.min(...rects.map(r => off(start, r))) > 2.5) loose++
    }
    const gone = [...before].filter(id => !now.has(id)).length
    const ghosts = [...layer.querySelectorAll('.connection-leaving')]
    out.push({ dim, loose, fresh, missing, gone, ghosts: ghosts.length, ghost: ghosts.length ? +getComputedStyle(ghosts[0]).opacity : null,
      at: [...map].map(([id, e]) => id + ':' + e.offsetLeft + ',' + e.offsetTop).join(';') })
  }
  await new Promise(done => {
    actions.runAction(action, ...args)
    let n = 0
    const tick = () => { setTimeout(() => { sample(); if (++n < frames) requestAnimationFrame(tick); else done() }, 0) }
    requestAnimationFrame(tick)
  })
  return out
}"""


def record(s, action, *args, frames=34):
    return s.page.evaluate(RECORD, [action, list(args), frames])


def smooth(rows, label, moved=True):
    expect(max(r['dim'] for r in rows) == 0, f'{label}：原本就有的線有 {max(r["dim"] for r in rows)} 條變淡／消失')
    expect(max(r['loose'] for r in rows) == 0, f'{label}：有 {max(r["loose"] for r in rows)} 條線沒貼著節點')
    if moved:
        expect(rows[0]['at'] != rows[-1]['at'], f'{label}：沒有動畫（第一格就到位）')


@case
def lines_stay(browser):
    s = S(browser, 'lines')
    s.click('a1')
    rows = record(s, 'insertAfter')
    smooth(rows, '新增同級')
    expect(rows[0]['fresh'] < .7 and rows[-1]['fresh'] > .99, f'新線沒有淡入 {rows[0]["fresh"]}→{rows[-1]["fresh"]}')
    s.page.keyboard.press('Escape'); s.wait()
    rows = record(s, 'undo')
    smooth(rows, '復原')
    expect(rows[0]['ghosts'] == 1 and rows[0]['ghost'] > .3 and rows[-1]['ghosts'] == 0, f'刪掉的線沒有淡出 {rows[0]["ghosts"]} {rows[0]["ghost"]}')
    smooth(record(s, 'redo'), '重做')
    s.click('a2')
    rows = record(s, 'toggleCollapse')
    smooth(rows, '收合', moved=False)
    s.click('a')
    smooth(record(s, 'toggleCollapse'), '收合整支')
    smooth(record(s, 'toggleCollapse'), '展開整支')
    for layout in ['org', 'fishbone', 'timeline-h', 'timeline-v', 'tree-right', 'mindmap-left', 'mindmap-right', 'mindmap-both']:
        smooth(record(s, 'setLayout', layout), f'換版型 {layout}')
    s.close()


@case
def lines_delete_and_rapid(browser):
    s = S(browser, 'rapid')
    s.click('a1')
    s.page.keyboard.press('Delete')
    s.wait(60)
    s.shot('del-60ms')
    s.wait()
    for _ in range(4):
        s.page.keyboard.press('Control+z'); s.wait(50); s.page.keyboard.press('Control+y'); s.wait(50)
    s.page.keyboard.press('Control+z'); s.wait(600)
    left = s.page.evaluate("() => [document.querySelectorAll('.connection-leaving, .is-entering, .is-layout-moving').length, document.querySelectorAll('.connection-path').length, document.querySelectorAll('.nodes-layer .mind-node').length]")
    expect(left[0] == 0 and left[1] == left[2] - 1, f'連按後殘留 {left}')
    s.click('a'); s.page.keyboard.press('Control+/'); s.wait(60); s.shot('collapse-60ms'); s.wait()
    s.close()


@case
def reduced_motion(browser):
    s = S(browser, 'reduce', motion='reduce')
    s.click('a1')
    rows = record(s, 'insertAfter', frames=8)
    expect(rows[0]['at'] == rows[-1]['at'] and rows[0]['fresh'] > .99 and rows[0]['ghosts'] == 0, f'減少動畫時沒有直接到位 {rows[0]["fresh"]}')
    s.close()


ACROSS = {'org', 'fishbone', 'timeline-h'}


def gap_points(s, layout, ids):
    """回傳畫面順序的兩個同級之間、最前面之前、最後面之後的點。"""
    boxes = {i: s.box(i) for i in ids}
    across = layout in ACROSS
    k, l, ck, cl = ('x', 'width', 'y', 'height') if across else ('y', 'height', 'x', 'width')
    order = sorted(ids, key=lambda i: boxes[i][k])
    def point(along, *who):
        lo = min(boxes[i][ck] for i in who); hi = max(boxes[i][ck] + boxes[i][cl] for i in who)
        cross = (lo + hi) / 2 if not across else boxes[who[0]][ck] + boxes[who[0]][cl] / 2
        return (along, cross) if across else (cross, along)
    first, second, last = order[0], order[1], order[-1]
    return order, {
        'between': point((boxes[first][k] + boxes[first][l] + boxes[second][k]) / 2, first, second),
        'before': point(boxes[first][k] - 18, first),
        'after': point(boxes[last][k] + boxes[last][l] + 18, last),
    }


def drag(s, source, to, tag=None):
    s.wait(100)
    x, y = s.c(source)
    if s.phone:
        s.touch('touchStart', [(x, y)]); s.wait(650)
        for i in range(1, 9):
            s.touch('touchMove', [(x + (to[0] - x) * i / 8, y + (to[1] - y) * i / 8)])
        s.wait(120)
    else:
        s.page.mouse.move(x, y); s.page.mouse.down(); s.page.mouse.move(*to, steps=10); s.wait(120)
    state = s.page.evaluate("""() => ({ line: !document.querySelector('#drop-indicator').hidden, parent: document.querySelector('.is-drop-parent')?.dataset.nodeId || null,
      hint: document.querySelector('.drop-hint')?.textContent || '' })""")
    if tag:
        s.shot(tag)
    if s.phone:
        s.touch('touchEnd', [])
    else:
        s.page.mouse.up()
    s.wait()
    return state


def moved_order(order_ids, data, source, where):
    """畫面上插到 where 之後，資料順序應該是什麼。"""
    visual = [i for i in order_ids if i != source]
    reverse = [i for i in data if i in order_ids] != order_ids
    index = {'before': 0, 'between': 1, 'after': len(visual)}[where]
    visual.insert(index, source)
    return visual[::-1] if reverse else visual


def gap_case(browser, layout, phone=False, theme='light'):
    s = S(browser, f'gap-{"ph-" if phone else ""}{layout}', make_doc(layout, node('root', '中心', [
        node('p', '上級', [node('x1', '甲一'), node('x2', '甲二', [node('x21', '外')]), node('x3', '甲三'), node('x4', '甲四')], side='right')])),
        phone=phone, theme=theme)
    if phone:
        s.page.click('#fit-button') if s.page.locator('#fit-button').is_visible() else None
        s.wait()
    ids = ['x1', 'x2', 'x3', 'x4']
    problems = []
    # 把「畫面上離插入點最遠」的那一個拿去插，免得插回原位
    for where in ['between', 'before', 'after']:
        data = s.kids('p')
        order = sorted(ids, key=lambda i: s.box(i)['x' if layout in ACROSS else 'y'])
        source = order[-1] if where in ('between', 'before') else order[0]
        rest = [i for i in ids if i != source]
        visual, points = gap_points(s, layout, rest)
        state = drag(s, source, points[where], 'between' if where == 'between' else None)
        got = s.kids('p')
        index = {'before': 0, 'between': 1, 'after': len(visual)}[where]
        new_visual = visual[:index] + [source] + visual[index:]
        now_visual = sorted(got, key=lambda i: s.box(i)['x' if layout in ACROSS else 'y']) if len(got) == 4 else got
        if not state['line'] or len(got) != 4 or now_visual != new_visual:
            problems.append(f'{where}: 線={state["line"]} 提示={state["hint"]} 前={data} 後={got} 畫面={now_visual} 要={new_visual}')
        s.act('undo') if got != data else None
        s.wait()
    s.close()
    expect(not problems, f'{layout}: ' + ' | '.join(problems))


for _layout in ['mindmap-right', 'mindmap-left', 'org', 'fishbone', 'timeline-h', 'timeline-v', 'tree-right']:
    def _make(layout):
        def run(browser):
            gap_case(browser, layout)
        run.__name__ = f'gap_{layout}'
        return run
    case(_make(_layout))


@case
def gap_root_both_sides(browser):
    s = S(browser, 'gap-root')
    a, b = s.box('a'), s.box('b')
    state = drag(s, 'd', ((a['x'] + a['width'] / 2), (a['y'] + a['height'] + b['y']) / 2), 'between')
    got = s.kids('root')
    expect(state['line'] and got == ['a', 'd', 'b', 'c'], f'{state} {got}')
    s.close()


@case
def gap_dark(browser):
    gap_case(browser, 'mindmap-right', theme='dark')


@case
def gap_phone(browser):
    gap_case(browser, 'mindmap-right', phone=True)


@case
def gap_phone_org_dark(browser):
    gap_case(browser, 'org', phone=True, theme='dark')


@case
def drop_onto_and_blank(browser):
    s = S(browser, 'onto')
    state = drag(s, 'a3', s.c('c1'))
    expect(state['parent'] == 'c1' and s.kids('c1') == ['a3'], f'拖到節點身上沒有變下級 {state}')
    s.act('undo'); s.wait()
    before = s.kids('a')
    state = drag(s, 'a3', (1100, 640))
    expect(not state['line'] and s.kids('a') == before, f'空白處不該搬 {state}')
    s.close()


@case
def edge_scroll(browser):
    s = S(browser, 'pan')
    root = s.box('root')['x']
    x, y = s.c('a3')
    s.page.mouse.move(x, y); s.page.mouse.down(); s.page.mouse.move(1279, 400, steps=8)
    s.wait(1500)
    moved = root - s.box('root')['x']
    s.shot('1500ms')
    expect(moved < 900, f'停 1.5 秒移了 {moved:.0f}px')
    s.wait(3500)
    inside = [i for i in s.visible()]
    s.shot('5000ms')
    expect(len(inside) >= 1, '停 5 秒後畫面全白')
    s.page.mouse.move(640, 400, steps=4); s.wait(150)
    a = s.view(); s.wait(400)
    expect(s.view() == a, '拖回中間沒有停')
    s.page.keyboard.press('Escape'); s.page.mouse.up()
    for point in [(1279, 799), (0, 0), (640, 799), (0, 400)]:
        x, y = s.c(s.visible()[0])
        s.page.mouse.move(x, y); s.page.mouse.down(); s.page.mouse.move(*point, steps=8); s.wait(5000)
        expect(s.visible(), f'拖到 {point} 畫面全白')
        s.page.keyboard.press('Escape'); s.page.mouse.up(); s.wait()
    s.close()


@case
def edge_scroll_phone(browser):
    s = S(browser, 'pan-ph', phone=True)
    x, y = s.c('a')
    s.touch('touchStart', [(x, y)]); s.wait(650)
    s.touch('touchMove', [(x + 20, y)]); s.touch('touchMove', [(389, 400)])
    s.wait(5000)
    s.shot('5000ms')
    expect(s.visible(), '手機停在邊緣 5 秒畫面全白')
    s.touch('touchEnd', []); s.close()


@case
def image_controls(browser):
    for theme in ['light', 'dark']:
        s = S(browser, 'img', theme=theme)
        count = lambda: (s.page.locator('.node-image__delete').count(), s.page.locator('.node-image__resize').count())
        expect(count() == (0, 0), f'沒選就有 {count()}')
        s.click('b1'); expect(count() == (1, 4), f'選取圖片節點沒出現 {count()}'); s.shot('selected')
        s.click('a1'); expect(count() == (0, 0), f'選別的沒消失 {count()}'); s.shot('other')
        s.click('b1'); expect(count() == (1, 4), f'再選一次 {count()}')
        s.page.mouse.click(1100, 650); s.wait(200); expect(count() == (0, 0), f'點空白沒消失 {count()}')
        s.close()


GEOMETRY = """() => Object.fromEntries([...document.querySelectorAll('.nodes-layer .mind-node')].map(e => [e.dataset.nodeId, [e.offsetLeft, e.offsetTop, e.offsetWidth, e.offsetHeight]]))"""


def overlaps(g):
    items = list(g.items())
    return [(a, b) for i, (a, p) in enumerate(items) for b, q in items[i + 1:]
            if p[0] < q[0] + q[2] - 1 and q[0] < p[0] + p[2] - 1 and p[1] < q[1] + q[3] - 1 and q[1] < p[1] + p[3] - 1]


def resize_check(s, handle, delta, grown):
    before = s.page.evaluate(GEOMETRY)
    b = s.page.locator(handle).bounding_box()
    x, y = b['x'] + b['width'] / 2, b['y'] + b['height'] / 2
    s.page.mouse.move(x, y); s.page.mouse.down(); s.page.mouse.move(x + delta[0], y + delta[1], steps=10); s.wait(300)
    during = s.page.evaluate(GEOMETRY)
    s.shot('during')
    loose = s.page.evaluate("""() => [...document.querySelectorAll('#connections-layer > .connection-path')].filter(p => {
      const e = document.querySelector(`.mind-node[data-node-id="${p.dataset.childId}"]`), pt = p.getPointAtLength(p.getTotalLength())
      return Math.hypot(Math.max(e.offsetLeft - pt.x, 0, pt.x - e.offsetLeft - e.offsetWidth), Math.max(e.offsetTop - pt.y, 0, pt.y - e.offsetTop - e.offsetHeight)) > 2.5 }).length""")
    s.page.mouse.up(); s.wait(30)
    released = s.page.evaluate(GEOMETRY)
    s.wait(500)
    after = s.page.evaluate(GEOMETRY)
    s.shot('after')
    expect(during[grown][2] > before[grown][2], f'拖的時候外框沒變大 {before[grown]} {during[grown]}')
    expect(not overlaps(during), f'拖的時候蓋到鄰居 {overlaps(during)[:4]}')
    expect(not loose, f'拖的時候 {loose} 條線沒貼著')
    jump = max(abs(a - b) for i in after for a, b in zip(during[i], after[i]))
    jump2 = max(abs(a - b) for i in after for a, b in zip(released[i], after[i]))
    expect(jump <= 2 and jump2 <= 2, f'放開又跳了 {jump}/{jump2}px')
    s.act('undo'); s.wait(600)
    back = s.page.evaluate(GEOMETRY)
    expect(back == before, f'復原一步沒回到原樣 {[i for i in back if back[i] != before[i]][:4]}')
    # Esc 取消：回到原樣
    b = s.page.locator(handle).bounding_box()
    x, y = b['x'] + b['width'] / 2, b['y'] + b['height'] / 2
    s.page.mouse.move(x, y); s.page.mouse.down(); s.page.mouse.move(x + delta[0], y + delta[1], steps=6); s.wait(200)
    s.page.keyboard.press('Escape'); s.page.mouse.up(); s.wait(600)
    expect(s.page.evaluate(GEOMETRY) == before, 'Esc 後沒回到原樣')


@case
def resize_image(browser):
    for theme in ['light', 'dark']:
        s = S(browser, 'imgsize', theme=theme)
        s.click('b1')
        resize_check(s, '.node-image__resize--se', (180, 130), 'b1')
        s.close()


@case
def resize_width(browser):
    doc = make_doc()
    doc['root']['children'][0]['children'][0]['text'] = '這是一段比較長的分支文字用來拖寬度看看換行'
    s = S(browser, 'width', doc)
    s.click('a1')
    resize_check(s, '.node-width-handle--right', (130, 0), 'a1')
    s.close()


def inside(s, ids=None):
    return s.page.evaluate("""ids => { const c = document.querySelector('#canvas').getBoundingClientRect()
      return [...document.querySelectorAll('.nodes-layer .mind-node')].filter(e => !ids || ids.includes(e.dataset.nodeId))
        .filter(e => { const r = e.getBoundingClientRect(); return r.left < c.left || r.right > c.right || r.top < c.top || r.bottom > c.bottom }).map(e => e.dataset.nodeId) }""", ids)


@case
def layout_follows(browser):
    for phone, theme in [(False, 'light'), (False, 'dark'), (True, 'light')]:
        s = S(browser, f'layout{"-ph" if phone else ""}', theme=theme, phone=phone)
        for layout in ['fishbone', 'org', 'timeline-h', 'tree-right', 'timeline-v', 'mindmap-left', 'mindmap-right']:
            s.act('setLayout', layout); s.wait(600)
            s.shot(layout)
            zoom = s.view()[2]
            expect(zoom >= .69 or not inside(s), f'{layout} 字縮太小又沒全部放進來 {zoom}')
            if not phone:
                expect(not inside(s) or zoom <= .71, f'{layout} 放得下卻有 {inside(s)[:5]} 在畫面外（zoom {zoom}）')
            expect(not inside(s, ['root']), f'{layout} 中心主題不在畫面裡')
        s.close()


@case
def layout_big_and_undo(browser):
    s = S(browser, 'layout-big', big_doc())
    s.click('root')
    s.page.mouse.move(640, 500); s.page.mouse.wheel(60, -40); s.wait(200)
    before = s.view()
    s.act('setLayout', 'fishbone'); s.wait(700)
    s.shot('fishbone')
    expect(not inside(s, ['root']) and s.view()[2] >= .69, f'大圖換版型後中心主題不在畫面 {s.view()}')
    s.act('undo'); s.wait(700)
    expect(all(abs(a - b) < 1 for a, b in zip(s.view(), before)), f'復原後畫面沒跟回來 {before} {s.view()}')
    s.act('redo'); s.wait(700)
    expect(not inside(s, ['root']), '重做後中心主題不在畫面')
    s.page.evaluate("() => 0")
    s.act('setLayout', 'org'); s.wait(600)
    s.page.mouse.wheel(3000, 2000); s.wait(200)
    s.act('setLayout', 'mindmap-right'); s.wait(700)
    expect(not inside(s, ['root']), '平移走再換版型，中心主題沒回來')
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
            picked = [fn for fn in CASES if not ONLY or any(fn.__name__.startswith(o) for o in ONLY)]
            for fn in picked:
                try:
                    fn(browser)
                    print('綠', fn.__name__)
                except Exception as e:
                    failed.append(fn.__name__)
                    print('紅', fn.__name__, str(e).split('\n')[0][:400], 'line', traceback.extract_tb(e.__traceback__)[-1].lineno)
                finally:
                    for context in browser.contexts:
                        context.close()
            browser.close()
        print(f'合計 {len(picked) - len(failed)}/{len(picked)}')
    finally:
        server.terminate()
        server.wait(10)
        print('server closed', server.pid, server.returncode is not None)
    sys.exit(1 if failed else 0)


main()
