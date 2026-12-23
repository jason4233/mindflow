"""第 3 批修正 5：匯入說明、漏掉的字、壞檔不卡死。用法：python tests/e2e/b3/fix5.py <要測的樹> <before|after>
截圖在 evidence/b3/fix5/shots。有任何一條失敗就回傳非零。"""
import io, json, re, subprocess, sys, time, urllib.request, zipfile
from pathlib import Path
from PIL import Image
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
TREE = Path(sys.argv[1]).resolve()
LABEL = sys.argv[2]
EV = Path(__file__).resolve().parents[4] / 'evidence' / 'fallback' / 'e2e' / 'b3' / 'fix5'
SHOTS = EV / 'shots'
SHOTS.mkdir(parents=True, exist_ok=True)
PORT = int(__import__('os').environ.get('MF_PORT', 18750))
BASE = f'http://127.0.0.1:{PORT}'
PROMISE = '主題、備註、連結、圖片、關聯線，認得出來的都帶進來了。其他內容可能沒帶到，原本的檔請先留著。'
W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
CASES = []


def case(fn):
    CASES.append(fn)
    return fn


def pack(files):
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
        for name, data in files.items():
            z.writestr(name, data)
    return out.getvalue()


def rels(items):
    return '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + ''.join(
        f'<Relationship Id="{i}" Type="t" Target="{t}" TargetMode="External"/>' for i, t in items) + '</Relationships>'


def open_app(browser, width=1280):
    context = browser.new_context(viewport={'width': width, 'height': 800}, locale='zh-TW', accept_downloads=True,
                                  has_touch=width < 500, is_mobile=width < 500)
    page = context.new_page()
    page.set_default_timeout(15000)
    page.errors = []
    page.on('pageerror', lambda e: page.errors.append(str(e)))
    return page


def import_file(page, name, data):
    page.goto(BASE + '/index.html')
    page.wait_for_selector('[data-dashboard-import]', state='attached')
    page.set_input_files('input[type=file][accept*=".mindflow"]', files=[{'name': name, 'mimeType': 'application/octet-stream', 'buffer': data}])
    page.wait_for_url('**/editor.html*')
    try:
        page.wait_for_selector('.nodes-layer .mind-node')
    except Exception:
        raise AssertionError(('節點沒出現', page.errors, page.url, page.inner_text('body')[:200]))
    page.wait_for_timeout(300)
    return page.evaluate('() => JSON.parse(localStorage.getItem("mindflow.doc." + new URLSearchParams(location.search).get("id")))')


def banner_text(page):
    banner = page.locator('[data-import-report]')
    return banner.inner_text() if banner.count() else ''


def mm_with(lost):
    icons = ''.join(f'<node TEXT="n{i}"><icon BUILTIN="help"/></node>' for i in range(lost))
    return f'<map><node TEXT="中心">{icons}<node TEXT="尾"/></node></map>'.encode()


@case
def promise_every_foreign_format(browser):
    page = open_app(browser)
    files = {
        'a.xmind': pack({'content.json': json.dumps([{'rootTopic': {'id': 'r', 'title': '中心'}}])}),
        'a.mm': mm_with(0),
        'a.opml': b'<opml><body><outline text="a"/></body></opml>',
        'a.docx': pack({'word/document.xml': f'<w:document {W}><w:body><w:p><w:r><w:t>a</w:t></w:r></w:p></w:body></w:document>'}),
        'a.md': b'# a\n- b', 'a.txt': b'a\n  b', 'a.html.txt': b'<html></html>', 'other.json': b'{"root": {"text": "a", "children": []}, "layout": "other", "themeId": "any"}'}
    for name, data in files.items():
        import_file(page, name, data)
        assert PROMISE in banner_text(page), (name, banner_text(page))


@case
def own_files_have_no_banner(browser):
    page = open_app(browser)
    import_file(page, 'x.mm', mm_with(0))
    for name, expression in (('own.txt', 'm.exportDocumentTxt(doc, { own: true })'), ('own.md', 'm.exportDocumentMarkdown(doc, { own: true })'), ('own.mindflow', 'm.exportDocumentJson(doc)')):
        text = page.evaluate('async () => { const m = await import("/js/io/export.js"); const doc = JSON.parse(localStorage.getItem("mindflow.doc." + new URLSearchParams(location.search).get("id"))); return ' + expression + ' }')
        other = open_app(browser)
        import_file(other, name, text.encode())
        assert not banner_text(other), (name, banner_text(other))


@case
def banner_counts_reload_close(browser):
    for width, device in ((1280, 'desktop'), (390, 'mobile')):
        for lost in (0, 3, 12):
            page = open_app(browser, width)
            import_file(page, 'n.mm', mm_with(lost))
            text = banner_text(page)
            assert PROMISE in text, text
            items = page.locator('[data-import-report] li')
            assert items.count() == lost, items.count()
            if lost == 3:
                assert items.first.is_visible()
            page.screenshot(path=SHOTS / f'{LABEL}-{device}-{lost}{"-closed" if lost > 5 else ""}.png')
            if lost > 5:
                assert not items.first.is_visible()
                page.locator('[data-import-report] summary').click()
                assert items.first.is_visible()
                page.screenshot(path=SHOTS / f'{LABEL}-{device}-{lost}-open.png')
            box = page.locator('[data-import-report]').bounding_box()
            assert box['x'] >= 0 and box['x'] + box['width'] <= width and box['y'] >= 0, box
            page.reload()
            page.wait_for_selector('[data-import-report]')
            # 分頁關掉再開也還在
            again = page.context.new_page()
            again.goto(page.url)
            again.wait_for_selector('[data-import-report]')
            again.locator('[data-import-report] button').click()
            again.reload()
            again.wait_for_selector('.nodes-layer .mind-node')
            assert not banner_text(again), banner_text(again)


@case
def connector_labels_and_category(browser):
    page = open_app(browser)
    mm = '''<map><node TEXT="中心"><node TEXT="甲" ID="a"><arrowlink DESTINATION="b" FONT_SIZE="9" WIDTH="2" COLOR="#000000" MIDDLE_LABEL="Think it" SOURCE_LABEL="親ノード" TARGET_LABEL="孫"/></node><node TEXT="乙" ID="b"/></node></map>'''
    doc = import_file(page, 'c.mm', mm.encode())
    assert [r.get('label') for r in doc['relations']] == ['親ノード Think it 孫'], doc['relations']
    assert '沒帶進來的文字' not in banner_text(page), banner_text(page)
    import_file(page, 'd.opml', b'<opml><body><outline text="a" created="Mon, 31 Oct 2005 18:21:33 GMT" category="/Philosophy/Baseball/Mets,/Tourism/New York"/></body></opml>')
    assert '/Philosophy/Baseball/Mets,/Tourism/New York' in banner_text(page), banner_text(page)


@case
def word_anchor_kept(browser):
    page = open_app(browser)
    xml = f'<w:document {W}><w:body><w:p><w:hyperlink r:id="h1" w:anchor="synopsis"><w:r><w:t>說明</w:t></w:r></w:hyperlink></w:p></w:body></w:document>'
    doc = import_file(page, 'l.docx', pack({'word/document.xml': xml, 'word/_rels/document.xml.rels': rels([('h1', 'http://pandoc.org/README.html')])}))
    assert doc['root']['link'] == 'http://pandoc.org/README.html#synopsis', doc['root']
    assert '沒帶進來' not in banner_text(page), banner_text(page)


@case
def tenth_header_listed(browser):
    page = open_app(browser)
    files = {'word/document.xml': f'<w:document {W}><w:body><w:p><w:r><w:t>內文</w:t></w:r></w:p></w:body></w:document>'}
    for i, name in enumerate('甲乙丙丁戊己庚辛壬癸', 1):
        for part, tag in (('header', 'hdr'), ('footer', 'ftr')):
            files[f'word/{part}{i}.xml'] = f'<w:{tag} {W}><w:p><w:r><w:t>{name}區{part}人員名單</w:t></w:r></w:p></w:{tag}>'
    import_file(page, 'h.docx', pack(files))
    text = page.locator('[data-import-report]').text_content()
    assert '癸區header人員名單' in text and '癸區footer人員名單' in text, text


@case
def vml_picture_jumps_self_loops(browser):
    buffer = io.BytesIO()
    Image.new('RGB', (4, 4), 'red').save(buffer, 'PNG')
    png = buffer.getvalue()
    xml = (f'<w:document {W} xmlns:v="urn:schemas-microsoft-com:vml"><w:body><w:p><w:r><w:t>圖</w:t></w:r><w:r><w:pict><v:shape><v:imagedata r:id="p1"/></v:shape></w:pict></w:r></w:p></w:body></w:document>')
    page = open_app(browser)
    pictures = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="p1" Type="t" Target="media/a.png"/></Relationships>'
    doc = import_file(page, 'v.docx', pack({'word/document.xml': xml, 'word/_rels/document.xml.rels': pictures, 'word/media/a.png': png}))
    assert doc['root']['image'], (doc['root'], banner_text(page))
    mm = ('<map><node TEXT="r" ID="a"><arrowlink DESTINATION="a"/><richcontent TYPE="NOTE"><html><body><a href="#ID_9">看那邊</a></body></html></richcontent></node></map>')
    import_file(page, 's.mm', mm.encode())
    text = banner_text(page)
    assert '#ID_9' in text and '起點和終點是同一個主題' in text, text


OVERLAP = '''() => { const b = [...document.querySelectorAll('.nodes-layer .mind-node')].map(e => e.getBoundingClientRect()); let n = 0
  for (let i = 0; i < b.length; i++) for (let j = i + 1; j < b.length; j++) { const w = Math.min(b[i].right, b[j].right) - Math.max(b[i].left, b[j].left), h = Math.min(b[i].bottom, b[j].bottom) - Math.max(b[i].top, b[j].top)
    if (w > 0 && h > 0 && w * h > 4) n++ }
  return n }'''


def sheets(count):
    topic = lambda s, i: {'id': f'{s}-{i}', 'title': f'很長的子主題文字 {s} {i} ' * 2, 'children': {'attached': [{'id': f'{s}-{i}-{k}', 'title': f'下一層 {k}'} for k in range(3)]}}
    return pack({'content.json': json.dumps([{'rootTopic': {'id': f'r{s}', 'title': f'第 {s} 張', 'children': {'attached': [topic(s, i) for i in range(8)]}}} for s in range(count + 1)])})


def apart(browser, floating):
    page = open_app(browser)
    doc = import_file(page, 'f.xmind', sheets(floating))
    assert page.evaluate(OVERLAP) == 0, ('重疊', page.evaluate(OVERLAP))
    tokens = [c['icons'] for c in doc['root']['children'] if c['icons']]
    page.reload()
    page.wait_for_selector('.nodes-layer .mind-node')
    again = page.evaluate('() => JSON.parse(localStorage.getItem("mindflow.doc." + new URLSearchParams(location.search).get("id"))).root.children.filter(c => c.icons.length).map(c => c.icons)')
    assert len(tokens) == floating and again == tokens, (tokens, again)


@case
def two_floating_trees_apart(browser):
    apart(browser, 2)


@case
def three_floating_trees_apart(browser):
    apart(browser, 3)


@case
def own_file_positions_untouched(browser):
    page = open_app(browser)
    node = lambda i, t, ch=(), icons=(): {'id': i, 'text': t, 'children': list(ch), 'icons': list(icons)}
    doc = {'id': 'x', 'title': 't', 'layout': 'mindmap-both', 'themeId': 'classic-blue', 'root': node('r', '中心', [node('a', '甲', [], ['__floating__:0,0']), node('b', '乙', [], ['__floating__:0,0'])])}
    back = import_file(page, 'o.mindflow', json.dumps(doc).encode())
    page.wait_for_timeout(1200)
    icons = page.evaluate('() => JSON.parse(localStorage.getItem("mindflow.doc." + new URLSearchParams(location.search).get("id"))).root.children.map(c => c.icons)')
    assert icons == [['__floating__:0,0']] * 2 and page.evaluate(OVERLAP) > 0, (icons, back)


@case
def report_carried_by_url(browser):
    page = open_app(browser)
    page.context.add_init_script("""const set = Storage.prototype.setItem
      Storage.prototype.setItem = function (k, v) { if (k.startsWith('mindflow.import-report.')) throw new DOMException('full', 'QuotaExceededError'); return set.call(this, k, v) }""")
    import_file(page, 'n.mm', mm_with(3))
    assert 'imported=3' in page.url and PROMISE in banner_text(page) and '已知沒帶到的有 3 樣' in banner_text(page), (page.url, banner_text(page))
    page.reload()
    page.wait_for_selector('[data-import-report]')
    page.locator('[data-import-report] button').click()
    page.reload()
    page.wait_for_selector('.nodes-layer .mind-node')
    assert not banner_text(page) and 'imported' not in page.url, page.url


@case
def opml_attribute_runs_fast(browser):
    page = open_app(browser)
    page.goto(BASE + '/index.html')
    slow = page.evaluate("""async () => { const m = await import('/js/io/formats/index.js'); const out = []
      for (const unit of [' ', '\\\\', 'k', '7', '中', '#', '|']) {
        const xml = '<opml><body><outline text="a" custom="' + unit.repeat(200000) + 'x"/></body></opml>'
        const start = performance.now(); await m.importForeignFile('.opml', new TextEncoder().encode(xml), 'a.opml'); const ms = performance.now() - start
        if (ms > 1000) return [[unit, Math.round(ms)]]
      }
      return out }""")
    assert not slow, slow


@case
def guessed_encoding_said(browser):
    page = open_app(browser)
    for name, data in (('g.txt', bytes.fromhex('c4e3bac3')), ('g.opml', '<opml><body><outline text="中文大綱"/></body></opml>'.encode('big5'))):
        import_file(page, name, data)
        assert '文字編碼是用猜的' in banner_text(page), banner_text(page)


@case
def bad_files_fail_fast(browser):
    page = open_app(browser)
    page.goto(BASE + '/index.html')
    page.wait_for_selector('[data-dashboard-import]')
    good = pack({'content.json': json.dumps([{'rootTopic': {'id': 'r', 'title': '中心'}}])})
    deep = '<map>' + '<node TEXT="x">' * 3000 + '</node>' * 3000 + '</map>'
    many = '<map><node TEXT="r">' + '<node TEXT="x"/>' * 6000 + '</node></map>'
    bomb = pack({'content.json': b' ' * (210 * 1048576)})
    lines = (b'a' * 99 + b'\n') * (50 * 10486)
    cases = {'broken.xmind': b'PK\x03\x04garbage', 'cut.xmind': good[:len(good) // 2], 'bomb.xmind': bomb, 'bomb.docx': bomb,
             'deep.mm': deep.encode(), 'many.mm': many.encode(), 'big50.txt': lines, 'broken.mm': b'<map><node', 'broken.mindflow': b'{"root":'}
    count = lambda: page.evaluate('() => Object.keys(localStorage).filter(k => k.startsWith("mindflow.doc.")).length')
    for name, data in cases.items():
        page.goto(BASE + '/index.html')
        page.wait_for_selector('[data-dashboard-import]')
        before = count()
        start = time.time()
        page.set_input_files('input[type=file][accept*=".mindflow"]', files=[{'name': name, 'mimeType': 'application/octet-stream', 'buffer': data}]) if len(data) < 45 * 1048576 else page.evaluate(
            '''size => { const t = new DataTransfer(); t.items.add(new File([("a".repeat(99) + "\\n").repeat(size)], "big50.txt"))
            window.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: t })) }''', 50 * 10486)
        toast = page.get_by_text('沒有匯入：')
        toast.first.wait_for(timeout=10000)
        seconds = time.time() - start
        assert seconds < 10 and count() == before, (name, seconds, count(), before)
        clicked = time.time()
        page.locator('#create-document').evaluate('e => e.disabled')
        assert time.time() - clicked < 2 and 'editor.html' not in page.url, name
        print(f'    {name} {seconds:.1f}s {toast.first.inner_text().strip()[:80]}')


server = subprocess.Popen(['node', str(TREE / 'tools/serve.mjs'), str(PORT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
print(f'server PID {server.pid} port {PORT}')
failed = 0
try:
    time.sleep(0.8)
    assert server.poll() is None, 'server not started'
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        for fn in [c for c in CASES if __import__('os').environ.get('MF_ONLY', '') in c.__name__]:
            try:
                fn(browser)
                print(f'PASS {fn.__name__}', flush=True)
            except Exception as error:
                failed += 1
                print(f'FAIL {fn.__name__}: {str(error)[:500] or type(error).__name__}', flush=True)
            for context in browser.contexts:
                context.close()
        browser.close()
finally:
    server.terminate()
    server.wait()
    print(f'server PID {server.pid} 已關閉')
print(f'{len(CASES) - failed}/{len(CASES)} 通過')
sys.exit(1 if failed else 0)
