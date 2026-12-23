"""跑瀏覽器測試的外殼：暫存設定檔放自己的資料夾，逾時或出錯都關乾淨；開場與收尾各數一次自己的瀏覽器。
只照設定檔路徑認行程，不用程式名稱整批關。
用法：python tests/e2e/b3/run_guarded.py <逾時秒> <腳本> [參數...]"""
import os, subprocess, sys, tempfile, uuid

sys.stdout.reconfigure(encoding='utf-8')
limit, command = int(sys.argv[1]), sys.argv[2:]
mine = os.path.join(tempfile.gettempdir(), f'mf-b3-{uuid.uuid4().hex[:8]}')
os.makedirs(mine)


def browsers():
    script = ("@(Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(chrome|chrome-headless-shell|headless_shell)\\.exe$' "
              f"-and $_.CommandLine -like '*{os.path.basename(mine)}*' }} | ForEach-Object {{ $_.ProcessId }})")
    out = subprocess.run(['powershell', '-NoProfile', '-Command', script], capture_output=True, text=True, timeout=60).stdout
    return [int(x) for x in out.split()]


before = len(browsers())
print(f'[guard] 開場自己的瀏覽器 {before} 個，設定檔 {mine}', flush=True)
child = subprocess.Popen([sys.executable, *command], env={**os.environ, 'TMP': mine, 'TEMP': mine, 'PYTHONIOENCODING': 'utf-8'})
code = 1
try:
    code = child.wait(limit)
except subprocess.TimeoutExpired:
    print(f'[guard] 超過 {limit} 秒，關掉', flush=True)
    code = 124
finally:
    if child.poll() is None:
        # 只關這個腳本開出來的行程樹（含它起的網頁伺服器）
        subprocess.run(['taskkill', '/PID', str(child.pid), '/T', '/F'], capture_output=True)
    for pid in browsers():
        subprocess.run(['taskkill', '/PID', str(pid), '/F'], capture_output=True)
    after = len(browsers())
    print(f'[guard] 收尾自己的瀏覽器 {after} 個，結束碼 {code}', flush=True)
sys.exit(code if after == before else 3)
