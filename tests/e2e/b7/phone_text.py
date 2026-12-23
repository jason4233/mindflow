"""B7-1：手機打字中長按交給系統（選字、複製、貼上），沒在打字照舊開我們的選單。390×844 觸控、headless、不開任何權限。

用法：python tools/guard.py --browsers 1 --timeout 600 -- python <樹>/tests/e2e/b7/phone_text.py
自己開 tools/serve.mjs（埠 20200，可用 B7_PORT 換）、自己關。
"""
import contextlib, os, subprocess, sys, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
TREE = Path(__file__).resolve().parents[3]
PORT = int(os.environ.get('B7_PORT', 20200))
URL = f'http://127.0.0.1:{PORT}'
SEED = """async () => {
  const store = await import('/js/store.js')
  const node = (id, text, children = [], more = {}) => ({ id, text, children, ...more })
  store.createDocument({ id: 'doc', title: '假資料', layout: 'mindmap-both', root: node('root', '中心主題', [node('a', '甲', [], { side: 'right' }), node('b', '乙', [], { side: 'right' })]) })
  await store.flushStorage?.()
}"""
# 模擬手機長按送出的 contextmenu；回傳「我們有沒有擋掉系統的」和「我們的選單有沒有開」
PRESS = """([selector, pointerType, button]) => {
  const target = document.querySelector(selector), r = target.getBoundingClientRect()
  const event = new PointerEvent('contextmenu', { bubbles: true, cancelable: true, pointerType, button: button ?? 2, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 })
  target.dispatchEvent(event)
  const menu = document.querySelector('.context-menu')
  const result = { blocked: event.defaultPrevented, menu: !menu.hidden }
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  return result
}"""
NODE = '.mind-node[data-node-id="a"]'
TEXT = NODE + ' .mind-node__text'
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
            context = browser.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True)
            page = context.new_page()
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.goto(URL + '/index.html')
            page.evaluate(SEED)
            page.goto(URL + '/editor.html?id=doc')
            page.wait_for_selector('.mind-node')
            page.wait_for_timeout(600)

            got = page.evaluate(PRESS, [TEXT, 'touch'])
            check('idle_long_press_opens_our_menu', got == {'blocked': True, 'menu': True}, got)

            def edit():
                box = page.locator(NODE).bounding_box()
                x, y = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
                page.touchscreen.tap(x, y)
                page.wait_for_timeout(80)
                page.touchscreen.tap(x, y)
                page.wait_for_selector(NODE + '.is-editing')

            edit()
            got = page.evaluate(PRESS, [TEXT, 'touch'])
            check('editing_long_press_on_text_goes_to_system', got == {'blocked': False, 'menu': False}, got)
            got = page.evaluate(PRESS, [NODE, 'touch'])
            check('editing_long_press_on_node_padding_goes_to_system', got == {'blocked': False, 'menu': False}, got)
            check('still_editing_after_long_press', page.locator(NODE + '.is-editing').count() == 1)
            # 模擬器量到：手機點兩下選詞，系統送的是 pointerType=mouse、button=-1 的 contextmenu
            got = page.evaluate(PRESS, [TEXT, 'mouse', -1])
            check('editing_double_tap_word_keeps_editing', got == {'blocked': False, 'menu': False} and page.locator(NODE + '.is-editing').count() == 1, got)
            if not page.locator(NODE + '.is-editing').count():
                edit()
            page.wait_for_timeout(700)  # touch.js 在點兩下後 500ms 內本來就擋原生 dblclick
            page.keyboard.press('End')
            page.keyboard.insert_text(' 乙丙')
            selected = page.evaluate(f"""() => {{ const t = document.querySelector('{TEXT}'); getSelection().setBaseAndExtent(t.firstChild, 0, t.firstChild, 1)
              t.dispatchEvent(new MouseEvent('dblclick', {{ bubbles: true, cancelable: true }})); return String(getSelection()) }}""")
            check('editing_double_tap_keeps_the_word', selected == '甲', repr(selected))
            page.keyboard.press('Enter')
            page.wait_for_timeout(700)
            edit()
            got = page.evaluate(PRESS, [TEXT, 'mouse'])
            check('mouse_right_click_while_editing_unchanged', got == {'blocked': True, 'menu': True}, got)

            # 真的複製一段帶格式的字（使用者按鍵，不需要權限），貼進打字中的節點
            page.keyboard.press('Escape')
            page.evaluate("""() => { const d = document.createElement('div'); d.id = 'b7-src'; d.style.cssText = 'position:fixed;top:0;left:0;z-index:9999;background:#fff;user-select:text'
              d.innerHTML = '<b style="color:red">粗字</b><br><i>第二行</i>'; document.body.append(d); getSelection().selectAllChildren(d); document.execCommand('copy'); d.remove() }""")
            edit()
            page.keyboard.press('End')
            page.keyboard.press('Control+V')
            page.wait_for_timeout(200)
            html = page.evaluate(f"document.querySelector('{TEXT}').innerHTML")
            check('paste_while_editing_keeps_only_text', '粗字' in html and '第二行' in html and '<b' not in html and '<i' not in html and 'color' not in html, html)
            page.keyboard.press('Enter')
            page.wait_for_timeout(500)
            text = page.evaluate(f"document.querySelector('{TEXT}').innerText")
            check('pasted_newline_is_kept', '\n' in text.strip(), repr(text))
            page.evaluate("async () => (await import('/js/editor/actions.js')).runAction('undo')")
            page.wait_for_timeout(500)
            text = page.evaluate(f"document.querySelector('{TEXT}').innerText")
            check('one_undo_returns_to_before_paste', text.strip() == '甲 乙丙', repr(text))
            check('no_page_errors', not errors, errors)
            browser.close()
    finally:
        server.terminate()
        server.wait(10)
        print('server closed', server.pid, server.returncode is not None)
    print('FAILED:' if failed else 'ALL PASS', ' '.join(failed))
    sys.exit(1 if failed else 0)


main()
