"""五種輸入的草稿、重開接回、離開前收尾、存檔狀態、首頁操作、升級提示、空間滿了：真瀏覽器操作。

用法：python tests/e2e/s1b/more.py <要測的程式資料夾> [編號…]，編號見最下面的 CASES。有一條沒過就以非零結束。
"""
import contextlib, json, re, sys

from lab import Browser, DOC, nodes, opened, run, server

RELATION = {'id': 'rel', 'fromId': 'a', 'toId': 'c', 'label': '原本的線'}
SUMMARY = {'id': 'sum', 'parentId': 'root', 'startNodeId': 'a', 'endNodeId': 'c', 'text': '原本的概要'}
TYPED = '打到一半的字'
results = []


def check(case, name, ok, detail=''):
    results.append(ok)
    print(f"{'過' if ok else '沒過'}  {case} {name}{'：' + str(detail) if detail != '' else ''}", flush=True)


# ── 五種輸入：打開、打字 ──

def node_text(page):
    page.dblclick('.mind-node[data-node-id="a"]')
    page.wait_for_selector('.mind-node.is-editing')
    page.keyboard.press('End')


def note(page):
    page.click('.mind-node[data-node-id="a"]')
    page.keyboard.press('Control+Alt+m')
    page.wait_for_selector('.feature-drawer:not([hidden]) [data-note-editor]')


def outline(page):
    page.keyboard.press('Control+o')
    page.click('[data-outline-row][data-node-id="b"] [data-outline-text]')
    page.keyboard.press('End')


def label(selector):
    def start(page):
        # 上一種輸入開過大綱，打開時會記得；線和概要在畫布上
        if page.locator('.outline-pane:not([hidden])').count():
            page.keyboard.press('Control+o')
            page.wait_for_timeout(300)
        box = page.locator(selector).first.bounding_box()
        page.mouse.dblclick(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
        page.wait_for_selector('.feature-inline-editor')
        page.keyboard.press('End')
    return start


def title(page):
    page.click('#document-title')
    page.keyboard.press('End')


INPUTS = {
    '節點文字': (node_text, lambda doc: doc['nodes']['a']['text'], '甲'),
    '備註': (note, lambda doc: doc['nodes']['a']['notes'] or '', ''),
    '大綱列': (outline, lambda doc: doc['nodes']['b']['text'], '乙'),
    '關聯線標籤': (label('[data-relation-label="rel"]'), lambda doc: doc['relations'][0]['label'], '原本的線'),
    '概要文字': (label('[data-summary-node="sum"]'), lambda doc: doc['summaries'][0]['text'], '原本的概要'),
    '文件標題': (title, lambda doc: doc['title'], '假資料')
}


def fresh(playwright, phone=False):
    browser = Browser(playwright, phone)
    browser.create(relations=[RELATION], summaries=[SUMMARY])
    return browser


def reopen(browser):
    browser.kill()
    browser.start()
    return browser.editor()


def notice(page, words, timeout=20000):
    bar = page.locator('[data-storage-notice]', has_text=words)
    try:
        bar.first.wait_for(timeout=timeout)
    except Exception:
        return None
    return bar.first


def drafts(playwright):
    """打字、停 0.6 秒、整個砍掉：重開要接回來、說一聲、按「復原」要能拿掉。"""
    browser = fresh(playwright)
    for name, (start, read, before) in INPUTS.items():
        page = browser.editor()
        start(page)
        page.keyboard.type(TYPED, delay=30)
        page.wait_for_timeout(600)
        page = reopen(browser)
        found = read(nodes(page))
        bar = notice(page, '已經接回來')
        check('草稿', f'{name}打到一半被砍掉', found == before + TYPED and bar is not None, f'重開後是「{found}」，{"有" if bar else "沒有"}提示')
        if bar:
            bar.get_by_role('button', name='復原').click()
            page.wait_for_timeout(900)
            found = read(nodes(page))
            check('草稿', f'{name}按「復原」', found == before, f'變回「{found}」')
            page = reopen(browser)
            again = read(nodes(page))
            check('草稿', f'{name}復原之後再重開', again == before and not notice(page, '已經接回來', 500), f'還是「{again}」')
        page.close()
    return browser


def cancel(playwright):
    """打字、草稿寫下去了、按 Esc 取消、整個砍掉：不能自己跑回來。備註和大綱的 Esc 本來就是收下。"""
    browser = fresh(playwright)
    for name, (start, read, before) in INPUTS.items():
        page = browser.editor()
        start(page)
        page.keyboard.type(TYPED, delay=30)
        page.wait_for_timeout(1200)
        page.keyboard.press('Escape')
        page.wait_for_timeout(200)
        page = reopen(browser)
        found = read(nodes(page))
        want = before + TYPED if name in ('備註', '大綱列') else before
        check('取消', f'{name}按 Esc 後被砍掉', found == want, f'重開後是「{found}」')
        page.close()
    return browser


def ime(playwright):
    """輸入法還在選字就被砍掉：選到一半的字也要在。"""
    browser = fresh(playwright)
    page = browser.editor()
    node_text(page)
    page.keyboard.type('已經打好', delay=30)
    page.wait_for_timeout(700)  # 前面的字先寫下去，後面只剩選字中的
    session = browser.context.new_cdp_session(page)
    session.send('Input.imeSetComposition', {'text': '選字中', 'selectionStart': 3, 'selectionEnd': 3})
    page.wait_for_timeout(600)
    page = reopen(browser)
    found = nodes(page)['nodes']['a']['text']
    check('輸入法', '選字選到一半被砍掉', found == '甲已經打好選字中', f'重開後是「{found}」')
    return browser


SLOW_LOCKS = """(() => {
  const request = LockManager.prototype.request
  LockManager.prototype.request = function (name, ...rest) {
    if (!name.startsWith('mindflow-tab-')) return request.call(this, name, ...rest)
    const grant = rest.pop()
    return request.call(this, name, ...rest, async lock => { await new Promise(resolve => setTimeout(resolve, 900)); return grant(lock) })
      .then(value => { if (rest[0]?.signal?.aborted) throw rest[0].signal.reason; return value })
  }
})()"""


def busy(playwright):
    """重開時手機很忙，問「那個分頁還開著嗎」要快一秒才有答案：字照樣要接回來。"""
    browser = fresh(playwright)
    page = browser.editor()
    node_text(page)
    page.keyboard.type(TYPED, delay=30)
    page.wait_for_timeout(600)
    browser.kill()
    browser.start()
    browser.context.add_init_script(SLOW_LOCKS)
    found = nodes(browser.editor())['nodes']['a']['text']
    check('忙', '重開時很忙', found == '甲' + TYPED, f'重開後是「{found}」')
    return browser


CHANGE = """async ({ id, change }) => {
  const store = await import('/js/store.js')
  const doc = store.loadDocument(id)
  if (change === 'text') doc.root.children[0].text = '別的視窗改的'
  if (change === 'remove') doc.root.children.shift()
  if (change === 'delete') { store.deleteDocument(id); store.permanentlyDeleteDocument(id) }
  else store.saveDocument(doc)
  await store.flushStorage()
}"""


def conflict(playwright):
    """打到一半時那一格被別的視窗改掉、或整格刪掉，然後全部被砍掉：字要看得到，可以加成新節點。"""
    for change, name in (('text', '那一格被改過'), ('remove', '那一格被刪掉')):
        browser = Browser(playwright)
        browser.create()
        page = browser.editor()
        node_text(page)
        page.keyboard.type(TYPED, delay=30)
        page.wait_for_timeout(600)
        browser.page('/index.html').evaluate(CHANGE, {'id': DOC, 'change': change})
        page = reopen(browser)
        bar = notice(page, TYPED)
        check('放不回去', f'{name}：重開有提示', bar is not None, bar.inner_text() if bar else '沒有提示')
        if bar:
            page.close()
            page = browser.editor()
            check('放不回去', f'{name}：沒處理，再打開還在', notice(page, TYPED) is not None)
            notice(page, TYPED).get_by_role('button', name='加成新節點').click()
            page.wait_for_timeout(900)
            page = reopen(browser)
            doc = nodes(page)
            check('放不回去', f'{name}：加成新節點', any((item['text'] or '').endswith(TYPED) for item in doc['nodes'].values()) and not doc['conflicts'] and not notice(page, TYPED, 500), [item['text'] for item in doc['nodes'].values()])
        browser.dispose()
    browser = Browser(playwright)
    browser.create()
    page = browser.editor()
    node_text(page)
    page.keyboard.type(TYPED, delay=30)
    page.wait_for_timeout(600)
    browser.page('/index.html').evaluate(CHANGE, {'id': DOC, 'change': 'delete'})
    browser.kill()
    browser.start()
    page = browser.page('/index.html')
    bar = notice(page, '另存為')
    page.wait_for_timeout(300)
    titles = page.locator('.document-title-button').all_inner_texts()
    check('放不回去', '整份被永久刪除：首頁有一份副本', bar is not None and len(titles) == 1 and '已刪除' in titles[0], titles)
    if titles:
        page.locator('.document-title-button').first.click()
        page.wait_for_selector('.mind-node', state='attached')
        found = page.locator('.mind-node__text').all_inner_texts()
        check('放不回去', '副本裡有那段字', '甲' + TYPED in found, found)
    return browser


# ── 寫不進去、寫得慢 ──

HOLD = """ms => new Promise(resolve => {
  const request = indexedDB.open('mindflow-journal')
  request.onsuccess = () => {
    const store = request.result.transaction(['docs', 'drafts'], 'readwrite').objectStore('docs')
    const until = Date.now() + ms
    const keep = () => { const next = store.count(); next.onsuccess = () => { if (Date.now() < until) keep() } }
    keep()
    resolve()
  }
})"""

BREAK = """() => {
  window.__put ??= IDBObjectStore.prototype.put
  IDBObjectStore.prototype.put = function (...values) {
    if (this.name === 'docs') throw new DOMException('空間不足', 'QuotaExceededError')
    return window.__put.apply(this, values)
  }
}"""
REPAIR = "() => { IDBObjectStore.prototype.put = window.__put }"


def leaving(playwright):
    browser = Browser(playwright)
    browser.create()
    page = browser.editor()
    note(page)
    page.keyboard.type(TYPED, delay=30)
    # 用頁面自己的時鐘量：電腦忙的時候，從外面看會慢好幾秒
    page.evaluate("""() => new MutationObserver(() => {
      const toast = document.querySelector('[data-editor-toast]:not([hidden])')
      if (toast?.innerText.includes('還在存')) window.__told ??= performance.now() - window.__clicked
    }).observe(document.body, { childList: true, subtree: true, attributes: true })""")
    page.evaluate(HOLD, 12000)
    page.evaluate("() => { window.__clicked = performance.now(); document.querySelector('#back-home').click() }")
    told = page.evaluate("""async () => {
      for (let turn = 0; turn < 60 && !window.__told; turn += 1) await new Promise(resolve => setTimeout(resolve, 100))
      return window.__told ?? null
    }""")
    check('離開', '磁碟很慢：2 秒後說「還在存」、留在原畫面', told is not None and 1900 < told < 3500, f'{told:.0f} 毫秒後說' if told else page.url)
    page.wait_for_url('**/index.html', timeout=30000)
    check('離開', '寫好就自動離開', True)
    found = nodes(browser.editor())['nodes']['a']['notes']
    check('離開', '備註有存到', found == TYPED, found)

    # 只留一個分頁：背景分頁被系統降速時，它讀到一半的交易會擋住這一頁寫入好幾秒，跟這裡要測的無關
    for other in browser.context.pages:
        if other.url.startswith('http'):
            other.close()
    page = browser.editor()
    page.evaluate(BREAK)
    title(page)
    page.keyboard.type('改名', delay=30)
    page.click('#back-home')
    banner = page.locator('[data-mindflow-banner="save-error"]')
    with contextlib.suppress(Exception):
        banner.wait_for(timeout=20000)
    stayed = 'editor.html' in page.url
    words = banner.inner_text() if stayed and banner.count() else ''
    check('離開', '寫不進去：留在原畫面，有「再試一次」和「匯出一份」', stayed and '再試一次' in words and '匯出一份' in words, words or page.url)
    if stayed and words:
        check('狀態', '寫不進去時寫「存不進去」', '存不進去' in page.inner_text('#save-status'), page.inner_text('#save-status'))
        with page.expect_download() as download:
            banner.get_by_role('button', name='匯出一份').click()
        exported = json.loads(open(download.value.path(), encoding='utf-8').read())
        check('離開', '匯出的那份有剛打的字', '假資料改名' in json.dumps(exported, ensure_ascii=False), download.value.suggested_filename)
        page.wait_for_timeout(2500)
        check('離開', '「已經匯出一份」不會馬上被換掉，可以選擇離開', '已經匯出一份' in banner.inner_text() and '離開這一頁' in banner.inner_text(), banner.inner_text())
        # 修好的同時就按，免得它自己先重試成功
        took = page.evaluate(f"""async () => {{
          ({REPAIR})()
          const banner = () => document.querySelector('[data-mindflow-banner="save-error"]')
          const begun = performance.now();
          [...banner().querySelectorAll('button')].find(item => item.textContent === '再試一次').click()
          while (banner() && performance.now() - begun < 10000) await new Promise(resolve => setTimeout(resolve, 20))
          return Math.round(performance.now() - begun)
        }}""")
        check('離開', '空間清出來後按「再試一次」就存好', took < 3000 and '已保存' in page.inner_text('#save-status'), f"{took} 毫秒，{page.inner_text('#save-status')}")
        page.click('#back-home')
        page.wait_for_url('**/index.html', timeout=30000)
        check('離開', '這時才離開，字有存到', nodes(browser.editor())['title'] == '假資料改名')
    return browser


def status(playwright):
    browser = Browser(playwright)
    browser.create()
    page = browser.editor()
    first = page.inner_text('#save-status')
    page.evaluate(HOLD, 1500)
    node_text(page)
    page.keyboard.type(TYPED, delay=30)
    page.keyboard.press('Enter')
    page.wait_for_timeout(800)
    during = page.inner_text('#save-status')
    page.wait_for_timeout(1800)
    after = page.inner_text('#save-status')
    check('狀態', '還沒寫進磁碟時不能說「已保存」', '已保存' in first and '正在存' in during and '已保存' in after, [first, during, after])
    page.close()
    browser.context.add_init_script("Object.defineProperty(window, 'indexedDB', { value: undefined })")
    page = browser.editor()
    check('狀態', '沒有新的存檔保護時寫「未受保護」', '未受保護' in page.inner_text('#save-status'), page.inner_text('#save-status'))
    return browser


# ── 首頁 ──

def card_menu(page, item):
    page.click('.document-card .card-menu summary')
    page.locator('.card-menu__popover button', has_text=item).click()


def rename(page):
    card_menu(page, '重新命名')
    page.keyboard.press('Control+a')
    page.keyboard.type('新名字')
    page.keyboard.press('Enter')


def forever(page):
    page.click('.permanent-delete')
    page.click('#confirm-dialog button[value="confirm"]')


def home(playwright):
    """首頁每個操作：寫不進去就維持原樣、說清楚；寫得進去才更新。"""
    look = "() => [...document.querySelectorAll('.document-card')].map(card => [card.dataset.documentId, card.querySelector('.document-card__title').innerText, card.querySelector('.favorite-toggle')?.getAttribute('aria-pressed') ?? null])"
    operations = [
        ('收藏', 'recent', lambda page: page.click('.favorite-toggle')),
        ('改名', 'recent', rename),
        ('建立副本', 'recent', lambda page: card_menu(page, '建立副本')),
        ('移到回收筒', 'recent', lambda page: card_menu(page, '移到回收筒')),
        ('還原', 'trash', lambda page: page.locator('.trash-actions button', has_text='還原').click()),
        ('永久刪除', 'trash', forever)
    ]
    for name, view, act in operations:
        browser = Browser(playwright)
        browser.create()
        page = browser.page('/index.html')
        if view == 'trash':
            card_menu(page, '移到回收筒')
            page.wait_for_timeout(400)
            page.click('[data-view-target="trash"]')
        page.wait_for_timeout(300)
        page.evaluate(BREAK)
        before = page.evaluate(look)
        act(page)
        page.wait_for_timeout(500)
        shown, toast = page.evaluate(look), page.inner_text('#dashboard-toast')
        page.evaluate(REPAIR)
        page.wait_for_timeout(5000)
        later = page.evaluate(look)
        page.reload()
        if view == 'trash':
            page.click('[data-view-target="trash"]')
        page.wait_for_timeout(300)
        check('首頁', f'{name}寫不進去：維持原樣、說沒有做、之後也不會偷偷補做', shown == before == later == page.evaluate(look) and toast.startswith('沒有'), toast or '沒有訊息')
        act(page)
        page.wait_for_timeout(500)
        done = page.evaluate(look)
        browser.kill()
        browser.start()
        page = browser.page('/index.html')
        if view == 'trash':
            page.click('[data-view-target="trash"]')
        page.wait_for_timeout(300)
        check('首頁', f'{name}寫得進去：做好、砍掉重開還在', done != before and page.evaluate(look) == done, page.evaluate(look))
        browser.dispose()
    return None


# ── 升級後第一次打開 ──

def upgrade(playwright):
    """舊版的資料：目錄沒列、內容還在的那一份升級後又出現，要說是哪一份、可以一鍵再刪。"""
    old = """() => {
      const doc = (id, title) => ({ id, title, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', root: { id: `${id}-r`, text: title, children: [] } })
      const kept = doc('kept', '留著的')
      const back = doc('back', '刪過的那份')
      localStorage.setItem('mindflow.doc.kept', JSON.stringify(kept))
      localStorage.setItem('mindflow.doc.back', JSON.stringify(back))
      localStorage.setItem('mindflow.docs.index', JSON.stringify({ version: 2, docs: [{ id: 'kept', title: '留著的', createdAt: kept.createdAt, updatedAt: kept.updatedAt, thumbnail: '' }], trash: [], favorites: [] }))
    }"""
    titles = lambda page: sorted(page.locator('.document-title-button').all_inner_texts())
    for choice, left in (('再刪一次', ['留著的']), ('留著', ['刪過的那份', '留著的'])):
        browser = Browser(playwright)
        browser.page('/css/base.css').evaluate(old)
        page = browser.page('/index.html')
        bar = notice(page, '刪過的那份')
        words = bar.inner_text() if bar else ''
        check('升級', '第一次打開說是哪一份', bar is not None and '《刪過的那份》' in words and '留著的' not in words, words or '沒有提示')
        if bar:
            bar.get_by_role('button', name=choice).click()
            with contextlib.suppress(Exception):
                bar.wait_for(state='detached', timeout=20000)  # 記下來了才會收掉
            page.wait_for_timeout(300)
            shown = titles(page)
            page.close()
            page = browser.page('/index.html')
            check('升級', f'按「{choice}」之後不再提', shown == titles(page) == left and not notice(page, '刪過的那份', 800), shown)
        browser.dispose()
    return None


# ── localStorage 滿了 ──

def full(playwright):
    browser = Browser(playwright)
    browser.create()
    page = browser.editor()
    page.evaluate("""() => {
      let size = 1024 * 1024
      for (let index = 0; size > 0; index += 1) {
        try { localStorage.setItem(`fill-${index}`, 'x'.repeat(size)) } catch { size = Math.floor(size / 2) }
      }
    }""")
    page.keyboard.press('Control+o')
    page.wait_for_timeout(200)
    check('空間滿', '切到大綱', page.locator('.outline-pane:not([hidden])').count() == 1)
    page.keyboard.press('Control+o')
    page.wait_for_timeout(200)
    for action, call in {
        '縮圖導航': "runAction('toggleMinimap')", '換佈局': "runAction('setLayout', 'logic-right')", '記成預設主題': "runAction('setDefaultTheme', 'classic-blue')"
    }.items():
        outcome = page.evaluate(f"""async () => {{
          const {{ runAction, hasAction }} = await import('/js/editor/actions.js')
          try {{ {call}; return '沒有出錯' }} catch (error) {{ return String(error) }}
        }}""")
        check('空間滿', action, outcome == '沒有出錯', outcome)
    node_text(page)
    page.keyboard.type(TYPED, delay=30)
    page.keyboard.press('Enter')
    page.wait_for_timeout(1000)
    page = reopen(browser)
    found = nodes(page)['nodes']['a']['text']
    check('空間滿', '打的字照樣存得住', found == '甲' + TYPED, found)
    return browser


# ── 匯出、版本還原 ──

def others(playwright):
    browser = Browser(playwright)
    browser.create()
    page = browser.editor()
    note(page)
    page.keyboard.type(TYPED, delay=30)
    page.evaluate("document.querySelector('#export-button').click()")
    page.wait_for_selector('.export-dialog[open]')
    page.click('[data-export-format="mindflow"]')
    with page.expect_download() as download:
        page.click('[data-export-submit]')
    exported = open(download.value.path(), encoding='utf-8').read()
    check('匯出', '備註打到一半就匯出：檔案裡有那段字', TYPED in exported)
    page.click('.export-dialog__close')
    page.close()

    page = browser.editor()
    page.evaluate("""async id => { const store = await import('/js/store.js'); store.createDocumentSnapshot(store.loadDocument(id)) }""", DOC)
    note(page)
    page.keyboard.type('還原前打的', delay=30)
    page.evaluate("async () => (await import('/js/editor/actions.js')).runAction('history')")
    page.wait_for_selector('.history-panel:not([hidden])')
    page.evaluate("document.querySelector('.history-preview button').click()")
    page.wait_for_timeout(900)
    page.evaluate("document.querySelector('[data-note-close]').click()")  # 備註面板還開著，關掉不能把字帶回來
    page.wait_for_timeout(900)
    back = nodes(page)['nodes']['a']['notes']
    kept = page.evaluate("async id => (await import('/js/store.js')).listDocumentSnapshots(id).some(({ document }) => JSON.stringify(document).includes('還原前打的'))", DOC)
    check('還原版本', '還原前打到一半的字留在版本裡', back == TYPED and kept, [back, kept])
    return browser


CASES = {'草稿': drafts, '取消': cancel, '輸入法': ime, '忙': busy, '放不回去': conflict, '離開': leaving, '狀態': status, '首頁': home, '升級': upgrade, '空間滿': full, '其他': others}


def main(playwright):
    for case in sys.argv[2:] or CASES:
        try:
            browser = CASES[case](playwright)
            if browser and browser.errors:
                check(case, '頁面沒有出錯', False, '；'.join(dict.fromkeys(browser.errors)))
        except Exception as error:
            check(case, '做到一半出錯', False, re.sub(r'\s+', ' ', str(error))[:200])
        finally:
            for left in opened[:]:
                left.dispose()


with server(sys.argv[1]):
    run(main)
print(f'共 {len(results)} 項，沒過 {results.count(False)} 項')
sys.exit(1 if False in results else 0)
