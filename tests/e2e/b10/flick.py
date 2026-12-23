"""B10-1：手機在畫布上甩完，馬上按打字列的鍵要有反應；只有畫布手勢擋掉 touchmove 的預設動作。
用法：python tools/guard.py --browsers 1 --timeout 900 -- python -u <樹>/tests/e2e/b10/flick.py <要測的樹> [埠] [次數]
自己開靜態伺服器、自己關。全部假資料。"""
import subprocess, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright

root = Path(sys.argv[1]).resolve()
port = int(sys.argv[2]) if len(sys.argv) > 2 else 20372
reps = int(sys.argv[3]) if len(sys.argv) > 3 else 6
harness = root / 'tests/e2e/b2/touch.py'
g = {'__name__': 'harness', '__file__': str(harness)}
argv, sys.argv = sys.argv, ['touch.py']
exec(harness.read_text(encoding='utf-8').split('results = []')[0], g)
sys.argv = argv
g['URL'] = f'http://127.0.0.1:{port}'
# 冒泡到 window 時看這一下有沒有被擋掉
PROBE = "window.__moves = []; window.addEventListener('touchmove', e => window.__moves.push(e.defaultPrevented), { passive: true })"
failed = []


def check(name, ok, detail=''):
    print('綠' if ok else '紅', name, '' if ok else detail, flush=True)
    if not ok:
        failed.append(name)


def moves(p, action):
    p.js('window.__moves.length = 0')
    action()
    return p.js('window.__moves')


srv = subprocess.Popen(['node', 'tools/serve.mjs', str(port)], cwd=root, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
print('server pid', srv.pid, 'port', port)
time.sleep(1.5)
try:
    with sync_playwright() as pw:
        browser = pw.chromium.launch()

        def phone(size='直'):
            p = g['Phone'](browser, size)
            p.page.set_default_timeout(20000)
            p.page.evaluate(PROBE)
            return p

        for size in ('橫', '直'):
            for where in ('節點', '空白'):
                bad = 0
                for i in range(reps):
                    p = phone(size)
                    p.tap_node('b'); p.tap('[data-touch-action="insertChild"]'); p.page.keyboard.insert_text('第三行')
                    first = p.editing()
                    s = p.center('.mind-node[data-node-id="root"] .mind-node__text') if where == '節點' else (30, g['SIZES'][size][1] * 0.35)
                    p.drag(s, (s[0] + 30, s[1] + 20), release=False)
                    p.touch('touchEnd')
                    p.page.locator('[data-typing-key="sibling"]').first.tap(); p.wait(900)
                    now = p.editing()
                    bad += not now or now['id'] == first['id']
                    p.context.close()
                check(f'甩完馬上按鍵 {size} 從{where}甩', bad == 0, f'{bad}/{reps} 次沒反應')

        p = phone()
        blank = (30, 300)
        for name, start in (('空白平移', blank), ('節點上平移', p.center('.mind-node[data-node-id="root"] .mind-node__text'))):
            got = moves(p, lambda: p.drag(start, (start[0] + 80, start[1] + 60)))
            check(f'{name}擋掉預設', got and all(got), got)

        def pinch():
            p.touch('touchStart', (1, 100, 300)); p.touch('touchStart', (1, 100, 300), (2, 260, 500))
            for k in range(1, 7):
                p.touch('touchMove', (1, 100 - k * 5, 300 - k * 5), (2, 260 + k * 5, 500 + k * 5)); p.wait(16)
            p.touch('touchEnd'); p.wait(400)
        zoom = p.pan()[2]
        got = moves(p, pinch)
        check('雙指縮放擋掉預設', got and all(got) and p.pan()[2] > zoom, (got, zoom, p.pan()))
        p.context.close()

        p = phone()
        s = p.center('.mind-node[data-node-id="b"] .mind-node__text'); to = p.center('.mind-node[data-node-id="a"] .mind-node__text')
        got = moves(p, lambda: p.drag(s, to, hold=650))
        check('按住搬節點擋掉預設而且搬得動', got and all(got) and p.parents()['b'] == 'a', (got, p.parents()))
        p.context.close()

        p = phone()
        p.tap_node('b'); p.tap('[data-touch-action="insertChild"]'); p.page.keyboard.insert_text('一段打到一半的比較長的字')
        t = p.box('.mind-node.is-editing .mind-node__text')
        y = t['y'] + t['height'] / 2
        got = moves(p, lambda: p.drag((t['x'] + 4, y), (t['x'] + t['width'] - 4, y)))
        check('正在打的字裡面不擋', not any(got), got)
        p.context.close()

        # 一指按著畫布、另一指在正在打的字裡面滑：畫布那指擋、字裡面那指不擋
        p = phone()
        p.tap_node('b'); p.tap('[data-touch-action="insertChild"]'); p.page.keyboard.insert_text('一段打到一半的比較長的字')
        t = p.box('.mind-node.is-editing .mind-node__text')
        y = t['y'] + t['height'] / 2
        p.js("(() => { window.__two = []; window.addEventListener('touchmove', e => window.__two.push([Boolean(e.target.closest?.('.is-editing')), e.defaultPrevented]), { passive: true }) })()")
        p.touch('touchStart', (1, 30, 300)); p.touch('touchStart', (1, 30, 300), (2, t['x'] + 4, y))
        for k in range(1, 7):
            p.touch('touchMove', (1, 30 + k * 4, 300 + k * 4), (2, t['x'] + 4 + k * 5, y)); p.wait(16)
        p.touch('touchEnd'); p.wait(300)
        got = p.js('window.__two')
        check('兩指：字裡面那指不擋、畫布那指擋', any(inside for inside, _ in got) and any(not inside for inside, _ in got) and all(blocked != inside for inside, blocked in got), got)
        p.context.close()

        # 收合鈕：手抖幾個像素還是要點得到
        p = phone()
        p.tap_node('a')
        x, y = p.center('.mind-node[data-node-id="a"] [data-collapse-control]')
        count = p.js("document.querySelectorAll('.mind-node').length")
        p.drag((x, y), (x + 4, y + 3), steps=3)
        check('收合鈕手抖也點得到', p.js("document.querySelectorAll('.mind-node').length") == count - 1, count)
        p.context.close()
        browser.close()
finally:
    srv.kill(); srv.wait(10)
    print('server closed', srv.pid)
print('失敗', len(failed), failed)
sys.exit(1 if failed else 0)
