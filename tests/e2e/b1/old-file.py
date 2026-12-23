"""舊版真的用鍵盤滑鼠建三張平衡心智圖，再用新版打開：第一層左右 0 個不同；只看不動，存檔內容一個位元都不變。

用法：python tests/e2e/b1/old-file.py <舊版的樹> <新版的樹> <輸出資料夾> [埠]
同一個瀏覽器設定檔、同一個埠，先跑舊版的程式、再換成新版的程式，等於使用者更新 App。
"""
import json, sys, threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
OLD, NEW, OUT = sys.argv[1], sys.argv[2], Path(sys.argv[3])
PORT = int(sys.argv[4]) if len(sys.argv) > 4 else 18975
BASE = f'http://127.0.0.1:{PORT}'
OUT.mkdir(parents=True, exist_ok=True)


class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')  # 換版之後不能拿到瀏覽器留著的舊程式
        super().end_headers()

    def log_message(self, *_):
        pass


class Serve:
    def __init__(self, tree):
        self.tree = tree

    def __enter__(self):
        self.server = ThreadingHTTPServer(('127.0.0.1', PORT), partial(Handler, directory=self.tree))
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def __exit__(self, *_):
        self.server.shutdown()
        self.server.server_close()


STORAGE = "() => Object.fromEntries(Object.keys(localStorage).sort().map(key => [key, localStorage.getItem(key)]))"
SIDES = """() => {
  const center = document.querySelector('.mind-node--root').getBoundingClientRect()
  const doc = JSON.parse(localStorage.getItem('mindflow.doc.' + new URLSearchParams(location.search).get('id')))
  return doc.root.children.map(child => {
    const box = document.querySelector(`.mind-node[data-node-id="${child.id}"]`).getBoundingClientRect()
    return [child.text || '（浮動）', child.side, box.x + box.width / 2 < center.x + center.width / 2 ? 'left' : 'right', child.icons.some(icon => String(icon).startsWith('__floating__'))]
  })
}"""


def new_doc(page):
    page.goto(BASE + '/index.html')
    page.click('#create-document')
    page.wait_for_url('**/editor.html?id=*')
    page.wait_for_selector('.mind-node--root')
    page.wait_for_timeout(500)
    return page.url.split('id=')[1]


def add(page, key, text):
    before = page.locator('#nodes-layer .mind-node').count()
    page.keyboard.press(key)
    page.wait_for_function('count => document.querySelectorAll("#nodes-layer .mind-node").length > count', arg=before, timeout=5000)
    page.wait_for_timeout(60)
    if not page.locator('.mind-node.is-editing').count():
        page.keyboard.press('Space')
        page.wait_for_timeout(60)
    page.keyboard.press('Control+a')
    page.keyboard.type(text)
    page.keyboard.press('Enter')  # 打字中的 Enter＝收下
    page.wait_for_timeout(60)
    if not page.locator('.mind-node.is-selected').count():
        page.click(f'.mind-node:has-text("{text}")')


def branches(page, prefix, count, leaves):
    for index in range(count):
        page.keyboard.press('Escape')
        page.click('.mind-node--root', position={'x': 6, 'y': 6})
        page.wait_for_timeout(60)
        add(page, 'Tab', f'{prefix}{index}')
        for leaf in range(leaves(index)):
            add(page, 'Tab' if leaf == 0 else 'Enter', f'{prefix}{index}-{leaf}' + '細節' * (leaf % 3))


def fit(page):
    page.evaluate("import('/js/editor/actions.js').then(a => a.hasAction?.('fitView') && a.runAction('fitView'))")
    page.wait_for_timeout(300)


def drag_across(page):
    """抓著一個第一層分支，拖過中心主題放到另一側"""
    page.wait_for_timeout(1000)
    fit(page)
    name, _, side, _ = next(item for item in page.evaluate(SIDES) if item[0].startswith('乙'))
    box = page.locator(f'.mind-node:has-text("{name}")').first.bounding_box()
    root = page.locator('.mind-node--root').bounding_box()
    center = root['x'] + root['width'] / 2
    target = center + (center - box['x'] - box['width'] / 2)
    page.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
    page.mouse.down()
    for step in range(1, 16):
        page.mouse.move(box['x'] + box['width'] / 2 + (target - box['x'] - box['width'] / 2) * step / 15, box['y'] + box['height'] / 2 + 6 * step, steps=2)
        page.wait_for_timeout(20)
    page.mouse.up()
    page.wait_for_timeout(300)
    after = next(item for item in page.evaluate(SIDES) if item[0] == name)
    page.wait_for_timeout(900)
    return name, side, after[2]


# 下級有沒有往中間倒著長：舊版會、新版不會。用來確認現在跑的真的是那一版的程式，不是瀏覽器留著的舊檔。
INWARD = """() => {
  const center = document.querySelector('.mind-node--root').getBoundingClientRect()
  const doc = JSON.parse(localStorage.getItem('mindflow.doc.' + new URLSearchParams(location.search).get('id')))
  const x = id => { const box = document.querySelector(`.mind-node[data-node-id="${id}"]`).getBoundingClientRect(); return box.x + box.width / 2 - center.x - center.width / 2 }
  return doc.root.children.filter(item => !item.icons.length).flatMap(item => item.children.filter(child => Math.abs(x(child.id)) < Math.abs(x(item.id)))).length
}"""

failures = []
with sync_playwright() as p:
    browser = p.chromium.launch()
    context = browser.new_context(viewport={'width': 1600, 'height': 1000}, locale='zh-TW')
    page = context.new_page()
    docs = {}
    with Serve(OLD):
        docs['大的'] = new_doc(page)
        branches(page, '甲', 10, lambda index: 2 + index % 4)
        docs['拖過左右'] = new_doc(page)
        branches(page, '乙', 5, lambda index: 2)
        name, before, after = drag_across(page)
        print(f'舊版把「{name}」從 {before} 拖到 {after}')
        if before == after:
            failures.append('舊版沒有拖過去，這張不算')
        docs['有浮動主題'] = new_doc(page)
        branches(page, '丙', 4, lambda index: 2)
        fit(page)
        page.keyboard.press('Escape')
        page.mouse.dblclick(500, 880)
        page.wait_for_timeout(300)
        page.keyboard.type('自己放的浮動主題')
        page.keyboard.press('Enter')
        page.wait_for_timeout(200)
        add(page, 'Tab', '浮動的下級')
        page.wait_for_timeout(1000)
        old = {}
        for title, id in docs.items():
            page.goto(f'{BASE}/editor.html?id={id}')
            page.wait_for_selector('.mind-node--root')
            page.wait_for_timeout(900)
            fit(page)
            old[title] = page.evaluate(SIDES)
            assert page.evaluate(INWARD) > 0, '這不是舊版的程式'
            page.screenshot(path=str(OUT / f'{title}-舊版.png'))
        page.goto('about:blank')
        page.goto(BASE + '/tools/none.html')
        stored = page.evaluate(STORAGE)
    (OUT / '舊版存的檔.json').write_text(json.dumps(stored, ensure_ascii=False, indent=1), encoding='utf8')
    with Serve(NEW):
        for title, id in docs.items():
            page.goto(f'{BASE}/index.html')
            page.wait_for_timeout(1200)
            page.goto(f'{BASE}/editor.html?id={id}')
            page.wait_for_selector('.mind-node--root')
            page.wait_for_timeout(1500)
            fit(page)
            new = page.evaluate(SIDES)
            assert page.evaluate(INWARD) == 0, '這不是新版的程式'
            page.screenshot(path=str(OUT / f'{title}-新版.png'))
            floating = [item[0] for item in new if item[3]]
            moved = [(a[0], a[2], b[2]) for a, b in zip(old[title], new) if a[2] != b[2]]
            nodes = page.locator('#nodes-layer .mind-node').count()
            print(f'{title}：{nodes} 個節點，第一層 {len(new)} 個（左 {sum(item[2] == "left" for item in new)}、右 {sum(item[2] == "right" for item in new)}、浮動 {floating}），檔案裡沒記左右的 {sum(item[1] is None and not item[3] for item in new)} 個，換邊 {len(moved)} 個 {moved}')
            if moved:
                failures.append(f'{title} 換邊 {moved}')
            # 看一看：捲動、縮放、選一個節點、開大綱再關，都不算動過
            page.mouse.move(800, 700); page.mouse.wheel(0, 200); page.wait_for_timeout(100)
            page.keyboard.down('Control'); page.mouse.wheel(0, -200); page.keyboard.up('Control'); page.wait_for_timeout(100)
            page.keyboard.press('Control+o'); page.wait_for_timeout(200); page.keyboard.press('Control+o')
            fit(page); page.click('.mind-node--root', position={'x': 6, 'y': 6}); page.keyboard.press('Escape')
            page.wait_for_timeout(2500)
        page.goto(f'{BASE}/index.html')
        page.wait_for_timeout(1500)
        page.goto('about:blank')
        page.goto(BASE + '/tools/none.html')
        after = page.evaluate(STORAGE)
    keys = [key for key in stored if key.startswith('mindflow.doc.')]
    changed = [key for key in keys if after.get(key) != stored[key]]
    others = sorted(key for key in set(stored) | set(after) if key not in keys and stored.get(key) != after.get(key))
    print(f'打開、看一看、關掉：{len(keys)} 份文件，內容有變的 {len(changed)} 份；其他有變的記錄 {others}')
    if changed or len(keys) != 3:
        failures.append(f'文件被改寫 {changed}')
    index = 'mindflow.docs.index'
    if index in others:
        a, b = json.loads(stored[index]), json.loads(after[index])
        print('目錄差在：', [key for key in set(a) | set(b) if a.get(key) != b.get(key)])
        times = lambda value: [(item['id'], item['updatedAt'], item['title']) for item in value['docs']]
        if times(a) != times(b):
            failures.append('目錄裡的修改時間或名稱變了')
    context.close(); browser.close()
print('通過' if not failures else f'失敗：{failures}')
sys.exit(bool(failures))
