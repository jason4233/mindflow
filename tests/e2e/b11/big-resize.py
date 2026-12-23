"""大圖（300 個以上）拖圖片的角：拖的時候只長自己那一框，停手才讓別人讓位；放開、Esc 之後位置都要跟整張重排一樣。
用法：python tests/e2e/b11/big-resize.py <樹> <埠>"""
import subprocess, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
root, port = Path(sys.argv[1] if len(sys.argv) > 1 else '.').resolve(), sys.argv[2] if len(sys.argv) > 2 else '20425'
URL = f'http://127.0.0.1:{port}'
MAKE = """async () => { const s = await import('/js/store.js'); const c = document.createElement('canvas'); c.width = 64; c.height = 48; const src = c.toDataURL('image/png')
  let i = 0; const n = (text, children = []) => ({ id: 'n' + i++, text, children }); const kids = Array.from({ length: 30 }, (_, a) => n('主題 ' + a, Array.from({ length: 12 }, (_, k) => n('第 ' + k + ' 個'))))
  kids[0].children[1].image = { src, w: 120, h: 90 }; window.__id = kids[0].children[1].id
  s.createDocument({ id: 'big', title: 'big', root: { id: 'root', text: '中心', children: kids } }); await s.flushStorage?.(); return window.__id }"""
BOXES = "() => Object.fromEntries([...document.querySelectorAll('.mind-node')].map(e => [e.dataset.nodeId, [e.style.left, e.style.top, e.style.width, e.style.height].map(v => Math.round(parseFloat(v)))]))"
failed = 0


def check(name, ok, detail=''):
    global failed
    failed += not ok
    print('過' if ok else '紅', name, '' if ok else detail, flush=True)


def far(a, b): return [k for k in a if any(abs(x - y) > 1 for x, y in zip(a[k], b.get(k, [9e9] * 4)))]


server = subprocess.Popen(['node', 'tools/serve.mjs', port], cwd=root, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1.5)
try:
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        page = browser.new_page(viewport={'width': 1440, 'height': 900})
        page.goto(URL + '/index.html'); page.wait_for_selector('[data-sync-settings-dialog]', state='attached'); id = page.evaluate(MAKE)
        page.goto(URL + '/editor.html?id=big'); page.wait_for_selector('.mind-node'); page.wait_for_timeout(1500)
        target = page.locator(f'.mind-node[data-node-id="{id}"]')
        page.mouse.move(720, 450)
        for _ in range(12):
            b = target.bounding_box(); dx, dy = b['x'] + b['width'] / 2 - 600, b['y'] + b['height'] / 2 - 400
            if abs(dx) < 100 and abs(dy) < 100: break
            page.mouse.wheel(dx, dy); page.wait_for_timeout(250)
        b = target.bounding_box(); page.mouse.click(b['x'] + 8, b['y'] + 8); page.wait_for_timeout(500)

        def drag(steps, pause=0):
            h = page.locator('[data-resize-corner="se"]').bounding_box(); x, y = h['x'] + h['width'] / 2, h['y'] + h['height'] / 2
            page.mouse.move(x, y); page.mouse.down()
            for i in range(1, steps + 1): page.mouse.move(x + i * 6, y + i * 5); page.wait_for_timeout(12)
            if pause: page.wait_for_timeout(pause)

        before = page.evaluate(BOXES)
        drag(12)
        during = page.evaluate(BOXES)
        check('拖的時候自己那一框有長大', during[id][2] > before[id][2] + 20, (before[id], during[id]))
        check('拖的時候別人還沒動', far(before, during) == [id], far(before, during)[:5])
        page.wait_for_timeout(500)
        paused = page.evaluate(BOXES)
        check('停手之後鄰居讓位', len(far(before, paused)) > 1, far(before, paused)[:5])
        page.keyboard.press('Escape'); page.wait_for_timeout(400); page.mouse.up(); page.wait_for_timeout(400)
        check('停手後按 Esc：每一框都回原位', not far(before, page.evaluate(BOXES)), far(before, page.evaluate(BOXES))[:5])

        target.click(position={'x': 8, 'y': 8}); page.wait_for_timeout(500); drag(12); page.keyboard.press('Escape'); page.wait_for_timeout(600); page.mouse.up(); page.wait_for_timeout(300)
        check('還在拖就按 Esc：每一框都回原位、不會晚一步又跳', not far(before, page.evaluate(BOXES)), far(before, page.evaluate(BOXES))[:5])

        target.click(position={'x': 8, 'y': 8}); page.wait_for_timeout(500); drag(8, 500)
        for _ in range(3): page.mouse.move(700, 520); page.wait_for_timeout(20); page.mouse.move(690, 510); page.wait_for_timeout(20)
        page.mouse.up(); page.wait_for_timeout(900)
        after = page.evaluate(BOXES)
        page.wait_for_timeout(700); page.reload(); page.wait_for_selector('.mind-node'); page.wait_for_timeout(1500)
        check('停一下再拖、放開：跟重新打開的位置一樣', not far(after, page.evaluate(BOXES)), far(after, page.evaluate(BOXES))[:5])
        check('放開後大小有存下來', after[id][2] != before[id][2], after[id])
        browser.close()
finally:
    server.terminate()
print('全部過' if not failed else f'紅 {failed}')
sys.exit(bool(failed))
