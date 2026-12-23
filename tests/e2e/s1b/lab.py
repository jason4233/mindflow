"""真瀏覽器測試的共用部分：開關靜態伺服器、headless Chromium、把瀏覽器整個砍掉再從同一份資料重開。

只用自己開的伺服器（18940，要同時跑好幾份就用 S1B_PORT 換一個）和自己的暫存資料夾；127.0.0.1 以外的網址一律查不到。
不管跑完、出錯還是被硬砍，這次開的瀏覽器和伺服器都會跟著關掉（見 die_together 和 close_all）。
"""
import atexit, contextlib, ctypes, os, shutil, subprocess, sys, tempfile, time, urllib.request
from pathlib import Path

import psutil
from playwright.sync_api import sync_playwright

PORT = int(os.environ.get('S1B_PORT', 18940))
URL = f'http://127.0.0.1:{PORT}'
DOC = 's1b-doc'
PREFIX = 'mindflow-s1b-'
# 被砍掉的 Chromium 有時要一分多鐘才真的結束、放開資料夾
GONE_SECONDS = 120
sys.stdout.reconfigure(encoding='utf-8')

# 提示十秒就自己收掉；電腦忙的時候，測試要十幾秒才輪到看它，所以在測試裡讓它留久一點
KEEP_NOTICES = """(() => {
  const later = window.setTimeout
  window.setTimeout = (run, wait, ...rest) => later(run, wait === 10000 ? 180000 : wait, ...rest)
})()"""

# 手機 App 的外殼：返回鍵和進背景由測試觸發，檔案外掛只放在記憶體裡。
PHONE = """
(() => {
  const listeners = {}
  const files = new Map()
  const name = ({ path, directory = 'DATA' }) => `${directory}/${path}`
  const read = key => {
    if (files.has(key)) return files.get(key)
    throw Object.assign(new Error('File does not exist.'), { code: 'OS-PLUG-FILE-0008' })
  }
  const values = new Map()
  window.Capacitor = {
    isNativePlatform: () => true,
    getPlatform: () => 'android',
    Plugins: {
      App: {
        addListener: async (event, callback) => { (listeners[event] ??= []).push(callback); return { remove: async () => {} } },
        getInfo: async () => ({ build: '1', version: '0.0.0-test' }),
        minimizeApp: async () => { window.__minimized = true }
      },
      Preferences: {
        get: async ({ key }) => ({ value: values.get(key) ?? null }),
        set: async ({ key, value }) => { values.set(key, value) },
        remove: async ({ key }) => { values.delete(key) }
      },
      Filesystem: {
        writeFile: async options => { files.set(name(options), String(options.data)); return { uri: `file:///${name(options)}` } },
        readFile: async options => ({ data: read(name(options)) }),
        stat: async options => ({ size: read(name(options)).length, type: 'file' }),
        copy: async ({ from, to, directory, toDirectory }) => { files.set(name({ path: to, directory: toDirectory ?? directory }), read(name({ path: from, directory }))) },
        rename: async ({ from, to, directory, toDirectory }) => { files.set(name({ path: to, directory: toDirectory ?? directory }), read(name({ path: from, directory }))); files.delete(name({ path: from, directory })) },
        deleteFile: async options => { read(name(options)); files.delete(name(options)) },
        readdir: async options => ({ files: [...files.keys()].filter(key => key.startsWith(`${name(options)}/`)).map(key => ({ name: key.slice(name(options).length + 1), type: 'file' })) }),
        mkdir: async () => {},
        getUri: async options => ({ uri: `file:///${name(options)}` })
      }
    }
  }
  window.__phone = {
    back: () => (listeners.backButton ?? []).forEach(callback => callback({ canGoBack: false })),
    background: () => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
      ;(listeners.appStateChange ?? []).forEach(callback => callback({ isActive: false }))
    }
  }
})()
"""


# ── 不留東西在背景 ──

def die_together():
    """把這支腳本放進一個 Windows 工作群組：腳本一結束（包括被硬砍），從它開出來的瀏覽器、伺服器由系統一起關掉。"""
    if os.name != 'nt':
        return None
    from ctypes import wintypes

    class Basic(ctypes.Structure):
        _fields_ = [('process_time', ctypes.c_int64), ('job_time', ctypes.c_int64), ('flags', wintypes.DWORD), ('min_set', ctypes.c_size_t), ('max_set', ctypes.c_size_t),
                    ('active', wintypes.DWORD), ('affinity', ctypes.c_size_t), ('priority', wintypes.DWORD), ('scheduling', wintypes.DWORD)]

    class Extended(ctypes.Structure):
        _fields_ = [('basic', Basic), ('io', ctypes.c_uint64 * 6), ('process_memory', ctypes.c_size_t), ('job_memory', ctypes.c_size_t), ('peak_process', ctypes.c_size_t), ('peak_job', ctypes.c_size_t)]

    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.CreateJobObjectW.restype = kernel.GetCurrentProcess.restype = wintypes.HANDLE
    kernel.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    kernel.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    job = kernel.CreateJobObjectW(None, None)
    limits = Extended()
    limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if not (job and kernel.SetInformationJobObject(job, 9, ctypes.byref(limits), ctypes.sizeof(limits)) and kernel.AssignProcessToJobObject(job, kernel.GetCurrentProcess())):
        raise ctypes.WinError(ctypes.get_last_error())
    return job  # 不能關：整支腳本結束時系統會關，那一刻群組裡的全部結束


JOB = die_together()
opened = []
# 這次開的資料夾：還沒清掉的、全部的
folders = []
ours = set()


def running():
    """設定檔在 mindflow-s1b- 資料夾的瀏覽器：{ 主行程編號: 資料夾 }。只照設定檔路徑認。"""
    found = {}
    for process in psutil.process_iter():
        with contextlib.suppress(psutil.Error, OSError):
            command = process.cmdline()
            profile = next((Path(item.split('=', 1)[1]) for item in command if item.startswith('--user-data-dir=')), None)
            if profile and profile.name.startswith(PREFIX) and not any(item.startswith('--type=') for item in command):
                found[process.pid] = profile
    return found


def close_all():
    """關掉這次開的瀏覽器、清掉這次開的資料夾。清不掉的印出路徑。回傳還有幾組沒關掉。"""
    for browser in opened[:]:
        browser.dispose()
    until = time.time() + GONE_SECONDS
    while True:
        for folder in folders[:]:
            shutil.rmtree(folder, ignore_errors=True)
            if not folder.exists():
                folders.remove(folder)
        mine = {pid: folder for pid, folder in running().items() if folder in ours}
        if (not folders and not mine) or time.time() > until:
            break
        time.sleep(1)
    for folder in folders:
        print(f'清不掉的資料夾：{folder}', flush=True)
    for pid, folder in mine.items():
        print(f'還沒關掉的瀏覽器：PID {pid}，{folder}', flush=True)
    folders.clear()
    return len(mine)


atexit.register(lambda: (opened or folders) and close_all())


def new_folder():
    folder = Path(tempfile.mkdtemp(prefix=PREFIX))
    folders.append(folder)
    ours.add(folder)
    return folder


@contextlib.contextmanager
def server(tree):
    process = subprocess.Popen(['node', 'tools/serve.mjs', str(PORT)], cwd=tree, stdout=subprocess.DEVNULL)
    print(f'伺服器 PID {process.pid}（{PORT}）', flush=True)
    try:
        for _ in range(100):
            with contextlib.suppress(OSError):
                urllib.request.urlopen(f'{URL}/index.html').read()
                break
            time.sleep(0.05)
        yield process
    finally:
        process.kill()
        process.wait()
        print(f'伺服器 PID {process.pid} 已關', flush=True)


class Browser:
    """有自己暫存資料夾的 Chromium。kill() 等於 App 突然被系統收掉；再 start() 就是重開。"""

    def __init__(self, playwright, phone=False):
        self.playwright, self.phone = playwright, phone
        self.profile = new_folder()
        self.errors = []
        self.process = None
        opened.append(self)
        self.start()

    def start(self):
        ready = self.profile / 'DevToolsActivePort'
        ready.unlink(missing_ok=True)
        self.process = subprocess.Popen([
            self.playwright.chromium.executable_path, '--headless=new', '--remote-debugging-port=0', f'--user-data-dir={self.profile}',
            '--no-first-run', '--no-default-browser-check', '--disable-gpu',
            '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', '--disable-background-networking', '--disable-component-update', '--disable-extensions',
            '--window-size=1280,800', 'about:blank'
        ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(400):
            with contextlib.suppress(OSError, IndexError, ValueError):
                port = int(ready.read_text().splitlines()[0])
                break
            time.sleep(0.05)
        connection = self.playwright.chromium.connect_over_cdp(f'http://127.0.0.1:{port}')
        self.context = connection.contexts[0]
        self.context.grant_permissions(['clipboard-read', 'clipboard-write'], origin=URL)
        self.context.add_init_script(KEEP_NOTICES)
        if self.phone:
            self.context.add_init_script(PHONE)
        return self

    def page(self, path):
        page = self.context.new_page()
        if self.phone:
            page.set_viewport_size({'width': 412, 'height': 860})
        page.on('pageerror', lambda error: self.errors.append(str(error)))
        page.goto(URL + path)
        return page

    def editor(self, doc=DOC):
        page = self.page(f'/editor.html?id={doc}')
        page.wait_for_selector('.mind-node', state='attached')
        page.wait_for_timeout(400)
        return page

    def create(self, **fields):
        """放一份假資料，等它真的寫進磁碟；回到空白頁。"""
        page = self.page('/index.html')
        page.evaluate("""async ({ id, fields }) => {
          const store = await import('/js/store.js')
          const child = (key, text, more = {}) => ({ id: key, text, children: [], ...more })
          store.createDocument({ id, title: '假資料', root: { id: 'root', text: '中心主題', children: [child('a', '甲'), child('b', '乙'), child('c', '丙')] }, ...fields })
          if (store.flushStorage && !await store.flushStorage()) throw new Error('假資料沒有寫進去')
        }""", {'id': fields.pop('id', DOC), 'fields': fields})
        # 正式版的 localStorage 約 5 秒才真的落盤：等它寫下去，後面才量得到「打的字」有沒有掉
        if page.evaluate("async () => !(await import('/js/store.js')).flushStorage"):
            page.wait_for_timeout(8000)
        page.close()

    def stop(self):
        """整棵行程一起砍，不給收尾的機會。"""
        with contextlib.suppress(psutil.NoSuchProcess):
            main = psutil.Process(self.process.pid)
            for process in [main, *main.children(recursive=True)]:
                with contextlib.suppress(psutil.NoSuchProcess):
                    process.kill()

    def kill(self):
        """突然被砍掉。Chromium 要一陣子才放開資料夾，所以把磁碟上當下的樣子複製一份，下次從那份開。"""
        self.stop()
        time.sleep(0.5)
        copy = new_folder()
        for folder in ('Local Storage', 'IndexedDB', 'WebStorage'):
            source = self.profile / 'Default' / folder
            if source.exists():
                self.copy(source, copy / 'Default' / folder)
        self.profile = copy

    @staticmethod
    def copy(source, target):
        for attempt in range(20):
            try:
                return shutil.copytree(source, target, ignore=shutil.ignore_patterns('LOCK', '*-journal'), dirs_exist_ok=True)
            except (shutil.Error, OSError):  # 電腦忙的時候，被砍掉的行程會晚一點才放開檔案
                if attempt == 19:
                    raise
                time.sleep(0.5)

    def dispose(self):
        """關掉。資料夾留到整支腳本收尾時一起清（close_all），不在這裡乾等它放開。"""
        if self in opened:
            opened.remove(self)
            self.stop()


def nodes(page):
    """畫面上這份文件存起來的樣子：編號 → 文字和備註，外加檔名、關聯線、概要、放不回原位的字。"""
    return page.evaluate("""async id => {
      const store = await import('/js/store.js')
      const doc = store.loadDocument(id)
      const found = {}
      const visit = node => { found[node.id] = { text: node.text, notes: node.notes }; node.children.forEach(visit) }
      visit(doc.root)
      return { title: doc.title, nodes: found, relations: doc.relations, summaries: doc.summaries, conflicts: doc.conflicts ?? [] }
    }""", DOC)


def state(page):
    """字沒回來時看原因：有沒有用到日誌、草稿還在不在、鎖被誰拿著。"""
    return page.evaluate("""async id => {
      const store = await import('/js/store.js')
      const { held } = await navigator.locks.query()
      return { status: store.storageStatus?.() ?? '沒有日誌（正式版的存檔）', drafts: (await store.listDrafts?.(id) ?? []).map(({ tab, seq, text }) => [tab, seq, text]), locks: held.map(({ name }) => name) }
    }""", DOC)


def lost(expected, kept):
    """掉了最後幾個字（中間有缺就全部算掉）。"""
    return len(expected) - len(kept) if expected.startswith(kept or '') else len(expected)


def run(main):
    """跑測試；結束時（出錯也一樣）把這次開的瀏覽器全部關掉。"""
    before = len(running())
    print(f'開場：{PREFIX} 的瀏覽器 {before} 組', flush=True)
    try:
        with sync_playwright() as playwright:
            try:
                return main(playwright)
            finally:
                for browser in opened[:]:
                    browser.dispose()
    finally:
        mine = close_all()
        print(f'收尾：{PREFIX} 的瀏覽器 {len(running())} 組，這次開的還剩 {mine} 組', flush=True)
        if mine:
            raise SystemExit('這次開的瀏覽器沒有全部關掉')
