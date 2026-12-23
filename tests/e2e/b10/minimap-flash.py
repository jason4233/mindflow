"""B10-8：小地圖開著時打開圖，不能先出現沒套樣式的樣子；面板的樣子不能變。
用法：python tools/guard.py --browsers 1 --timeout 300 -- python -u <樹>/tests/e2e/b10/minimap-flash.py <要測的樹> [埠] [樣子存到哪個 json]
樣式檔 layouts.css 故意慢 1.5 秒送到，手機上晚載的情形才量得到。"""
import contextlib, json, os, subprocess, sys, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

tree = Path(sys.argv[1]).resolve()
os.environ['MF_PORT'] = sys.argv[2] if len(sys.argv) > 2 else '20386'
dump = sys.argv[3] if len(sys.argv) > 3 else None
harness = tree / 'tests/e2e/b9a/canvas.py'
g = {'__name__': 'harness', '__file__': str(harness)}
argv, sys.argv = sys.argv, ['canvas.py', str(tree), 'b10']
exec(harness.read_text(encoding='utf-8').split('\ndef main():')[0], g)
sys.argv = argv

# 小地圖一出現就量（還沒有樣式的話，底色是透明、SVG 是黑的）
FIRST = """(() => { localStorage.setItem('mindflow.minimap.open', 'true')
  new MutationObserver((_, o) => { const p = document.querySelector('.minimap-panel'); if (!p || window.__first) return
    const rect = p.querySelector('rect'), s = getComputedStyle(p)
    window.__first = { position: s.position, background: s.backgroundColor, fill: rect ? getComputedStyle(rect).fill : null } ; o.disconnect()
  }).observe(document, { childList: true, subtree: true }) })()"""
LOOK = """() => Object.fromEntries(['.minimap-panel', '.minimap-panel svg', '.minimap-viewport', '.minimap-content rect', '.minimap-toggle', '.viewmode-control', '.viewmode-button',
  '#sidepanel', '.layout-card', '.zoom-controls', '.editor-toolbar', '.mobile-bottom-toolbar', '.canvas'].map(q => { const e = document.querySelector(q); if (!e) return [q, null]
  const s = getComputedStyle(e); return [q, ['position', 'display', 'width', 'height', 'right', 'bottom', 'backgroundColor', 'color', 'fill', 'stroke', 'borderTopColor', 'zIndex', 'padding'].map(k => s[k]).join('|')] }))"""

server = subprocess.Popen(['node', 'tools/serve.mjs', os.environ['MF_PORT']], cwd=tree, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
print('server pid', server.pid, 'port', os.environ['MF_PORT'])
failed, looks = [], {}
try:
    for _ in range(100):
        with contextlib.suppress(Exception):
            urllib.request.urlopen(g['BASE'] + '/index.html', timeout=1); break
        time.sleep(.1)
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for phone in (False, True):
            for theme in ('light', 'dark'):
                name = f'{"手機" if phone else "電腦"} {theme}'
                context = browser.new_context(viewport={'width': 390, 'height': 844} if phone else {'width': 1280, 'height': 800},
                                              has_touch=phone, is_mobile=phone, color_scheme=theme)
                context.add_init_script(FIRST)
                def slow(route):
                    time.sleep(1.5); route.continue_()
                context.route('**/css/layouts.css', slow)
                page = context.new_page()
                page.goto(g['BASE'] + '/css/base.css')
                page.evaluate('([t, d]) => { localStorage.setItem("mindflow.ui-theme", t); localStorage.setItem("mindflow.doc.d1", d) }', [theme, json.dumps(g['make_doc']())])
                page.goto(g['BASE'] + '/editor.html?id=d1')
                page.wait_for_selector('.minimap-panel', state='attached'); page.wait_for_timeout(2500)
                first, after = page.evaluate('window.__first'), page.evaluate(LOOK)
                looks[name] = after
                final = after['.minimap-panel'].split('|')
                ok = first and first['position'] == final[0] and first['background'] == final[6]
                print('綠' if ok else '紅', name, '剛出現', first, '載完底色', final[6], flush=True)
                if not ok:
                    failed.append(name)
                context.close()
        browser.close()
finally:
    server.terminate(); server.wait(10); print('server closed', server.pid)
if dump:
    Path(dump).write_text(json.dumps(looks, ensure_ascii=False, indent=1), encoding='utf-8')
sys.exit(1 if failed else 0)
