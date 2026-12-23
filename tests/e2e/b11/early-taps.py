"""太早按的那一下不要不見。用法：python tests/e2e/b11/early-taps.py <樹> <埠>
每條都把模組檔扣住（攔下 store.js 的回應），在按鈕接好之前按完，才放它載完，再看接好之後有沒有做。"""
import subprocess, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright

root, port = Path(sys.argv[1] if len(sys.argv) > 1 else '.').resolve(), sys.argv[2] if len(sys.argv) > 2 else '20410'
URL = f'http://127.0.0.1:{port}'
failed = 0


def check(name, ok, detail=''):
    global failed
    failed += not ok
    print('過' if ok else '紅', name, '' if ok else detail, flush=True)


def hold(page):
    """扣住 store.js；回傳「放行」。該按的都按完才放，不跟載入比快。"""
    held = []
    page.route('**/js/store.js', lambda route: held.append(route))

    def release():
        while not held:
            page.wait_for_timeout(50)
        held[0].continue_()
    return release


server = subprocess.Popen(['node', 'tools/serve.mjs', port], cwd=root, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1.5)
try:
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        phone = lambda: browser.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True).new_page()

        page = phone(); release = hold(page); page.goto(URL + '/index.html', wait_until='commit'); page.locator('#settings-button').tap(); before = page.locator('dialog[open]').count(); release(); page.wait_for_timeout(2500)
        check('首頁太早按「設定」：接好之後自己打開', before == 0 and page.locator('[data-sync-settings-dialog][open]').count() == 1, (before, page.locator('dialog[open]').count()))
        page.close()

        page = phone(); release = hold(page); page.goto(URL + '/index.html', wait_until='commit'); page.locator('#settings-button').wait_for(); box = page.locator('#settings-button').bounding_box()
        for _ in range(2): page.touchscreen.tap(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
        early = page.locator('dialog[open]').count(); release(); page.wait_for_timeout(2500)
        check('連按兩下只做一次', early == 0 and page.locator('[data-sync-settings-dialog][open]').count() == 1, early)
        page.close()

        page = phone(); page.goto(URL + '/index.html'); page.wait_for_timeout(1500); page.locator('#settings-button').tap(); page.wait_for_timeout(300)
        check('接好之後照常按', page.locator('[data-sync-settings-dialog][open]').count() == 1)
        page.close()

        page = phone(); release = hold(page); page.goto(URL + '/index.html', wait_until='commit'); page.wait_for_timeout(500); release(); page.wait_for_timeout(2500)
        check('沒有按：不會自己打開東西', page.locator('dialog[open]').count() == 0)
        page.close()

        for name, act in {'按 Esc': lambda p: p.keyboard.press('Escape'), '改成打字': lambda p: (p.locator('input').first.focus(), p.keyboard.type('a')), '再點一下空白': lambda p: p.touchscreen.tap(5, 840)}.items():
            page = phone(); release = hold(page); page.goto(URL + '/index.html', wait_until='commit'); page.locator('#settings-button').tap(); act(page); release(); page.wait_for_timeout(2500)
            check(f'按了設定又{name}：不補做', page.locator('dialog[open]').count() == 0)
            page.close()

        # 程式載不進來：不補做，而且連結、按鈕照原本的樣子按得動
        page = phone(); page.route('**/js/store.js', lambda route: route.abort()); page.goto(URL + '/index.html', wait_until='commit')
        page.locator('#settings-button').tap(); page.evaluate("window.addEventListener('click', event => { window.__reached = !event.defaultPrevented })"); page.wait_for_timeout(9000)
        check('程式壞掉：不會等 8 秒之後自己按', page.evaluate('window.__reached') is None)
        page.locator('#settings-button').tap()
        check('程式壞掉：放手，點擊傳得過去', page.evaluate('window.__reached') is True)
        page.close()

        # 編輯頁的按鈕會改圖：不補做
        page = phone(); page.goto(URL + '/editor.html')
        check('編輯頁沒有補做這件事', page.locator('script[src*="early-taps"]').count() == 0)
        browser.close()
finally:
    server.kill()
print('全部過' if not failed else f'紅 {failed} 條')
sys.exit(1 if failed else 0)
