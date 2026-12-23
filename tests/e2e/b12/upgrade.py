"""從線上版（1.0.22）升上來：舊圖一張不少、內容一個字都不變；再退回線上版，也一張不少、打得開。

同一個瀏覽器設定檔、同一個埠，先跑舊版的程式、再換成新版的程式，等於使用者更新 App。全部假資料。
用法：python tools/guard.py --browsers 1 --timeout 900 -- python <樹>/tests/e2e/b12/upgrade.py <線上版的樹> <新版的樹> <埠>
"""
import json, sys, threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
OLD, NEW, PORT = sys.argv[1], sys.argv[2], int(sys.argv[3])
BACK = sys.argv[4] if len(sys.argv) > 4 else OLD  # 退回時換上的樹；沒給就是原本的線上版
BASE = f'http://127.0.0.1:{PORT}'
failed = 0


class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')  # 換版之後不能拿到瀏覽器留著的舊程式
        super().end_headers()

    def log_message(self, *_):
        pass


class Serve:
    def __init__(self, tree):
        self.tree = tree

    def __enter__(self):
        self.server = ThreadingHTTPServer(('127.0.0.1', PORT), partial(Handler, directory=self.tree))
        self.server.handle_error = lambda *_: None  # 換頁時瀏覽器中斷下載，不用印出來
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def __exit__(self, *_):
        self.server.shutdown()
        self.server.server_close()


def check(name, ok, detail=''):
    global failed
    failed += not ok
    print('過' if ok else '沒過', name, '' if ok else detail, flush=True)


# 全部範本各一張，加上什麼都有的、舊格式少欄位的、大的、收藏的、回收筒裡的、有版本紀錄的
MAKE = """async () => {
  const store = await import('/js/store.js')
  const { MIND_FLOW_TEMPLATES, createDocumentFromTemplate } = await import('/js/templates.js')
  for (const { id } of MIND_FLOW_TEMPLATES) store.createDocument(createDocumentFromTemplate(id))
  const node = (id, text, children = [], more = {}) => ({ id, text, children, ...more })
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  const everything = title => ({ title, layout: 'mindmap-both', themeId: 'classic-blue',
    root: node('root', '什麼都有\\n第二行', [
      node('a', '粗體的字', [node('a1', '有備註', [], { notes: '備註第一行\\n備註第二行' }), node('a2', '有連結', [], { link: 'https://example.com/a?b=c&d' })], { side: 'right', richText: '粗體<b>的</b>字', style: { fillColor: '#ffeeaa', fontSize: 20, bold: true } }),
      node('b', '收起來的', [node('b1', '看不到的下級', [node('b2', '更下面')])], { side: 'left', collapsed: true, icons: ['priority:1', 'flag:red'] }),
      node('c', '', [], { side: 'right', image: { src: png, w: 120, h: 80 } }),
      node('d', '結尾有換行\\n', [], { side: 'left', style: { lineStyle: 'inherit|width=200' } }),
      node('e', '自己放的', [node('e1', '浮動的下級')], { icons: ['__floating__:300,420'] }),
      node('f', '單獨排法', [node('f1', '一'), node('f2', '二')], { side: 'right', style: { lineStyle: 'inherit|spacingH=50|spacingV=12' } })
    ]),
    relations: [{ id: 'r1', fromId: 'a', toId: 'b', label: '關聯\\n兩行', cp1: { x: 40, y: -30 }, cp2: { x: 60, y: 20 }, style: { color: '#d9480f', width: 3, lineStyle: 'dashed' } }],
    summaries: [{ id: 's1', parentId: 'a', startNodeId: 'a1', endNodeId: 'a2', text: '概要\\n兩行', style: { lineStyle: 'dashed' } }],
    canvas: { background: '#f4f7fb', watermark: { enabled: true, text: '浮水印', color: '#64748b', opacity: 20, size: 18, rotation: 'left' }, spacingH: 10, spacingV: 80 } })
  const full = store.createDocument(everything('什麼都有'))
  store.createDocumentSnapshot(full)
  const later = store.loadDocument(full.id); later.root.children[0].text = '改過一次'; store.saveDocument(later); store.createDocumentSnapshot(later)
  store.toggleFavorite(full.id, true)
  for (const layout of ['mindmap-right', 'mindmap-left', 'org', 'tree-left', 'tree-right', 'timeline-h', 'fishbone']) store.createDocument({ ...everything(`版型 ${layout}`), layout })
  store.createDocument({ title: '大的', root: node('root', '大的', Array.from({ length: 20 }, (_, a) => node(`x${a}`, `分支${a}`, Array.from({ length: 20 }, (_, b) => node(`x${a}-${b}`, `項目${a}-${b}`))))) })
  const gone = store.createDocument(everything('丟掉的')); store.trashDocument(gone.id)
  // 更舊的格式：少了很多欄位，直接放進去
  localStorage.setItem('mindflow.doc.very-old', JSON.stringify({ id: 'very-old', title: '很舊的', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z', root: { id: 'o', text: '很舊的', children: [{ id: 'o1', text: '只有字' }] } }))
  const index = JSON.parse(localStorage.getItem('mindflow.docs.index')); index.docs.push({ id: 'very-old', title: '很舊的', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z', thumbnail: '' }); localStorage.setItem('mindflow.docs.index', JSON.stringify(index))
  localStorage.setItem('mindflow.themes.default', 'classic-blue')
}"""
ALL = "() => Object.fromEntries(Object.keys(localStorage).sort().map(key => [key, localStorage.getItem(key)]))"
# 畫面上看到的字：節點（順序不管）、關聯線、概要
SEEN = """() => ({ nodes: Object.fromEntries([...document.querySelectorAll('.nodes-layer .mind-node')].map(n => [n.dataset.nodeId, (n.querySelector('.mind-node__text')?.innerText ?? '').replace(/\\u200b/g, '').trimEnd()])),
  labels: [...document.querySelectorAll('[data-relation-label], [data-summary-node]')].map(n => n.textContent.replace(/\\s+/g, '')).sort() })"""


def content(data):
    """文件本身、目錄、收藏、回收筒、版本紀錄；偏好和看圖位置不算。"""
    return {key: value for key, value in data.items() if key.startswith(('mindflow.doc.', 'mindflow.history.')) or key == 'mindflow.docs.index'}


def tour(page, ids):
    seen = {}
    for id in ids:
        page.goto(f'{BASE}/editor.html?id={id}')
        page.wait_for_selector('.nodes-layer .mind-node')
        page.wait_for_timeout(700)
        seen[id] = page.evaluate(SEEN)
    return seen


def cards(page):
    page.goto(f'{BASE}/index.html')
    page.wait_for_selector('.document-card')
    page.click('[data-view-target="documents"]')  # 首頁會記得上次停在回收筒
    page.wait_for_timeout(500)
    found = page.locator('.document-card .document-card__title').all_inner_texts()
    page.click('[data-view-target="trash"]')
    page.wait_for_timeout(300)
    return sorted(found), sorted(page.locator('.document-card .document-card__title').all_inner_texts())


with sync_playwright() as playwright:
    browser = playwright.chromium.launch()
    context = browser.new_context(viewport={'width': 1440, 'height': 900}, locale='zh-TW')
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    with Serve(OLD):
        page.goto(f'{BASE}/index.html')
        page.evaluate(MAKE)
        ids = page.evaluate("import('/js/store.js').then(s => s.listDocuments().map(d => d.id))")
        first = tour(page, ids)
        listed = cards(page)
        before = content(page.evaluate(ALL))
    print(f'線上版：{len(ids)} 張圖、回收筒 {len(listed[1])} 張、內容 {len(before)} 筆', flush=True)

    with Serve(NEW):
        check('真的換成新版了', page.goto(f'{BASE}/js/early-taps.js').ok)
        check('首頁和回收筒一張不少', cards(page) == listed, cards(page))
        second = tour(page, ids)
        after = content(page.evaluate(ALL))
        changed = [key for key in before if after.get(key) != before[key]]
        check('每一張都打開看過：存著的內容一個字都沒變', not changed and set(before) == set(after), changed or set(before) ^ set(after))
        different = {id: [key for key in first[id]['nodes'] if second[id]['nodes'].get(key) != first[id]['nodes'][key]] for id in ids}
        different = {id: keys for id, keys in different.items() if keys or set(first[id]['nodes']) != set(second[id]['nodes'])}
        check('畫面上每一格的字都跟線上版一樣', not different, dict(list(different.items())[:3]))
        labels = [id for id in ids if first[id]['labels'] != second[id]['labels']]
        check('關聯線、概要的字都跟線上版一樣', not labels, [(first[id]['labels'], second[id]['labels']) for id in labels[:2]])

        # 改其中一張，別張不能動
        full = next(id for id in ids if json.loads(before[f'mindflow.doc.{id}'])['title'] == '什麼都有')
        page.goto(f'{BASE}/editor.html?id={full}')
        page.wait_for_selector('.nodes-layer .mind-node')
        page.wait_for_timeout(700)
        page.dblclick('.mind-node[data-node-id="a1"]')
        page.wait_for_selector('.mind-node.is-editing')
        page.keyboard.press('End')
        page.keyboard.type('新版加的')
        page.keyboard.press('Enter')
        page.wait_for_timeout(1500)
        edited = content(page.evaluate(ALL))
        touched = sorted(key for key in edited if edited[key] != before.get(key) and key.startswith('mindflow.doc.'))
        check('只動到改的那一張', touched == [f'mindflow.doc.{full}'], touched)
        old, new = json.loads(before[f'mindflow.doc.{full}']), json.loads(edited[f'mindflow.doc.{full}'])
        old['root']['children'][0]['children'][0]['text'] += '新版加的'
        for doc in (old, new):
            doc.pop('updatedAt'); doc.pop('thumbnail', None)
        check('那一張只多了打的字，其他欄位一樣', old == new, [key for key in old if old[key] != new.get(key)])

        # 用上線上版沒有的東西：線的兩端、螢光底色、更大更小的間距、自己取名的版本
        extra = next(id for id in ids if json.loads(before[f'mindflow.doc.{id}'])['title'] == '版型 org')
        page.goto(f'{BASE}/index.html')
        page.evaluate("""async id => { const store = await import('/js/store.js'); const doc = store.loadDocument(id)
          Object.assign(doc.relations[0], { startCap: 'dot', endCap: 'diamond' }); Object.assign(doc.canvas, { spacingH: 150, spacingV: -20 })
          doc.root.children[1].richText = '<span style="background-color: #fff176;">收起來的</span>'
          store.saveDocument(doc); (await import('/js/editor/named-versions.mjs')).saveNamedVersion(doc, '上線前') }""", extra)

    with Serve(BACK):
        check('真的退回線上版了', not page.goto(f'{BASE}/js/early-taps.js').ok)
        check('退回線上版：一張不少', cards(page) == listed, cards(page))
        back = tour(page, ids)
        lost = [id for id in ids if set(back[id]['nodes']) != set(first[id]['nodes'])]
        check('退回線上版：每一張都打得開、一格不少', not lost, lost)
        check('退回線上版：新版打的字還在', back[full]['nodes']['a1'].endswith('新版加的'), back[full]['nodes']['a1'])
        page.goto(f'{BASE}/editor.html?id={extra}')
        page.wait_for_selector('.nodes-layer .mind-node')
        page.wait_for_timeout(700)
        page.dblclick('.mind-node[data-node-id="f1"]')
        page.wait_for_selector('.mind-node.is-editing')
        page.keyboard.press('End')
        page.keyboard.type('線上版加的')
        page.keyboard.press('Enter')
        page.wait_for_timeout(1500)
        kept = page.evaluate(ALL)
        doc = json.loads(kept[f'mindflow.doc.{extra}'])
        check('退回線上版再存一次：線的兩端、螢光底色、取名的版本都還留著',
              '線上版加的' in kept[f'mindflow.doc.{extra}'] and [doc['relations'][0].get(key) for key in ('startCap', 'endCap')] == ['dot', 'diamond']
              and '#fff176' in (doc['root']['children'][1]['richText'] or '') and f'mindflow.named.{extra}' in kept, doc['relations'][0])
        print(f"（已知）間距 150／-20 用線上版存過會變成 {doc['canvas']['spacingH']}／{doc['canvas']['spacingV']}")
    check('頁面沒有出錯', not errors, errors[:3])
    browser.close()
print('通過' if not failed else f'沒過 {failed} 條')
sys.exit(1 if failed else 0)
