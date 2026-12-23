"""B8-1：1,309 個節點的圖打字，每打一個字花多久。headless。

用法：python tools/guard.py --browsers 1 --timeout 900 -- python <樹>/tests/e2e/b8/perf.py <要測的樹> [埠]
sync＝按下去到字和框都排好（含強制排版）；task＝瀏覽器整個為這個字忙多久（含工具列重擺、存草稿的排程）。
"""
import contextlib, subprocess, sys, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
TREE = Path(sys.argv[1]).resolve()
PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 20221
URL = f'http://127.0.0.1:{PORT}'
SEED = """async () => {
  const store = await import('/js/store.js')
  let count = 1
  const node = (id, text, children = [], more = {}) => ({ id, text, children, ...more })
  const branches = Array.from({ length: 12 }, (_, i) => node(`b${i}`, `分支${i}`, [], { side: i % 2 ? 'left' : 'right' }))
  count += 12
  const groups = []
  for (let i = 0; count < 1309; i += 1) {
    if (i % 8 === 0) { const g = node(`g${i}`, `群組${i}`); groups.push(g); branches[groups.length % 12].children.push(g) }
    else groups.at(-1).children.push(node(`n${i}`, `節點 ${i}`))
    count += 1
  }
  store.createDocument({ id: 'doc', title: '假資料', layout: 'mindmap-both', root: node('root', '中心主題', branches) })
  await store.flushStorage?.()
  return count
}"""
TEXT = '打字中的框要跟著長大每一個字都量一次看看大圖會不會卡' * 6


def p(values, q):
    return sorted(values)[min(len(values) - 1, int(len(values) * q))]


server = subprocess.Popen(['node', 'tools/serve.mjs', str(PORT)], cwd=TREE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
print('server pid', server.pid, 'port', PORT, 'tree', TREE.name)
try:
    for _ in range(100):
        with contextlib.suppress(Exception):
            urllib.request.urlopen(URL + '/index.html', timeout=1)
            break
        time.sleep(.1)
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        page = browser.new_context(viewport={'width': 1280, 'height': 800}).new_page()
        page.set_default_timeout(120000)
        page.goto(URL + '/index.html')
        print('nodes', page.evaluate(SEED))
        page.goto(URL + '/editor.html?id=doc')
        page.wait_for_selector('.mind-node[data-node-id="n5"]')
        page.wait_for_timeout(4000)
        page.evaluate("document.querySelector('.mind-node[data-node-id=\"n5\"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))")
        page.wait_for_selector('.mind-node.is-editing')
        page.wait_for_timeout(1500)
        cdp = page.context.new_cdp_session(page)
        cdp.send('Performance.enable')
        busy = lambda: {m['name']: m['value'] for m in cdp.send('Performance.getMetrics')['metrics']}['TaskDuration'] * 1000
        sync, task = [], []
        for character in TEXT:
            before = busy()
            sync.append(page.evaluate("c => { const t = performance.now(); document.execCommand('insertText', false, c); document.body.offsetHeight; return performance.now() - t }", character))
            page.evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))")
            task.append(busy() - before)
        box = page.locator('.mind-node.is-editing').bounding_box()
        print('chars', len(sync), 'box', round(box['width']), round(box['height']))
        for name, values in (('sync', sync), ('task', task)):
            print(f'{name}: 中位 {p(values, .5):.1f} ms, 最慢5% {p(values, .95):.1f} ms, 最慢 {max(values):.1f} ms')
        browser.close()
finally:
    server.terminate()
    server.wait(10)
    print('server closed', server.returncode is not None)
