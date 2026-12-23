"""打字打到一半離開，字還在不在：真的打字、真的離開（按返回、關分頁、手機返回鍵、進背景、整個 App 被砍掉）。

用法：python tests/e2e/s1b/leave.py <要測的程式資料夾> [編號…]
編號對應小地方清單：D-004、D-021、M-001、M-002、M-003、M-004。有一條沒過就以非零結束。
"""
import sys, time

from lab import Browser, DOC, lost, nodes, run, server, state

SENTENCE = '今天跟店家談到三件事都要在月底前做完'  # 18 個字
NOTE = '這段備註打到一半'
results = []


def check(case, name, ok, detail):
    results.append(ok)
    print(f"{'過' if ok else '沒過'}  {case} {name}：{detail}", flush=True)


def open_note(page, node='a'):
    page.click(f'.mind-node[data-node-id="{node}"]')
    page.keyboard.press('Control+Alt+m')
    page.wait_for_selector('.feature-drawer:not([hidden]) [data-note-editor]')
    page.keyboard.type(NOTE, delay=40)


def type_center(page, text, delay):
    page.dblclick('.mind-node[data-node-id="root"]')
    page.wait_for_selector('.mind-node.is-editing')
    page.keyboard.press('Control+a')
    page.keyboard.type(text, delay=delay)


def d004(playwright):
    browser = Browser(playwright)
    browser.create()
    page = browser.editor()
    open_note(page)
    page.wait_for_timeout(3000)
    page.click('#back-home')
    page.wait_for_url('**/index.html')
    found = nodes(browser.editor())['nodes']['a']['notes']
    check('D-004', '備註開著按左上返回', found == NOTE, f'重開後備註是「{found}」')

    page = browser.editor()
    open_note(page, 'b')
    page.wait_for_timeout(3000)
    page.close(run_before_unload=True)
    time.sleep(1)
    found = nodes(browser.editor())['nodes']['b']['notes']
    check('D-004', '備註開著直接關分頁', found == NOTE, f'重開後備註是「{found}」')
    return browser


def d021(playwright):
    browser = Browser(playwright)
    browser.create()
    page = browser.editor()
    page.keyboard.press('Control+o')
    page.click('[data-outline-row][data-node-id="b"] [data-outline-text]')
    page.keyboard.press('End')
    page.keyboard.type('大綱打到一半', delay=40)
    page.close(run_before_unload=True)
    time.sleep(1)
    found = nodes(browser.editor())['nodes']['b']['text']
    check('D-021', '大綱打到一半直接關分頁', found == '乙大綱打到一半', f'重開後那一列是「{found}」')
    return browser


def m001(playwright):
    browser = None
    for home in (False, True):
        for wait in (0.3, 1, 1.5):
            browser and browser.dispose()
            browser = Browser(playwright, phone=True)
            browser.create()
            page = browser.editor()
            started = time.time()
            type_center(page, SENTENCE, 60)
            took = time.time() - started
            if home:
                page.evaluate('__phone.background()')
            page.wait_for_timeout(wait * 1000)
            browser.kill()
            browser.start()
            found = nodes(browser.editor())['nodes']['root']['text']
            gone = lost(SENTENCE, found)
            # 規定：最多掉最後 1 秒內打的字。
            allowed = max(0, round((1 - wait) / 0.06)) if wait < 1 and not home else 0
            if gone > allowed:
                print('      ' + str(state(browser.context.pages[-1])), flush=True)
            check('M-001', f"打 18 個字{'、按 Home' if home else ''}、{wait} 秒後 App 被砍掉", gone <= allowed, f'掉了 {gone} 個字（打字花 {took:.1f} 秒），重開後是「{found}」')
    return browser


def m002(playwright):
    browser = Browser(playwright, phone=True)
    browser.create()
    page = browser.editor()
    words = (SENTENCE + '再說')[:20]
    type_center(page, words, 400)
    browser.kill()
    browser.start()
    found = nodes(browser.editor())['nodes']['root']['text']
    gone = lost(words, found)
    check('M-002', '每 0.4 秒打一個字共 20 個，打完立刻被砍掉', gone <= 2, f'掉了 {gone} 個字，重開後是「{found}」')
    return browser


def m003(playwright):
    browser = Browser(playwright, phone=True)
    browser.create()
    page = browser.editor()
    open_note(page)
    page.evaluate('__phone.back()')
    page.wait_for_timeout(1500)
    stayed = 'editor.html' in page.url
    closed = stayed and page.evaluate("document.querySelector('.feature-drawer').hidden")
    check('M-003', '備註開著按返回鍵', stayed and closed, '只關了備註面板' if closed else '備註面板還開著' if stayed else '直接回首頁了')
    if stayed:
        page.evaluate('__phone.back()')
        page.wait_for_url('**/index.html')
        check('M-003', '再按一次返回鍵', True, '回到首頁')
    found = nodes(browser.editor())['nodes']['a']['notes']
    check('M-003', '備註的字', found == NOTE, f'重開後備註是「{found}」')
    return browser


def m004(playwright):
    browser = Browser(playwright, phone=True)
    browser.create()
    page = browser.editor()
    open_note(page)
    page.wait_for_timeout(3000)
    page.evaluate('__phone.background()')
    page.wait_for_timeout(8000)
    browser.kill()
    browser.start()
    found = nodes(browser.editor())['nodes']['a']['notes']
    check('M-004', '備註打完、按 Home、8 秒後 App 被砍掉', found == NOTE, f'重開後備註是「{found}」')
    return browser


CASES = {'D-004': d004, 'D-021': d021, 'M-001': m001, 'M-002': m002, 'M-003': m003, 'M-004': m004}


def main(playwright):
    for case in sys.argv[2:] or CASES:
        browser = CASES[case](playwright)
        if browser.errors:
            check(case, '頁面沒有出錯', False, '；'.join(dict.fromkeys(browser.errors)))
        browser.dispose()


with server(sys.argv[1]):
    run(main)
print(f'共 {len(results)} 項，沒過 {results.count(False)} 項')
sys.exit(1 if False in results else 0)
