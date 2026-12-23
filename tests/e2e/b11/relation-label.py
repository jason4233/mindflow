"""關聯線上的字：雙擊一定打得開輸入框，就算控制點剛好蓋在字上。用法：python tests/e2e/b11/relation-label.py <樹> <埠>"""
import subprocess, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
root, port = Path(sys.argv[1] if len(sys.argv) > 1 else '.').resolve(), sys.argv[2] if len(sys.argv) > 2 else '20420'
URL = f'http://127.0.0.1:{port}'
MAKE = """async ([id, from, to, label]) => { const s = await import('/js/store.js'); const n = (id, text, children = []) => ({ id, text, children })
  s.createDocument({ id, title: id, root: n('root', '中心', [n('a', '甲', [n('a1', '甲一'), n('a2', '甲二'), n('a3', '甲三')]), n('b', '乙', [n('b1', '乙一')]), n('c', '丙')]), relations: [{ id: 'rel', fromId: from, toId: to, label }] }); await s.flushStorage?.() }"""
failed = 0


def check(name, ok, detail=''):
    global failed
    failed += not ok
    print('過' if ok else '紅', name, '' if ok else detail, flush=True)


server = subprocess.Popen(['node', 'tools/serve.mjs', port], cwd=root, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1.5)
try:
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        page = browser.new_page(viewport={'width': 1280, 'height': 800})
        page.goto(URL + '/index.html'); page.wait_for_selector('[data-sync-settings-dialog]', state='attached')
        covered = 0
        for start, end, label in [('a1', 'a2', '關聯'), ('a1', 'a2', ''), ('a1', 'a3', '長一點的關聯文字'), ('a', 'b', '關聯'), ('c', 'a1', '關聯'), ('b1', 'c', 'x')]:
            doc = f'{start}-{end}-{len(label)}'
            page.goto(URL + '/index.html'); page.wait_for_selector('[data-sync-settings-dialog]', state='attached'); page.evaluate(MAKE, [doc, start, end, label])
            page.goto(f'{URL}/editor.html?id={doc}'); page.wait_for_selector('[data-relation-id="rel"], [data-relation-label="rel"], .relation-path', state='attached'); page.wait_for_timeout(500)
            if label:
                box = page.locator('[data-relation-label="rel"]').bounding_box(); x, y = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
            else:
                x, y = page.evaluate("(() => { const p = document.querySelector('.relation-path'), at = p.getPointAtLength(p.getTotalLength() / 2), m = p.getScreenCTM(); return [at.x * m.a + m.e, at.y * m.d + m.f] })()")
            page.mouse.click(x, y); page.wait_for_timeout(700)
            covered += page.evaluate("([x, y]) => !!document.elementFromPoint(x, y)?.closest('.relation-control, .relation-endpoint')", [x, y])
            page.mouse.dblclick(x, y); page.wait_for_timeout(500)
            check(f'{start} 到 {end}「{label}」：雙擊打得開輸入框', page.locator('.feature-inline-editor').count() == 1)
            page.keyboard.press('Control+a'); page.keyboard.type('改過'); page.keyboard.press('Enter'); page.wait_for_timeout(400)
            check('　打的字留在線上', '改過' in page.locator('[data-relation-label="rel"]').text_content(), page.locator('[data-relation-label="rel"]').text_content())
        check('考題自己：真的有遇到圓點蓋在字上', covered > 0, covered)

        handle = page.locator('.relation-control').first.bounding_box(); before = page.locator('.relation-path').get_attribute('d')
        page.mouse.move(handle['x'] + 5, handle['y'] + 5); page.mouse.down(); page.mouse.move(handle['x'] + 60, handle['y'] - 40, steps=5); page.mouse.up(); page.wait_for_timeout(400)
        check('圓點照樣拖得動，不會打開輸入框', page.locator('.relation-path').get_attribute('d') != before and page.locator('.feature-inline-editor').count() == 0)
        browser.close()
finally:
    server.kill()
print('全部過' if not failed else f'紅 {failed} 條')
sys.exit(1 if failed else 0)
