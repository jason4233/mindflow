"""第 4 批 B：看大圖（B113、D-085）和版本預覽（B310）的真瀏覽器測試。

用法：python tools/guard.py --timeout 600 -- python <樹>/tests/e2e/b4/view.py --tree <要測的樹> --shots <資料夾> --tag before|after
伺服器和收尾沿用 s1b/lab.py（自己開、自己關）；瀏覽器用固定視窗大小的 context。每一條各自開一份新資料，一條壞了不影響別條。
"""
import argparse, os, socket, sys, traceback
from pathlib import Path

with socket.socket() as probe:
    probe.bind(('127.0.0.1', 0))
    os.environ.setdefault('S1B_PORT', str(probe.getsockname()[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 's1b'))
import lab

parser = argparse.ArgumentParser()
parser.add_argument('--tree', default=str(Path(__file__).resolve().parents[3]))
parser.add_argument('--shots')
parser.add_argument('--tag', default='after')
parser.add_argument('--only')
options = parser.parse_args()

# 在頁面裡畫出假圖片，存一份含圖片和三個歷史版本的假文件
SEED = """async ({ id, big }) => {
  const store = await import('/js/store.js')
  const picture = (w, h, label, fill = '#2563eb') => {
    const c = document.createElement('canvas'); c.width = w; c.height = h
    const g = c.getContext('2d'); g.fillStyle = fill; g.fillRect(0, 0, w, h)
    g.fillStyle = '#fff'; g.font = `bold ${Math.round(h / 5)}px sans-serif`; g.fillText(label, w / 12, h / 2)
    g.fillStyle = '#f59e0b'; g.fillRect(0, 0, w / 8, h / 8)
    return c.toDataURL('image/png')
  }
  const child = (key, text, more = {}) => ({ id: key, text, children: [], ...more })
  const image = (src, w = 160, h = 100) => ({ image: { src, w, h } })
  const root = { id: 'root', text: '中心主題', children: [
    child('a', '甲', image(picture(800, 500, 'A 800x500'))),
    child('b', '乙', image('data:image/png;base64,AAAA')),
    child('c', '丙', image(picture(16, 16, 'C', '#dc2626'), 48, 36)),
    child('d', '丁', image('data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><circle cx="150" cy="100" r="90" fill="#16a34a"/></svg>'))),
    child('e', '戊', image('https://example.invalid/x.png')),
    child('f', '己', image(picture(8000, 6000, 'F 8000x6000')))
  ] }
  const layout = 'mindmap-right'
  if (big) {
    root.children = Array.from({ length: 27 }, (_, i) => child(`g${i}`, `分支 ${i}`, { children: Array.from({ length: 36 }, (_, j) => child(`g${i}-${j}`, `節點 ${i}-${j}`)) }))
    store.createDocument({ id, title: '假資料', layout, root })
    store.createDocumentSnapshot(store.loadDocument(id))
  } else {
    store.createDocument({ id, title: '假資料', layout, root })
    // 舊版：甲的字不一樣、多一個「舊節點」、少了戊和己
    const old = store.loadDocument(id)
    old.root.children[0].text = '甲（舊）'
    old.root.children = [...old.root.children.slice(0, 4), child('old', '舊節點')]
    store.createDocumentSnapshot(old, { now: '2026-12-20T02:03:00Z' })
  }
  if (store.flushStorage && !await store.flushStorage()) throw new Error('假資料沒有寫進去')
}"""

results = []


class Session:
    def __init__(self, context, errors, phone, big=False, name='doc'):
        self.phone = phone
        seed = context.new_page()
        seed.goto(f'{lab.URL}/index.html')
        seed.evaluate(SEED, {'id': name, 'big': big})
        seed.close()
        page = context.new_page()
        self.cdp = context.new_cdp_session(page)
        if phone:
            page.add_init_script(lab.PHONE)
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(f'{lab.URL}/editor.html?id={name}')
        page.wait_for_selector('.mind-node', state='attached', timeout=90000)
        page.wait_for_timeout(600)
        self.page, self.name = page, name

    def center(self, selector):
        box = self.page.locator(selector).first.bounding_box()
        return box['x'] + box['width'] / 2, box['y'] + box['height'] / 2

    def image(self, node):
        return f'[data-node-id="{node}"] .node-image img'

    def reveal(self, node):
        # 把節點移到畫面中間（手機上畫面窄，原本可能在外面）
        self.page.evaluate("id => window.dispatchEvent(new CustomEvent('mindflow:focusnode', { detail: { id } }))", node)
        self.page.wait_for_timeout(500)

    def select(self, node):
        self.page.evaluate("id => window.dispatchEvent(new CustomEvent('mindflow:contexttarget', { detail: { nodeId: id } }))", node)
        self.page.wait_for_timeout(500)

    def tap(self, x, y):
        self.cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x, 'y': y, 'id': 1}]})
        self.cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
        self.page.wait_for_timeout(80)

    def pinch(self, x, y, start, end):
        points = lambda d: [{'x': x - d, 'y': y, 'id': 1}, {'x': x + d, 'y': y, 'id': 2}]
        self.cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': points(start)})
        for step in range(1, 6):
            self.cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': points(start + (end - start) * step / 5)})
        self.cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
        self.page.wait_for_timeout(150)

    def open_image(self, node):
        self.reveal(node)
        self.page.mouse.dblclick(*self.center(self.image(node)))
        self.page.wait_for_selector('dialog.image-viewer[open]', timeout=3000)
        self.page.wait_for_timeout(250)

    def viewer(self):
        return self.page.evaluate("""() => {
          const d = document.querySelector('dialog.image-viewer')
          const img = d?.querySelector('.image-viewer__stage img')
          const r = img?.getBoundingClientRect()
          return { open: Boolean(d?.open), src: img?.getAttribute('src')?.slice(0, 40) ?? null, alt: img?.alt, message: d?.querySelector('.image-viewer__message')?.textContent ?? '',
            count: d?.querySelector('[data-viewer-count]')?.textContent, x: r?.x, y: r?.y, w: r?.width, h: r?.height, natural: img?.naturalWidth, node: d?.dataset.nodeId,
            transform: img?.style.transform }
        }""")

    def state(self):
        """正在編輯的東西：文件、存檔時間、選取、能不能復原、歷史版本。"""
        return self.page.evaluate("""async id => {
          const store = await import('/js/store.js')
          const doc = store.loadDocument(id)
          return { doc: JSON.stringify(doc.root), updatedAt: doc.updatedAt, snapshots: store.listDocumentSnapshots(id).length,
            selected: [...document.querySelectorAll('.mind-node.is-selected')].map(e => e.dataset.nodeId),
            undo: document.querySelector('#undo-button').disabled, redo: document.querySelector('#redo-button').disabled,
            text: [...document.querySelectorAll('.mind-node__text')].map(e => e.textContent).join('|') }
        }""", self.name)

    def shot(self, label):
        if options.shots:
            self.page.screenshot(path=str(Path(options.shots) / f'{label}-{options.tag}.png'))

    def open_history(self):
        self.page.keyboard.press('Shift+Alt+H')
        self.page.wait_for_selector('.history-panel:not([hidden])')
        self.page.wait_for_timeout(200)

    def seeded(self):
        # 假資料裡手動留的那一版（日期固定）
        return self.page.locator('.history-list__item', has_text='12/20')

    def open_preview(self):
        self.open_history()
        self.seeded().click()
        self.page.wait_for_selector('dialog.version-preview[open]', timeout=4000)
        self.page.wait_for_timeout(300)


# ── 看大圖 ──

def viewer_open_and_text(s):
    s.reveal('a')
    s.shot('B113-desktop-canvas')
    s.page.mouse.dblclick(*s.center(s.image('a')))
    s.page.wait_for_timeout(600)
    s.shot('B113-desktop-dblclick-image')
    v = s.viewer()
    editing = s.page.locator('.mind-node.is-editing').count()
    assert v['open'] and editing == 0, f'雙擊圖片：看圖={v["open"]}，進入編輯={editing}'
    s.page.keyboard.press('Escape')
    assert not s.viewer()['open'], 'Esc 沒關掉'
    s.page.mouse.dblclick(*s.center('[data-node-id="a"] .mind-node__text'))
    s.page.wait_for_timeout(300)
    assert s.page.locator('[data-node-id="a"].is-editing').count() == 1 and not s.viewer()['open'], '雙擊文字應該進入編輯'


def viewer_keeps_typing(s):
    s.reveal('a')
    s.page.mouse.dblclick(*s.center('[data-node-id="a"] .mind-node__text'))
    s.page.wait_for_timeout(200)
    s.page.keyboard.type('打到一半')
    s.page.mouse.dblclick(*s.center(s.image('a')))
    s.page.wait_for_selector('dialog.image-viewer[open]', timeout=3000)
    s.page.wait_for_timeout(500)
    assert '打到一半' in s.state()['doc'], '看圖前打的字沒有存好'
    before = s.state()
    for key in ('Delete', 'Tab', 'Enter', 'x', 'Backspace', 'Control+z', 'Control+x', 'Space'):
        s.page.keyboard.press(key)
    s.page.evaluate("() => { const d = new DataTransfer(); d.setData('text/plain', 'https://example.com'); (document.activeElement || document.body).dispatchEvent(new ClipboardEvent('paste', { bubbles: true, clipboardData: d })) }")
    s.page.wait_for_timeout(900)
    assert s.state() == before and s.viewer()['open'], '看圖時按鍵或貼上改到了底下的心智圖'
    # 復原堆疊的內容也不能變：復原一次剛好退掉打的那幾個字，之後就沒有得復原了
    s.page.keyboard.press('Escape')
    s.page.keyboard.press('Control+z')
    s.page.wait_for_timeout(900)
    after = s.state()
    assert '打到一半' not in after['doc'] and after['undo'] and not after['redo'], f'復原堆疊被看圖時的按鍵動過：{after}'


def viewer_zoom_pan_rotate(s):
    s.open_image('a')
    fit = s.viewer()
    px, py = fit['x'] + fit['w'] * 0.25, fit['y'] + fit['h'] * 0.3
    s.page.mouse.move(px, py)
    s.page.mouse.wheel(0, -400)
    s.page.wait_for_timeout(150)
    zoomed = s.viewer()
    assert zoomed['w'] > fit['w'] * 1.5, f'滾輪沒放大 {fit["w"]} -> {zoomed["w"]}'
    assert abs((px - zoomed['x']) / zoomed['w'] - 0.25) < 0.01 and abs((py - zoomed['y']) / zoomed['h'] - 0.3) < 0.01, '沒有以游標為中心縮放'
    s.page.mouse.down()
    s.page.mouse.move(px + 70, py + 40, steps=4)
    s.page.mouse.up()
    moved = s.viewer()
    assert moved['open'] and abs(moved['x'] - zoomed['x'] - 70) < 1.5 and abs(moved['y'] - zoomed['y'] - 40) < 1.5, '拖曳平移不對（或放開時被關掉）'
    s.shot('B113-desktop-zoomed')
    mid = (720, 470)
    s.page.mouse.dblclick(*mid)
    s.page.wait_for_timeout(200)
    assert abs(s.viewer()['w'] - fit['w']) < 1, f"雙擊應回到符合畫面：原 {fit['w']}、放大後 {zoomed['w']}、雙擊後 {s.viewer()['w']}"
    s.page.wait_for_timeout(400)
    s.page.mouse.dblclick(*mid)
    s.page.wait_for_timeout(200)
    assert abs(s.viewer()['w'] - s.viewer()['natural']) < 1, f'再雙擊應是原始大小 {s.viewer()}'
    doc = s.state()['doc']
    s.page.click('[data-viewer-rotate]')
    s.page.wait_for_timeout(200)
    turned = s.viewer()
    assert turned['h'] > turned['w'], f'旋轉 90 度後應該變直的 {turned}'
    assert s.state()['doc'] == doc, '旋轉改到了文件'
    s.shot('B113-desktop-rotated')
    s.page.mouse.click(30, 470)
    assert not s.viewer()['open'], '點圖外面沒關'


def viewer_switch_and_odd_images(s):
    s.open_image('a')
    seen = []
    order = s.page.evaluate("() => [...document.querySelectorAll('.mind-node--has-image')].map(e => [e.dataset.nodeId, parseFloat(e.style.top)]).sort((a, b) => a[1] - b[1]).map(e => e[0])")
    for _ in range(order.index('a')):
        s.page.keyboard.press('ArrowLeft')
    for index in range(len(order)):
        s.page.wait_for_timeout(500)
        v = s.viewer()
        seen.append(v['node'])
        assert v['count'] == f'{index + 1} / {len(order)}', v
        node = v['node']
        if node in ('a', 'd', 'f'):
            assert v['natural'] > 0 and 100 < v['w'] <= 1440 and v['h'] <= 900, (node, v)
        if node == 'c':
            assert v['natural'] == 16 and v['w'] >= 96, f'很小的圖看不清楚 {v}'
        if node == 'b':
            assert '打不開' in v['message'], f'壞圖沒有說清楚 {v}'
            s.shot('B113-desktop-broken')
        if node == 'e':
            assert '外部網址' in v['message'] and v['src'] is None, f'外部網址應該不載入並說明 {v}'
        s.page.keyboard.press('ArrowRight')
    assert seen == order, f'順序 {seen} 應為 {order}'


def viewer_phone(s):
    s.reveal('a')
    # 移過去時會順便選中：改成只選中心主題，畫面不動
    s.select('root')
    assert s.page.locator('[data-node-id="a"].is-selected').count() == 0
    x, y = s.center(s.image('a'))
    s.shot('B113-phone-canvas')
    s.tap(x, y)
    s.page.wait_for_timeout(700)
    assert not s.viewer()['open'], '第一下只是選取，不該打開'
    s.tap(*s.center(s.image('a')))
    s.page.wait_for_timeout(500)
    v = s.viewer()
    s.shot('B113-phone-viewer')
    assert v['open'], '選中後再點一下圖片沒有打開看圖'
    assert s.page.locator('.mind-node.is-editing').count() == 0
    assert v['x'] >= 0 and v['x'] + v['w'] <= 391, f'圖超出手機畫面 {v}'
    s.pinch(195, v['y'] + v['h'] / 2, 40, 120)
    z = s.viewer()
    assert z['open'] and z['w'] > v['w'] * 2, f'雙指沒放大 {v["w"]} -> {z["w"]}'
    s.page.evaluate('() => window.__phone.back()')
    s.page.wait_for_timeout(200)
    assert not s.viewer()['open'] and not s.page.evaluate('() => window.__minimized'), '返回鍵應該只關掉看圖'
    s.page.wait_for_timeout(500)
    # 快速點兩下圖片（原本沒選中）＝看圖，不進文字編輯
    s.reveal('d')
    s.select('root')
    s.tap(*s.center(s.image('d')))
    s.tap(*s.center(s.image('d')))
    s.page.wait_for_timeout(400)
    assert s.viewer()['open'] and s.page.locator('.mind-node.is-editing').count() == 0, '手機雙擊圖片應該是看圖'
    s.tap(20, 500)
    s.page.wait_for_timeout(300)
    assert not s.viewer()['open'], '點圖外面沒關'
    s.page.wait_for_timeout(500)
    s.reveal('d')
    tx, ty = s.center('[data-node-id="d"] .mind-node__text')
    s.tap(tx, ty)
    s.tap(tx, ty)
    s.page.wait_for_timeout(300)
    assert s.page.locator('[data-node-id="d"].is-editing').count() == 1 and not s.viewer()['open'], '手機雙擊文字應該是編輯'


# ── 版本預覽 ──

def preview_shows_and_touches_nothing(s):
    s.page.mouse.click(*s.center('[data-node-id="b"] .mind-node__text'))
    s.open_history()
    s.shot('B310-desktop-panel')
    before = s.state()
    s.seeded().click()
    s.page.wait_for_timeout(700)
    s.shot('B310-desktop-preview')
    assert s.page.locator('dialog.version-preview[open]').count() == 1, '點版本沒有打開大畫面'
    info = s.page.evaluate("""() => { const d = document.querySelector('dialog.version-preview'); return {
      head: d.querySelector('.version-preview__head').textContent, legend: d.querySelector('.version-preview__legend').textContent,
      marks: [...d.querySelectorAll('[data-diff]')].map(g => [g.dataset.nodeId, g.dataset.diff, g.querySelector('.version-mark__badge').textContent, g.querySelector('.version-mark__box').getAttribute('stroke-dasharray') || '']).sort(),
      w: d.querySelector('svg').getBoundingClientRect().width } }""")
    assert '6 個節點' in info['head'] and '多了 1 個、少了 2 個、改了 1 個節點' in info['head'], info['head']
    assert [m[:3] for m in info['marks']] == [['a', 'changed', '✎'], ['old', 'added', '＋']], info['marks']
    assert info['marks'][0][3] and not info['marks'][1][3], '兩種差異要能不靠顏色分（虛線／實線）'
    assert '戊' in info['legend'] and '己' in info['legend'], '現在有、這版沒有的要列出來 ' + info['legend']
    box = s.page.locator('.version-preview__stage svg').bounding_box()
    s.page.mouse.move(700, 500)
    s.page.mouse.wheel(0, -300)
    s.page.wait_for_timeout(150)
    bigger = s.page.locator('.version-preview__stage svg').bounding_box()
    s.page.mouse.down(); s.page.mouse.move(760, 540, steps=3); s.page.mouse.up()
    panned = s.page.locator('.version-preview__stage svg').bounding_box()
    assert bigger['width'] > box['width'] * 1.3 and abs(panned['x'] - bigger['x'] - 60) < 1.5, (box, bigger, panned)
    for key in ('Delete', 'Tab', 'x', 'Control+z', 'Control+a'):
        s.page.keyboard.press(key)
    s.page.wait_for_timeout(900)
    s.page.keyboard.press('Escape')
    assert s.page.locator('dialog.version-preview[open]').count() == 0 and s.page.locator('.history-panel:not([hidden])').count() == 1, 'Esc 應只關大畫面'
    after = s.state()
    assert after == before, {k: (before[k], after[k]) for k in before if before[k] != after[k]}


def restore_confirm_and_undo(s):
    s.open_preview()
    before = s.state()
    s.page.click('[data-version-restore]')
    text = s.page.locator('.version-preview__confirm').inner_text()
    s.shot('B310-desktop-confirm')
    assert '取代目前' in text and '先自動留一份' in text and 'Ctrl+Z' in text, text
    assert s.state() == before, '還沒按確定就改了'
    s.page.click('[data-version-cancel]')
    assert s.page.locator('.version-preview__confirm').is_hidden() and s.state() == before
    s.page.click('[data-version-restore]')
    s.page.click('[data-version-confirm]')
    s.page.wait_for_timeout(1200)
    after = s.state()
    assert '舊節點' in after['text'] and '甲（舊）' in after['text'], after['text']
    kept = s.page.evaluate("async id => (await import('/js/store.js')).listDocumentSnapshots(id).map(x => JSON.stringify(x.document.root))", s.name)
    assert before['doc'] in kept, '還原前沒有先留一份目前的版本'
    assert s.page.locator('dialog[open]').count() == 0 and s.page.locator('.history-panel:not([hidden])').count() == 0
    s.page.keyboard.press('Control+z')
    s.page.wait_for_timeout(1200)
    assert s.state()['doc'] == before['doc'], '按一次 Ctrl+Z 沒有回到原本'


def preview_phone(s):
    s.page.evaluate("() => document.querySelector('#more-button').click()")
    s.page.evaluate("() => document.querySelector('[data-more-action=\"history\"]').click()")
    s.page.wait_for_selector('.history-panel:not([hidden])')
    s.page.wait_for_timeout(300)
    before = s.state()
    box = s.seeded().bounding_box()
    s.tap(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
    s.page.wait_for_timeout(700)
    s.shot('B310-phone-preview')
    assert s.page.locator('dialog.version-preview[open]').count() == 1, '手機點版本沒有打開大畫面'
    size = s.page.evaluate("() => { const d = document.querySelector('dialog.version-preview'); const r = s => d.querySelector(s).getBoundingClientRect(); return { stage: r('.version-preview__stage').height, close: r('[data-viewer-close]').right, restore: r('[data-version-restore]').right } }")
    assert size['stage'] > 400 and size['close'] <= 390 and size['restore'] <= 390, size
    rows = s.page.evaluate("() => new Set([...document.querySelectorAll('.version-preview .viewer-bar > *')].map(e => Math.round(e.getBoundingClientRect().top + e.getBoundingClientRect().height / 2))).size")
    assert rows == 1, f'手機工具列折成 {rows} 排'
    box = s.page.locator('.version-preview__stage svg').bounding_box()
    s.pinch(195, 600, 40, 110)
    assert s.page.locator('.version-preview__stage svg').bounding_box()['width'] > box['width'] * 1.8
    s.page.evaluate('() => window.__phone.back()')
    s.page.wait_for_timeout(200)
    assert s.page.locator('dialog.version-preview[open]').count() == 0 and s.page.locator('.history-panel:not([hidden])').count() == 1
    assert s.state()['doc'] == before['doc'] and s.state()['updatedAt'] == before['updatedAt']


def preview_big(s):
    s.open_history()
    s.page.locator('.history-list__item').last.click()
    s.page.wait_for_selector('dialog.version-preview[open] g[data-node-id]', timeout=20000)
    count = s.page.locator('dialog.version-preview g[data-node-id]').count()
    assert count == 1000, count
    s.page.wait_for_timeout(500)
    zoom = s.page.evaluate("() => { const svg = document.querySelector('.version-preview__stage svg'); return svg.getBoundingClientRect().width / svg.width.baseVal.value }")
    root = s.page.locator('.version-preview__stage g[data-node-id="root"]').bounding_box()
    assert zoom >= 0.74, f'字太小 {zoom}'
    assert 0 < root['x'] < 1440 and 0 < root['y'] < 900, f'一打開應該看得到中心主題 {root}'
    s.shot('B310-desktop-1000')
    s.page.click('[data-version-fit]')
    s.page.wait_for_timeout(300)
    fitted = s.page.locator('.version-preview__stage svg').bounding_box()
    assert fitted['height'] <= 900, fitted


CASES = [(viewer_open_and_text, False), (viewer_keeps_typing, False), (viewer_zoom_pan_rotate, False), (viewer_switch_and_odd_images, False), (viewer_phone, True),
         (preview_shows_and_touches_nothing, False), (restore_confirm_and_undo, False), (preview_phone, True), (preview_big, False)]


def main(playwright):
    with lab.server(options.tree) as server:
        assert server.poll() is None, f'伺服器沒起來（埠 {lab.PORT} 有人用？）'
        for case, phone in CASES:
            if options.only and options.only not in case.__name__:
                continue
            browser = playwright.chromium.launch(headless=True)
            errors = []
            try:
                # 視窗大小在開 context 時就定好，截圖之後不會跑掉
                context = browser.new_context(**({'viewport': {'width': 390, 'height': 844}, 'has_touch': True, 'is_mobile': True} if phone
                                                 else {'viewport': {'width': 1440, 'height': 900}}))
                context.add_init_script(lab.KEEP_NOTICES)
                session = Session(context, errors, phone, big=case is preview_big)
                case(session)
                assert not errors, errors
                results.append((case.__name__, 'PASS', ''))
            except Exception as error:
                results.append((case.__name__, 'FAIL', str(error).split('Call log')[0].strip()[:400] or traceback.format_exc()[-400:]))
            finally:
                browser.close()
            print(f'{results[-1][1]} {results[-1][0]} {results[-1][2]}', flush=True)
    failed = sum(1 for r in results if r[1] == 'FAIL')
    print(f'共 {len(results)} 條，失敗 {failed}', flush=True)
    return failed


if __name__ == '__main__':
    sys.exit(1 if lab.run(main) else 0)
