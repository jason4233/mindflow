"""B10-9：整份備份丟到首頁（匯入鈕、拖進來、雙擊開檔）不能建圖，要講清楚去哪裡放回來；別的不是心智圖的檔也不能變空白圖。
用法：python tools/guard.py --browsers 1 --timeout 300 -- python -u <樹>/tests/e2e/b10/backup-import.py <要測的樹> [埠]
雙擊開檔只考網頁這一段（window.__mindflowOpenFile，電腦版主程式呼叫的同一個入口），不開 Electron。"""
import json, subprocess, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
tree = Path(sys.argv[1]).resolve()
port = sys.argv[2] if len(sys.argv) > 2 else '20389'
doc = lambda id: json.dumps({'id': id, 'title': id, 'root': {'id': 'r', 'text': id, 'children': []}})
BACKUP = json.dumps({'version': 1, 'createdAt': '2026-01-01T00:00:00Z', 'reason': 'export', 'entries': {
    'mindflow.docs': json.dumps({'docs': [{'id': 'a'}, {'id': 'b'}], 'trash': [{'id': 'c'}]}),
    'mindflow.doc.a': doc('a'), 'mindflow.doc.b': doc('b'), 'mindflow.doc.c': doc('c')}})
# 名稱, 內容, 訊息裡一定要有的字
FILES = [('MindFlow-backup-20261223.json', BACKUP, ['整份備份', '3 份圖', '手機備份', '從檔案還原']),
         ('別人的.json', '{"name":"x","items":[1]}', ['沒有匯入']),
         ('空殼.json', '{"root":{}}', ['沒有匯入']),
         ('空殼.mindflow', '{"root":{"id":"r"}}', ['沒有匯入']),
         ('壞掉.json', BACKUP[:80], ['檔案壞掉'])]
DROP = """([name, text]) => { const t = new DataTransfer(); t.items.add(new File([text], name, { type: 'application/json' }))
  window.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: t })) }"""
STATE = """async () => { const store = await import('/js/store.js'); const toast = [...document.querySelectorAll('[role="status"], .toast, #toast')].find(e => !e.hidden && e.textContent.includes('匯入'))
  return { docs: store.listDocuments().length, toast: toast?.textContent ?? '' } }"""

server = subprocess.Popen(['node', 'tools/serve.mjs', port], cwd=tree, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
print('server pid', server.pid, 'port', port)
failed = []
try:
    time.sleep(1.5)
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for name, text, words in FILES:
            for way in ('匯入鈕', '拖進來', '雙擊開檔'):
                context = browser.new_context()
                page = context.new_page()
                page.goto(f'http://127.0.0.1:{port}/index.html')
                page.wait_for_selector('[data-dashboard-import]', state='attached'); page.wait_for_timeout(300)
                before = page.evaluate(STATE)['docs']
                answer = None
                if way == '匯入鈕':
                    page.locator('input[type="file"][accept*=".mindflow"]').set_input_files({'name': name, 'mimeType': 'application/json', 'buffer': text.encode()})
                elif way == '拖進來':
                    page.evaluate(DROP, [name, text])
                else:
                    answer = page.evaluate('([name, text]) => window.__mindflowOpenFile({ name, text })', [name, text])
                page.wait_for_timeout(1500)
                went = 'editor' in page.url
                got = page.evaluate(STATE)
                message = (answer or {}).get('message') or got['toast']
                ok = not went and got['docs'] == before and all(w in message for w in words)
                # 要照著做的話：5 秒後還看得到
                if ok and '整份備份' in words and way != '雙擊開檔':
                    page.wait_for_timeout(3500); ok = '從檔案還原' in page.evaluate(STATE)['toast']
                print('綠' if ok else '紅', way, name, '' if ok else {'建了圖': went or got['docs'] != before, '訊息': message}, flush=True)
                if not ok:
                    failed.append(way + name)
                context.close()
        # 首頁正在改檔名：不換頁、字還在；沒通過的檔不會把首頁鎖住；開始匯入之後打的字不收
        GOOD = doc('good')
        page = browser.new_page()
        page.goto(f'http://127.0.0.1:{port}/index.html')
        page.wait_for_selector('[data-dashboard-import]', state='attached'); page.wait_for_timeout(300)
        page.evaluate('([n, t]) => window.__mindflowOpenFile({ name: n, text: t })', ['第一份.mindflow', doc('第一份')])
        page.wait_for_url('**/editor.html*'); page.wait_for_timeout(500)
        page.goto(f'http://127.0.0.1:{port}/index.html'); page.wait_for_selector('.document-title-button')
        opened = '([n, t]) => window.__mindflowOpenFile({ name: n, text: t })'
        page.locator('.document-title-button').first.press('F2'); page.keyboard.insert_text('週四企劃123')
        answer = page.evaluate(opened, ['別的.mindflow', GOOD])
        kept = page.locator('.inline-rename').input_value()
        page.keyboard.press('Enter'); page.wait_for_timeout(300)
        page.evaluate(opened, ['壞掉.mindflow', '{'])
        page.locator('.document-title-button').first.press('F2'); page.wait_for_timeout(100)
        free = page.locator('.inline-rename').count(); page.keyboard.press('Escape')
        # 匯入開始的同一刻按 F2 打字：進不去
        late = page.evaluate("""async ([n, t]) => { const button = document.querySelector('.document-title-button'); button.focus()
          const work = window.__mindflowOpenFile({ name: n, text: t }); const held = document.body.inert && document.activeElement !== button; await work; return held }""", ['好的.mindflow', GOOD])
        page.wait_for_url('**/editor.html*')
        # 讀檔很慢：讀完之前一直鎖著；換頁被擋掉：15 秒後放開，之後不會再自己換走
        held = []; slow = browser.new_page(); slow.clock.install()
        slow.route('**/editor.html*', lambda route: held.append(route))
        slow.goto(f'http://127.0.0.1:{port}/index.html'); slow.wait_for_selector('[data-dashboard-import]', state='attached'); slow.wait_for_timeout(300)
        slow.evaluate('''([n, t]) => { const read = File.prototype.text; File.prototype.text = function () { return new Promise(done => { window.__go = () => done(read.call(this)) }) }
          window.__left = window.__mindflowOpenFile({ name: n, text: t }) }''', ['慢的.mindflow', GOOD])
        locked = '() => document.body.inert'
        slow.clock.run_for(40_000); while_reading = slow.evaluate(locked)
        after_read = slow.evaluate('async () => { window.__go(); await window.__left; return document.body.inert }')
        slow.clock.run_for(16_000); freed = len(held) == 1 and not slow.evaluate(locked)
        for route in held:
            route.abort()
        slow.wait_for_timeout(500)
        checks = {'讀檔很慢時一直鎖著': while_reading and after_read, '換頁被擋掉後首頁放開': freed and 'index.html' in slow.url, '改檔名時不換頁': answer['ok'] is False and '還沒弄完' in answer['message'] and kept == '週四企劃123', '壞檔之後首頁照常能用': free == 1, '匯入開始就不收字': late}
        for name, ok in checks.items():
            print('綠' if ok else '紅', name, '' if ok else (answer, kept, free, late, while_reading, after_read, freed, slow.url), flush=True)
            if not ok:
                failed.append(name)
        browser.close()
finally:
    server.terminate(); server.wait(10); print('server closed', server.pid)
print(f'失敗 {len(failed)}/{len(FILES) * 3 + 5}')
sys.exit(1 if failed else 0)
