"""501 個公式節點：開圖與打字耗時（各跑 5 次取中位數）。用法：python tests/e2e/b3/perf-formula.py <樹> <標籤> [埠]"""
import json, statistics, subprocess, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
TREE = Path(sys.argv[1]).resolve()
LABEL = sys.argv[2]
PORT = int(sys.argv[3]) if len(sys.argv) > 3 else 18977


def node(id, text, children=()):
    return {'id': id, 'text': text, 'children': list(children), 'collapsed': False, 'side': None, 'style': {}, 'richText': None, 'notes': None, 'link': None, 'icons': [], 'image': None}


formula = lambda i: f'式{i} ⟦formula:%5Cfrac%7Bx%5E{i}%7D%7B%5Csqrt%7By%7D%7D⟧'
DOC = {'id': 'p', 'title': 'p', 'root': node('root', formula(0), [node(f'b{i}', formula(i), [node(f'b{i}-{j}', formula(i * 100 + j)) for j in range(19)]) for i in range(25)]),
       'layout': 'mindmap-right', 'themeId': 'classic-blue', 'relations': [], 'summaries': [], 'canvas': {}}
server = subprocess.Popen(['node', str(TREE / 'tools/serve.mjs'), str(PORT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    time.sleep(1)
    with sync_playwright() as p:
        browser = p.chromium.launch()
        opens, types = [], []
        for _ in range(5):
            context = browser.new_context(viewport={'width': 1440, 'height': 900})
            page = context.new_page()
            page.goto(f'http://127.0.0.1:{PORT}/index.html')
            page.evaluate('v => localStorage.setItem("mindflow.doc.p", v)', json.dumps(DOC))
            start = time.perf_counter()
            page.goto(f'http://127.0.0.1:{PORT}/editor.html?id=p')
            page.wait_for_function('() => document.querySelectorAll(".nodes-layer .phasec-formula").length >= 501', timeout=60000)
            page.evaluate('() => new Promise(r => requestAnimationFrame(() => setTimeout(r)))')
            opens.append((time.perf_counter() - start) * 1000)
            page.wait_for_timeout(500)
            # 打字：在一個節點下加子節點、打 10 個字、按 Enter 提交到畫面更新完
            page.click('.nodes-layer .mind-node[data-node-id="root"]', position={'x': 6, 'y': 6})
            start = time.perf_counter()
            page.keyboard.press('Tab')
            page.keyboard.type('一二三四五六七八九十')
            page.keyboard.press('Enter')
            page.evaluate('() => new Promise(r => requestAnimationFrame(() => setTimeout(r)))')
            types.append((time.perf_counter() - start) * 1000)
            context.close()
        browser.close()
finally:
    server.terminate()
    server.wait()
print(f'{LABEL}: 開圖中位 {statistics.median(opens):.0f} ms（{", ".join(f"{v:.0f}" for v in opens)}）；建節點打 10 字提交中位 {statistics.median(types):.0f} ms；server PID {server.pid} 埠 {PORT} 已關閉')
