"""第 3 批匯出／公式：真瀏覽器情境。
用法：python tests/e2e/b3/export.py <要測的樹> <before|after>
自己起、自己關 tools/serve.mjs（127.0.0.1，預設埠 18973，可用 MF_PORT 換）。截圖寫到 P/evidence/b3/。
"""
import base64, io, json, os, re, subprocess, sys, time, urllib.request
from pathlib import Path
import numpy as np
from PIL import Image
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
TREE = Path(sys.argv[1]).resolve()
LABEL = sys.argv[2]
EV = Path(__file__).resolve().parents[4] / 'evidence' / 'fallback' / 'e2e' / 'b3'
EV.mkdir(parents=True, exist_ok=True)
ONLY = sys.argv[3] if len(sys.argv) > 3 else ''
# 量秒數、長圖壓力的另外用 guard --gpu 跑；MF_SKIP 列出要跳過的
SKIP = [name for name in __import__('os').environ.get('MF_SKIP', '').split(',') if name]
PORT = int(os.environ.get('MF_PORT', 18973))
BASE = f'http://127.0.0.1:{PORT}'
CASES = []


def case(fn):
    CASES.append(fn)
    return fn


def node(id, text, children=(), **extra):
    return {'id': id, 'text': text, 'children': list(children), 'collapsed': False, 'side': None, 'style': {},
            'richText': None, 'notes': None, 'link': None, 'icons': [], 'image': None, **extra}


def png_data(color, w=120, h=80):
    image = Image.new('RGB', (w, h), color)
    image.paste((20, 20, 20), (10, 10, 50, 40))
    out = io.BytesIO()
    image.save(out, 'PNG')
    return 'data:image/png;base64,' + base64.b64encode(out.getvalue()).decode()


FORMULA = '⟦formula:%5Cfrac%7Bx%5E2%7D%7B%5Csqrt%7By%7D%7D⟧'


def everything(watermark=False):
    kids = [
        node('photo', '照片節點', side='right', image={'src': png_data((60, 140, 220)), 'w': 120, 'h': 80}),
        node('sticker', '貼紙節點', side='right', image={'src': 'assets/stickers/STICKER', 'w': 96, 'h': 96, 'kind': 'sticker'}),
        node('icons', '行銷計畫', side='right', icons=['priority:1', 'progress:50', 'flag:red', 'emoji:🔥']),
        node('formula', '面積 ' + FORMULA, side='right'),
        node('note', '有備註和連結', side='right', notes='記得帶樣品', link='https://example.com/'),
        node('fold', '收合的', [node('f1', 'x'), node('f2', 'y'), node('f3', 'z')], side='right', collapsed=True),
        node('rich', '粗體紅字', side='right', richText='<b>粗體</b><span style="color: rgb(220, 38, 38);">紅字</span>'),
    ]
    return {'id': 'd1', 'title': '什麼都有', 'createdAt': '2026-01-01T00:00:00Z', 'updatedAt': '2026-01-01T00:00:00Z',
            'root': node('root', '中心主題', kids), 'layout': 'mindmap-right', 'themeId': 'classic-blue', 'relations': [], 'summaries': [],
            'canvas': {'background': '#f5f5f5', 'watermark': {'enabled': watermark, 'text': '樣品勿轉傳', 'opacity': 30, 'size': 22}, 'spacingH': 40, 'spacingV': 40}}


class App:
    def __init__(self, browser, doc=None):
        self.ctx = browser.new_context(viewport={'width': 1440, 'height': 1000}, locale='zh-TW', accept_downloads=True)
        self.page = self.ctx.new_page()
        self.page.set_default_timeout(8000)
        self.errors = []
        self.page.on('pageerror', lambda e: self.errors.append(str(e)))
        self.page.goto(BASE + '/index.html')
        if doc:
            manifest = json.loads((TREE / 'assets/stickers/manifest.json').read_text(encoding='utf-8'))
            first = next(iter(manifest.values()))[0]['file']
            text = json.dumps(doc).replace('assets/stickers/STICKER', first)
            self.page.evaluate('v => localStorage.setItem("mindflow.doc.d1", v)', text)
            self.page.goto(BASE + '/editor.html?id=d1')
            self.page.wait_for_selector('.mind-node')
            self.w(1200)
            # 右側面板會蓋住節點
            self.page.evaluate("() => document.querySelectorAll('.sidepanel, #sidepanel, .minimap').forEach(e => e.style.display = 'none')")

    def w(self, ms=200):
        self.page.wait_for_timeout(ms)

    def js(self, code, arg=None):
        return self.page.evaluate(code, arg)

    def export(self, fmt, pdf_page=None):
        # 改之前的版本匯出完不會自己關
        self.js('() => document.querySelector("[data-export-dialog]")?.close()')
        self.page.click('#export-button')
        self.page.click(f'[data-export-format="{fmt}"]')
        if pdf_page:
            self.page.select_option('[data-export-pdf-page]', pdf_page)
        with self.page.expect_download(timeout=20000) as info:
            self.page.click('[data-export-submit]')
        download = info.value
        path = EV / f'{LABEL}-export-{download.suggested_filename}'
        download.save_as(path)
        return path

    def close(self):
        self.ctx.close()


def best_shift(screen, exported, box, origin, radius=14):
    """box＝畫面上的元素框；origin＝匯出圖上相對畫面的平移。回傳最吻合的剩餘位移與平均色差。"""
    x0, y0, x1, y1 = box
    a = np.asarray(screen.crop(box).convert('RGB'), float)
    best = None
    for dy in range(-radius, radius + 1):
        for dx in range(-radius, radius + 1):
            b = np.asarray(exported.crop((x0 + origin[0] + dx, y0 + origin[1] + dy, x1 + origin[0] + dx, y1 + origin[1] + dy)).convert('RGB'), float)
            score = np.abs(a - b).mean()
            if best is None or score < best[2]:
                best = (dx, dy, score)
    return best


@case
def png_matches_screen(browser):
    app = App(browser, everything())
    app.page.mouse.click(20, 500)
    app.w(500)
    screen = Image.open(io.BytesIO(app.page.screenshot(scale='css')))
    screen.save(EV / f'{LABEL}-screen.png')
    boxes = app.js('''() => {
      const pick = (s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r && r.width ? [Math.floor(r.left), Math.floor(r.top), Math.ceil(r.right), Math.ceil(r.bottom)] : null }
      const n = id => `.mind-node[data-node-id="${id}"]`
      return { root: pick(n('root')), 照片: pick(n('photo') + ' .node-image img'), 貼紙: pick(n('sticker') + ' .node-image img'),
        圖示列: pick(n('icons') + ' .node-icon-strip'), 公式: pick(n('formula') + ' .phasec-formula'), 備註連結: pick(n('note') + ' .node-attachment-badges'),
        收合數量: pick(n('fold') + ' .collapse-control'), 富文字: pick(n('rich') + ' .mind-node__text') } }''')
    app.page.click('#export-button')
    app.page.click('[data-export-format="png"]')
    app.page.fill('[data-export-scale]', '100')
    with app.page.expect_download(timeout=20000) as info:
        app.page.click('[data-export-submit]')
    path = EV / f'{LABEL}-export.png'
    info.value.save_as(path)
    exported = Image.open(path).convert('RGB')
    # 用中心主題對齊兩張圖
    crop = np.asarray(screen.crop(boxes['root']).convert('RGB'), float)
    arr = np.asarray(exported, float)
    h, w = crop.shape[:2]
    best = None
    for y in range(0, arr.shape[0] - h, 1):
        for x in range(0, min(arr.shape[1] - w, 400), 1):
            if abs(arr[y + h // 2, x + 6] - crop[h // 2, 6]).sum() > 30:
                continue
            score = np.abs(arr[y:y + h, x:x + w] - crop).mean()
            if best is None or score < best[2]:
                best = (x, y, score)
    origin = (best[0] - boxes['root'][0], best[1] - boxes['root'][1])
    failures = []
    for name, box in boxes.items():
        if name == 'root':
            continue
        if not box:
            failures.append(f'{name}：畫面上找不到')
            continue
        dx, dy, score = best_shift(screen, exported, box, origin)
        print(f'    {name}: 位移 ({dx},{dy}) 平均色差 {score:.1f}')
        if abs(dx) > 2 or abs(dy) > 2 or score > 30:
            failures.append(f'{name} 位移({dx},{dy}) 色差{score:.0f}')
    assert not failures, failures
    app.close()


@case
def watermark_is_exported(browser):
    app = App(browser, everything(True))
    app.page.screenshot(path=EV / f'{LABEL}-watermark-screen.png')
    with_mark = np.asarray(Image.open(app.export('png')).convert('RGB'), float)
    app.close()
    app = App(browser, everything(False))
    without = np.asarray(Image.open(app.export('png')).convert('RGB'), float)
    assert with_mark.shape == without.shape and (np.abs(with_mark - without).sum(axis=2) > 8).mean() > 0.005, '匯出圖沒有浮水印'
    app.close()


@case
def dialog_closes_and_toasts(browser):
    app = App(browser, everything())
    app.export('txt')
    app.w(300)
    assert not app.js('document.querySelector("[data-export-dialog]").open'), '匯出完視窗沒關'
    assert '已交給瀏覽器下載：什麼都有.txt' in app.js('document.body.innerText'), '沒有提示'
    app.page.click('#export-button')
    app.js('document.activeElement.blur()')
    app.page.keyboard.press('Escape')
    assert not app.js('document.querySelector("[data-export-dialog]").open'), 'Esc 關不掉'
    app.close()


@case
def pdf_downloads(browser):
    app = App(browser, everything(True))
    for page in ('a4', 'fit'):
        app.js('() => { window.open = () => { throw new Error("不該開視窗") } }')
        path = app.export('pdf', page)
        data = path.read_bytes()
        box = re.search(rb'MediaBox \[0 0 ([\d.]+) ([\d.]+)\]', data).groups()
        size = re.search(rb'/Width (\d+) /Height (\d+)', data).groups()
        print(f'    {page}: 頁面 {box[0].decode()}x{box[1].decode()} 點，圖 {size[0].decode()}x{size[1].decode()} px，{len(data) / 1048576:.2f} MB')
        assert data.startswith(b'%PDF') and len(data) < 15 * 1048576
        if page == 'a4':
            assert sorted(float(v) for v in box) == [595.28, 841.89]
        path.replace(EV / f'{LABEL}-{page}.pdf')
    app.close()


@case
def formula_survives_editing(browser):
    app = App(browser, everything())
    text = lambda: app.js('JSON.parse(localStorage.getItem("mindflow.doc.d1")).root.children[3].text')
    target = '.mind-node[data-node-id="formula"]'
    # 點節點空白處後按空白鍵＝進入編輯、游標在尾端，打一個 Z
    app.page.click(target, position={'x': 6, 'y': 6})
    app.page.keyboard.press('Space')
    app.page.keyboard.type('Z')
    app.page.keyboard.press('Enter')
    app.w(900)
    assert FORMULA in text() and text().endswith('Z'), f'打字後公式壞了：{text()!r}'
    app.page.screenshot(path=EV / f'{LABEL}-formula-after-typing.png', clip=clip(app, target))
    # Backspace 兩次：Z、整塊公式
    app.page.click(target, position={'x': 6, 'y': 6})
    app.page.keyboard.press('Space')
    app.page.keyboard.press('Backspace')
    app.page.keyboard.press('Backspace')
    app.page.keyboard.press('Enter')
    app.w(900)
    assert 'formula' not in text() and text().strip() == '面積', f'沒有整塊刪掉：{text()!r}'
    app.page.keyboard.press('Control+z')
    app.w(900)
    assert FORMULA in text(), f'復原不回來：{text()!r}'
    app.page.dblclick(f'{target} .phasec-formula')
    app.w(400)
    value = app.js('document.querySelector(".formula-dialog[open] textarea")?.value')
    assert value == r'\frac{x^2}{\sqrt{y}}', f'公式視窗內容：{value!r}'
    app.page.screenshot(path=EV / f'{LABEL}-formula-dialog.png')
    app.page.fill('.formula-dialog textarea', 'a+b')
    app.page.click('.formula-dialog .phasec-primary-button')
    app.w(900)
    assert '⟦formula:a%2Bb⟧' in text() and text().count('formula') == 1, f'改公式結果：{text()!r}'
    app.page.keyboard.press('Control+z')
    app.w(900)
    assert FORMULA in text()
    app.close()


def clip(app, selector):
    box = app.page.locator(selector).bounding_box()
    return {'x': box['x'] - 20, 'y': box['y'] - 20, 'width': box['width'] + 40, 'height': box['height'] + 40}


@case
def png_500_nodes(browser):
    doc = everything()
    doc['root']['children'] = [node(f'b{i}', f'分支 {i}', [node(f'b{i}-{j}', f'項目 {i}-{j}', icons=['priority:2']) for j in range(19)], side='right' if i % 2 else 'left') for i in range(25)]
    app = App(browser, doc)
    start = time.time()
    path = app.export('png')
    seconds = time.time() - start
    print(f'    501 節點匯出 {seconds:.2f} 秒，{Image.open(path).size}')
    assert seconds < 5
    path.unlink()
    app.close()


CHECK_INSIDE = '''async () => {
  const svg = window.__svg
  const host = document.createElement('div'); host.innerHTML = svg; document.body.append(host)
  const root = host.querySelector('svg'); const outer = root.getBoundingClientRect()
  const bad = []; const lines = {}
  for (const group of root.querySelectorAll('g[data-node-id]')) {
    const shape = group.querySelector(':scope > rect, :scope > ellipse, :scope > polygon, :scope > circle, :scope > line')
    const box = shape.getBoundingClientRect()
    const texts = [...group.querySelectorAll(':scope > text, :scope > g > text')]
    lines[group.dataset.nodeId] = texts.length
    if (box.left < outer.left - 1 || box.right > outer.right + 1 || box.top < outer.top - 1 || box.bottom > outer.bottom + 1) bad.push(group.dataset.nodeId + ' 節點超出圖')
    for (const t of texts) { const r = t.getBoundingClientRect(); if (r.left < box.left - 2 || r.right > box.right + 2) bad.push(group.dataset.nodeId + ' 文字超框 ' + Math.round(r.right - box.right)) }
  }
  host.remove()
  return { bad, lines }
}'''


def svg_of_export(app):
    """攔下匯出時交給畫布的 SVG。"""
    app.js('''() => { const make = URL.createObjectURL.bind(URL); URL.createObjectURL = blob => { if (blob.type.startsWith('image/svg')) blob.text().then(t => window.__svg = t); return make(blob) } }''')
    app.export('png').unlink()
    app.w(200)
    app.js('() => document.querySelector("[data-export-dialog]")?.close()')
    return app.js(CHECK_INSIDE)


def narrow_doc():
    doc = everything()
    doc['root']['children'] = [node('n', '一二三四五六七八九十甲乙丙丁戊己', side='right', style={'lineStyle': 'WIDTH'}), node('o', '另一個', side='right')]
    return doc


def open_narrow(browser):
    app = App(browser)
    token = app.js("async () => (await import('./js/editor/themes.js')).withNodeWidth('inherit', 80)")
    app.close()
    doc = narrow_doc()
    doc['root']['children'][0]['style']['lineStyle'] = token
    return App(browser, doc)


def screen_lines(app, id):
    return app.js('''id => { const e = document.querySelector(`.mind-node[data-node-id="${id}"] .mind-node__text`); const r = document.createRange(); r.selectNodeContents(e); return new Set([...r.getClientRects()].map(x => Math.round(x.top))).size }''', id)


@case
def narrow_node_wraps_like_screen(browser):
    app = open_narrow(browser)
    want = screen_lines(app, 'n')
    app.page.screenshot(path=EV / f'{LABEL}-narrow-screen.png')
    result = svg_of_export(app)
    app.export('png').replace(EV / f'{LABEL}-narrow.png')
    print(f'    畫面 {want} 行，匯出 {result["lines"]["n"]} 行')
    assert not result['bad'] and result['lines']['n'] == want, result
    app.close()


@case
def export_from_outline_and_presentation(browser):
    app = open_narrow(browser)
    base = svg_of_export(app)
    # 大綱模式：改字、縮排後直接匯出
    app.page.keyboard.press('Control+o')
    app.w(700)
    assert app.js('document.querySelector("#canvas").hidden'), '沒進大綱模式'
    app.page.locator('.outline-pane >> text=另一個').click()
    app.page.keyboard.press('End')
    app.page.keyboard.type('改過了而且變得很長很長很長很長')
    app.page.keyboard.press('Tab')
    app.w(700)
    result = svg_of_export(app)
    app.export('png').replace(EV / f'{LABEL}-outline.png')
    assert app.js('document.querySelector("#canvas").hidden && !document.querySelector("#canvas").getAttribute("style")?.includes("opacity")'), '匯出後大綱模式沒有復原'
    print(f'    大綱模式行數 {result["lines"]}（心智圖原本 n={base["lines"]["n"]}）')
    assert not result['bad'] and result['lines']['n'] == base['lines']['n'] and result['lines']['o'] >= 2, result
    app.close()


Image.MAX_IMAGE_PIXELS = None
server = subprocess.Popen(['node', str(TREE / 'tools/serve.mjs'), str(PORT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
print(f'server PID {server.pid} port {PORT}')
failed = 0
try:
    for _ in range(50):
        try:
            urllib.request.urlopen(BASE + '/index.html', timeout=1)
            break
        except Exception:
            time.sleep(0.1)
    with sync_playwright() as p:
        browser = p.chromium.launch()
        for fn in [c for c in CASES if ONLY in c.__name__ and c.__name__ not in SKIP]:
            try:
                fn(browser)
                print(f'PASS {fn.__name__}')
            except Exception as error:
                failed += 1
                print(f'FAIL {fn.__name__}: {str(error)[:300]}')
            for context in browser.contexts:
                context.close()
        browser.close()
finally:
    server.terminate()
    server.wait()
    print(f'server PID {server.pid} 已關閉')
print(f'{len([c for c in CASES if ONLY in c.__name__ and c.__name__ not in SKIP]) - failed}/{len([c for c in CASES if ONLY in c.__name__ and c.__name__ not in SKIP])} 通過')
sys.exit(1 if failed else 0)
