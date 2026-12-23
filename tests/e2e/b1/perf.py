"""500 節點文件：打字與平移畫布時，浮動工具列定位的額外耗時（headless）。

用法：python tests/e2e/b1/perf.py <網址> [--check]
每次輸入量「輸入事件處理＋同一畫格的 rAF 工作」（含一次強制排版）；「額外」＝開著工具列減掉沒有工具列的 P95。
--check：額外 P95 超過 4ms 就以非零結束。全選那段只報毫秒數（計算量的上限在 tests/b1-fix2.test.mjs）。
"""
import sys, json
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
BASE, CHECK = sys.argv[1], '--check' in sys.argv

INIT = """
  window.__raf = 0
  const raf = window.requestAnimationFrame.bind(window)
  window.__rawRaf = raf
  window.requestAnimationFrame = cb => raf(t => { const s = performance.now(); cb(t); window.__raf += performance.now() - s })
  window.__log = []
  const arm = () => {
    const t0 = performance.now(), r0 = window.__raf
    let sync = 0
    window.addEventListener(window.__kind, () => { document.body.offsetHeight; sync = performance.now() - t0 }, { once: true })
    raf(() => setTimeout(() => window.__log.push({ busy: sync + window.__raf - r0, frame: performance.now() - t0 }), 0))
  }
  window.addEventListener('beforeinput', () => { window.__kind = 'input'; arm() }, true)
  window.addEventListener('wheel', () => { window.__kind = 'wheel'; arm() }, { capture: true, passive: true })
"""


def open_big(page):
    page.goto(BASE + '/index.html')
    page.evaluate("""async () => {
      localStorage.clear()
      const model = await import('/js/editor/model.js')
      const store = await import('/js/store.js')
      const branches = Array.from({ length: 20 }, (_, i) => model.createNode('分支' + i, { side: i % 2 ? 'left' : 'right',
        children: Array.from({ length: 24 }, (_, j) => model.createNode('子節點 ' + i + '-' + j)) }))
      const root = model.createNode('中心主題', { children: branches }); root.id = 'root'
      const doc = model.createDefaultDoc({ title: '假資料 500', root })
      doc.id = 'b1-perf'
      store.saveDocument(doc, { allowCreate: true })
    }""")
    page.goto(BASE + '/editor.html?id=b1-perf')
    page.wait_for_selector('.mind-node')
    page.wait_for_timeout(1500)


def p95(values):
    values = sorted(values)
    return values[int(len(values) * .95) - 1]


def stats(page):
    log = page.evaluate('window.__log.splice(0)')
    return {'n': len(log), 'busy_p50': round(sorted(x['busy'] for x in log)[len(log) // 2], 2),
            'busy_p95': round(p95([x['busy'] for x in log]), 2), 'frame_p95': round(p95([x['frame'] for x in log]), 2)}


def settle(page):
    page.evaluate("new Promise(r => window.__rawRaf(() => window.__rawRaf(r)))")


def typing(page, with_toolbar):
    open_big(page)
    node = page.locator('.mind-node[data-node-id="root"]')
    node.dblclick()
    page.wait_for_selector('.mind-node.is-editing')
    page.keyboard.press('End')
    page.wait_for_timeout(500)
    if not with_toolbar:
        page.evaluate("document.querySelector('#text-toolbar').hidden = true")
    page.evaluate('window.__log.length = 0')
    for i in range(100):
        page.keyboard.type('a')
        settle(page)
    page.wait_for_timeout(100)
    return stats(page)


def panning(page, with_bar):
    open_big(page)
    page.locator('.mind-node[data-node-id="root"]').click()
    page.wait_for_timeout(500)
    if not with_bar:
        page.keyboard.press('Escape')
        page.wait_for_timeout(300)
    assert page.locator('#node-toolbar').is_visible() == with_bar, '浮動列狀態不對'
    page.mouse.move(700, 450)
    page.evaluate('window.__log.length = 0')
    for i in range(100):
        page.mouse.wheel(0, 6 if i % 20 < 10 else -6)
        settle(page)
    page.wait_for_timeout(100)
    return stats(page)


def select_all(page):
    """501 節點全選：用畫面上真的那個控制器按 Ctrl+A、Ctrl+B、Ctrl+1，量整個按鍵（含排版重繪），
    並讀存檔確認真的作用到全部節點。"""
    open_big(page)
    page.locator('#canvas').focus()
    page.evaluate("""addEventListener('keydown', e => {
      if (e.key === 'Control') return
      const t = performance.now()
      setTimeout(() => { document.body.offsetHeight; window.__key = performance.now() - t }, 0)
    }, true)""")
    saved = """() => {
      const nodes = []
      const walk = node => { nodes.push(node); node.children.forEach(walk) }
      walk(JSON.parse(localStorage.getItem('mindflow.doc.b1-perf')).root)
      return { n: nodes.length, bold: nodes.filter(node => node.style.bold).length,
        icon: nodes.filter(node => node.icons.includes('priority:1')).length }
    }"""
    key = {}
    for name, press in (('ctrl_a', 'Control+a'), ('ctrl_b', 'Control+b'), ('ctrl_1', 'Control+1')):
        page.evaluate('window.__key = null')
        page.keyboard.press(press)
        page.wait_for_function('window.__key !== null')
        key[name] = round(page.evaluate('window.__key'), 1)
        page.wait_for_timeout(900)
    applied = page.evaluate(saved)
    applied['selected'] = page.locator('.mind-node.is-selected').count()
    # 中心主題照主題樣式本來就是粗體，不用另外記
    assert applied == {'n': 501, 'bold': 500, 'icon': 501, 'selected': 501}, f'沒有作用到全部節點 {applied}'
    return key


with sync_playwright() as pw:
    browser = pw.chromium.launch(headless=True)
    failed = False
    for name, fn in (('typing', typing), ('pan', panning)):
        result = {}
        for key, flag in (('off', False), ('on', True)):
            context = browser.new_context(viewport={'width': 1440, 'height': 900}, locale='zh-TW')
            context.add_init_script(INIT)
            result[key] = fn(context.new_page(), flag)
            context.close()
        extra = round(result['on']['busy_p95'] - result['off']['busy_p95'], 2)
        failed |= extra > 4
        print(name, json.dumps(result), 'extra_p95', extra)
    context = browser.new_context(viewport={'width': 1440, 'height': 900}, locale='zh-TW')
    key = select_all(context.new_page())
    context.close()
    print('select-all 501 keypress_ms', json.dumps(key))
    browser.close()
if CHECK and failed:
    sys.exit(1)
