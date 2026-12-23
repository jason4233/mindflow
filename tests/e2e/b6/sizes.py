"""6E 節點大小：淺色、深色、系統開了「減少動畫」、樣式表晚到、開著圖切換外觀，量出來的節點寬高都要一樣。
用法：python P/tools/guard.py --browsers 1 --timeout 900 -- python <樹>/tests/e2e/b6/sizes.py <要測的樹> [--times 20] [--cost]"""
import json, os, statistics, subprocess, sys, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
TREE = Path(sys.argv[1]).resolve()
TIMES = int(sys.argv[sys.argv.index('--times') + 1]) if '--times' in sys.argv else 1
PORT = int(os.environ.get('MF_PORT', 19360))
BASE = f'http://127.0.0.1:{PORT}'
SIZES = "() => [...document.querySelectorAll('.nodes-layer .mind-node')].map(e => e.dataset.nodeId + ':' + e.offsetWidth + 'x' + e.offsetHeight).sort().join(' ')"


def node(id, text, children=(), **extra):
    return {'id': id, 'text': text, 'children': list(children), 'collapsed': False, 'side': None, 'style': {},
            'richText': None, 'notes': None, 'link': None, 'icons': [], 'image': None, **extra}


def make_doc(kids):
    return {'id': 'd1', 'title': '年度計畫', 'createdAt': '2026-01-01T00:00:00Z', 'updatedAt': '2026-12-20T04:00:00Z',
            'root': node('root', '年度計畫', kids), 'layout': 'mindmap-both', 'themeId': 'classic-blue', 'relations': [], 'summaries': [],
            'canvas': {'background': '#f4f7fb', 'watermark': {'enabled': False}, 'spacingH': 30, 'spacingV': 30}}


SMALL = make_doc([node('a', '行銷', [node('a1', '有備註的主題', notes='記得看')], side='right'), node('b', '產品', side='right'), node('c', '客服', side='left'), node('d', '財務', side='left')])
BIG = make_doc([node(f'n{i}', f'分支 {i}', [node(f'n{i}-{j}', f'第 {j} 個細節') for j in range(19)], side='right' if i % 2 else 'left') for i in range(25)])


def open_map(browser, scheme, motion='no-preference', doc=SMALL, slow=False):
    context = browser.new_context(viewport={'width': 1440, 'height': 900}, color_scheme=scheme, reduced_motion=motion)
    page = context.new_page()
    page.set_default_timeout(30000)
    page.goto(BASE + '/tools/serve.mjs')
    page.evaluate('d => localStorage.setItem("mindflow.doc.d1", d)', json.dumps(doc))
    if slow:
        page.route('**/*.css', lambda route: (time.sleep(1), route.continue_()))
    page.goto(BASE + '/editor.html?id=d1')
    page.wait_for_selector('.nodes-layer .mind-node')
    page.wait_for_timeout(600)
    return context, page


def rerender(page):
    # 收起再展開一個分支：整張圖重量一次
    for _ in range(2):
        page.evaluate("document.querySelector('[data-node-id=\"a\"] .collapse-control').click()")
        page.wait_for_timeout(250)


def main():
    server = subprocess.Popen(['node', str(TREE / 'tools' / 'serve.mjs'), str(PORT)], stdout=subprocess.DEVNULL)
    print(f'伺服器 PID {server.pid} 埠 {PORT} 樹 {TREE.name}', flush=True)
    failed = 0

    def check(name, got):
        nonlocal failed
        ok = got == normal
        failed += not ok
        print('PASS' if ok else 'FAIL', name, '' if ok else got, flush=True)

    try:
        for _ in range(50):
            try:
                urllib.request.urlopen(BASE + '/editor.html', timeout=2); break
            except OSError:
                time.sleep(0.2)
        with sync_playwright() as p:
            browser = p.chromium.launch()
            context, page = open_map(browser, 'light'); normal = page.evaluate(SIZES); context.close()
            print('淺色正常', normal)
            for motion in ['no-preference', 'reduce']:
                for scheme in ['light', 'dark']:
                    wrong = []
                    for _ in range(TIMES):
                        context, page = open_map(browser, scheme, motion); got = page.evaluate(SIZES); context.close()
                        if got != normal:
                            wrong.append(got)
                    failed += bool(wrong)
                    print('FAIL' if wrong else 'PASS', f'開 {TIMES} 次 {scheme} 動畫={motion} 不一致 {len(wrong)} 次', wrong[:1], flush=True)
                context, page = open_map(browser, 'dark', motion, slow=True); check(f'樣式表晚 1 秒 動畫={motion}', page.evaluate(SIZES)); context.close()
                context, page = open_map(browser, 'light', motion)
                for choice in ['dark', 'light', 'dark']:
                    page.evaluate('c => window.mindflowTheme && window.mindflowTheme.set(c)', choice); rerender(page); check(f'開著圖切成 {choice} 動畫={motion}', page.evaluate(SIZES))
                context.close()
                context, page = open_map(browser, 'light', motion)
                page.emulate_media(color_scheme='dark', reduced_motion=motion); page.wait_for_timeout(300); check(f'開著圖系統變深 動畫={motion}', page.evaluate(SIZES))
                rerender(page); check(f'系統變深後重畫 動畫={motion}', page.evaluate(SIZES)); context.close()
            if '--cost' in sys.argv:
                for scheme in ['light', 'dark']:
                    opened, switched = [], []
                    for _ in range(5):
                        context, page = open_map(browser, scheme, doc=BIG)
                        opened.append(page.evaluate("() => performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd"))
                        # 整套換算一次（含重算樣式）：淺色頁切成深色、深色頁切回淺色
                        switched.append(page.evaluate("""c => { document.body.offsetHeight; const t = performance.now(); window.mindflowTheme.set(c); getComputedStyle(document.querySelector('.editor-toolbar')).color; document.body.offsetHeight; return performance.now() - t }""", 'dark' if scheme == 'light' else 'light'))
                        context.close()
                    print(f'500 節點 {scheme} 開頁到 DOMContentLoaded 中位 {statistics.median(opened):.0f} ms {[round(v) for v in opened]}；切到另一種中位 {statistics.median(switched):.1f} ms {[round(v, 1) for v in switched]}', flush=True)
            browser.close()
    finally:
        server.kill(); server.wait()
        print(f'伺服器已關閉 PID {server.pid}')
    print(f'{failed} 失敗')
    sys.exit(1 if failed else 0)


main()
