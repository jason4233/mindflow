"""打字中的框長大、沒改就離開、手機貼上分兩步、Esc 接在舊存檔上，會不會比線上版容易掉字。

同一串步驟在兩棵樹各跑一次，印出「最後留下什麼」，再比：線上版留得住的，這一版一定要留得住。
用法：python tools/guard.py --browsers 2 --timeout 1800 -- python <樹>/tests/e2e/b12/typing_loss.py <線上版的樹> <結果資料夾> [情境…]
自己開伺服器（S1B_PORT，兩棵樹各用一個埠）、自己關。全部假資料。這一版比線上版差就以非零結束。
"""
import json, os, sys, time
from pathlib import Path

HERE = Path(__file__).resolve()
sys.path.insert(0, str(HERE.parents[1] / 's1b'))
import lab
from lab import DOC, Browser, run, server

OLD, OUT, ONLY = Path(sys.argv[1]).resolve(), Path(sys.argv[2]), sys.argv[3:]
OUT.mkdir(parents=True, exist_ok=True)
NEW = HERE.parents[3]
WORDS = '今天跟店家談到三件事都要在月底前做完'
RELATION = {'id': 'r1', 'fromId': 'a', 'toId': 'c', 'label': '原本的線', 'cp1': {'x': 60, 'y': 0}, 'cp2': {'x': 60, 'y': 0}, 'style': {'color': '#d9480f', 'width': 2, 'lineStyle': 'solid'}}
SUMMARY = {'id': 's1', 'parentId': 'root', 'startNodeId': 'a', 'endNodeId': 'b', 'text': '原本的概要'}
CASES = {}


def case(name, phone=False, **fields):
    def add(fn):
        CASES[name] = (fn, phone, fields)
        return fn
    return add


STORED = """id => { const doc = JSON.parse(localStorage.getItem(`mindflow.doc.${id}`) || 'null'); if (!doc) return null
  const found = {}; const visit = n => { found[n.id] = [n.text, n.richText ?? null, n.notes ?? null]; n.children.forEach(visit) }; visit(doc.root)
  return { title: doc.title, nodes: found, relation: doc.relations?.[0]?.label ?? null, summary: doc.summaries?.[0]?.text ?? null } }"""


def stored(page):
    return page.evaluate(STORED, DOC)


def after_kill(browser):
    """整個砍掉、重開，看磁碟上留下什麼。"""
    browser.kill()
    browser.start()
    page = browser.page('/index.html')
    found = stored(page)
    page.close()
    return found


def edit(page, node='a'):
    page.dblclick(f'.mind-node[data-node-id="{node}"]')
    page.wait_for_selector('.mind-node.is-editing')


def touch(page):
    """讓這一頁認為自己是觸控手機（貼上那一段只在觸控時才走手機的路）。"""
    session = page.context.new_cdp_session(page)
    session.send('Emulation.setDeviceMetricsOverride', {'width': 412, 'height': 860, 'deviceScaleFactor': 2, 'mobile': True})
    session.send('Emulation.setTouchEmulationEnabled', {'enabled': True, 'maxTouchPoints': 5})
    if not page.evaluate("matchMedia('(pointer: coarse)').matches"):
        raise RuntimeError('沒有變成觸控')


def replace(page, words, delay=30):
    page.keyboard.press('Control+a')
    page.keyboard.type(words, delay=delay)


def paste(page, words):
    """手機長按貼上：送出系統給的那個 paste 事件，沒有人攔就照瀏覽器的做法把字放進去。"""
    page.evaluate("""words => { const data = new DataTransfer(); data.setData('text/plain', words)
      const event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
      if (document.activeElement.dispatchEvent(event)) document.execCommand('insertText', false, words) }""", words)


def big(count=420):
    kid = lambda key, text, kids=(): {'id': key, 'text': text, 'children': list(kids)}
    branches = [kid(f'x{i}', f'分支{i}', [kid(f'x{i}-{j}', f'項目{i}-{j}') for j in range(20)]) for i in range(count // 21)]
    half = len(branches) // 2
    # 甲乙丙排在正中間，打開時一定看得到、點得到
    return {'layout': 'mindmap-right', 'root': kid('root', '中心主題', [*branches[:half], kid('a', '甲'), kid('b', '乙'), kid('c', '丙'), *branches[half:]])}


# ── 強制關閉：打完字隔多久被砍，留下幾個字 ──
# 瀏覽器把 localStorage 寫進磁碟是一批一批的（寫得越多隔越久，最長約一分鐘），所以除了真的砍，也量
# 「打的字最慢多久交給 localStorage、交了幾次、多大」：交得一樣快、一樣多，被砍時掉的就一樣多。

WATCH = """id => { const real = Storage.prototype.setItem, key = `mindflow.doc.${id}`; let waiting = null
  window.__wrote = { times: 0, bytes: 0, slowest: 0, all: 0 }
  document.addEventListener('input', () => { waiting ??= performance.now() }, true)
  Storage.prototype.setItem = function (name, value) { window.__wrote.all += 1
    if (name === key) { window.__wrote.times += 1; window.__wrote.bytes += value.length; if (waiting !== null) window.__wrote.slowest = Math.max(window.__wrote.slowest, performance.now() - waiting); waiting = null }
    return real.call(this, name, value) } }"""


def pace(delay):
    def steps(browser):
        page = browser.editor()
        page.evaluate(WATCH, DOC)
        edit(page)
        page.keyboard.press('Control+a')
        page.keyboard.type(WORDS * 6, delay=delay)
        page.wait_for_timeout(1500)
        wrote = page.evaluate('window.__wrote')
        return {'text': stored(page)['nodes']['a'][0], '最慢幾毫秒交出去': round(wrote['slowest']), '交了幾次': wrote['times'], '（只看不比）': wrote}
    return steps


for speed in (60, 300, 1000):
    if speed < 1000:
        CASES[f'交給存檔-小圖-每{speed}毫秒一字'] = (pace(speed), False, {})
        CASES[f'交給存檔-大圖-每{speed}毫秒一字'] = (pace(speed), False, big())


def kill_after(wait, fields=None):
    def steps(browser):
        page = browser.editor()
        edit(page)
        replace(page, WORDS * 2)
        page.wait_for_timeout(wait * 1000)
        text = after_kill(browser)['nodes']['a'][0]
        return {'留下幾個字': len(text) if (WORDS * 2).startswith(text) else 0, 'text': text}
    return steps


for wait in (7, 75):
    CASES[f'砍掉-小圖-{wait}秒'] = (kill_after(wait), False, {})
    CASES[f'砍掉-大圖-{wait}秒'] = (kill_after(wait), False, big())


@case('砍掉-一直打沒停')
def nonstop(browser):
    page = browser.editor()
    edit(page)
    page.keyboard.press('Control+a')
    page.keyboard.type(WORDS * 5, delay=900)
    text = after_kill(browser)['nodes']['a'][0]
    return {'留下幾個字': len(text) if (WORDS * 5).startswith(text) else 0, 'text': text}


# ── 切走 App ──

@case('切走-打字中', phone=True)
def background(browser):
    page = browser.editor()
    edit(page)
    replace(page, WORDS)
    page.evaluate('__phone.background()')
    return {'text': stored(page)['nodes']['a'][0]}


@case('切走-大圖打字中', phone=True, **big())
def background_big(browser):
    return background(browser)


@case('切走-貼上之後', phone=True)
def background_paste(browser):
    page = browser.editor()
    touch(page)
    edit(page)
    replace(page, '前面')
    paste(page, '貼的')
    page.keyboard.type('後面', delay=30)
    page.evaluate('__phone.background()')
    return {'text': stored(page)['nodes']['a'][0]}


@case('砍掉-貼上之後', phone=True)
def kill_paste(browser):
    page = browser.editor()
    touch(page)
    edit(page)
    replace(page, '前面')
    paste(page, '貼的')
    page.keyboard.type('後面', delay=30)
    page.wait_for_timeout(75000)
    return {'text': after_kill(browser)['nodes']['a'][0]}


@case('返回鍵-貼上之後', phone=True)
def back_paste(browser):
    page = browser.editor()
    touch(page)
    edit(page)
    replace(page, '前面')
    paste(page, '貼的')
    page.evaluate('__phone.back()')
    page.wait_for_timeout(1200)
    return {'text': stored(page)['nodes']['a'][0], '還在編輯頁': 'editor.html' in page.url}


@case('貼上之後復原再存', phone=True)
def undo_paste(browser):
    page = browser.editor()
    touch(page)
    edit(page)
    replace(page, '前面')
    paste(page, '貼的')
    page.keyboard.press('Escape')
    page.wait_for_timeout(900)
    dropped = stored(page)['nodes']['a'][0]
    edit(page)
    replace(page, '前面')
    paste(page, '貼的')
    page.keyboard.press('Enter')
    page.wait_for_timeout(700)
    done = stored(page)['nodes']['a'][0]
    page.keyboard.press('Control+z')
    page.wait_for_timeout(900)
    once = stored(page)['nodes']['a'][0]
    for _ in range(3):
        page.keyboard.press('Control+z')
    page.wait_for_timeout(900)
    zero = stored(page)['nodes']['a'][0]
    for _ in range(4):
        page.keyboard.press('Control+y')
    page.wait_for_timeout(900)
    return {'貼上之後按 Esc': dropped, 'text': done, '復原到底': zero, '重做到底': stored(page)['nodes']['a'][0], '（只看不比）復原一次': once}


# ── 關分頁、換頁 ──

def closing(open_input, words, read):
    def steps(browser):
        page = browser.editor()
        open_input(page)
        replace(page, words)
        page.close(run_before_unload=True)
        time.sleep(1)
        home = browser.page('/index.html')
        return {'text': read(stored(home))}
    return steps


def open_label(selector):
    def start(page):
        page.dblclick(selector)
        page.wait_for_selector('.feature-inline-editor')
    return start


def open_note(page):
    page.click('.mind-node[data-node-id="a"]')
    page.keyboard.press('Control+Alt+m')
    page.wait_for_selector('.feature-drawer:not([hidden]) [data-note-editor]')


def open_outline(page):
    page.keyboard.press('Control+o')
    page.click('[data-outline-row][data-node-id="b"] [data-outline-text]')


INPUTS = {
    '節點': (edit, lambda d: d['nodes']['a'][0], {}),
    '大圖節點': (edit, lambda d: d['nodes']['a'][0], big()),
    '關聯線': (open_label('[data-relation-label="r1"]'), lambda d: d['relation'], {'relations': [RELATION]}),
    '概要': (open_label('[data-summary-node="s1"]'), lambda d: d['summary'], {'summaries': [SUMMARY]}),
    '大綱': (open_outline, lambda d: d['nodes']['b'][0], {}),
    '備註': (open_note, lambda d: d['nodes']['a'][2], {}),
}
for kind, (start, read, fields) in INPUTS.items():
    CASES[f'關分頁-{kind}'] = (closing(start, WORDS, read), False, fields)

    def phone_away(browser, start=start, read=read):
        page = browser.editor()
        start(page)
        replace(page, WORDS)
        page.evaluate('__phone.background()')
        now = read(stored(page))
        return {'text': now}
    CASES[f'切走-{kind}'] = (phone_away, True, fields)


# ── 沒改就離開、改回原樣、Esc ──

ODD = {'root': {'id': 'root', 'text': '中心主題', 'children': [
    {'id': 'a', 'text': '結尾有換行\n', 'children': []}, {'id': 'b', 'text': '', 'children': []}, {'id': 'c', 'text': '第一行\n第二行', 'richText': '第一<b>行</b><br>第二行', 'children': []}]}}


@case('沒改就離開', **ODD)
def untouched(browser):
    page = browser.editor()
    before = stored(page)['nodes']
    for node in 'abc':
        edit(page, node)
        page.keyboard.press('Enter')
        page.wait_for_timeout(200)
    page.wait_for_timeout(1500)
    page.close(run_before_unload=True)
    time.sleep(1)
    after = stored(browser.page('/index.html'))['nodes']
    # 線上版本來就會改到結尾的換行和格式；這裡看的是字有沒有少
    clean = lambda nodes: {key: (value[0] or '').replace('\u200b', '').strip() for key, value in nodes.items()}
    return {'字都在': clean(before) == clean(after), '（只看不比）一字不差': before == after}


def undone(finish):
    def steps(browser):
        page = browser.editor()
        edit(page)
        page.keyboard.press('End')
        page.keyboard.type('多打的', delay=60)
        page.wait_for_timeout(1200)  # 打到一半的樣子已經存過一次
        middle = stored(page)['nodes']['a'][0]
        finish(page)
        page.wait_for_timeout(1500)
        now = stored(page)['nodes']['a'][0]
        page.wait_for_timeout(6500)
        return {'取消後存的': now, '砍掉重開': after_kill(browser)['nodes']['a'][0], '（只看不比）中途': middle}
    return steps


def erase(page):
    for _ in range(3):
        page.keyboard.press('Backspace')
    page.keyboard.press('Enter')


CASES['Esc-中途存過'] = (undone(lambda page: page.keyboard.press('Escape')), False, {})
CASES['改回原樣-中途存過'] = (undone(erase), False, {})


@case('Esc-之後接著打別的')
def escape_then_type(browser):
    page = browser.editor()
    edit(page)
    replace(page, '不要的字')
    page.keyboard.press('Escape')
    edit(page, 'b')
    replace(page, WORDS)
    page.keyboard.press('Enter')
    page.wait_for_timeout(1500)
    found = stored(page)['nodes']
    return {'text': found['b'][0], '甲': found['a'][0]}


# ── 別的視窗同時改 ──

OTHER = """async ({ id, text }) => { const s = await import('/js/store.js'); const doc = s.loadDocument(id); doc.root.children[2].text = text; s.saveDocument(doc) }"""


def banner(page):
    return page.evaluate("[...document.querySelectorAll('[data-mindflow-banner=\"save-error\"]')].map(b => b.innerText.slice(0, 24)).join('|')")


@case('別的視窗同時改-以我為準')
def other_window(browser):
    page = browser.editor()
    other = browser.page('/index.html')
    page.bring_to_front()
    edit(page)
    replace(page, WORDS[:9])
    other.evaluate(OTHER, {'id': DOC, 'text': '對方改的'})
    page.keyboard.type(WORDS[9:], delay=60)
    page.wait_for_timeout(1500)
    warned = banner(page)
    page.keyboard.press('Enter')
    page.wait_for_timeout(800)
    seen = page.inner_text('.mind-node[data-node-id="a"]').strip()
    page.locator('[data-mindflow-banner="save-error"] button', has_text='以我為準').click()
    page.wait_for_timeout(1000)
    copies = page.evaluate("""() => Object.keys(localStorage).filter(k => k.startsWith('mindflow.doc.')).map(k => JSON.parse(localStorage.getItem(k)).root.children[2].text).sort()""")
    return {'有講': warned, '畫面上': seen, 'text': stored(page)['nodes']['a'][0], '兩邊都在': copies}


# ── 同步換進來 ──

SYNC = """({ id, text, gone }) => { const key = `mindflow.doc.${id}`
  if (gone) { localStorage.removeItem(key); const index = JSON.parse(localStorage.getItem('mindflow.docs.index')); index.docs = index.docs.filter(d => d.id !== id); localStorage.setItem('mindflow.docs.index', JSON.stringify(index)) }
  else { const doc = JSON.parse(localStorage.getItem(key)); doc.root.children[2].text = text; doc.updatedAt = new Date(Date.now() + 5000).toISOString(); localStorage.setItem(key, JSON.stringify(doc)) }
  window.dispatchEvent(new CustomEvent('mindflow:sync-applied', { detail: { changedDocIds: [id] } })) }"""


def synced(before, after=None, gone=False, phone=False):
    def steps(browser):
        page = browser.editor()
        page.evaluate("window.__same = true")
        before(page)
        page.evaluate(SYNC, {'id': DOC, 'text': '別台改的', 'gone': gone})
        if after:
            after(page)
        page.wait_for_timeout(2500)
        same = page.evaluate('window.__same === true')
        found = {'沒有重新載入': same, '有講': banner(page)}
        found['畫面上'] = page.inner_text('.mind-node[data-node-id="a"]').strip()
        page.wait_for_timeout(500)
        kept = stored(page)
        found['存著的丙'] = kept['nodes']['c'][0] if kept else None
        return found
    return steps


def typed(page):
    edit(page)
    replace(page, WORDS)


def typed_and_saved(page):
    typed(page)
    page.wait_for_timeout(1200)


def pasted(page):
    touch(page)
    edit(page)
    replace(page, '前面')
    paste(page, '貼的')


CASES['同步換進來-打字中'] = (synced(typed), False, {})
CASES['同步換進來-打字中存過一次'] = (synced(typed_and_saved), False, {})
CASES['同步換進來-貼上之後'] = (synced(pasted), True, {})


def kept_after_undo(page):
    """切在第幾個字要看打字那一刻的快慢，每次不一樣，所以只比「兩段加起來有沒有少字」。"""
    page.wait_for_timeout(1500)
    page.keyboard.press('Enter')
    shown = page.inner_text('.mind-node[data-node-id="a"]').strip()
    page.keyboard.press('Control+z')
    page.wait_for_timeout(300)
    back = page.inner_text('.mind-node[data-node-id="a"]').strip()
    return {'有講': banner(page), '（只看不比）畫面上': shown, '（只看不比）按一次復原': back, '兩段加起來是全部': WORDS in (shown, back, back + shown)}


def just_opened(browser):
    """點進去還沒打字，同步就換進來，接著才打。"""
    page = browser.editor()
    edit(page)
    page.evaluate(SYNC, {'id': DOC, 'text': '別台改的', 'gone': False})
    page.wait_for_timeout(300)
    page.dblclick('.mind-node[data-node-id="a"]')
    replace(page, WORDS)
    return kept_after_undo(page)


CASES['同步換進來-剛點進去還沒打'] = (just_opened, False, {})


def interrupted(browser):
    """同步換進來的那一刻正在打：線上版會把前半段先收下、後半段另起一次。前半段要按復原拿得回來。"""
    page = browser.editor()
    edit(page)
    replace(page, WORDS[:9], 80)
    page.evaluate(SYNC, {'id': DOC, 'text': '別台改的', 'gone': False})
    page.keyboard.type(WORDS[9:], delay=80)
    return kept_after_undo(page)


CASES['同步換進來-打到一半繼續打'] = (interrupted, False, {})
WHERE = """([words, id]) => Object.keys(localStorage).filter(key => localStorage.getItem(key).includes(words))
  .map(key => key.endsWith(`.${id}`) ? key.replace(id, '這一張') : key.replace(/[.]doc_[^.]*$/u, '.另存的副本')).sort()"""


def closed_after(leave):
    """打到一半同步換進來、接著打完，然後關掉重開：前半段、後半段還找得到嗎，在哪裡（文件、歷史版本、衝突副本）。"""
    def steps(browser):
        page = browser.editor()
        edit(page)
        replace(page, WORDS[:9], 80)
        page.evaluate(SYNC, {'id': DOC, 'text': '別台改的', 'gone': False})
        page.keyboard.type(WORDS[9:], delay=80)
        page.wait_for_timeout(1500)
        leave(page)
        page.goto(f'{lab.URL}/index.html')  # 真的離開這一頁，離開前的存檔會跑到
        page.close()
        page = browser.editor()
        page.wait_for_timeout(800)
        return {'重開後畫面上': page.inner_text('.mind-node[data-node-id="a"]').strip(), '前半段在哪': page.evaluate(WHERE, [WORDS[:9], DOC]), '後半段在哪': page.evaluate(WHERE, [WORDS[9:], DOC]),
                '別台改的在哪': page.evaluate(WHERE, ['別台改的', DOC])}
    return steps


def undo_then_mine(page):
    page.keyboard.press('Enter')
    page.keyboard.press('Control+z')
    page.wait_for_timeout(300)
    mine(page)


def mine(page):
    page.click('button:has-text("以我為準覆蓋")')
    page.wait_for_timeout(1500)


CASES['同步換進來-打到一半-直接關掉重開'] = (closed_after(lambda page: None), False, {})
CASES['同步換進來-打到一半-以我為準再重開'] = (closed_after(mine), False, {})
CASES['同步換進來-打到一半-復原再以我為準'] = (closed_after(undo_then_mine), False, {})
CASES['同步換進來-剛按 Esc'] = (synced(lambda page: (typed_and_saved(page), page.keyboard.press('Escape'))), False, {})
CASES['同步刪掉這份-打字中'] = (synced(typed, gone=True), False, {})



# ── 空間快滿：開舊圖不能多寫東西去搶正文和歷史版本的位置 ──

FILL = """left => { let size = 4194304; let text = ''
  while (size >= 1) { try { localStorage.setItem('filler', text + 'x'.repeat(size)); text += 'x'.repeat(size) } catch { /* 放不下就試小一點 */ } size = Math.floor(size / 2) }
  localStorage.setItem('filler', text.slice(0, text.length - left)) }"""
HISTORY = """id => { const list = JSON.parse(localStorage.getItem(`mindflow.history.${id}`) || '[]'); return (Array.isArray(list) ? list : list.snapshots || []).length }"""


def nearly_full(left, letters):
    def steps(browser):
        page = browser.page('/index.html')
        page.evaluate(FILL, left)
        page.close()
        page = browser.editor()
        page.wait_for_timeout(500)
        edit(page)
        page.keyboard.press('Control+a')
        page.keyboard.insert_text('字' * letters)
        page.wait_for_timeout(5500)
        shown = banner(page)
        page.goto(f'{lab.URL}/index.html')
        text = stored(page)['nodes']['a'][0]
        return {'至少留下幾個字': len(text) if set(text) == {'字'} else 0, '至少幾份歷史版本': page.evaluate(HISTORY, DOC), '有講': shown}
    return steps


for left, letters in ((110, 65), (400, 300), (700, 900), (1300, 2440), (3000, 2440)):
    CASES[f'空間快滿-剩{left}字打{letters}字'] = (nearly_full(left, letters), False, {})


def play(playwright, tree):
    results = {}
    for name, (steps, phone, fields) in CASES.items():
        if ONLY and not any(part in name for part in ONLY):
            continue
        for attempt in (1, 2):
            browser = None
            try:
                browser = Browser(playwright, phone=phone)
                browser.create(**json.loads(json.dumps(fields)))
                results[name] = {**steps(browser), '頁面錯誤': sorted(set(browser.errors))}
            except Exception as error:
                results[name] = {'做不完': str(error)[:300]}
            finally:
                browser and browser.dispose()
            if '做不完' not in results[name]:
                break
        print(tree.name, name, json.dumps(results[name], ensure_ascii=False), flush=True)
    return results


def worse(old, new):
    """這一版哪裡比線上版差；數字可以差一點點（計時的誤差），其他要一樣。"""
    if '做不完' in new:
        return new['做不完']
    found = []
    for key, value in old.items():
        if key.startswith('（只看不比）') or key == '做不完':
            continue
        mine = new.get(key)
        if key.startswith('至少'):
            if mine < value:
                found.append(f'{key}：{value} → {mine}')
        elif key == '留下幾個字':
            if mine < value - 2:
                found.append(f'{key}：{value} → {mine}')
        elif key == '最慢幾毫秒交出去':
            if mine > value + 400:
                found.append(f'{key}：{value} → {mine}')
        elif key == '交了幾次':
            if abs(mine - value) > max(3, value * 0.2):
                found.append(f'{key}：{value} → {mine}')
        elif key == 'text' and '留下幾個字' in old:
            continue
        elif mine != value:
            found.append(f'{key}：{value} → {mine}')
    return '；'.join(found)


def main(playwright):
    results = {}
    for tree in (OLD, NEW):
        with server(tree):
            results[tree.name] = play(playwright, tree)
    stamp = os.environ.get('S1B_PORT', 'all')
    (OUT / f'typing-{stamp}.json').write_text(json.dumps(results, ensure_ascii=False, indent=1), encoding='utf-8')
    old, new = results[OLD.name], results[NEW.name]
    bad = {name: said for name in new if (said := worse(old[name], new[name]))}
    for name, said in bad.items():
        print(f'比線上版差或不一樣  {name}：{said}')
    print(f'共 {len(new)} 種，不一樣 {len(bad)} 種')
    return bad


sys.exit(1 if run(main) else 0)
