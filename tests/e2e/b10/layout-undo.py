"""B10-4：換版型後復原、重做，畫面和選取都回到原本那樣。
用法：python tools/guard.py --browsers 1 --timeout 600 -- python -u <樹>/tests/e2e/b10/layout-undo.py <要測的樹> [埠]"""
import contextlib, os, subprocess, sys, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

tree = Path(sys.argv[1]).resolve()
os.environ['MF_PORT'] = sys.argv[2] if len(sys.argv) > 2 else '20380'
harness = tree / 'tests/e2e/b9a/canvas.py'
g = {'__name__': 'harness', '__file__': str(harness)}
argv, sys.argv = sys.argv, ['canvas.py', str(tree), 'b10']
exec(harness.read_text(encoding='utf-8').split('\ndef main():')[0], g)
sys.argv = argv
S, expect, make_doc, node = (g[k] for k in ('S', 'expect', 'make_doc', 'node'))


def deep():
    child = node('n10', '最末端')
    for i in range(9, 0, -1):
        child = node(f'n{i}', f'第 {i} 層', [child], **({'side': 'right'} if i == 1 else {}))
    return make_doc(root=node('root', '中心主題', [child, node('z', '旁枝', side='left')]))


def selected(s):
    return s.page.evaluate("() => [...document.querySelectorAll('.nodes-layer .mind-node.is-selected')].map(e => e.dataset.nodeId)")


def near(a, b):
    return all(abs(x - y) < 1 for x, y in zip(a, b))


def run(browser, phone):
    s = S(browser, 'lu', deep(), phone=phone)
    # 平移到末端節點看得到的地方再選它
    s.page.evaluate("async () => (await import('/js/editor/actions.js')).runAction('setLayout', 'mindmap-right')"); s.wait(700)
    s.page.evaluate("id => window.dispatchEvent(new CustomEvent('mindflow:focusnode', { detail: { id } }))", 'n10'); s.wait(700)
    before, picked = s.view(), selected(s)
    expect(picked == ['n10'], f'沒選到末端 {picked}')
    s.act('setLayout', 'org'); s.wait(700)
    switched = s.view()
    for round in (1, 2):
        s.act('undo'); s.wait(800)
        expect(near(s.view(), before) and selected(s) == picked, f'第 {round} 次復原 畫面 {before}→{s.view()} 選取 {selected(s)}')
        s.act('redo'); s.wait(800)
        expect(near(s.view(), switched) and selected(s) == picked, f'第 {round} 次重做 畫面 {switched}→{s.view()} 選取 {selected(s)}')
    s.close()


server = subprocess.Popen(['node', 'tools/serve.mjs', os.environ['MF_PORT']], cwd=tree, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
print('server pid', server.pid, 'port', os.environ['MF_PORT'])
failed = []
try:
    for _ in range(100):
        with contextlib.suppress(Exception):
            urllib.request.urlopen(g['BASE'] + '/index.html', timeout=1); break
        time.sleep(.1)
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for phone in (False, True):
            name = '手機' if phone else '電腦'
            try:
                run(browser, phone); print('綠', name, flush=True)
            except Exception as e:
                failed.append(name); print('紅', name, str(e).split('\n')[0][:300], flush=True)
                for context in browser.contexts:
                    context.close()
        browser.close()
finally:
    server.terminate(); server.wait(10); print('server closed', server.pid)
sys.exit(1 if failed else 0)
