"""退路用：同一份文件開兩個視窗、編輯中改名、編輯中被永久刪除，然後直接關掉——字還在不在。新舊兩種存檔都能跑。
用法：S1B_PORT=<埠> python tests/e2e/s1b/windows.py <要測的樹>"""
import sys, time
from lab import Browser, DOC, run, server

results = []


def check(name, ok, detail=''):
    results.append(ok)
    print(f"{'過' if ok else '沒過'}  {name}：{detail}", flush=True)


def everything(page):
    """所有文件（含回收筒、副本）存起來的全部字。"""
    return page.evaluate("""async () => {
      const store = await import('/js/store.js')
      if (store.flushStorage) await store.flushStorage()
      const metas = [...store.listDocuments(), ...store.listTrashedDocuments()]
      return metas.map(({ id, title }) => ({ id, title, text: JSON.stringify(store.loadDocument(id)?.root ?? null) }))
    }""")


def type_in(page, node, text):
    page.dblclick(f'.mind-node[data-node-id="{node}"]')
    page.wait_for_selector('.mind-node.is-editing')
    page.keyboard.press('End')
    page.keyboard.type(text, delay=30)
    page.keyboard.press('Enter')
    page.wait_for_timeout(1200)


def banner(page):
    return page.evaluate("[...document.querySelectorAll('[data-mindflow-banner], [data-storage-notice]')].map(b => b.innerText.replace(/\\s+/g, ' ')).join(' / ')")[:120]


def two_windows(playwright):
    browser = Browser(playwright); browser.create()
    first, second = browser.editor(), browser.editor()
    type_in(first, 'a', '甲視窗打的')
    type_in(second, 'b', '乙視窗打的')
    said = banner(second)
    second.close(run_before_unload=True); first.close(run_before_unload=True); time.sleep(1)
    texts = ''.join(item['text'] for item in everything(browser.page('/index.html')))
    check('兩個視窗改不同節點，都直接關掉', '甲視窗打的' in texts and '乙視窗打的' in texts, f"先存的{'在' if '甲視窗打的' in texts else '不見'}、後存的{'在' if '乙視窗打的' in texts else '不見'}；畫面說「{said}」")
    browser.dispose()


def rename_while_open(playwright):
    browser = Browser(playwright); browser.create()
    page = browser.editor()
    home = browser.page('/index.html')
    home.evaluate("""async id => { const store = await import('/js/store.js')
      if (store.documentActions) await store.documentActions.rename(id, '新名字'); else store.renameDocument(id, '新名字') }""", DOC)
    page.wait_for_timeout(500)
    type_in(page, 'a', '改名之後打的')
    said = banner(page)
    page.close(run_before_unload=True); time.sleep(1)
    docs = everything(browser.page('/index.html'))
    texts, titles = ''.join(item['text'] for item in docs), [item['title'] for item in docs]
    check('編輯中從首頁改名，接著打字再關掉', '改名之後打的' in texts and any('新名字' in title for title in titles), f"字{'在' if '改名之後打的' in texts else '不見'}、檔名 {titles}；畫面說「{said}」")
    browser.dispose()


def deleted_while_open(playwright):
    browser = Browser(playwright); browser.create()
    page = browser.editor()
    home = browser.page('/index.html')
    home.evaluate("""async id => { const store = await import('/js/store.js')
      if (store.documentActions) { await store.documentActions.trash(id); await store.documentActions.deleteForever(id) } else { store.deleteDocument(id); store.permanentlyDeleteDocument(id) } }""", DOC)
    page.wait_for_timeout(500)
    type_in(page, 'a', '刪掉之後打的')
    said = banner(page)
    page.close(run_before_unload=True); time.sleep(1)
    texts = ''.join(item['text'] for item in everything(browser.page('/index.html')))
    check('編輯中被永久刪除，接著打字再關掉', '刪掉之後打的' in texts, f"字{'在（另存一份）' if '刪掉之後打的' in texts else '不見'}；畫面說「{said}」")
    browser.dispose()


def copies(playwright):
    browser = Browser(playwright); browser.create()
    page = browser.page('/index.html')
    page.evaluate("""async id => { const store = await import('/js/store.js')
      if (store.documentActions) await store.documentActions.duplicate(id); else store.duplicateDocument(id) }""", DOC)
    wait = 0 if len(sys.argv) < 3 else float(sys.argv[2])
    time.sleep(wait); browser.kill(); browser.start()
    docs = everything(browser.page('/index.html'))
    check(f'建立副本 {wait:g} 秒後被砍掉', len(docs) == 2, [item['title'] for item in docs])
    browser.dispose()


def main(playwright):
    for case in (two_windows, rename_while_open, deleted_while_open, copies):
        try:
            case(playwright)
        except Exception as error:
            check(case.__name__, False, '做到一半出錯 ' + ' '.join(str(error).split())[:200])


with server(sys.argv[1]):
    run(main)
print(f'共 {len(results)} 項，沒過 {results.count(False)} 項')
