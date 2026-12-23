"""B8-1：打字中節點框跟著長大。電腦 1280×800 與手機 390×844，headless、假資料。

用法：python tools/guard.py --browsers 1 --timeout 900 -- python <樹>/tests/e2e/b8/grow.py <截圖資料夾> <before|after> [名稱片段]
自己開 tools/serve.mjs（埠 20220，可用 B8_PORT 換）、自己關。
"""
import contextlib, os, subprocess, sys, time, traceback, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
TREE = Path(__file__).resolve().parents[3]
SHOTS, TAG = Path(sys.argv[1]), sys.argv[2]
ONLY = sys.argv[3] if len(sys.argv) > 3 else ''
SHOTS.mkdir(parents=True, exist_ok=True)
PORT = int(os.environ.get('B8_PORT', 20220))
URL = f'http://127.0.0.1:{PORT}'
LONG = '這是一段很長很長的字用來確認打字中節點框會跟著長大不會疊成窄窄一條直的被工具列和隔壁節點蓋住看不到自己在打什麼'
PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
SEED = """async (png) => {
  const store = await import('/js/store.js')
  const node = (id, text, children = [], more = {}) => ({ id, text, children, ...more })
  const root = node('root', '中心主題', [
    node('a', '甲', [node('a1', '甲一')], { side: 'right' }),
    node('b', '乙', [], { side: 'right' }),
    node('c', '丙', [], { side: 'right' }),
    node('w', '定寬', [], { side: 'left', style: { lineStyle: 'inherit|width=120' } }),
    node('img', '有圖', [], { side: 'left', image: { src: png, w: 120, h: 60 }, icons: ['priority:1'] })
  ])
  store.createDocument({ id: 'doc', title: '假資料', layout: 'mindmap-both', root,
    relations: [{ id: 'r1', fromId: 'b', toId: 'c', label: '關聯' }],
    summaries: [{ id: 's1', parentId: 'root', startNodeId: 'a', endNodeId: 'c', text: '概要' }] })
  await store.flushStorage?.()
}"""
STATE = """(id) => {
  const el = document.querySelector(`.mind-node[data-node-id="${id}"]`), text = el.querySelector('.mind-node__text')
  const box = r => ({ x: r.x, y: r.y, w: r.width, h: r.height })
  const range = document.createRange(); range.selectNodeContents(text)
  const ink = [...range.getClientRects()].filter(r => r.width && r.height)
  const tb = document.querySelector('#text-toolbar')
  return { node: box(el.getBoundingClientRect()), css: [el.offsetWidth, el.offsetHeight], same: el === window.__editing,
    ink: ink.map(box), toolbar: tb && !tb.hidden ? box(tb.getBoundingClientRect()) : null,
    others: [...document.querySelectorAll('#nodes-layer .mind-node, #nodes-layer .summary-node')].filter(e => e !== el).map(e => box(e.getBoundingClientRect())),
    ends: [...document.querySelectorAll('.connection-path')].map(p => [p.dataset.childId, p.getAttribute('d')]),
    vh: visualViewport.height, vw: innerWidth }
}"""
failed = []


def overlap(a, b, slack=1):
    return min(a['x'] + a['w'], b['x'] + b['w']) - max(a['x'], b['x']) > slack and min(a['y'] + a['h'], b['y'] + b['h']) - max(a['y'], b['y']) > slack


def inside(ink, node):
    return all(r['x'] >= node['x'] - 2 and r['y'] >= node['y'] - 2 and r['x'] + r['w'] <= node['x'] + node['w'] + 2 and r['y'] + r['h'] <= node['y'] + node['h'] + 2 for r in ink)


def check(name, ok, detail=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  {detail}'[:300] if detail and not ok else ''))
    if not ok:
        failed.append(name)


class Editor:
    def __init__(self, browser, phone):
        self.phone = phone
        options = dict(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True) if phone else dict(viewport={'width': 1280, 'height': 800})
        self.context = browser.new_context(**options)
        self.page = self.context.new_page()
        self.errors = []
        self.page.on('pageerror', lambda error: self.errors.append(str(error)))
        self.page.set_default_timeout(8000)
        self.page.goto(URL + '/index.html')
        self.page.evaluate(SEED, PNG)
        self.page.goto(URL + '/editor.html?id=doc')
        self.page.wait_for_selector('.mind-node[data-node-id="img"]')
        self.page.wait_for_timeout(900)

    def edit(self, node_id):
        """進打字：原文全選"""
        self.page.evaluate("async id => { const e = document.querySelector(`.mind-node[data-node-id=\"${id}\"]`); e.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true })) }", node_id)
        self.page.wait_for_selector(f'.mind-node[data-node-id="{node_id}"].is-editing')
        self.page.evaluate("id => window.__editing = document.querySelector(`.mind-node[data-node-id=\"${id}\"]`)", node_id)
        self.page.wait_for_timeout(300)

    def type(self, text):
        self.page.keyboard.insert_text(text)
        self.page.wait_for_timeout(500)

    def state(self, node_id):
        return self.page.evaluate(STATE, node_id)

    def shot(self, name):
        self.page.screenshot(path=str(SHOTS / f'{TAG}-{"phone" if self.phone else "pc"}-{name}.png'))

    def commit(self):
        self.page.keyboard.press('Enter')
        self.page.wait_for_timeout(900)


def typing_matches_commit(editor, node_id, label, typed, name):
    """打字中：框裝得下字、不壓到別人、工具列不蓋字、元素沒被換掉；按 Enter 前後框一樣大、不跳"""
    live = editor.state(node_id)
    editor.shot(name + '-typing')
    check(f'{label}_same_element', live['same'])
    check(f'{label}_text_inside_box', inside(live['ink'], live['node']), (live['node'], live['ink'][:2], live['ink'][-1:]))
    hit = [o for o in live['others'] if overlap(o, live['node'], 2)]
    check(f'{label}_no_neighbour_overlap', not hit, (live['node'], hit[:2]))
    if live['toolbar']:
        covered = [r for r in live['ink'] if overlap(r, live['toolbar'])]
        check(f'{label}_toolbar_clear_of_text', not covered, (live['toolbar'], covered[:2]))
    last = live['ink'][-1]
    check(f'{label}_last_line_visible', last['y'] >= 0 and last['y'] + last['h'] <= live['vh'] + 1 and last['x'] >= -1 and last['x'] + last['w'] <= live['vw'] + 1, (last, live['vh']))
    editor.commit()
    done = editor.state(node_id)
    editor.shot(name + '-done')
    check(f'{label}_same_size_after_enter', abs(done['css'][0] - live['css'][0]) <= 1 and abs(done['css'][1] - live['css'][1]) <= 1, (live['css'], done['css']))
    check(f'{label}_no_jump_after_enter', abs(done['node']['x'] - live['node']['x']) <= 2 and abs(done['node']['y'] - live['node']['y']) <= 2, (live['node'], done['node']))


def long_text(editor, label):
    editor.edit('b')
    editor.type(LONG)
    typing_matches_commit(editor, 'b', label, LONG, 'long')


def pasted(editor, label):
    editor.edit('a1')
    editor.page.evaluate("text => { const data = new DataTransfer(); data.setData('text/plain', text); document.execCommand('insertText', false, text) }", '\n'.join([LONG] * 3))
    editor.page.wait_for_timeout(600)
    typing_matches_commit(editor, 'a1', label, LONG, 'paste')


def newline(editor, label):
    editor.edit('b')
    editor.type('第一行')
    for line in ('第二行比較長一點點', '第三行'):
        editor.page.keyboard.press('Shift+Enter')
        editor.type(line)
    typing_matches_commit(editor, 'b', label, '', 'newline')


def trailing_newline(editor, label):
    editor.edit('b')
    editor.type('第一行')
    before = editor.state('b')
    editor.page.keyboard.press('Shift+Enter')
    editor.page.wait_for_timeout(500)
    live = editor.state('b')
    text = editor.page.locator('.mind-node[data-node-id="b"] .mind-node__text').bounding_box()
    check(f'{label}_caret_line_is_inside_box', live['css'][1] > before['css'][1] and inside([{'x': text['x'], 'y': text['y'], 'w': text['width'], 'h': text['height']}], live['node']), (live['node'], text))


def shrink_and_cancel(editor, label):
    before = editor.state('b')
    editor.edit('b')
    editor.type(LONG)
    grown = editor.state('b')
    for _ in range(len(LONG) - 3):
        editor.page.keyboard.press('Backspace')
    editor.page.wait_for_timeout(500)
    short = editor.state('b')
    check(f'{label}_shrinks_back', grown['css'][1] > before['css'][1] and short['css'][1] <= before['css'][1] + 1, (before['css'], grown['css'], short['css']))
    editor.type(LONG)
    editor.page.keyboard.press('Escape')
    editor.page.wait_for_timeout(700)
    after = editor.state('b')
    check(f'{label}_escape_restores', after['css'] == before['css'] and abs(after['node']['y'] - before['node']['y']) <= 2 and abs(after['node']['x'] - before['node']['x']) <= 2, (before['node'], after['node']))
    check(f'{label}_escape_restores_lines', after['ends'] == before['ends'])


def style(editor, label):
    editor.edit('c')
    editor.type('改字級和粗體的一段字')
    editor.page.keyboard.press('Control+A')
    editor.page.locator('#text-font-size').select_option('24')
    editor.page.locator('#text-toolbar [data-text-command="bold"]').click()
    editor.page.wait_for_timeout(600)
    typing_matches_commit(editor, 'c', label, '', 'style')


def fixed_width(editor, label):
    editor.edit('w')
    editor.type(LONG)
    live = editor.state('w')
    check(f'{label}_keeps_width', live['css'][0] == 120, live['css'])
    typing_matches_commit(editor, 'w', label, LONG, 'fixed')


def with_image(editor, label):
    editor.edit('img')
    editor.type(LONG)
    live = editor.state('img')
    pic = editor.page.locator('.mind-node[data-node-id="img"] .node-image').bounding_box()
    check(f'{label}_image_inside', inside([{'x': pic['x'], 'y': pic['y'], 'w': pic['width'], 'h': pic['height']}], live['node']), (pic, live['node']))
    check(f'{label}_text_clear_of_image', not any(overlap(r, {'x': pic['x'], 'y': pic['y'], 'w': pic['width'], 'h': pic['height']}) for r in live['ink']))
    typing_matches_commit(editor, 'img', label, LONG, 'image')


def composing(editor, label):
    editor.edit('b')
    cdp = editor.context.new_cdp_session(editor.page)
    editor.type(LONG[:20])
    before = editor.state('b')
    cdp.send('Input.imeSetComposition', {'text': 'ㄓㄨˋㄧㄣ' * 6, 'selectionStart': 30, 'selectionEnd': 30})
    editor.page.wait_for_timeout(500)
    live = editor.state('b')
    check(f'{label}_grows_while_composing', live['same'] and live['css'][1] > before['css'][1] and inside(live['ink'], live['node']), (before['css'], live['css']))
    cdp.send('Input.insertText', {'text': '注音' * 6})
    editor.page.wait_for_timeout(500)
    typing_matches_commit(editor, 'b', label, '', 'ime')
    text = editor.page.locator('.mind-node[data-node-id="b"] .mind-node__text').inner_text()
    check(f'{label}_no_character_lost', text.replace('\n', '') == LONG[:20] + '注音' * 6, text)


BIG = """async () => {
  const store = await import('/js/store.js')
  const doc = store.loadDocument('doc')
  for (let i = 0; i < 320; i += 1) doc.root.children[1].children.push({ id: `x${i}`, text: `多${i}`, children: [] })
  store.saveDocument(doc)
  await store.flushStorage?.()
}"""


def big_map(editor, label):
    """大圖：打字中只長自己這格，停手其他讓位；不等停手就按 Enter 也不跳"""
    editor.page.evaluate(BIG)
    editor.page.reload()
    editor.page.wait_for_selector('.mind-node[data-node-id="x319"]', state='attached')
    editor.page.wait_for_timeout(1500)
    editor.page.locator('#fit-button').evaluate('button => button.click()')
    editor.page.evaluate("async () => { const a = await import('/js/editor/actions.js'); }")
    editor.edit('a1')
    editor.page.keyboard.insert_text(LONG)
    now = editor.state('a1')
    check(f'{label}_own_box_grows_at_once', now['same'] and inside(now['ink'], now['node']), (now['node'], now['ink'][:1]))
    editor.page.wait_for_timeout(900)
    typing_matches_commit(editor, 'a1', label, LONG, 'big')
    editor.edit('a1')
    editor.page.keyboard.press('Control+A')
    editor.page.keyboard.insert_text(LONG + LONG)
    quick = editor.state('a1')
    editor.commit()
    done = editor.state('a1')
    check(f'{label}_enter_before_settle_no_jump', abs(done['node']['x'] - quick['node']['x']) <= 2 and abs(done['node']['y'] - quick['node']['y']) <= 2, (quick['node'], done['node']))


CASES = [big_map, long_text, pasted, newline, trailing_newline, shrink_and_cancel, style, fixed_width, with_image, composing]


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
            for phone in (False, True):
                for case in CASES:
                    label = f'{"phone" if phone else "pc"}_{case.__name__}'
                    if ONLY and ONLY not in label:
                        continue
                    editor = Editor(browser, phone)
                    try:
                        case(editor, label)
                        check(f'{label}_no_page_errors', not editor.errors, editor.errors)
                    except Exception as error:
                        traceback.print_exc(limit=2)
                        check(label, False, str(error).split('\n')[0])
                    editor.context.close()
            browser.close()
    finally:
        server.terminate()
        server.wait(10)
        print('server closed', server.pid, server.returncode is not None)
    print(f'{len(failed)} FAILED:' if failed else 'ALL PASS', ' '.join(failed))
    sys.exit(1 if failed else 0)


main()
