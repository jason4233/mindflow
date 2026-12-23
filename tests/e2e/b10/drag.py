"""B10-2：拖到一半取消或復原，過期的預覽和寫入不能再套回去。
用法：python tools/guard.py --browsers 1 --timeout 600 -- python -u <樹>/tests/e2e/b10/drag.py <要測的樹> [埠]
自己開靜態伺服器、自己關。全部假資料。"""
import base64, contextlib, json, os, subprocess, sys, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

tree = Path(sys.argv[1]).resolve()
os.environ['MF_PORT'] = sys.argv[2] if len(sys.argv) > 2 else '20374'
harness = tree / 'tests/e2e/b9a/canvas.py'
g = {'__name__': 'harness', '__file__': str(harness)}
argv, sys.argv = sys.argv, ['canvas.py', str(tree), 'b10']
exec(harness.read_text(encoding='utf-8').split('\ndef main():')[0], g)
sys.argv = argv
S, expect, make_doc, node, png = (g[k] for k in ('S', 'expect', 'make_doc', 'node', 'png'))
CASES = []


def case(fn):
    CASES.append(fn)
    return fn


# 拖圖片右下角 → 下一個畫格之前就取消（同一段同步程式裡做完，畫格排在後面）
CANCEL = """([handle, how]) => new Promise(done => {
  const h = document.querySelector(handle), r = h.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2
  const at = (type, dx, dy) => new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, button: 0, buttons: 1, clientX: x + dx, clientY: y + dy })
  requestAnimationFrame(() => setTimeout(() => {
    h.dispatchEvent(at('pointerdown', 0, 0))
    window.dispatchEvent(at('pointermove', 120, 90))
    if (how === 'esc') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    else window.dispatchEvent(at('pointercancel', 120, 90))
    setTimeout(done, 300)
  }))
})"""


def width(s, id):
    return s.page.locator(s.q(id)).evaluate('e => e.offsetWidth')


@case
def image_cancel(browser):
    for how in ('esc', 'pointercancel'):
        s = S(browser, 'cancel')
        s.click('b1')
        before = width(s, 'b1')
        s.page.evaluate(CANCEL, ['.node-image__resize--se', how])
        expect(width(s, 'b1') == before, f'{how} 後畫面寬 {before} → {width(s, "b1")}')
        s.close()


def saved_node(s, id):
    s.wait(900)
    return s.page.evaluate("""id => { const find = n => n.id === id ? n : (n.children || []).map(find).find(Boolean)
      return find(JSON.parse(localStorage.getItem('mindflow.doc.d1')).root) ?? null }""", id)


def grab(s, selector):
    b = s.page.locator(selector).bounding_box()
    x, y = b['x'] + b['width'] / 2, b['y'] + b['height'] / 2
    s.page.mouse.move(x, y); s.page.mouse.down()
    return x, y


def add_image(s, id):
    s.click(id)
    data = base64.b64decode(png().split(',')[1])
    s.page.locator('input[type="file"][accept="image/*"]').set_input_files({'name': 'x.png', 'mimeType': 'image/png', 'buffer': data})
    s.page.wait_for_selector(s.q(id) + ' .node-image__resize--se')
    s.wait(600)


@case
def image_undo_mid_drag(browser):
    s = S(browser, 'undo-img')
    add_image(s, 'a1')
    x, y = grab(s, s.q('a1') + ' .node-image__resize--se')
    s.page.mouse.move(x + 60, y + 40, steps=5); s.wait(100)
    s.act('undo'); s.wait(300)
    s.page.mouse.move(x + 90, y + 60, steps=3); s.wait(100)
    s.page.mouse.up(); s.wait(600)
    expect(s.page.locator(s.q('a1') + ' img').count() == 0, '復原掉的圖又出現在畫面上')
    expect(not saved_node(s, 'a1')['image'], f'復原掉的圖又寫回去 {saved_node(s, "a1")["image"] and list(saved_node(s, "a1")["image"])}')
    s.close()


def new_child(s):
    s.click('a2')
    s.act('insertChild'); s.wait(400)
    s.page.keyboard.insert_text('剛加的'); s.page.keyboard.press('Enter'); s.wait(600)
    return s.page.evaluate("() => [...document.querySelectorAll('.nodes-layer .mind-node')].find(e => e.textContent.includes('剛加的')).dataset.nodeId")


@case
def node_undo_mid_drag(browser):
    s = S(browser, 'undo-node')
    id = new_child(s)
    s.page.mouse.click(1150, 700); s.wait(300)
    grab(s, s.q(id))
    tx, ty = s.c('b2')
    s.page.mouse.move(tx, ty, steps=8); s.wait(100)
    s.act('undo'); s.act('undo'); s.wait(400)
    gone = s.page.locator(s.q(id)).count() == 0
    s.page.mouse.up(); s.wait(600)
    expect(gone, '沒有復原掉，考題沒測到')
    expect(s.page.locator(s.q(id)).count() == 0, '復原掉的節點又出現')
    s.close()


@case
def width_undo_then_cancel(browser):
    # 拖寬度途中復原剛加的節點再按 Esc：畫面不能套回復原前的位置
    s = S(browser, 'undo-width')
    id = new_child(s)
    s.click('a1')
    x, y = grab(s, s.q('a1') + ' .node-width-handle--right')
    s.page.mouse.move(x + 100, y, steps=5); s.wait(200)
    s.act('undo'); s.act('undo'); s.wait(600)
    s.page.keyboard.press('Escape'); s.page.mouse.up(); s.wait(700)
    place = "() => Object.fromEntries([...document.querySelectorAll('.nodes-layer .mind-node')].map(e => [e.dataset.nodeId, [e.offsetLeft, e.offsetTop, e.offsetWidth]]))"
    after = s.page.evaluate(place)
    s.page.reload(); s.page.wait_for_selector('.nodes-layer .mind-node'); s.wait(900)
    fresh = s.page.evaluate(place)
    bad = {k: (after.get(k), fresh[k]) for k in fresh if not after.get(k) or max(abs(p - q) for p, q in zip(after[k], fresh[k])) > 2}
    expect(not bad and id not in after, f'取消後跟重開不一樣 {list(bad.items())[:3]}')
    s.close()


def add_overlay(s, kind):
    s.page.evaluate("""async kind => {
      const d = JSON.parse(localStorage.getItem('mindflow.doc.d1'))
      if (kind === 'relation') d.relations = [{ id: 'r1', fromId: 'a1', toId: 'b2', label: '' }]
      else d.summaries = [{ id: 's1', parentId: 'c', startNodeId: 'c1', endNodeId: 'c2', label: '概要' }]
      localStorage.setItem('mindflow.doc.d1', JSON.stringify(d))
    }""", kind)


@case
def overlay_undo_mid_drag(browser):
    # 關聯線端點、概要邊界：拖到一半復原掉別的改動，放開不能出錯
    for kind, handle in (('relation', '.relation-endpoint'), ('relation', '.relation-control'), ('summary', '.summary-boundary')):
        doc = make_doc()
        if kind == 'relation':
            doc['relations'] = [{'id': 'r1', 'fromId': 'a1', 'toId': 'b2', 'label': ''}]
        else:
            doc['summaries'] = [{'id': 's1', 'parentId': 'c', 'startNodeId': 'c1', 'endNodeId': 'c2', 'label': '概要'}]
        s = S(browser, kind, doc)
        id = new_child(s)
        if kind == 'relation':
            s.page.locator('.relation-hitarea').first.dispatch_event('click')
        else:
            s.page.locator('[data-summary-node="s1"]').click()
        s.wait(300)
        if not s.page.locator(handle).count():
            raise AssertionError(f'{kind} 沒叫出 {handle}')
        x, y = grab(s, f'{handle} >> nth=0')
        s.page.mouse.move(x + 20, y + 60, steps=5); s.wait(100)
        s.act('undo'); s.act('undo'); s.wait(400)
        s.page.mouse.up(); s.wait(600)
        expect(s.page.locator(s.q(id)).count() == 0, f'{kind}：復原掉的節點又出現')
        s.close()


server = subprocess.Popen(['node', 'tools/serve.mjs', os.environ['MF_PORT']], cwd=tree, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
print('server pid', server.pid, 'port', os.environ['MF_PORT'])
failed = []
try:
    for _ in range(100):
        with contextlib.suppress(Exception):
            urllib.request.urlopen(g['BASE'] + '/index.html', timeout=1); break
        time.sleep(.1)
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for fn in CASES:
            try:
                fn(browser); print('綠', fn.__name__, flush=True)
            except Exception as e:
                failed.append(fn.__name__); print('紅', fn.__name__, str(e).split('\n')[0][:300], flush=True)
            finally:
                for context in browser.contexts:
                    context.close()
        browser.close()
finally:
    server.terminate(); server.wait(10); print('server closed', server.pid)
print(f'合計 {len(CASES) - len(failed)}/{len(CASES)}')
sys.exit(1 if failed else 0)
