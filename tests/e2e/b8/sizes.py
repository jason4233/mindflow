"""B8：沒有字的節點，大小跟線上版一樣不一樣（圖片、圖示、備註、連結、什麼都沒有）。headless、假資料。

用法：python tools/guard.py --browsers 1 --timeout 600 -- python <樹>/tests/e2e/b8/sizes.py <線上版的樹>
自己開 tools/serve.mjs（埠 20225、20226）、自己關。有圖片或圖示的節點差一個像素就失敗。
"""
import contextlib, subprocess, sys, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
TREES = [Path(sys.argv[1]).resolve(), Path(__file__).resolve().parents[3]]
PORTS = [20225, 20226]
PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
SEED = """async (png) => {
  const store = await import('/js/store.js')
  const img = (w, h) => ({ src: png, w, h })
  const kinds = {
    image: { image: img(120, 80) }, image_small: { image: img(48, 36) }, image_wide: { image: img(360, 100) },
    image_icon: { image: img(120, 80), icons: ['priority:1'] }, image_note: { image: img(120, 80), notes: '備註', link: 'https://example.com' },
    image_fixed: { image: img(120, 80), style: { lineStyle: 'inherit|width=200' } }, image_circle: { image: img(120, 80), style: { shape: 'circle' } },
    icon: { icons: ['priority:1'] }, icons3: { icons: ['priority:1', 'flag:red', 'progress:50'] }, sticker: { icons: ['sticker:star'] },
    note: { notes: '備註' }, link: { link: 'https://example.com' }, nothing: {}
  }
  const children = Object.entries(kinds).map(([id, more], i) => ({ id, text: '', children: [], side: i % 2 ? 'left' : 'right', ...more }))
  const deep = { id: 'p', text: '上層', side: 'right', children: Object.entries(kinds).map(([id, more]) => ({ id: 'deep_' + id, text: '', children: [], ...more })) }
  store.createDocument({ id: 'doc', title: '假資料', layout: 'mindmap-both', root: { id: 'root', text: '中心', children: [...children, deep] } })
  await store.flushStorage?.()
}"""
SIZES = "Object.fromEntries([...document.querySelectorAll('.mind-node')].map(e => [e.dataset.nodeId, [e.offsetWidth, e.offsetHeight]]))"

servers = [subprocess.Popen(['node', 'tools/serve.mjs', str(port)], cwd=tree, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) for tree, port in zip(TREES, PORTS)]
print('server pid', [s.pid for s in servers], 'ports', PORTS)
results = []
try:
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for port in PORTS:
            url = f'http://127.0.0.1:{port}'
            for _ in range(100):
                with contextlib.suppress(Exception):
                    urllib.request.urlopen(url + '/index.html', timeout=1)
                    break
                time.sleep(.1)
            page = browser.new_context(viewport={'width': 1280, 'height': 800}).new_page()
            page.goto(url + '/index.html')
            page.evaluate(SEED, PNG)
            page.goto(url + '/editor.html?id=doc')
            page.wait_for_selector('.mind-node[data-node-id="nothing"]', state='attached')
            page.wait_for_timeout(1500)
            results.append(page.evaluate(SIZES))
            page.context.close()
        browser.close()
finally:
    for server in servers:
        server.terminate()
        server.wait(10)
    print('server closed', all(s.returncode is not None for s in servers))
old, new = results
failed = []
for key in old:
    same = old[key] == new.get(key)
    must = any(word in key for word in ('image', 'icon', 'sticker'))
    print(f'{"SAME" if same else "DIFF"} {key} 線上 {old[key]} 現在 {new.get(key)}')
    if must and not same:
        failed.append(key)
print(f'{len(failed)} FAILED: {" ".join(failed)}' if failed else 'ALL PASS')
sys.exit(1 if failed else 0)
