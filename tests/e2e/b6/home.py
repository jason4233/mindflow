"""第 6 批 6C：首頁、檔案、演示入口。
用法：python tools/guard.py --browsers 1 --timeout 900 -- python <樹>/tests/e2e/b6/home.py <要測的樹> <before|after> [名稱片段]
有任何一條失敗就回傳非零。截圖存 evidence/b6/6c/。"""
import json, subprocess, sys, time, traceback, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from seed import read, seed, wipe

TREE = Path(sys.argv[1]).resolve()
LABEL = sys.argv[2]
ONLY = sys.argv[3] if len(sys.argv) > 3 else ''
P = next(p for p in Path(__file__).resolve().parents if (p / 'briefs').is_dir())
EV = P / 'evidence' / 'b6' / '6c'
EV.mkdir(parents=True, exist_ok=True)
PORT = int(__import__('os').environ.get('MF_PORT', 19050))
BASE = f'http://127.0.0.1:{PORT}'
CASES = []


def case(fn):
    CASES.append(fn)
    return fn


def expect(cond, message):
    if not cond:
        raise AssertionError(message)


def make_doc(i, title, extra=''):
    node = lambda id, text, children=(), **more: {'id': id, 'text': text, 'children': list(children), **more}
    return {'id': f'd{i}', 'title': title,
            'root': node(f'r{i}', title, [node(f'a{i}', '共同關鍵字' + extra, side='right'), node(f'b{i}', '分支乙', side='left')])}


class App:
    def __init__(self, browser, name, titles=('甲案', '乙案', '丙案'), phone=False):
        size = {'width': 390, 'height': 844} if phone else {'width': 1200, 'height': 760}
        self.name = name
        self.context = browser.new_context(viewport=size, locale='zh-TW', has_touch=phone, is_mobile=phone)
        self.page = page = self.context.new_page()
        page.set_default_timeout(4000)
        self.errors = []
        page.on('pageerror', lambda e: self.errors.append(str(e)))
        wipe(page, BASE)
        for i, title in enumerate(titles, 1):
            seed(page, make_doc(i, title))
            page.wait_for_timeout(15)
        page.goto(BASE + '/index.html')
        page.wait_for_selector('.document-card')

    def shot(self, tag=''):
        self.page.screenshot(path=str(EV / f'{self.name}{tag}-{LABEL}.png'))

    def view(self, view):
        self.page.click(f'.sidebar-nav [data-view-target="{view}"]')

    def titles(self):
        return self.page.locator('.document-card__title').all_inner_texts()

    def card(self, title):
        return self.page.locator('.document-card', has=self.page.locator('.document-card__title', has_text=title))

    def wait(self, ms=400):
        self.page.wait_for_timeout(ms)


@case
def d050_search_keys(browser):
    app = App(browser, 'D-050')
    page = app.page
    page.fill('#global-search-input', '共同關鍵字')
    app.wait()
    order = page.locator('.search-result__open').all_inner_texts()
    page.press('#global-search-input', 'ArrowDown')
    page.press('#global-search-input', 'ArrowDown')
    page.press('#global-search-input', 'ArrowUp')
    app.shot()
    page.press('#global-search-input', 'Enter')
    page.wait_for_url('**/editor.html?id=*', timeout=2500)
    expect(page.locator('#document-title').input_value() == order[1], f'應該開第二筆 {order}')
    # 返回後搜尋結果還在；打完字馬上按 Enter（還沒等清單更新）開的是新關鍵字的第一筆
    page.click('#back-home')
    page.wait_for_selector('.search-result__open')
    page.fill('#global-search-input', '丙案')
    page.press('#global-search-input', 'Enter')
    page.wait_for_url('**/editor.html?id=d3', timeout=2500)
    return app


@case
def d051_return_place(browser):
    app = App(browser, 'D-051', titles=[f'文件{i:02d}' for i in range(1, 25)])
    page = app.page
    app.view('documents')
    page.evaluate('scrollTo(0, 900)')
    app.wait()
    y = page.evaluate('scrollY')
    expect(y > 500, f'沒有捲下去 {y}')
    page.evaluate("""() => [...document.querySelectorAll('.document-title-button')].find(b => b.getBoundingClientRect().top > 100).click()""")
    page.wait_for_url('**/editor.html?id=*')
    page.wait_for_selector('.mind-node')
    page.click('#back-home')
    page.wait_for_selector('.document-card')
    app.wait()
    app.shot()
    expect(page.inner_text('#view-heading') == '我的心智圖', page.inner_text('#view-heading'))
    expect(abs(page.evaluate('scrollY') - y) < 40, f"位置 {page.evaluate('scrollY')}，原本 {y}")
    # 點左上角標誌＝回首頁本來的樣子
    page.evaluate('scrollTo(0, 0)')
    page.click('.brand-lockup')
    page.wait_for_selector('.document-card')
    expect(page.inner_text('#view-heading') == '最近編輯', '標誌沒有回最近編輯')
    return app


@case
def d052_trash_undo(browser):
    app = App(browser, 'D-052')
    page = app.page
    app.card('乙案').locator('summary').click()
    app.card('乙案').locator('button', has_text='移到回收筒').click()
    app.wait()
    expect('乙案' not in app.titles(), app.titles())
    app.shot()
    page.click('#dashboard-toast button:has-text("復原")')
    app.wait()
    expect('乙案' in app.titles() and page.inner_text('#trash-count') == '0', app.titles())
    expect('還原' in page.inner_text('#dashboard-toast'), '復原後沒有說')
    return app


@case
def d053_card_keys(browser):
    app = App(browser, 'D-053')
    page = app.page
    app.view('documents')
    app.card('乙案').locator('.document-title-button').focus()
    page.keyboard.press('F2')
    expect(page.locator('.inline-rename').count() == 1, 'F2 沒有改名')
    page.keyboard.type('乙案改名')
    page.keyboard.press('Enter')
    app.wait()
    focused = lambda: page.evaluate('document.activeElement.textContent')
    expect('乙案改名' in app.titles() and focused() == '乙案改名', f'改名後焦點 {focused()!r}')
    page.keyboard.press('Delete')
    app.wait()
    app.shot()
    expect('乙案改名' not in app.titles() and page.inner_text('#trash-count') == '1', app.titles())
    expect(page.evaluate('document.activeElement.classList.contains("document-title-button")'), '刪掉後焦點不在下一張卡')
    # 搜尋框裡的 Delete 不能刪文件
    page.fill('#global-search-input', '甲')
    page.press('#global-search-input', 'Home')
    page.press('#global-search-input', 'Delete')
    app.wait()
    expect(page.inner_text('#trash-count') == '1', '搜尋框的 Delete 刪到文件')
    return app


@case
def d054_menu_escape(browser):
    app = App(browser, 'D-054')
    page = app.page
    app.card('乙案').click(button='right')
    expect(page.locator('.card-menu[open]').count() == 1, '右鍵沒有開選單')
    page.keyboard.press('Escape')
    app.shot()
    expect(page.locator('.card-menu[open]').count() == 0, 'Esc 關不掉')
    expect(page.evaluate('document.activeElement.tagName') == 'SUMMARY', '焦點沒有回到三個點')
    return app


@case
def d055_template_preview(browser):
    app = App(browser, 'D-055')
    page = app.page
    page.click('.templates-shortcut')
    page.locator('.template-card__preview').first.click()
    dialog = page.locator('dialog.template-preview')
    expect(dialog.is_visible(), '點預覽圖沒反應')
    app.wait()
    app.shot()
    box = dialog.locator('img').bounding_box()
    expect(box['width'] > 600, f'沒有放大 {box}')
    page.keyboard.press('Escape')
    expect(not dialog.is_visible(), 'Esc 關不掉預覽')
    page.locator('.template-card__preview').first.click()
    dialog.locator('button', has_text='使用此範本').click()
    page.wait_for_url('**/editor.html?id=*')
    return app


@case
def m028_phone_views(browser):
    app = App(browser, 'M-028', phone=True)
    page = app.page
    for view in ['trash', 'favorites', 'documents']:
        page.click('.dashboard-hamburger')
        app.wait(300)
        app.view(view)
        app.wait()
        app.shot('-' + view)
        target = '.document-card' if view == 'documents' else '#empty-state-title'
        box = page.locator(target).first.bounding_box()
        expect(box and box['y'] < 420, f'{view} 內容太下面 {box}')
    return app


@case
def a221_copy_from_editor(browser):
    app = App(browser, 'A221')
    page = app.page
    page.goto(BASE + '/editor.html?id=d2')
    page.wait_for_selector('.mind-node')
    app.wait()
    page.click('#more-button')
    page.click('.more-menu button:has-text("建立副本")', timeout=2000)
    app.wait(800)
    app.shot()
    expect('乙案' in page.url or 'id=d2' in page.url, '不該離開原本這份')
    page.goto(BASE + '/index.html')
    page.wait_for_selector('.document-card')
    expect('乙案（副本）' in app.titles(), app.titles())
    return app


@case
def b190_sort(browser):
    app = App(browser, 'B190', titles=('乙 10', '乙 2', '甲'))
    page = app.page
    app.view('documents')
    expect(app.titles() == ['甲', '乙 2', '乙 10'], app.titles())
    select = page.locator('#document-sort')
    select.select_option('oldest', timeout=2000)
    expect(app.titles() == ['乙 10', '乙 2', '甲'], f'舊到新 {app.titles()}')
    select.select_option('name')
    by_name = app.titles()
    expect(by_name.index('乙 2') < by_name.index('乙 10'), f'名稱 {by_name}')
    select.select_option('name-desc')
    expect(app.titles() == by_name[::-1], f'名稱倒序 {app.titles()}')
    app.shot()
    page.reload()
    page.wait_for_selector('.document-card')
    expect(app.titles() == by_name[::-1], '重開後沒記住')
    app.view('recent')
    expect(app.titles() == ['甲', '乙 2', '乙 10'] and not select.is_visible(), f'最近編輯照時間 {app.titles()}')
    return app


@case
def b193_batch(browser):
    app = App(browser, 'B193')
    page = app.page
    app.view('documents')
    page.click('#select-documents', timeout=2000)
    app.card('甲案').click()
    app.card('丙案').click()
    expect('已選 2 份' in page.inner_text('#selection-bar'), page.inner_text('#selection-bar'))
    app.shot()
    page.click('#selection-bar button:has-text("移到回收筒")')
    app.wait(800)
    expect(app.titles() == ['乙案'] and page.inner_text('#trash-count') == '2', app.titles())
    page.click('#dashboard-toast button:has-text("復原")')
    app.wait(800)
    expect(len(app.titles()) == 3 and page.inner_text('#trash-count') == '0', f'復原 {app.titles()}')
    page.click('#select-documents')
    app.card('甲案').click()
    page.keyboard.press('Escape')
    expect(not page.locator('#selection-bar').is_visible() and 'editor' not in page.url, 'Esc 沒有離開選取')
    return app


@case
def b166_presentation_menu(browser):
    app = App(browser, 'B166')
    page = app.page
    page.goto(BASE + '/editor.html?id=d1')
    page.wait_for_selector('.mind-node')
    page.click('#presentation-menu-button')
    start = page.locator('.presentation-start-menu').inner_text()
    expect('從頭開始' in start and '從選取的節點開始' in start and '只演示選取的分支' in start, start)
    page.locator('.presentation-start-menu button', has_text='從頭開始').click()
    app.wait(800)
    page.mouse.click(600, 300, button='right')
    text = page.locator('.presentation-menu').inner_text()
    app.shot()
    expect(all(word in text for word in ['從頭', '最後', '離開']), text)
    return app


@case
def confirm_escape_keeps_file(browser):
    app = App(browser, 'confirm-esc')
    page = app.page
    for title in ['甲案', '乙案']:
        app.card(title).locator('summary').click()
        app.card(title).locator('button', has_text='移到回收筒').click()
        app.wait()
    app.view('trash')
    app.card('甲案').locator('.permanent-delete').click()
    page.click('#confirm-delete')
    app.wait()
    app.card('乙案').locator('.permanent-delete').click()
    page.keyboard.press('Escape')
    app.wait()
    expect(app.titles() == ['乙案'], f'按 Esc 取消卻刪掉了 {app.titles()}')
    return app


@case
def back_key(browser):
    native = """window.Capacitor = { isNativePlatform: () => true, Plugins: { App: {
      addListener: (name, fn) => { (window.__app ||= {})[name] = fn; return Promise.resolve({ remove() {} }) },
      minimizeApp: () => { window.__left = true; return Promise.resolve() } } } }"""
    context = browser.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True)
    context.add_init_script(native)
    page = context.new_page()
    page.set_default_timeout(4000)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    wipe(page, BASE)
    seed(page, make_doc(1, '甲案'))
    page.goto(BASE + '/index.html')
    page.wait_for_selector('.document-card')
    page.wait_for_timeout(700)
    back = lambda: (page.evaluate('window.__app.backButton({ canGoBack: false })'), page.wait_for_timeout(300))
    page.click('#select-documents')
    back()
    expect(not page.locator('#selection-bar').is_visible(), '返回鍵沒有離開選取')
    page.click('.dashboard-hamburger')
    page.wait_for_timeout(300)
    page.click('.sidebar-library-card button')
    page.wait_for_timeout(300)
    if page.evaluate('document.body.classList.contains("is-dashboard-drawer-open")'):
        back()
    page.locator('.template-card__preview').first.click()
    expect(page.locator('dialog.template-preview').is_visible(), '手機點預覽沒開')
    page.screenshot(path=str(EV / f'D-055-phone-{LABEL}.png'))
    back()
    expect(not page.locator('dialog.template-preview').is_visible() and page.inner_text('#view-heading') == '範本庫', '返回鍵應該只關預覽')
    class Result: pass
    result = Result()
    result.errors = errors
    return result


@case
def r1_missing_is_not_done(browser):
    app = App(browser, 'R1-missing')
    page = app.page
    app.view('documents')
    page.evaluate("localStorage.removeItem('mindflow.doc.d2')")
    app.card('乙案').locator('summary').click()
    app.card('乙案').locator('button', has_text='建立副本').click()
    app.wait()
    said = page.inner_text('#dashboard-toast')
    expect('已建立' not in said, said)
    page.click('#select-documents')
    app.card('甲案').click()
    app.card('丙案').click()
    page.click('#selection-bar button:has-text("移到回收筒")')
    app.wait(800)
    page.evaluate("""() => { const i = JSON.parse(localStorage.getItem('mindflow.docs.index'));
      i.trash = i.trash.filter(m => m.id !== 'd3'); localStorage.setItem('mindflow.docs.index', JSON.stringify(i)); localStorage.removeItem('mindflow.doc.d3') }""")
    page.click('#dashboard-toast button:has-text("復原")')
    app.wait(800)
    said = page.inner_text('#dashboard-toast')
    app.shot()
    expect('已還原 1 份' in said and '有 1 份沒有動' in said, said)
    return app


@case
def r3_escape_is_not_confirm(browser):
    """先永久刪除過一份，再對第二份按「永久刪除」、按 Esc 取消：第二份要還在。"""
    app = App(browser, 'R3-escape')
    page = app.page
    page.evaluate("""() => { const i = JSON.parse(localStorage.getItem('mindflow.docs.index'))
      i.trash = i.docs.splice(0, 2).map(m => ({ ...m, deletedAt: '2026-12-01T00:00:00Z' })); localStorage.setItem('mindflow.docs.index', JSON.stringify(i)); window.ids = i.trash.map(m => m.id) }""")
    app.view('trash')
    remains = 'window.ids.filter(id => localStorage.getItem("mindflow.doc." + id) !== null).length'
    page.locator('.permanent-delete').first.click()
    page.click('#confirm-delete')
    app.wait(500)
    expect(page.evaluate(remains) == 1, '第一份應該刪掉了')
    page.locator('.permanent-delete').first.click()
    page.keyboard.press('Escape')
    app.wait(500)
    expect(not page.locator('#confirm-dialog').is_visible(), '確認框沒關')
    expect(page.evaluate(remains) == 1, '按 Esc 取消，第二份還是被永久刪除了')
    return app


def main():
    server = subprocess.Popen(['node', 'tools/serve.mjs', str(PORT)], cwd=TREE, stdout=subprocess.DEVNULL)
    print(f'server pid {server.pid} port {PORT}')
    failed = []
    try:
        for _ in range(50):
            try:
                urllib.request.urlopen(BASE + '/index.html').read()
                break
            except OSError:
                time.sleep(0.1)
        with sync_playwright() as play:
            browser = play.chromium.launch(headless=True)
            for fn in CASES:
                if ONLY not in fn.__name__:
                    continue
                context_count = len(browser.contexts)
                try:
                    app = fn(browser)
                    expect(not app.errors, f'頁面錯誤 {app.errors}')
                    print('PASS', fn.__name__)
                except Exception as error:
                    failed.append(fn.__name__)
                    print('FAIL', fn.__name__, str(error).splitlines()[0][:200])
                    if ONLY:
                        traceback.print_exc()
                    for context in browser.contexts[context_count:]:
                        for page in context.pages:
                            page.screenshot(path=str(EV / f'{fn.__name__}-fail-{LABEL}.png'))
                for context in browser.contexts:
                    context.close()
            browser.close()
    finally:
        server.terminate()
        server.wait()
        print(f'server pid {server.pid} stopped')
    print(f'{len(failed)} 失敗', failed)
    sys.exit(1 if failed else 0)


main()
