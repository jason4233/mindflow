"""第 3 批修正第 2 輪：真瀏覽器情境。用法：python tests/e2e/b3/fix2.py <要測的樹> <before|after> [名稱片段]
有任何一條失敗就回傳非零。匯出按鈕一律用真的點擊。"""
import io, json, os, subprocess, sys, time, urllib.request, zipfile
from pathlib import Path
from PIL import Image
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
TREE = Path(sys.argv[1]).resolve()
LABEL = sys.argv[2]
ONLY = sys.argv[3] if len(sys.argv) > 3 else ''
EV = Path(__file__).resolve().parents[4] / 'evidence' / 'fallback' / 'e2e' / 'b3' / 'fix2'
EV.mkdir(parents=True, exist_ok=True)
PORT = int(os.environ.get('MF_PORT', 18975))
BASE = f'http://127.0.0.1:{PORT}'
CASES = []


def case(fn):
    CASES.append(fn)
    return fn


def node(id, text, children=(), **extra):
    return {'id': id, 'text': text, 'children': list(children), 'collapsed': False, 'side': None, 'style': {},
            'richText': None, 'notes': None, 'link': None, 'icons': [], 'image': None, **extra}


def doc_with(root_children, collapsed=False):
    return {'id': 'd1', 'title': '修正二', 'createdAt': '2026-01-01T00:00:00Z', 'updatedAt': '2026-01-01T00:00:00Z',
            'root': node('root', '中心主題', root_children, collapsed=collapsed), 'layout': 'mindmap-right', 'themeId': 'classic-blue', 'relations': [], 'summaries': [],
            'canvas': {'background': '#f5f5f5', 'watermark': {'enabled': False}, 'spacingH': 40, 'spacingV': 30}}


SMALL = doc_with([node('a', '甲甲甲', side='right'), node('b', '乙乙乙', side='right')])
MAPS = doc_with([node('m', '主圖子題', side='right'), node('f', '第二張', [node('g', '子', side='right')], icons=['__floating__:100,200']),
                 node('z', '第三張', icons=['__floating__:500,200'])], collapsed=True)


def open_app(browser, doc=None):
    context = browser.new_context(viewport={'width': 1440, 'height': 900}, locale='zh-TW', accept_downloads=True)
    page = context.new_page()
    page.set_default_timeout(20000)
    page.errors = []
    page.on('pageerror', lambda e: page.errors.append(str(e)))
    page.goto(BASE + '/index.html')
    if doc:
        page.evaluate('v => localStorage.setItem("mindflow.doc.d1", v)', json.dumps(doc))
        page.goto(BASE + '/editor.html?id=d1')
        page.wait_for_selector('.nodes-layer .mind-node')
        page.wait_for_timeout(900)
    return page


def pack(files):
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
        for path, data in files.items():
            z.writestr(path, data)
    return out.getvalue()


def import_file(page, name, data):
    page.goto(BASE + '/index.html')
    page.set_input_files('input[type=file][accept*=".mindflow"]', files=[{'name': name, 'mimeType': 'application/octet-stream', 'buffer': data}])
    try:
        page.wait_for_url('**/editor.html*')
    except Exception:
        raise AssertionError('匯入沒開：' + page.inner_text('body')[-300:] + str(page.errors))
    page.wait_for_selector('.nodes-layer .mind-node')
    page.wait_for_timeout(400)
    return page.evaluate('''() => { const id = new URLSearchParams(location.search).get("id")
      return [JSON.parse(localStorage.getItem("mindflow.doc." + id)), JSON.parse(localStorage.getItem("mindflow.import-report." + id) || "{}").dropped || []] }''')


@case
def freemind_images_links_unknown(browser):
    mm = '''<map><node TEXT="r"><node TEXT="a"><richcontent TYPE="NODE"><html><body><img src="one.png"/><img src="two.png"/></body></html></richcontent>
<richcontent TYPE="NOTE"><html><body><p>看 <a href="https://example.com/x">這裡</a><img src="three.png"/></p></body></html></richcontent>
<richcontent TYPE="DETAILS"><html><body><p>細節文字</p></body></html></richcontent><mystery TEXT="看不懂"/></node></node></map>'''
    page = open_app(browser)
    d, lost = import_file(page, 'a.mm', mm.encode())
    text = '\n'.join(lost)
    for word in ('one.png', 'two.png', 'three.png', '看不懂'):
        assert word in text, f'{word} 沒列出：{text}'
    assert '細節文字' in d['root']['children'][0]['notes'] and '細節文字' not in text, (d['root']['children'][0]['notes'], text)
    assert 'https://example.com/x' in d['root']['children'][0]['notes'], d['root']['children'][0]['notes']


@case
def freemind_more_links_go_to_notes(browser):
    mm = '''<map><node TEXT="r"><node><richcontent TYPE="NODE"><html><body><p>看 <a href="https://example.com/1">一</a> 和 <a href="https://example.com/2">二</a></p></body></html></richcontent></node>
<node LINK="https://example.com/main"><richcontent TYPE="NODE"><html><body><p><a href="https://example.com/3">三</a></p></body></html></richcontent></node></node></map>'''
    page = open_app(browser)
    d, lost = import_file(page, 'a.mm', mm.encode())
    a, b = d['root']['children']
    assert [a['link'], a['notes'], b['link'], b['notes']] == ['https://example.com/1', 'https://example.com/2', 'https://example.com/main', 'https://example.com/3'], (a, b)
    assert lost == [], lost


@case
def broken_images_are_listed(browser):
    sheet = [{'rootTopic': {'id': 'r', 'title': 'r', 'children': {'attached': [
        {'id': 'a', 'title': '壞SVG', 'image': {'src': 'xap:resources/bad.svg'}}, {'id': 'b', 'title': '好SVG', 'image': {'src': 'xap:resources/ok.svg'}}]}}}]
    files = {'content.json': json.dumps(sheet), 'resources/bad.svg': '<svg xmlns="http://www.w3.org/2000/svg"><rect', 'resources/ok.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="20" height="10"/></svg>'}
    page = open_app(browser)
    d, lost = import_file(page, 'a.xmind', pack(files))
    bad, ok = d['root']['children']
    assert bad['image'] is None and ok['image'] and '壞SVG' in '\n'.join(lost), (bad['image'], lost)


@case
def xmind_html_only_notes(browser):
    html = '<div>第一行 <a href="https://example.com/n">看這</a><img src="xap:resources/n.png"></div><div>第二行</div>'
    json_sheet = [{'rootTopic': {'id': 'r', 'title': 'r', 'children': {'attached': [{'id': 'a', 'title': '甲', 'notes': {'realHTML': {'content': html}}}]}}}]
    xml = '''<xmap-content xmlns="urn:xmind:xmap:xmlns:content:2.0" xmlns:xhtml="http://www.w3.org/1999/xhtml" xmlns:xlink="http://www.w3.org/1999/xlink"><sheet id="s"><topic id="r"><title>r</title><children><topics type="attached">
<topic id="a"><title>甲</title><notes><html><xhtml:p>第一行 <xhtml:a xlink:href="https://example.com/n">看這</xhtml:a><xhtml:img xhtml:src="xap:resources/n.png"/></xhtml:p><xhtml:p>第二行</xhtml:p></html></notes></topic></topics>
<topics type="callout"><topic id="c"><title>註解</title></topic></topics></children><legend><title>圖例文字</title></legend></topic></sheet></xmap-content>'''
    page = open_app(browser)
    for name, files, extra in (('j.xmind', {'content.json': json.dumps(json_sheet)}, None), ('x.xmind', {'content.xml': xml}, '註解')):
        d, lost = import_file(page, name, pack(files))
        assert d['root']['children'][0]['notes'] == '第一行 看這（https://example.com/n）\n第二行', d['root']['children'][0]['notes']
        assert 'n.png' in '\n'.join(lost), lost
        if extra:
            assert d['root']['notes'] == extra and '圖例文字' in '\n'.join(lost), (d['root']['notes'], lost)


@case
def docx_fldsimple_and_single_link(browser):
    W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
    run = lambda t: f'<w:r><w:t xml:space="preserve">{t}</w:t></w:r>'
    head = lambda t: f'<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>{run(t)}</w:p>'
    field = f'<w:fldSimple w:instr=" HYPERLINK &quot;https://example.com/f&quot; ">{run("欄位連結")}</w:fldSimple>'
    body = head('章一') + f'<w:p><w:hyperlink r:id="l1">{run("只有連結")}</w:hyperlink></w:p>' + head('章二') + f'<w:p>{field}</w:p>' + f'<w:p><w:sdt><w:sdtContent>{run("一般內文")}</w:sdtContent></w:sdt></w:p>'
    files = {'word/styles.xml': f'<w:styles {W}><w:style w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>',
             'word/document.xml': f'<w:document {W}><w:body>{body}</w:body></w:document>',
             'word/_rels/document.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="l1" Target="https://example.com/one" TargetMode="External"/></Relationships>'}
    page = open_app(browser)
    d, lost = import_file(page, 'h.docx', pack(files))
    one, two = d['root']['children']
    assert one['link'] == 'https://example.com/one' and '只有連結：https://example.com/one' in one['notes'], one
    assert two['link'] == 'https://example.com/f' and '欄位連結：https://example.com/f' in two['notes'] and '一般內文' in two['notes'], two
    assert not lost, f'正常的 Word 不該有漏掉清單：{lost}'


SLOW = '() => { const real = HTMLCanvasElement.prototype.toBlob; HTMLCanvasElement.prototype.toBlob = function (...a) { setTimeout(() => real.apply(this, a), 1500) } }'


def start_png(page):
    page.click('#export-button')
    page.click('[data-export-format="png"]')
    page.click('[data-export-submit]')


@case
def switching_mode_cancels(browser):
    page = open_app(browser, SMALL)
    page.keyboard.press('Control+o')
    page.wait_for_timeout(600)
    downloads = []
    page.on('download', lambda d: downloads.append(d.suggested_filename))
    page.evaluate(SLOW)
    start_png(page)
    page.wait_for_timeout(500)
    page.click('[data-export-margin]')
    page.keyboard.press('Control+o')
    page.wait_for_timeout(2200)
    assert not page.evaluate('document.querySelector("#canvas").hidden'), '沒切回心智圖'
    assert not downloads, f'切模式後還下載：{downloads}'
    assert page.evaluate('document.querySelector("[data-export-status]").textContent') == '', '狀態文字沒清掉'
    assert page.evaluate('!document.querySelector("[data-export-submit]").disabled')


@case
def dialog_close_cancels(browser):
    page = open_app(browser, SMALL)
    downloads = []
    page.on('download', lambda d: downloads.append(d.suggested_filename))
    page.evaluate(SLOW)
    start_png(page)
    page.wait_for_timeout(500)
    page.evaluate('document.querySelector("[data-export-dialog]").close()')
    page.wait_for_timeout(2000)
    assert not downloads, downloads
    assert page.evaluate('document.querySelector("[data-export-status]").textContent') == ''


# 交給系統存之後按 Esc：只是關視窗，存好照樣通知。網頁版沒有等待，用假的手機外掛走存檔那條
FAKE_PHONE = """(() => { const files = {}; window.__saved = false
  const Filesystem = { async writeFile({ path, data }) { window.__writing = true; await new Promise(r => setTimeout(r, 1500)); files[path] = atob(data).length; window.__saved = true },
    async appendFile({ path, data }) { files[path] += atob(data).length }, async deleteFile() {},
    async stat({ path }) { if (path in files) return { size: files[path] }; throw Object.assign(new Error('沒有'), { code: 'OS-PLUG-FILE-0008' }) } }
  window.Capacitor = { isNativePlatform: () => true, isPluginAvailable: name => name === 'Filesystem', Plugins: { Filesystem } } })()"""


@case
def esc_after_handoff_still_notifies(browser):
    context = browser.new_context(viewport={'width': 1440, 'height': 900}, locale='zh-TW')
    page = context.new_page()
    page.set_default_timeout(20000)
    page.add_init_script(FAKE_PHONE)
    page.goto(BASE + '/index.html')
    page.evaluate('v => localStorage.setItem("mindflow.doc.d1", v)', json.dumps(SMALL))
    page.goto(BASE + '/editor.html?id=d1')
    page.wait_for_selector('.nodes-layer .mind-node')
    page.wait_for_timeout(900)
    start_png(page)
    page.wait_for_function('() => window.__writing')
    page.keyboard.press('Escape')
    assert not page.evaluate('document.querySelector("[data-export-dialog]").open'), 'Esc 沒關視窗'
    page.wait_for_function('() => window.__saved && [...document.querySelectorAll("[class*=toast]")].some(e => e.textContent.includes("已存到手機"))', timeout=8000)


# 第 3 輪：一次一件。寫檔由測試放行，才看得到等待中、逾時、晚到三種狀態
HELD_PHONE = """(() => { const files = {}, held = []; window.__files = files; window.__release = () => held.shift()?.(); window.__writes = 0
  const Filesystem = { async writeFile({ path, data }) { window.__writes += 1; await new Promise(r => held.push(r)); files[path] = atob(data).length },
    async appendFile({ path, data }) { files[path] += atob(data).length }, async deleteFile() {},
    async stat({ path }) { if (path in files) return { size: files[path] }; throw Object.assign(new Error('沒有'), { code: 'OS-PLUG-FILE-0008' }) } }
  window.Capacitor = { isNativePlatform: () => true, isPluginAvailable: name => name === 'Filesystem', Plugins: { Filesystem } } })()"""


@case
def one_export_until_saved_or_60s(browser):
    context = browser.new_context(viewport={'width': 1440, 'height': 900}, locale='zh-TW')
    page = context.new_page()
    page.set_default_timeout(20000)
    page.add_init_script(HELD_PHONE)
    page.goto(BASE + '/index.html')
    page.evaluate('v => localStorage.setItem("mindflow.doc.d1", v)', json.dumps(SMALL))
    page.goto(BASE + '/editor.html?id=d1')
    page.wait_for_selector('.nodes-layer .mind-node')
    page.wait_for_timeout(900)
    page.clock.install()
    state = lambda: page.evaluate('() => [document.querySelector("[data-export-dialog]").open, document.querySelector("[data-export-submit]").disabled, document.querySelector("[data-export-status]").textContent]')
    toasts = lambda: page.evaluate('() => [...document.querySelectorAll("[class*=toast]")].map(e => e.textContent).join("|")')
    start_png(page)
    page.wait_for_function('() => window.__writes === 1')
    page.keyboard.press('Escape')
    page.click('#export-button')
    assert state() == [True, True, '上一份還在存…'], state()
    page.keyboard.press('Escape')
    page.clock.fast_forward(61000)
    page.wait_for_function('() => !document.querySelector("[data-export-submit]").disabled')
    assert '還在寫進手機，先不要打開那個檔' in toasts(), toasts()
    page.click('#export-button')
    page.click('[data-export-format="png"]')
    page.click('[data-export-submit]')
    page.wait_for_function('() => window.__writes === 2')
    before = state()
    page.evaluate('window.__release()')  # 第一件晚到
    page.wait_for_function('() => [...document.querySelectorAll("[class*=toast]")].some(e => e.textContent.includes("已存到手機：下載／MindFlow／修正二.png"))')
    assert state() == before and before[0] and before[1], f'晚到的通知動到新的那件：{before} → {state()}'
    page.evaluate('window.__release()')
    page.wait_for_function('() => !document.querySelector("[data-export-dialog]").open')
    assert '修正二 (2).png' in toasts() and len(page.evaluate('Object.keys(window.__files)')) == 2, toasts()


@case
def word_round3(browser):
    W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"'
    run = lambda t: f'<w:r><w:t xml:space="preserve">{t}</w:t></w:r>'
    head = lambda t: f'<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>{run(t)}</w:p>'
    picture = '<w:p><w:r><w:drawing><wp:inline><wp:docPr id="1" name="p"><a:hlinkClick r:id="h1"/></wp:docPr><a:blip r:embed="p1"/></wp:inline></w:drawing></w:r></w:p>'
    sym = lambda char, font='Wingdings': f'<w:r><w:sym w:font="{font}" w:char="{char}"/></w:r>'
    body = (head('圖') + picture + picture.replace('h1', 'h2') + head('符號') + f'<w:p>{sym("F0FE")}{run(" 做了 ")}{sym("F0A8")}{run(" 沒做")}{sym("F021", "Webdings")}</w:p>'
            + head('欄位') + '<w:p><w:r><w:instrText> HYPERLINK https://example.com/manual </w:instrText></w:r>' + run('手冊') + '</w:p>')
    png = io.BytesIO()
    Image.new('RGB', (20, 20), 'red').save(png, 'PNG')
    rel = lambda i, t: f'<Relationship Id="{i}" Target="{t}" TargetMode="External"/>'
    files = {'word/styles.xml': f'<w:styles {W}><w:style w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>',
             'word/document.xml': f'<w:document {W}><w:body>{body}</w:body></w:document>', 'word/media/a.png': png.getvalue(),
             'word/footer1.xml': f'<w:ftr {W}><w:p><w:r><w:t xml:space="preserve">  </w:t></w:r><w:r><w:t>3</w:t></w:r></w:p></w:ftr>',
             'word/_rels/document.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + rel('h1', 'https://example.com/p1') + rel('h2', 'https://example.com/p2') + '<Relationship Id="p1" Target="media/a.png"/></Relationships>'}
    page = open_app(browser)
    d, lost = import_file(page, 's.docx', pack(files))
    pic, sign, field = d['root']['children']
    assert pic['link'] == 'https://example.com/p1' and 'https://example.com/p2' in (pic['notes'] or ''), pic
    assert '☑ 做了 ☐ 沒做' in sign['notes'], sign
    assert 'https://example.com/manual' in field['notes'], field
    assert lost == ['符號 1 個（特殊字型的符號轉不成文字）'], lost


@case
def plain_and_html_notes_and_settings(browser):
    sheet = [{'rootTopic': {'id': 'r', 'title': 'r', 'children': {'attached': [{'id': 'a', 'title': '甲',
        'notes': {'plain': {'content': '說明書'}, 'realHTML': {'content': '<div><a href="https://example.com/doc">說明書</a></div>'}}}]}}}]
    page = open_app(browser)
    d, lost = import_file(page, 'p.xmind', pack({'content.json': json.dumps(sheet)}))
    assert d['root']['children'][0]['notes'] == '說明書\nhttps://example.com/doc' and not lost, (d['root']['children'][0]['notes'], lost)
    d, lost = import_file(page, 's.mm', b'<map><node TEXT="r"><hook NAME="AutomaticLayout.properties" VALUE="ALL"/><node TEXT="a"/></node></map>')
    assert not lost, lost


@case
def horizontal_label_not_cut(browser):
    page = open_app(browser)
    result = page.evaluate("""async () => {
      const { documentToSvg } = await import('./js/io/export.js'); const { planPdf } = await import('./js/editor/native-export.js')
      const n = (id, x, children = []) => ({ id, text: id, children, style: {}, icons: [] })
      const make = shift => { const doc = { id: 'x', title: 'x', themeId: 'classic-blue', layout: 'mindmap-right', canvas: {}, summaries: [], root: n('root', 0, [n('a'), n('b'), n('c')]),
          relations: [{ id: 'r', fromId: 'a', toId: 'b', label: '橫向標籤很長很長' }] }
        const positions = new Map([['root', { x: 0, y: 0, w: 100, h: 37 }], ['a', { x: shift, y: 100, w: 100, h: 37 }], ['b', { x: shift, y: 300, w: 100, h: 37 }], ['c', { x: 2900, y: 0, w: 100, h: 37 }]])
        const boxes = []; const svg = documentToSvg(doc, { positions, margin: 0, boxes }); const [, w, h] = svg.match(/width="(\\d+)" height="(\\d+)"/)
        return { boxes, w: +w, h: +h, label: boxes.find(box => box[1] - box[0] === 26) } }
      const first = make(1000)
      const cut = planPdf(first.w, first.h, 'a4').pages[0].tiles[0].sw
      const moved = make(1000 + cut - (first.label[2] + first.label[3]) / 2)
      const cuts = planPdf(moved.w, moved.h, 'a4', { boxes: moved.boxes }).pages.map(p => p.tiles[0].sx)
      return { cuts, left: moved.label[2], right: moved.label[3], cut }
    }""")
    assert result['left'] < result['cut'] < result['right'], result
    assert all(x <= result['left'] + 0.01 or x >= result['right'] - 0.01 for x in result['cuts']), result


# 第 4 輪：對帳。審查的四個案例＋真檔清單的高中
@case
def reconcile_review_cases(browser):
    page = open_app(browser)
    mm = b'<map><node TEXT="r"><node TEXT="a"><hook NAME="accessories/plugins/NodeNote.properties"><text>\xe9\x80\xb1\xe4\xba\x94\xe5\x9b\x9e\xe9\x9b\xbb</text></hook><font NAME="SansSerif" SIZE="12"/><hook NAME="AutomaticEdgeColor" COUNTER="3" RULE="ON_BRANCH_CREATION"/></node></node></map>'
    d, lost = import_file(page, 'n.mm', mm)
    assert d['root']['children'][0]['notes'] == '週五回電' and not lost, (d['root']['children'][0]['notes'], lost)
    sheet = [{'rootTopic': {'id': 'r', 'title': 'r', 'children': {'attached': [{'id': 'a', 'title': '甲', 'extensions': [{'provider': 'org.example.lifestyle', 'content': [{'name': 'memo-x', 'content': '週五回電'}, {'name': 'link-x', 'content': 'https://example.com/life'}]}],
        'notes': {'plain': {'content': '說明書 https://example.com/doc-v2'}, 'realHTML': {'content': '<div><a href="https://example.com/doc">說明書</a></div>'}}}]}}}]
    d, lost = import_file(page, 'p.xmind', pack({'content.json': json.dumps(sheet)}))
    assert d['root']['children'][0]['notes'].split('\n') == ['說明書 https://example.com/doc-v2', 'https://example.com/doc'], d['root']['children'][0]['notes']
    assert lost == ['沒帶進來的文字：「週五回電」', '沒帶進來的文字：「https://example.com/life」'], lost


@case
def reconcile_word_fields_and_textbox(browser):
    W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"'
    run = lambda t: f'<w:r><w:t xml:space="preserve">{t}</w:t></w:r>'
    code = lambda t: f'<w:r><w:instrText xml:space="preserve">{t}</w:instrText></w:r>'
    mark = lambda t: f'<w:r><w:fldChar w:fldCharType="{t}"/></w:r>'
    field = lambda parts, shown: f'<w:p>{mark("begin")}{"".join(map(code, parts))}{mark("separate")}{run(shown)}{mark("end")}</w:p>'
    box = f'<w:p><w:r><w:t>方塊</w:t></w:r></w:p>'
    textbox = f'<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:txbxContent>{box}</w:txbxContent></mc:Choice><mc:Fallback><w:txbxContent>{box}</w:txbxContent></mc:Fallback></mc:AlternateContent></w:r>{run("外層")}</w:p>'
    body = (f'<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>{run("章")}</w:p>' + field([' HYPERLINK https://example.com/', 'manual '], '手冊')
            + field([' HYPER', 'LINK "https://exam', 'ple.com/two" \\l "part" '], '第二') + textbox)
    files = {'word/styles.xml': f'<w:styles {W}><w:style w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>',
             'word/document.xml': f'<w:document {W}><w:body>{body}</w:body></w:document>',
             'word/header1.xml': f'<w:hdr {W}><w:p>{run("機密頁首")}</w:p></w:hdr>'}
    page = open_app(browser)
    d, lost = import_file(page, 'f.docx', pack(files))
    root = d['root']
    notes = root['notes']
    assert 'https://example.com/manual' in notes and 'https://example.com/two#part' in notes, notes
    assert notes.count('方塊') == 1 and '外層方塊' not in notes and '方塊方塊' not in notes, notes
    assert lost == ['沒帶進來的文字：「機密頁首」'], lost


@case
def reconcile_opml_and_xmind8(browser):
    page = open_app(browser)
    opml = '<opml version="2.0"><head><title>訂閱</title></head><body><outline text="站" description="每日新聞摘要" htmlUrl="https://example.com/" xmlUrl="https://example.com/feed.xml" custom="自訂 欄位"/></body></opml>'
    d, lost = import_file(page, 'f.opml', opml.encode())
    assert d['root']['notes'] == '每日新聞摘要\nhttps://example.com/feed.xml' and d['root']['link'] == 'https://example.com/', d['root']
    assert lost == ['沒帶進來的文字：「自訂 欄位」'], lost
    xml = '<xmap-content xmlns="urn:xmind:xmap:xmlns:content:2.0"><sheet id="s"><topic id="r"><title>中心</title><legend><title>圖例文字</title></legend></topic><title>分頁名稱</title></sheet></xmap-content>'
    d, lost = import_file(page, 'o.xmind', pack({'content.xml': xml}))
    assert lost == ['沒帶進來的文字：「圖例文字」', '沒帶進來的文字：「分頁名稱」'], lost
    d, lost = import_file(page, 'p.xmind', pack({'content.xml': xml.replace('分頁名稱', 'Sheet 1')}))
    assert lost == ['沒帶進來的文字：「圖例文字」'], f'自動取的分頁名不列 {lost}'


# 分享：系統選單叫出來就算結束，不用等 60 秒、也沒有逾時提示
FAKE_SHARE = """(() => { const Filesystem = { async writeFile() {}, async appendFile() {}, async getUri() { return { uri: 'file:///x' } }, async readdir() { return { files: [] } }, async rmdir() {}, async stat() {}, async deleteFile() {} }
  const Share = { share() { window.__shared = true; return new Promise(() => {}) } }
  window.Capacitor = { isNativePlatform: () => true, isPluginAvailable: name => ['Filesystem', 'Share'].includes(name), Plugins: { Filesystem, Share } } })()"""


@case
def share_menu_ends_the_job(browser):
    context = browser.new_context(viewport={'width': 1440, 'height': 900}, locale='zh-TW')
    page = context.new_page()
    page.set_default_timeout(20000)
    page.add_init_script(FAKE_SHARE)
    page.goto(BASE + '/index.html')
    page.evaluate('v => localStorage.setItem("mindflow.doc.d1", v)', json.dumps(SMALL))
    page.goto(BASE + '/editor.html?id=d1')
    page.wait_for_selector('.nodes-layer .mind-node')
    page.wait_for_timeout(900)
    page.clock.install()
    page.click('#export-button')
    page.click('[data-export-format="png"]')
    page.click('[data-export-share]')
    page.wait_for_function('() => window.__shared')
    assert page.evaluate('!document.querySelector("[data-export-share]").disabled'), '分享選單開了還鎖著'
    page.clock.fast_forward(61000)
    text = page.evaluate('() => document.body.innerText')
    assert '還沒收到' not in text and '分享還沒有回應' not in text, text[-200:]


@case
def independent_map_keys_when_main_collapsed(browser):
    page = open_app(browser, MAPS)
    read = lambda: page.evaluate('JSON.parse(localStorage.getItem("mindflow.doc.d1")).root')
    center = '.nodes-layer .mind-node[data-node-id="f"]'
    for key, grows in (('Enter', 1), ('Tab', 1), ('Shift+Enter', 1), ('Shift+Tab', 0)):
        before = len(read()['children'][1]['children'])
        page.click(center, position={'x': 6, 'y': 6})
        page.keyboard.press(key)
        page.wait_for_timeout(300)
        page.wait_for_timeout(900)
        root = read()
        assert [c['id'] for c in root['children']] == ['m', 'f', 'z'], f'{key}：主圖底下變成 {[c["id"] for c in root["children"]]}'
        assert len(root['children'][1]['children']) == before + grows, f'{key}：第二張分支 {before}→{len(root["children"][1]["children"])}'
        page.click('.canvas', position={'x': 20, 'y': 500})
    # 拖到另一張圖中心的上緣：掛進那張圖，不是變成主圖的項目
    source = page.locator('.nodes-layer .mind-node[data-node-id="g"]').bounding_box()
    target = page.locator('.nodes-layer .mind-node[data-node-id="z"]').bounding_box()
    page.mouse.move(source['x'] + 6, source['y'] + source['height'] / 2)
    page.mouse.down()
    page.mouse.move(target['x'] + target['width'] / 2, target['y'] + 2, steps=15)
    page.mouse.up()
    page.wait_for_timeout(900)
    root = read()
    assert [c['id'] for c in root['children']] == ['m', 'f', 'z'], f'拖曳後主圖底下 {[c["id"] for c in root["children"]]}'
    assert [c['id'] for c in root['children'][2]['children']] == ['g']


@case
def export_button_by_mode(browser):
    page = open_app(browser, SMALL)
    action = lambda name: page.evaluate("async n => (await import('./js/editor/actions.js')).runAction(n)", name)
    visible = {}
    for mode, check in (('presentation', 'document.body.classList.contains("is-presentation-mode")'), ('focus', 'document.body.classList.contains("is-c1-focus-mode")')):
        action(mode)
        page.wait_for_timeout(900)
        assert page.evaluate(check), mode
        visible[mode] = page.is_visible('#export-button')
        page.screenshot(path=EV / f'{LABEL}-mode-{mode}.png')
        action(mode) if mode == 'focus' else page.keyboard.press('Escape')
        page.wait_for_timeout(700)
        assert not page.evaluate(check), f'{mode} 沒離開'
    print(f'    匯出按鈕看得到嗎：{visible}')
    page.keyboard.press('Control+o')
    page.wait_for_timeout(600)
    with page.expect_download() as info:
        start_png(page)
    info.value.save_as(EV / f'{LABEL}-outline.png')
    assert page.evaluate('document.querySelector("#canvas").hidden')


@case
def footer_relation_is_in_pdf_plan(browser):
    page = open_app(browser)
    result = page.evaluate('''async () => {
      const { documentToSvg } = await import('./js/io/export.js'); const { planPdf } = await import('./js/editor/native-export.js')
      const n = (id, children = []) => ({ id, text: id, children, style: {}, icons: [] })
      const doc = { id: 'x', title: 'x', themeId: 'classic-blue', layout: 'mindmap-right', canvas: {}, summaries: [], root: n('root', [n('a'), n('b')]),
        relations: [{ id: 'r', fromId: 'a', toId: 'b', label: '頁尾標籤', cp1: { x: 0, y: 160 }, cp2: { x: 0, y: 160 } }] }
      const positions = new Map([['root', { x: 0, y: 0, w: 100, h: 37 }], ['a', { x: 200, y: 2000, w: 100, h: 37 }], ['b', { x: 200, y: 2050, w: 100, h: 37 }]])
      const boxes = []
      const svg = documentToSvg(doc, { positions, margin: 0, boxes })
      const [, w, h] = svg.match(/width="(\\d+)" height="(\\d+)"/)
      const plan = planPdf(+w, +h, 'a4', { boxes, bottom: +h })
      return { height: +h, covered: Math.max(...plan.pages.flatMap(p => p.tiles.map(t => t.sy + t.sh))), labelBoxes: boxes.length }
    }''')
    assert result['covered'] == result['height'] and result['height'] > 2090 and result['labelBoxes'] > 3, result


Image.MAX_IMAGE_PIXELS = None
server = subprocess.Popen(['node', str(TREE / 'tools/serve.mjs'), str(PORT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
print(f'server PID {server.pid} port {PORT}')
chosen = [c for c in CASES if ONLY in c.__name__]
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
                print(f'FAIL {fn.__name__}: {str(error)[:700] or type(error).__name__}', flush=True)
            for context in browser.contexts:
                context.close()
        browser.close()
finally:
    server.terminate()
    server.wait()
    print(f'server PID {server.pid} 已關閉')
print(f'{len(chosen) - failed}/{len(chosen)} 通過')
sys.exit(1 if failed else 0)
