"""B10-3：拖曳的插入線和放開後的位置（前後順序、左右邊）要一致。七種版型 × 主圖／獨立圖／單獨一枝。
判斷全看畫面：線在目標的哪一邊，放開後節點就要緊鄰在目標的那一邊。
用法：python tools/guard.py --browsers 1 --timeout 1200 -- python -u <樹>/tests/e2e/b10/insert.py <要測的樹> [埠] [版型,...]"""
import contextlib, json, os, subprocess, sys, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

tree = Path(sys.argv[1]).resolve()
os.environ['MF_PORT'] = sys.argv[2] if len(sys.argv) > 2 else '20377'
LAYOUTS = sys.argv[3].split(',') if len(sys.argv) > 3 else ['mindmap-both', 'mindmap-right', 'org', 'tree-right', 'timeline-h', 'timeline-v', 'fishbone']
harness = tree / 'tests/e2e/b9a/canvas.py'
g = {'__name__': 'harness', '__file__': str(harness)}
argv, sys.argv = sys.argv, ['canvas.py', str(tree), 'b10']
exec(harness.read_text(encoding='utf-8').split('\ndef main():')[0], g)
sys.argv = argv
S, make_doc, node = g['S'], g['make_doc'], g['node']


def build(layout, scope):
    # X 原本在甲底下，拖進甲乙丙丁這一排；甲乙丙丁刻意不指定左右
    kids = [node('A', '甲', [node('X', '搬我')]), node('B', '乙'), node('C', '丙'), node('D', '丁')]
    float_at = lambda id, text, at, children=(): node(id, text, children, icons=[f'__floating__:{at}'])
    if scope == 'main':
        root = node('root', '中心', kids + [float_at('F', '旁邊的獨立圖', '900,0')])
        return make_doc(layout, root), 'root'
    if scope == 'float':
        root = node('root', '中心', [node('m', '主圖分支'), float_at('P', '獨立中心', '0,450', kids)])
        return make_doc(layout, root), 'P'
    root = node('root', '中心', [node('P', '這一枝', kids, side='right'), node('m', '旁枝', side='left')])
    return make_doc('mindmap-right' if layout != 'mindmap-right' else 'org', root), 'P'


BOXES = """ids => Object.fromEntries(ids.map(id => { const r = document.querySelector(`.nodes-layer .mind-node[data-node-id="${id}"]`).getBoundingClientRect()
  return [id, { x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2 }] }))"""
SIBS = ['A', 'B', 'C', 'D']


def one(s, parent, across, balanced, moved, target, past):
    b = s.page.evaluate(BOXES, [parent, moved, target])
    p, m, t = b[parent], b[moved], b[target]
    side = 1 if t['cx'] > p['cx'] else -1
    at = (t['x'] + t['w'] * (.9 if past else .1), t['cy']) if across else (t['cx'], t['y'] + t['h'] * (.9 if past else .1))
    s.page.mouse.move(m['cx'], m['cy']); s.page.mouse.down(); s.page.mouse.move(*at, steps=4)
    line = s.page.evaluate("() => { const e = document.querySelector('#drop-indicator'); if (e.hidden) return null; const r = e.getBoundingClientRect(); return { cx: r.x + r.width / 2, cy: r.y + r.height / 2 } }")
    s.page.mouse.up(); s.wait(450)
    problem = None
    if not line:
        problem = '沒有線'
    elif (line['cx'] > t['cx'] if across else line['cy'] > t['cy']) != past:
        problem = '線畫在另一頭'
    else:
        now = s.page.evaluate(BOXES, [parent] + sorted(set(SIBS + [moved])))
        axis = 'cx' if across else 'cy'
        same = lambda id: not balanced or (now[id]['cx'] > now[parent]['cx']) == (now[moved]['cx'] > now[parent]['cx'])
        if balanced and (1 if now[moved]['cx'] > now[parent]['cx'] else -1) != side:
            problem = '放開後跑到另一邊'
        elif (now[moved][axis] > now[target][axis]) != past:
            problem = '放開後順序反了'
        else:
            low, high = sorted([now[moved][axis], now[target][axis]])
            between = [i for i in now if i not in (parent, moved, target) and same(i) and low < now[i][axis] < high]
            if between:
                problem = f'中間隔了 {between}'
    s.act('undo'); s.wait(350)
    return problem


server = subprocess.Popen(['node', 'tools/serve.mjs', os.environ['MF_PORT']], cwd=tree, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
print('server pid', server.pid, 'port', os.environ['MF_PORT'])
failed = []
total = 0
try:
    for _ in range(100):
        with contextlib.suppress(Exception):
            urllib.request.urlopen(g['BASE'] + '/index.html', timeout=1); break
        time.sleep(.1)
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for layout in LAYOUTS:
            for scope in ('main', 'float', 'branch'):
                doc, parent = build(layout, scope)
                s = S(browser, 'ins', doc)
                s.page.set_viewport_size({'width': 1800, 'height': 1100}); s.page.reload(); s.page.wait_for_selector('.nodes-layer .mind-node'); s.wait(900)
                if scope == 'branch':
                    # 一枝自己的版型要用程式裡的動作設（開檔時以本機紀錄為準）
                    s.click('P'); s.act('setStructure', layout); s.wait(500)
                    s.page.mouse.click(1700, 1000); s.act('fitView'); s.wait(600)
                across = layout in ('org', 'timeline-h', 'fishbone')
                bad, count = [], 0
                # X 從別處搬進來；B 在同一排裡換位置
                for moved, targets in (('X', SIBS), ('B', ['C', 'D', 'A'])):
                    for target in targets:
                        for past in (False, True):
                            now = s.page.evaluate(BOXES, [parent] + SIBS)
                            # 插回原位等於沒搬，不會有線
                            if moved == 'B':
                                axis = 'cx' if across else 'cy'
                                same = [i for i in SIBS if layout != 'mindmap-both' or (now[i]['cx'] > now[parent]['cx']) == (now['B']['cx'] > now[parent]['cx'])]
                                order = sorted(same, key=lambda i: now[i][axis])
                                if target in order and order.index('B') - order.index(target) == (1 if past else -1):
                                    continue
                            count += 1
                            problem = one(s, parent, across, layout == 'mindmap-both', moved, target, past)
                            if problem:
                                bad.append(f'{moved}→{target}{"後" if past else "前"}:{problem}')
                total += count
                name = f'{layout} {scope}'
                print('紅' if bad else '綠', name, f'{count - len(bad)}/{count}', '；'.join(bad[:4]), flush=True)
                if bad:
                    failed.append(name)
                s.context.close()
        browser.close()
finally:
    server.terminate(); server.wait(10); print('server closed', server.pid)
print('插入位置', total, '紅的組合', len(failed), failed)
sys.exit(1 if failed else 0)
