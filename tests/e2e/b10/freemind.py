"""B10-6：FreeMind 檔 TEXT="" 而標題在 richcontent。
用法：python tools/guard.py --browsers 1 --timeout 120 -- python -u <樹>/tests/e2e/b10/freemind.py <要測的樹> [埠]"""
import subprocess, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
tree = Path(sys.argv[1]).resolve()
port = sys.argv[2] if len(sys.argv) > 2 else '20382'
XML = '<map version="1.0.1"><node TEXT=""><richcontent TYPE="NODE"><html><body><p>Real title</p></body></html></richcontent><node TEXT=""/></node></map>'
server = subprocess.Popen(['node', 'tools/serve.mjs', port], cwd=tree, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
print('server pid', server.pid, 'port', port)
ok = False
try:
    time.sleep(1.5)
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        page = browser.new_page()
        page.goto(f'http://127.0.0.1:{port}/css/base.css')
        ok = True
        for blank in ('', '  '):
            got = page.evaluate("""async xml => {
              const { importForeignFile } = await import('/js/io/formats/index.js')
              const doc = await importForeignFile('.mm', new TextEncoder().encode(xml), '檔名.mm')
              return { title: doc.root.text, child: doc.root.children[0].text, dropped: doc.dropped ?? [], notice: doc.notice ?? '' }
            }""", XML.replace('TEXT=""><rich', f'TEXT="{blank}"><rich'))
            good = got['title'] == 'Real title' and got['child'] == '' and not any('Real title' in line for line in got['dropped']) and '沒有字' not in got['notice']
            ok = ok and good
            print('綠' if good else '紅', repr(blank), got)
        browser.close()
finally:
    server.terminate(); server.wait(10); print('server closed', server.pid)
sys.exit(0 if ok else 1)
