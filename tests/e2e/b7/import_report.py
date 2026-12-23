"""B7-3／B7-4：首頁匯入後的說明。Markdown 的網路圖片要點名；中心主題本來就沒字的 .mm 用檔名。headless、假資料。

用法：python tools/guard.py --browsers 1 --timeout 600 -- python <樹>/tests/e2e/b7/import_report.py [截圖資料夾]
自己開 tools/serve.mjs（埠 20202，可用 B7_PORT 換）、自己關。
"""
import contextlib, os, subprocess, sys, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
TREE = Path(__file__).resolve().parents[3]
PORT = int(os.environ.get('B7_PORT', 20202))
URL = f'http://127.0.0.1:{PORT}'
SHOTS = Path(sys.argv[1]) if len(sys.argv) > 1 else None
# 照 Freeplane 新檔的寫法：中心主題只有內建代號，沒有自己的字
EMPTY_MM = '<map version="freeplane 1.9.8"><node LOCALIZED_TEXT="new_mindmap" ID="ID_1"><hook NAME="MapStyle"/></node></map>'
TEXT_MM = '<map version="1.0.1"><node TEXT="有字的中心" ID="ID_1"/></map>'
MD = '# 圖片筆記\n\n- ![流程圖](https://example.invalid/flow.png)\n- ![](https://example.invalid/a/photo.jpg)\n'
failed = []


def check(name, ok, detail=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  {detail}' if detail and not ok else ''))
    if not ok:
        failed.append(name)


def main():
    server = subprocess.Popen(['node', 'tools/serve.mjs', str(PORT)], cwd=TREE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    print('server pid', server.pid, 'port', PORT)
    try:
        for _ in range(100):
            with contextlib.suppress(Exception):
                urllib.request.urlopen(URL + '/index.html', timeout=1)
                break
            time.sleep(.1)
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            page = browser.new_context(viewport={'width': 390, 'height': 844}).new_page()
            errors, outside = [], []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.on('request', lambda request: 'example.invalid' in request.url and outside.append(request.url))

            def bring(name, text):
                page.goto(URL + '/index.html')
                page.wait_for_selector('input[type=file]', state='attached')
                page.wait_for_timeout(600)
                page.locator('input[type=file][accept*=".mm"]').set_input_files({'name': name, 'mimeType': 'text/plain', 'buffer': text.encode('utf-8')})
                page.wait_for_selector('.import-report')
                page.wait_for_selector('.mind-node')
                page.wait_for_timeout(700)
                root = page.locator('.mind-node .mind-node__text').first.inner_text()
                title = page.input_value('#document-title')
                if SHOTS:
                    SHOTS.mkdir(parents=True, exist_ok=True)
                    page.screenshot(path=str(SHOTS / (name.replace('.', '-') + '.png')))
                return root, title, page.locator('.import-report').inner_text()

            root, title, report = bring('fp_essay.mm', EMPTY_MM)
            check('empty_center_uses_file_name', root == 'fp_essay' and title == 'fp_essay', (root, title))
            check('report_says_center_was_empty', '中心主題本來就沒有字' in report and '檔名' in report, report)
            root, title, report = bring('有字.mm', TEXT_MM)
            check('center_with_text_is_kept', root == '有字的中心' and '本來就沒有字' not in report, (root, report))
            root, title, report = bring('筆記.md', MD)
            check('report_names_web_images', '已知沒帶到的有 2 樣' in report and '「流程圖」' in report and '「photo.jpg」' in report, report)
            check('images_not_downloaded', not outside, outside)
            check('no_page_errors', not errors, errors)
            browser.close()
    finally:
        server.terminate()
        server.wait(10)
        print('server closed', server.pid, server.returncode is not None)
    print('FAILED:' if failed else 'ALL PASS', ' '.join(failed))
    sys.exit(1 if failed else 0)


main()
