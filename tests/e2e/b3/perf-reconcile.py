"""5000 個節點的檔，對帳本身（收字＋比對）跑 3 次取中間值。用法：python tests/e2e/b3/perf-reconcile.py <樹>"""
import subprocess, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
TREE = Path(sys.argv[1]).resolve()
PORT = 18977
RUN = '''async () => {
  const { reconcile } = await import('./js/io/formats/reconcile.js'); const { importForeignFile } = await import('./js/io/formats/index.js')
  const items = Array.from({ length: 4999 }, (_, i) => i)
  const mm = '<map><node TEXT="中心">' + items.map(i => `<node TEXT="節點 ${i}"><richcontent TYPE="NOTE"><html><body><p>備註 ${i} <b>粗體</b></p></body></html></richcontent></node>`).join('') + '</node></map>'
  const opml = '<opml><body><outline text="中心">' + items.map(i => `<outline text="節點 ${i}" description="說明 ${i}" xmlUrl="https://example.com/${i}"/>`).join('') + '</outline></body></opml>'
  const out = {}
  for (const [extension, source] of [['.mm', mm], ['.opml', opml]]) {
    const bytes = new TextEncoder().encode(source)
    const doc = await importForeignFile(extension, bytes, 'p')
    const times = []; let lines = 0
    for (let run = 0; run < 3; run += 1) { const start = performance.now(); lines = (await reconcile(extension, bytes, doc)).length; times.push(performance.now() - start) }
    out[extension] = { median: Math.round(times.sort((a, b) => a - b)[1]), lines }
  }
  return out
}'''
server = subprocess.Popen(['node', str(TREE / 'tools/serve.mjs'), str(PORT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    time.sleep(1)
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page()
        page.goto(f'http://127.0.0.1:{PORT}/index.html')
        result = page.evaluate(RUN)
        print(result)
        browser.close()
finally:
    server.terminate()
    server.wait()
    print(f'server PID {server.pid} 埠 {PORT} 已關閉')
sys.exit(0 if all(item['median'] < 1000 for item in result.values()) else 1)
