"""第 3 批匯入：自己用公開規格產生樣本，從首頁按匯入與拖放。
用法：python tests/e2e/b3/import.py <要測的樹> <before|after>
"""
import io, json, subprocess, sys, tempfile, time, urllib.request, zipfile, base64
from pathlib import Path
from PIL import Image
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
TREE = Path(sys.argv[1]).resolve()
LABEL = sys.argv[2]
EV = Path(__file__).resolve().parents[4] / 'evidence' / 'fallback' / 'e2e' / 'b3'
SAMPLES = EV / 'samples'
SAMPLES.mkdir(parents=True, exist_ok=True)
PORT = int(__import__('os').environ.get('MF_PORT', 18975))
BASE = f'http://127.0.0.1:{PORT}'
_png = io.BytesIO()
Image.new('RGB', (64, 48), (60, 140, 220)).save(_png, 'PNG')
PNG = _png.getvalue()


def pack(name, files):
    with zipfile.ZipFile(SAMPLES / name, 'w', zipfile.ZIP_DEFLATED) as z:
        for path, data in files.items():
            z.writestr(path, data)


XML8 = '''<?xml version="1.0" encoding="UTF-8"?>
<xmap-content xmlns="urn:xmind:xmap:xmlns:content:2.0" xmlns:xhtml="http://www.w3.org/1999/xhtml" xmlns:xlink="http://www.w3.org/1999/xlink">
<sheet id="s"><topic id="r"><title>舊版中心</title><children><topics type="attached">
<topic id="a" xlink:href="https://example.com/"><title>甲</title><notes><plain>舊版備註</plain></notes><xhtml:img xhtml:src="xap:attachments/p.png"/></topic>
<topic id="b" branch="folded"><title>乙</title><children><topics type="attached"><topic id="c"><title>丙</title></topic></topics></children></topic>
</topics><topics type="summary"><topic id="sm"><title>舊版小結</title></topic></topics></children>
<summaries><summary id="x" range="(0,1)" topic-id="sm"/></summaries></topic>
<relationships><relationship id="rel" end1="a" end2="b"><title>關係</title></relationship></relationships></sheet></xmap-content>'''
pack('old.xmind', {'content.xml': XML8, 'attachments/p.png': PNG})
(SAMPLES / 'free.mm').write_text('''<map version="1.0.1"><node ID="r" TEXT="FreeMind 中心"><node ID="a" TEXT="甲" LINK="https://example.com/" POSITION="right"><richcontent TYPE="NOTE"><html><body><p>第一行</p><p>第二行</p></body></html></richcontent><arrowlink DESTINATION="b"/></node><node ID="b" TEXT="乙" FOLDED="true"><node ID="c" TEXT="丙"/></node></node></map>''', encoding='utf-8')
(SAMPLES / 'outline.opml').write_text('''<?xml version="1.0" encoding="UTF-8"?><opml version="2.0"><head><title>大綱檔</title></head><body><outline text="第一" _note="註"><outline text="子"/></outline><outline text="第二" url="https://example.com/"/></body></opml>''', encoding='utf-8')
W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
def p(text, style='', num=None):
    props = f'<w:pStyle w:val="{style}"/>' if style else ''
    if num is not None:
        props += f'<w:numPr><w:ilvl w:val="{num}"/><w:numId w:val="1"/></w:numPr>'
    return f'<w:p><w:pPr>{props}</w:pPr><w:r><w:t>{text}</w:t></w:r></w:p>'
pack('plan.docx', {
    'word/styles.xml': f'<w:styles {W}>' + ''.join(f'<w:style w:styleId="{i}"><w:name w:val="heading {i}"/></w:style>' for i in (1, 2)) + '</w:styles>',
    'word/document.xml': f'<w:document {W}><w:body>' + p('年度計畫', '1') + p('行銷', '2') + p('清單一', num=0) + p('清單子項', num=1) + p('這是一般段落') + p('預算', '2') + '</w:body></w:document>',
})
(SAMPLES / 'broken.mm').write_text('<map><node TEXT="a">', encoding='utf-8')
(SAMPLES / 'entity.opml').write_text('<?xml version="1.0"?><!DOCTYPE opml [<!ENTITY x SYSTEM "file:///c:/windows/win.ini">]><opml><body><outline text="&x;"/></body></opml>', encoding='utf-8')
pack('broken.xmind', {'readme.txt': 'x'})


def doc_of(page):
    return page.evaluate('() => JSON.parse(localStorage.getItem("mindflow.doc." + new URLSearchParams(location.search).get("id")))')


def pick(page, name):
    page.goto(BASE + '/index.html')
    page.set_input_files('input[type=file][accept*=".mindflow"]', str(SAMPLES / name))


def opened(page, name):
    pick(page, name)
    page.wait_for_url('**/editor.html*', timeout=8000)
    page.wait_for_selector('.mind-node')
    page.wait_for_timeout(500)
    page.screenshot(path=EV / f'{LABEL}-import-{name}.png')
    return doc_of(page)


def check(page, name):
    if name == 'old.xmind':
        d = opened(page, name)
        a, b = d['root']['children']
        assert (a['text'], a['notes'], a['link'], b['collapsed'], b['children'][0]['text']) == ('甲', '舊版備註', 'https://example.com/', True, '丙')
        assert a['image']['src'].startswith('data:image/png') and d['relations'][0]['label'] == '關係' and d['summaries'][0]['text'] == '舊版小結'
    elif name == 'free.mm':
        d = opened(page, name)
        a, b = d['root']['children']
        assert (a['notes'], a['link'], b['collapsed'], len(d['relations'])) == ('第一行\n第二行', 'https://example.com/', True, 1), (a, b)
    elif name == 'outline.opml':
        d = opened(page, name)
        assert d['title'] == '大綱檔' and [n['text'] for n in d['root']['children']] == ['第一', '第二'] and d['root']['children'][0]['children'][0]['text'] == '子'
    elif name == 'plan.docx':
        d = opened(page, name)
        marketing, budget = d['root']['children']
        assert d['root']['text'] == '年度計畫' and budget['text'] == '預算'
        assert marketing['children'][0]['text'] == '清單一' and marketing['children'][0]['children'][0]['text'] == '清單子項'
        assert marketing['children'][0]['children'][0]['notes'] == '這是一般段落'
    else:
        want = {'broken.mm': '格式不對', 'entity.opml': '實體宣告', 'broken.xmind': '找不到 content.json'}[name]
        pick(page, name)
        page.wait_for_function('t => document.body.innerText.includes(t)', arg=want, timeout=5000)
        page.screenshot(path=EV / f'{LABEL}-import-{name}.png')


server = subprocess.Popen(['node', str(TREE / 'tools/serve.mjs'), str(PORT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
print(f'server PID {server.pid} port {PORT}')
names = ['old.xmind', 'free.mm', 'outline.opml', 'plan.docx', 'broken.mm', 'entity.opml', 'broken.xmind', 'drop']
failed = 0
try:
    time.sleep(0.8)
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for name in names:
            context = browser.new_context(viewport={'width': 1280, 'height': 800}, locale='zh-TW')
            page = context.new_page()
            page.set_default_timeout(5000)
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            try:
                if name == 'drop':
                    page.goto(BASE + '/index.html')
                    data = base64.b64encode((SAMPLES / 'free.mm').read_bytes()).decode()
                    page.evaluate('''b => { const t = new DataTransfer(); t.items.add(new File([Uint8Array.from(atob(b), c => c.charCodeAt(0))], 'free.mm'))
                      for (const type of ['dragover', 'drop']) document.body.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: t })) }''', data)
                    page.wait_for_url('**/editor.html*', timeout=5000)
                else:
                    check(page, name)
                assert not errors, errors
                print(f'PASS {name}')
            except Exception as error:
                failed += 1
                print(f'FAIL {name}: {str(error).splitlines()[0][:200]}')
            context.close()
        browser.close()
finally:
    server.terminate()
    server.wait()
    print(f'server PID {server.pid} 已關閉')
print(f'{len(names) - failed}/{len(names)} 通過')
sys.exit(1 if failed else 0)
