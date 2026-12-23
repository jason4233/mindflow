"""第 3 批修正第 1 輪：真瀏覽器情境。用法：python tests/e2e/b3/fix1.py <要測的樹> <before|after> [名稱片段]
有任何一條失敗就回傳非零。"""
import io, json, re, subprocess, sys, time, urllib.request, zipfile
from pathlib import Path
from PIL import Image
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
TREE = Path(sys.argv[1]).resolve()
LABEL = sys.argv[2]
ONLY = sys.argv[3] if len(sys.argv) > 3 else ''
# 量秒數、長圖壓力的另外用 guard --gpu 跑；MF_SKIP 列出要跳過的
SKIP = [name for name in __import__('os').environ.get('MF_SKIP', '').split(',') if name]
EV = Path(__file__).resolve().parents[4] / 'evidence' / 'fallback' / 'e2e' / 'b3' / 'fix1'
EV.mkdir(parents=True, exist_ok=True)
PORT = int(__import__('os').environ.get('MF_PORT', 18975))
BASE = f'http://127.0.0.1:{PORT}'
CASES = []


def case(fn):
    CASES.append(fn)
    return fn


def node(id, text, children=(), **extra):
    return {'id': id, 'text': text, 'children': list(children), 'collapsed': False, 'side': None, 'style': {},
            'richText': None, 'notes': None, 'link': None, 'icons': [], 'image': None, **extra}


def doc_with(children):
    return {'id': 'd1', 'title': '修正', 'createdAt': '2026-01-01T00:00:00Z', 'updatedAt': '2026-01-01T00:00:00Z',
            'root': node('root', '中心主題', children), 'layout': 'mindmap-right', 'themeId': 'classic-blue', 'relations': [], 'summaries': [],
            'canvas': {'background': '#f5f5f5', 'watermark': {'enabled': False}, 'spacingH': 40, 'spacingV': 30}}


SMALL = doc_with([node('a', '甲甲甲', side='right'), node('b', '乙乙乙', [node('c', '丙')], side='right'),
                  node('f', '公式 ⟦formula:%5Cfrac%7B%5Calpha%2B%5Cbeta%7D%7B%5Csqrt%7B%5Cgamma%2B%5Cdelta%7D%7D⟧', side='right')])
BIG = doc_with([node(f'b{i}', f'分支 {i}', [node(f'b{i}-{j}', f'項目 {i}-{j}', icons=['priority:2']) for j in range(19)], side='right') for i in range(25)])


def open_app(browser, doc=None):
    context = browser.new_context(viewport={'width': 1440, 'height': 900}, locale='zh-TW', accept_downloads=True)
    page = context.new_page()
    page.set_default_timeout(8000)
    page.errors = []
    page.on('pageerror', lambda e: page.errors.append(str(e)))
    page.goto(BASE + '/index.html')
    if doc:
        page.evaluate('v => localStorage.setItem("mindflow.doc.d1", v)', json.dumps(doc))
        page.goto(BASE + '/editor.html?id=d1')
        try:
            page.wait_for_selector('.nodes-layer .mind-node')
        except Exception:
            print('    節點沒出現：', page.url, page.errors, page.evaluate('[document.querySelector("#canvas")?.hidden, document.body.className, document.querySelectorAll(".mind-node").length]'))
            raise
        page.wait_for_timeout(900)
    return page


def submit(page, fmt, pdf=None):
    # 一律用真的點擊。例外：演示與專注模式的匯出按鈕和視窗都被樣式藏起來，使用者沒有入口，
    # 那兩個模式是「程式呼叫」的檢查（只驗匯出內容一樣、模式不掉），不代表使用者走得到
    if page.evaluate('() => /is-presentation-mode|is-c1-focus-mode/.test(document.body.className)'):
        assert not page.is_visible('#export-button'), '匯出按鈕在演示／專注模式看得到了，改用點擊測'
        page.evaluate("""async ([format]) => { (await import('./js/editor/actions.js')).runAction('openExport')
          document.querySelector(`[data-export-format="${format}"]`).click(); document.querySelector('[data-export-submit]').click() }""", [fmt])
        return
    page.click('#export-button')
    page.click(f'[data-export-format="{fmt}"]')
    if pdf:
        page.select_option('[data-export-pdf-page]', pdf)
    page.click('[data-export-submit]')


def export(page, fmt, pdf=None, timeout=60000):
    with page.expect_download(timeout=timeout) as info:
        submit(page, fmt, pdf)
    path = EV / f'{LABEL}-{info.value.suggested_filename}'
    info.value.save_as(path)
    return path


# ---------- 匯入 ----------
W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'


def pack(files):
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
        for path, data in files.items():
            z.writestr(path, data)
    return out.getvalue()


def png():
    out = io.BytesIO()
    Image.new('RGB', (40, 30), (60, 140, 220)).save(out, 'PNG')
    return out.getvalue()


def run(text, style='', num=None, extra=''):
    props = f'<w:pStyle w:val="{style}"/>' if style else ''
    if num is not None:
        props += f'<w:numPr><w:ilvl w:val="{num}"/><w:numId w:val="1"/></w:numPr>'
    return f'<w:p><w:pPr>{props}</w:pPr><w:r><w:t xml:space="preserve">{text}</w:t></w:r>{extra}</w:p>'


def docx(body, extra_files=None):
    styles = ''.join(f'<w:style w:styleId="Heading{i}"><w:name w:val="heading {i}"/></w:style>' for i in (1, 2, 3))
    styles += '<w:style w:styleId="ListBullet"><w:name w:val="List Bullet"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style>'
    styles += '<w:style w:styleId="ListNumber2"><w:name w:val="List Number 2"/></w:style>'
    styles += '<w:style w:styleId="ListParagraph"><w:name w:val="List Paragraph"/></w:style>'
    styles += '<w:style w:styleId="Mine"><w:name w:val="我的清單"/><w:basedOn w:val="ListBullet"/></w:style>'
    return pack({'word/styles.xml': f'<w:styles {W}>{styles}</w:styles>', 'word/document.xml': f'<w:document {W}><w:body>{body}</w:body></w:document>', **(extra_files or {})})


def import_file(page, name, data, wait=True):
    page.goto(BASE + '/index.html')
    page.set_input_files('input[type=file][accept*=".mindflow"]', files=[{'name': name, 'mimeType': 'application/octet-stream', 'buffer': data}])
    if not wait:
        return None
    page.wait_for_url('**/editor.html*')
    page.wait_for_selector('.mind-node')
    page.wait_for_timeout(500)
    return page.evaluate('() => JSON.parse(localStorage.getItem("mindflow.doc." + new URLSearchParams(location.search).get("id")))')


def outline(n):
    return [n['text'], [outline(c) for c in n['children']]] if n['children'] else n['text']


@case
def docx_hierarchy_and_list_styles(browser):
    page = open_app(browser)
    d = import_file(page, 'h.docx', docx(run('章', 'Heading1') + run('點一', num=0) + run('小節', 'Heading3') + run('圓點一', 'ListBullet') + run('圓點二', 'ListBullet')
                                        + run('編號子', 'ListNumber2') + run('清單段', 'ListParagraph') + run('繼承', 'Mine') + run('第二章', 'Heading1')))
    # 章底下是清單「點一」和標題 3「小節」；清單樣式的項目掛在小節下
    want = ['章', ['點一', ['小節', ['圓點一', ['圓點二', ['編號子']], '清單段', '繼承']]]]
    got = [outline(c) for c in d['root']['children']]
    assert d['root']['text'] == 'h' and got == [want, '第二章'], got


@case
def docx_links_and_images(browser):
    rels = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + ''.join(
        f'<Relationship Id="{i}" Target="{t}" TargetMode="External"/>' for i, t in (('l1', 'https://example.com/one'), ('l2', 'https://example.com/two'))) \
        + '<Relationship Id="p1" Target="media/a.png"/></Relationships>'
    link = lambda rid, text: f'<w:hyperlink r:id="{rid}"><w:r><w:t>{text}</w:t></w:r></w:hyperlink>'
    picture = '<w:p><w:r><a:blip r:embed="p1"/></w:r></w:p>'
    body = run('章', 'Heading1') + f'<w:p>{link("l1", "只有連結")}</w:p>' + f'<w:p><w:r><w:t xml:space="preserve">請看 </w:t></w:r>{link("l2", "這裡")}</w:p>' + picture + picture
    body += f'<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr>{link("l2", "連結節")}</w:p>'
    page = open_app(browser)
    d = import_file(page, 'l.docx', docx(body, {'word/_rels/document.xml.rels': rels, 'word/media/a.png': png()}))
    root = d['root']
    assert '只有連結：https://example.com/one' in root['notes'] and root['link'] == 'https://example.com/one', root
    assert '這裡：https://example.com/two' in root['notes'], root['notes']
    assert root['image'] and [c['text'] for c in root['children']] == ['圖片 2', '連結節'], [c['text'] for c in root['children']]
    assert root['children'][0]['image'] and root['children'][1]['link'] == 'https://example.com/two'


@case
def xmind8_summary_children(browser):
    xml = '''<xmap-content xmlns="urn:xmind:xmap:xmlns:content:2.0"><sheet id="s"><topic id="r"><title>中心</title><children><topics type="attached"><topic id="a"><title>甲</title></topic></topics>
<topics type="summary"><topic id="sm"><title>小結</title><notes><plain>舊版概要備註</plain></notes><children><topics type="attached"><topic id="k"><title>概要子題</title></topic></topics></children></topic></topics></children>
<summaries><summary id="x" range="(0,0)" topic-id="sm"/></summaries></topic><relationships><relationship end1="a" end2="k"/></relationships></sheet></xmap-content>'''
    page = open_app(browser)
    d = import_file(page, 'o.xmind', pack({'content.xml': xml}))
    holder = d['root']['children'][1]
    assert (holder['text'], holder['notes'], holder['children'][0]['text']) == ('小結', '舊版概要備註', '概要子題'), holder
    assert d['relations'][0]['toId'] == holder['children'][0]['id']


@case
def freemind_line_breaks(browser):
    mm = '<map><node TEXT="r"><richcontent TYPE="NOTE"><html><body>Line one<br/>Line two<p>Para</p></body></html></richcontent></node></map>'
    page = open_app(browser)
    d = import_file(page, 'b.mm', mm.encode())
    assert d['root']['notes'] == 'Line one\nLine two\nPara', repr(d['root']['notes'])


@case
def import_report_banner(browser):
    mm = '<map><node TEXT="r"><node TEXT="a" LINK="file:///c:/x"><icon BUILTIN="help"/></node><node TEXT="b"><richcontent TYPE="NODE"><html><body><img src="pic.png"/></body></html></richcontent></node></node></map>'
    page = open_app(browser)
    import_file(page, 'r.mm', mm.encode())
    banner = page.locator('[data-import-report]')
    assert re.search(r'已知沒帶到的有 3 樣', banner.inner_text(timeout=3000)), banner.inner_text()
    text = banner.inner_text()
    assert '圖片' in text and '連結' in text and '圖示' in text, text
    page.screenshot(path=EV / f'{LABEL}-import-report.png')


@case
def huge_file_rejected_before_reading(browser):
    page = open_app(browser)
    page.evaluate('''() => { window.__read = 0; const original = Blob.prototype.arrayBuffer; Blob.prototype.arrayBuffer = function () { window.__read += 1; return original.call(this) }
      const t = new DataTransfer(); t.items.add(new File([new Uint8Array(101 * 1048576)], 'big.xmind'))
      document.body.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: t })) }''')
    page.wait_for_function('() => document.body.innerText.includes("超過 100 MB")')
    assert page.evaluate('window.__read') == 0, '整份讀進來才擋'


# ---------- 匯出 ----------
def in_outline(page):
    return page.evaluate('() => document.querySelector("#canvas").hidden && !document.querySelector(".outline-pane").hidden')


@case
def escape_cancels_export(browser):
    page = open_app(browser, SMALL)
    page.keyboard.press('Control+o')
    page.wait_for_timeout(600)
    assert in_outline(page)
    downloads = []
    page.on('download', lambda d: downloads.append(d.suggested_filename))
    page.evaluate('() => { const real = HTMLCanvasElement.prototype.toBlob; HTMLCanvasElement.prototype.toBlob = function (...a) { setTimeout(() => real.apply(this, a), 1500) } }')
    submit(page, 'png')
    page.wait_for_timeout(600)
    page.keyboard.press('Escape')
    page.wait_for_timeout(100)
    assert in_outline(page), '取消後要回到原本的大綱'
    page.keyboard.press('Control+o')
    page.wait_for_timeout(400)
    assert not page.evaluate('document.querySelector("#canvas").hidden'), '沒切回心智圖'
    page.click('#export-button')
    page.wait_for_timeout(1800)
    assert not downloads, f'取消了還下載：{downloads}'
    assert not page.evaluate('document.querySelector("#canvas").hidden'), '舊工作把心智圖藏起來了'
    assert page.evaluate('document.querySelector("[data-export-dialog]").open && !document.querySelector("[data-export-submit]").disabled'), '新視窗被舊工作關掉或卡住'


@case
def web_message_says_handed_to_browser(browser):
    page = open_app(browser, SMALL)
    export(page, 'txt')
    page.wait_for_function('() => document.body.innerText.includes("已交給瀏覽器下載：修正.txt")', timeout=3000)


@case
def formula_node_sized_by_picture(browser):
    page = open_app(browser, SMALL)
    widths = page.evaluate('''() => { const n = document.querySelector('.mind-node[data-node-id="f"]'); const r = document.createRange(); r.selectNodeContents(n.querySelector('.mind-node__text'))
      return [n.getBoundingClientRect().width, r.getBoundingClientRect().width] }''')
    page.screenshot(path=EV / f'{LABEL}-formula-size.png')
    assert widths[0] - widths[1] < 50, f'框寬 {widths[0]:.0f}，內容 {widths[1]:.0f}'


@case
def long_pdf_is_readable(browser):
    page = open_app(browser, BIG)
    svg_height = page.evaluate('() => { const n = [...document.querySelectorAll(".nodes-layer .mind-node")]; return Math.max(...n.map(e => parseFloat(e.style.top))) - Math.min(...n.map(e => parseFloat(e.style.top))) }')
    for mode in ('a4', 'fit'):
        data = export(page, 'pdf', mode, timeout=120000).read_bytes()
        pages = len(re.findall(rb'/Type /Page\b', data))
        sizes = [(int(w), int(h)) for w, h in re.findall(rb'/Width (\d+) /Height (\d+)', data)]
        print(f'    {mode}: {pages} 頁、{len(sizes)} 張圖、像素總高 {sum(h for _, h in sizes)}（圖高 {svg_height:.0f}）、{len(data) / 1048576:.2f} MB')
        assert len(data) <= 15 * 1048576 and sum(h for _, h in sizes) >= 1.9 * svg_height
        assert pages > 20 if mode == 'a4' else pages == 1 and len(sizes) > 1
        (EV / f'{LABEL}-修正.pdf').replace(EV / f'{LABEL}-long-{mode}.pdf')


@case
def export_501_nodes_stays_responsive(browser):
    page = open_app(browser, BIG)
    page.evaluate('''() => { window.__busy = false; window.__long = 0
      new PerformanceObserver(list => { for (const e of list.getEntries()) window.__long = Math.max(window.__long, e.duration) }).observe({ entryTypes: ['longtask'] })
      new MutationObserver(() => { if (document.querySelector('[data-export-status]').textContent.includes('正在產生')) window.__busy = true })
        .observe(document.querySelector('[data-export-status]'), { childList: true, characterData: true, subtree: true }) }''')
    start = time.time()
    path = export(page, 'png')
    seconds = time.time() - start
    busy, longest = page.evaluate('[window.__busy, window.__long]')
    print(f'    501 節點 {seconds:.2f} 秒，最長卡住 {longest:.0f} 毫秒，正在產生={busy}，{Image.open(path).size}')
    path.unlink()
    assert busy and seconds < 5 and longest <= 200


@case
def each_mode_exports_the_same(browser):
    page = open_app(browser, SMALL)
    action = lambda name: page.evaluate("async n => (await import('./js/editor/actions.js')).runAction(n)", name)
    normal = Image.open(export(page, 'png')).convert('RGB').tobytes()
    for mode, check in (('outline', '() => document.querySelector("#canvas").hidden'),
                        ('presentation', '() => document.body.classList.contains("is-presentation-mode")'),
                        ('focus', '() => document.body.classList.contains("is-c1-focus-mode")')):
        # 檢視模式會記住，每個模式用乾淨的瀏覽環境
        page = open_app(browser, SMALL)
        if mode == 'outline':
            page.keyboard.press('Control+o')
        else:
            action(mode)
        page.wait_for_timeout(900)
        assert page.evaluate(check), f'沒進 {mode}'
        page.screenshot(path=EV / f'{LABEL}-mode-{mode}.png')
        assert Image.open(export(page, 'png')).convert('RGB').tobytes() == normal, f'{mode} 匯出不一樣'
        page.wait_for_timeout(300)
        assert page.evaluate(check), f'匯出後掉出 {mode}'
        assert not page.errors, page.errors


Image.MAX_IMAGE_PIXELS = None
server = subprocess.Popen(['node', str(TREE / 'tools/serve.mjs'), str(PORT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
print(f'server PID {server.pid} port {PORT}')
chosen = [c for c in CASES if ONLY in c.__name__ and c.__name__ not in SKIP]
failed = 0
try:
    for _ in range(50):
        try:
            urllib.request.urlopen(BASE + '/index.html', timeout=1)
            break
        except Exception:
            time.sleep(0.1)
    with sync_playwright() as p:
        browser = p.chromium.launch()
        for fn in chosen:
            try:
                fn(browser)
                print(f'PASS {fn.__name__}', flush=True)
            except Exception as error:
                failed += 1
                print(f'FAIL {fn.__name__}: {str(error).splitlines()[0][:250] if str(error) else type(error).__name__}', flush=True)
            for context in browser.contexts:
                context.close()
        browser.close()
finally:
    server.terminate()
    server.wait()
    print(f'server PID {server.pid} 已關閉')
print(f'{len(chosen) - failed}/{len(chosen)} 通過')
sys.exit(1 if failed else 0)
