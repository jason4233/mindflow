"""真檔 md／txt／壞檔從首頁匯入，記下結果。
用法：python tests/e2e/b3/text.py <要測的樹> <before|after>（埠用 MF_PORT，預設 18911）
"""
import csv, os, subprocess, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
TREE = Path(sys.argv[1]).resolve()
LABEL = sys.argv[2]
EVIDENCE = Path(__file__).resolve().parents[4] / 'evidence' / 'b3'
REAL = EVIDENCE / 'real-samples'
OUT = EVIDENCE / 'text'
OUT.mkdir(parents=True, exist_ok=True)
PORT = int(os.environ.get('MF_PORT', 18911))
BASE = f'http://127.0.0.1:{PORT}'
SHOTS = {'gitignore_readme.md', 'rfc9110.txt', 'requests_req.txt', 'big5.txt'}
files = sorted([*(REAL / 'files').glob('*.md'), *(REAL / 'files').glob('*.txt'),
                *(p for p in (REAL / 'bad').iterdir() if p.suffix in ('.md', '.txt', '.opml', '.mm')),
                REAL / 'files' / 'msoffcrypto_password.docx'])
SUMMARY = '''() => { const d = JSON.parse(localStorage.getItem("mindflow.doc." + new URLSearchParams(location.search).get("id")))
  let nodes = 0, notes = 0; const walk = n => { nodes++; if (n.notes) notes++; n.children.forEach(walk) }; walk(d.root)
  const floating = d.root.children.filter(c => (c.icons || []).some(i => i.startsWith("__floating__:"))).length
  return { nodes, floating, notes, root: d.root.text.slice(0, 40).replace(/\\n/g, "⏎") } }'''

server = subprocess.Popen(['node', str(TREE / 'tools/serve.mjs'), str(PORT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
print(f'server PID {server.pid} port {PORT}')
rows = []
try:
    time.sleep(0.8)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        for path in files:
            context = browser.new_context(viewport={'width': 1280, 'height': 800}, locale='zh-TW')
            page = context.new_page()
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto(BASE + '/index.html')
            page.set_input_files('input[type=file][accept*=".mindflow"]', str(path))
            result = ''
            for _ in range(600):
                page.wait_for_timeout(100)
                if 'editor.html' in page.url:
                    try:
                        page.wait_for_selector('.mind-node', timeout=60000)
                        page.wait_for_timeout(600)
                        s = page.evaluate(SUMMARY)
                        result = f"匯入：節點 {s['nodes']}、獨立圖 {s['floating']}、有備註 {s['notes']}、中心「{s['root']}」"
                    except Exception as error:
                        result = f'開啟失敗：{str(error).splitlines()[0][:120]}'
                    break
                toast = page.get_by_text('沒有匯入：')
                if toast.count():
                    result = toast.first.inner_text().strip()
                    break
            result = result or '60 秒沒有反應'
            if errors:
                result += f'｜頁面錯誤 {errors[0][:80]}'
            if path.name in SHOTS:
                page.screenshot(path=OUT / f'{LABEL}-{path.name}.png')
            rows.append((path.name, result))
            print(f'{path.name}\t{result}', flush=True)
            context.close()
        browser.close()
finally:
    server.terminate()
    server.wait()
    print(f'server PID {server.pid} 已關閉')
with open(OUT / f'{LABEL}.csv', 'w', encoding='utf-8-sig', newline='') as handle:
    csv.writer(handle).writerows(rows)
