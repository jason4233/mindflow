"""B7-2：自己取名的版本連分支單獨設過的排法一起記；自動版本沒有這項資料，照現在的樣子。開圖不能多寫東西。headless、假資料。

用法：python tools/guard.py --browsers 1 --timeout 600 -- python <樹>/tests/e2e/b7/version_layout.py
自己開 tools/serve.mjs（埠 20201，可用 B7_PORT 換）、自己關。
"""
import contextlib, os, subprocess, sys, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
TREE = Path(__file__).resolve().parents[3]
PORT = int(os.environ.get('B7_PORT', 20201))
URL = f'http://127.0.0.1:{PORT}'
SEED = """async () => {
  const store = await import('/js/store.js')
  const node = (id, text, children = [], more = {}) => ({ id, text, children, ...more })
  const root = node('root', '中心主題', [node('a', '甲', [node('a1', '甲一'), node('a2', '甲二')], { side: 'right' })])
  store.createDocument({ id: 'doc', title: '假資料', layout: 'mindmap-both', root })
  // 一份升級前就有的版本：沒有排法資料
  const old = { id: 'snapshot_old', createdAt: '2020-01-01T00:00:00.000Z', nodeCount: 2, document: structuredClone(store.loadDocument('doc')) }
  old.document.root.children[0].children.pop()
  localStorage.setItem('mindflow.history.doc', JSON.stringify([old]))
  await store.flushStorage?.()
}"""
ACT = "async ([name, ...args]) => (await import('/js/editor/actions.js')).runAction(name, ...args)"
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
            page = browser.new_context(viewport={'width': 1280, 'height': 800}).new_page()
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.goto(URL + '/index.html')
            page.evaluate(SEED)

            def open_doc():
                page.goto(URL + '/editor.html?id=doc')
                page.wait_for_selector('.mind-node[data-node-id="a1"]')
                page.wait_for_timeout(600)

            def shape():
                """甲一、甲二是上下排（預設）還是左右排（組織圖）"""
                page.wait_for_timeout(500)
                a, b = (page.locator(f'.mind-node[data-node-id="{i}"]').bounding_box() for i in ('a1', 'a2'))
                return '左右' if abs(a['y'] - b['y']) < 5 else '上下'

            def branch(structure):
                page.locator('.mind-node[data-node-id="a"]').click()
                page.evaluate(ACT, ['setStructure', structure])
                page.wait_for_timeout(300)

            def save_version(name):
                page.evaluate(ACT, ['history'])
                page.fill('.history-save input', name)
                page.click('.history-save button')
                page.wait_for_timeout(500)
                page.click('.history-panel button[aria-label="關閉歷史版本"]')

            def restore(pick):
                page.evaluate(ACT, ['history'])
                page.locator('.history-list__item').filter(has_text=pick).first.click()
                page.click('[data-version-restore]')
                page.click('[data-version-confirm]')
                page.wait_for_timeout(900)

            def auto_version():
                """自動版本是 store.js 存的；這裡直接要它存一份現在的內容"""
                page.wait_for_timeout(100)
                stamp = page.evaluate("""async () => { const s = await import('/js/store.js')
                  return s.createDocumentSnapshot(s.loadDocument('doc')).id }""")
                page.wait_for_timeout(100)
                return stamp

            def restore_id(snapshot_id):
                page.evaluate(ACT, ['history'])
                page.click(f'.history-list__item[data-snapshot-id="{snapshot_id}"]')
                page.click('[data-version-restore]')
                page.click('[data-version-confirm]')
                page.wait_for_timeout(900)

            # 小地圖開關第一次會記下來，線上版也這樣
            stored = "JSON.stringify(Object.entries(localStorage).filter(([key]) => key !== 'mindflow.minimap.open').sort())"
            before = page.evaluate(stored)
            open_doc()
            check('start_is_vertical', shape() == '上下')
            page.wait_for_timeout(1500)
            check('opening_writes_nothing', page.evaluate(stored) == before)
            branch('org')
            check('branch_set_to_org', shape() == '左右')
            auto_org = auto_version()
            save_version('組織圖時')
            branch('mindmap-right')
            check('branch_changed_back', shape() == '上下')

            restore('組織圖時')
            check('named_version_brings_branch_layout_back', shape() == '左右', shape())
            page.evaluate(ACT, ['undo'])
            check('one_undo_returns_current_layout', shape() == '上下', shape())
            restore('組織圖時')
            open_doc()
            check('restored_layout_survives_reload', shape() == '左右', shape())
            branch('mindmap-right')
            restore_id(auto_org)
            check('auto_version_keeps_current_layout', shape() == '上下', shape())
            branch('org')
            restore_id('snapshot_old')
            node = page.locator('.mind-node[data-node-id="a2"]').count()
            branch_state = page.evaluate("JSON.parse(localStorage.getItem('mindflow.gamma.doc')).structures.a ?? null")
            check('old_version_without_data_keeps_current_layout', node == 0 and branch_state == 'org', (node, branch_state))
            check('no_page_errors', not errors, errors)
            browser.close()
    finally:
        server.terminate()
        server.wait(10)
        print('server closed', server.pid, server.returncode is not None)
    print('FAILED:' if failed else 'ALL PASS', ' '.join(failed))
    sys.exit(1 if failed else 0)


main()
