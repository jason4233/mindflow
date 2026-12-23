// 發版前的簽章檢查：把 android.yml 裡的腳本原封不動拿出來跑。
// 假的 gh（只讀寫暫存資料夾、不連網路）、真的 apksigner、當場做的測試金鑰。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'

const WINDOWS = process.platform === 'win32'
const slash = path => path.replaceAll('\\', '/')
const workflow = readFileSync(new URL('../../.github/workflows/android.yml', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const settingsPath = fileURLToPath(new URL('../android/release-signing.json', import.meta.url))

// 沒有 Android SDK 的機器（一般的 Tests workflow）跑不了；android.yml 的 build job 裝好 SDK，設了這個變數就一定要跑
const sdk = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT].filter(Boolean).map(root => join(root, 'build-tools', '36.0.0')).find(path => existsSync(join(path, 'lib', 'apksigner.jar')))
const java = [process.env.JAVA_HOME && join(process.env.JAVA_HOME, 'bin'), ''].filter(path => path !== undefined).find(path => spawnSync(path ? join(path, 'keytool') : 'keytool', ['-help'], { stdio: 'ignore' }).error === undefined)
const bash = WINDOWS ? [process.env.ProgramFiles, 'C:/Program Files'].filter(Boolean).map(root => join(root, 'Git', 'bin', 'bash.exe')).find(existsSync) : 'bash'
const missing = [!sdk && 'Android build-tools 36.0.0', java === undefined && 'keytool', !bash && 'bash'].filter(Boolean)
const skip = missing.length > 0 && process.env.MINDFLOW_REQUIRE_APKSIGNER !== '1' ? `這台機器沒有 ${missing.join('、')}` : false

test('要求一定要跑的地方（android.yml 的 build job），少了工具就要失敗，不能當作跳過', () => {
  assert.match(workflow, /- name: Verify mobile contracts\n {8}working-directory: mobile\n {8}env:\n {10}MINDFLOW_REQUIRE_APKSIGNER: "1"\n {8}run: npm test\n/)
  if (process.env.MINDFLOW_REQUIRE_APKSIGNER === '1') assert.deepEqual(missing, [])
})

/** 拿出某一步的 run: | 腳本。 */
function script(name) {
  const lines = workflow.split('\n')
  const start = lines.findIndex(line => line === `      - name: ${name}`)
  assert.ok(start >= 0, `找不到「${name}」`)
  const open = lines.findIndex((line, index) => index > start && line === '        run: |')
  const body = []
  for (const line of lines.slice(open + 1)) {
    if (line !== '' && !line.startsWith('          ')) break
    body.push(line.slice(10))
  }
  return body.join('\n')
}

const root = slash(mkdtempSync(join(tmpdir(), 'mindflow-signature-')))
after(() => rmSync(root, { recursive: true, force: true }))
// 迷你的未簽章安裝檔：com.mindflow.app 10057 / 1.1.57，只有一份設定，沒有程式
const UNSIGNED = Buffer.from('UEsDBAAAAAAIAAAAIQBZ2j77wwEAAIQEAAATAAAAQW5kcm9pZE1hbmlmZXN0LnhtbJVUTS8DURQ9b6baQctULAhLCZFokfiIJSsiNhL7iVGaajuZGWwtLPwQSxFLv8Hv8BMsBefdvtHXiSa8ycm8d+499565r6kLD3cFQGEejw4whf4Krb3mV4kDw98TT8Qb8U58EBMKWCIOiQfihXglPol11i7hAgES7KHLGmdUVNBGEx0c89zCCbmY8SbjHUbHcT3A9HX5yBHrtiXiI+U+xjlP6ZC6VZxy10ZE5pKx37Nm/5CVOer89C9iDTXBBrZ4drjfhP72gFkhtV1qQ/mGgLUj1m6yU0C3WWffdK6Z6YRoMKuLGzI9DbDMWaZ8Iuygzieh5oIO2jLhWq5bzVSsi77Fd8zcRM6Drjyp0OGpIRmpeI/InVIXyFyBGfGtPTeojKnZxZXMKRwyof9o+rfpMSMRHyuEnr9et8rDAt9lKFV2lJoj5omIiEeUSggonx31/IEvrlHJ55n8s8XrVeF+mk/J/NbLVtzjdewv9jhXZqFdwS2ZvBErb8FwxV6O5HkmPiE33uPGDTeZ0+q9b3G+8Xtoemd+q8avY/lVlm7GcIVcfdfMJF9L99i28vUaMz2U1QP9evI3kdXL69zc7LMZqyF38g1QSwMEAAAAAAAAAAAhAAtQNhMoAAAAKAAAAA4AAAByZXNvdXJjZXMuYXJzYwIADAAoAAAAAAAAAAEAHAAcAAAAAAAAAAAAAAAAAQAAHAAAAAAAAABQSwECAAAAAAAACAAAACEAWdo++8MBAACEBAAAEwAAAAAAAAAAAAAAAAAAAAAAQW5kcm9pZE1hbmlmZXN0LnhtbFBLAQIAAAAAAAAAAAAAIQALUDYTKAAAACgAAAAOAAAAAAAAAAAAAAAAAPQBAAByZXNvdXJjZXMuYXJzY1BLBQYAAAAAAgACAH0AAABIAgAAAAA=', 'base64')
const SHA = '0123456789abcdef0123456789abcdef01234567'
const CODE = '10057'
const STORE_PASSWORD = 'fake-store-password'
const fingerprints = {}

const FAKE_GH = `#!/usr/bin/env bash
set -euo pipefail
echo "$*" >> "$FAKE/calls"
mode="$(cat "$FAKE/mode")"
args="$*"
fail() { echo "gh: $1" >&2; exit 1; }
[[ -n "\${GH_TOKEN:-}" ]] || fail "no token"
case "$args" in
  "api repos/jason4233/mindflow/contents/mobile/android/release-signing.json?ref=${SHA} -H Accept: application/vnd.github.raw")
    [[ "$mode" != settings-fail ]] || fail "Server Error (HTTP 502)"
    [[ -f "$FAKE/settings.json" ]] || fail "Not Found (HTTP 404)"
    cat "$FAKE/settings.json" ;;
  "api repos/jason4233/mindflow/releases/tags/latest")
    [[ "$mode" != release-500 ]] || fail "Server Error (HTTP 500)"
    [[ "$mode" != release-offline ]] || fail "error connecting to api.github.com"
    [[ "$mode" != release-garbage ]] || { echo '<html>'; exit 0; }
    if [[ ! -d "$FAKE/assets" ]]; then echo '{"message":"Not Found","status":"404"}'; fail "Not Found (HTTP 404)"; fi
    list=""
    for file in "$FAKE"/assets/*; do
      [[ -e "$file" ]] || continue
      size="$(wc -c < "$file" | tr -d ' ')"
      [[ "$mode" != short ]] || size=$((size + 1))
      state=uploaded
      [[ "$(basename "$file")" != "$(cat "$FAKE/unfinished")" ]] || state=starter
      list="$list\${list:+,}{\\"name\\":\\"$(basename "$file")\\",\\"size\\":$size,\\"state\\":\\"$state\\"}"
    done
    echo "{\\"tag_name\\":\\"latest\\",\\"assets\\":[$list]}" ;;
  "api repos/jason4233/mindflow/commits/main --jq .sha") cat "$FAKE/main" ;;
  "release download latest --repo jason4233/mindflow --pattern "*" --dir "*" --clobber")
    [[ "$mode" != download-fail ]] || fail "error connecting"
    cp "$FAKE/assets/$7" "$9/$7" ;;
  "release view latest --repo jason4233/mindflow") [[ -d "$FAKE/assets" ]] || fail "release not found" ;;
  "release view latest --repo jason4233/mindflow --json assets --jq .assets[].name") ls "$FAKE/assets" ;;
  "release create latest "*) mkdir "$FAKE/assets" ;;
  "release upload latest "*)
    shift 3
    while [[ "$1" != --clobber ]]; do cp "$1" "$FAKE/assets/"; shift; done ;;
  "release delete-asset latest "*" --yes --repo jason4233/mindflow") rm "$FAKE/assets/$4" ;;
  *) echo "fake gh: unknown command: $args" >&2; exit 99 ;;
esac
`

function executable(path, text) {
  writeFileSync(path, text)
  chmodSync(path, 0o755)
}

function bashRun(text, env, cwd = root) {
  const paths = [`${root}/bin`, ...(java ? [slash(java)] : [])]
  const file = `${cwd}/step.sh`
  writeFileSync(file, `export PATH="${paths.map(path => path.replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`)).join(':')}:$PATH"\n${text}`)
  // GitHub 的 shell: bash 就是這樣叫的
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(ANDROID_|GH_|GITHUB_)/i.test(key)))
  return spawnSync(bash, ['--noprofile', '--norc', '-eo', 'pipefail', file], { cwd, encoding: 'utf8', env: { ...clean, ANDROID_HOME: `${root}/sdk`, ...env } })
}

function prepare() {
  if (fingerprints.a) return
  mkdirSync(`${root}/bin`)
  mkdirSync(`${root}/sdk/build-tools/36.0.0`, { recursive: true })
  const javaExe = java ? `${slash(java)}/java` : 'java'
  executable(`${root}/sdk/build-tools/36.0.0/apksigner`, `#!/usr/bin/env bash\nexec "${javaExe}" -jar "${slash(sdk)}/lib/apksigner.jar" "$@"\n`)
  executable(`${root}/sdk/build-tools/36.0.0/zipalign`, `#!/usr/bin/env bash\nexec "${slash(sdk)}/zipalign" "$@"\n`)
  executable(`${root}/bin/gh`, FAKE_GH)
  // Windows 的 jq 會把換行印成 CRLF；GitHub 的機器不會
  if (WINDOWS) executable(`${root}/bin/jq`, '#!/usr/bin/env bash\nexec jq.exe -b "$@"\n')
  writeFileSync(`${root}/unsigned.apk`, UNSIGNED)
  // a：正式的那一把；b：線上舊的一次性金鑰；c：不相干的
  for (const name of ['a', 'b', 'c']) {
    const made = bashRun(`keytool -genkeypair -keystore ${name}.jks -storetype PKCS12 -alias mindflow -keyalg RSA -keysize 2048 -validity 3650 -dname "CN=FAKE TEST KEY ${name}" -storepass ${STORE_PASSWORD} -keypass ${STORE_PASSWORD}
"$ANDROID_HOME/build-tools/36.0.0/apksigner" sign --ks ${name}.jks --ks-pass pass:${STORE_PASSWORD} --out signed-${name}.apk unsigned.apk
"$ANDROID_HOME/build-tools/36.0.0/apksigner" verify --print-certs signed-${name}.apk | sed -n 's/^Signer #1 certificate SHA-256 digest: //p'`, {})
    assert.equal(made.status, 0, made.stderr)
    fingerprints[name] = made.stdout.trim().split('\n').at(-1).trim()
    assert.match(fingerprints[name], /^[0-9a-f]{64}$/)
  }
}

let runs = 0
const DESKTOP = { 'MindFlow-Setup.exe': 'fake setup', 'MindFlow-portable.exe': 'fake portable', 'latest.yml': 'version: 1.0.22', 'notes.txt': 'keep me' }
const apk = name => readFileSync(`${root}/signed-${name}.apk`)

/** online：線上的 APK（檔名 → 內容），null＝還沒有 latest。照順序跑「比對簽章」和「上傳」兩步。 */
function publish({ online = { 'MindFlow.apk': apk('b') }, settings = { certificateSha256: '', offerUpdateInApp: false }, fresh = apk('a'), mode = 'ok', main = SHA, ref = 'refs/heads/main', unfinished = '' } = {}) {
  const dir = `${root}/run-${runs += 1}`
  mkdirSync(`${dir}/temp/apk`, { recursive: true })
  mkdirSync(`${dir}/fake`)
  writeFileSync(`${dir}/temp/apk/MindFlow-${CODE}.apk`, fresh)
  writeFileSync(`${dir}/fake/mode`, mode)
  writeFileSync(`${dir}/fake/main`, main)
  writeFileSync(`${dir}/fake/unfinished`, unfinished)
  if (settings !== null) writeFileSync(`${dir}/fake/settings.json`, typeof settings === 'string' ? settings : JSON.stringify(settings))
  const before = online && { ...DESKTOP, ...online }
  if (before) {
    mkdirSync(`${dir}/fake/assets`)
    for (const [name, content] of Object.entries(before)) writeFileSync(`${dir}/fake/assets/${name}`, content)
  }
  const env = { FAKE: `${dir}/fake`, GH_TOKEN: 'fake', RUNNER_TEMP: `${dir}/temp`, GITHUB_REPOSITORY: 'jason4233/mindflow', GITHUB_SHA: SHA, GITHUB_REF: ref, GITHUB_EVENT_NAME: 'push', GITHUB_OUTPUT: `${dir}/output`, GITHUB_STEP_SUMMARY: `${dir}/summary`, VERSION_CODE: CODE }
  const check = bashRun(script('Compare the certificate with the published APK'), env, dir)
  const outputs = existsSync(`${dir}/output`) ? Object.fromEntries(readFileSync(`${dir}/output`, 'utf8').trim().split('\n').map(line => line.split('='))) : {}
  // 前一步沒過，GitHub 就不會跑下一步
  const upload = check.status === 0 ? bashRun(script('Upload APK to the rolling latest release'), { ...env, OFFER_UPDATE_IN_APP: outputs.offer, CERTIFICATE: outputs.new, CERTIFICATE_CHANGED: outputs.changed }, dir) : null
  const assets = existsSync(`${dir}/fake/assets`) ? Object.fromEntries(readdirSync(`${dir}/fake/assets`).sort().map(name => [name, readFileSync(`${dir}/fake/assets/${name}`)])) : null
  const calls = readFileSync(`${dir}/fake/calls`, { encoding: 'utf8', flag: 'a+' }).trim().split('\n')
  return { ok: check.status === 0 && upload.status === 0, checked: check.status === 0, says: check.stdout, errors: check.stderr + (upload?.stderr ?? ''), uploadSays: upload?.stdout ?? '', summary: readFileSync(`${dir}/summary`, { encoding: 'utf8', flag: 'a+' }), assets, before, calls }
}

const digest = content => createHash('sha256').update(content).digest('hex')
const listing = assets => assets && Object.fromEntries(Object.entries(assets).map(([name, content]) => [name, digest(content)]))
const RELEASE = () => ({ certificateSha256: fingerprints.a, offerUpdateInApp: false })

function assertStopped(run, title) {
  assert.equal(run.checked, false, `要停下來：${title}\n${run.says}`)
  const error = run.says.split('\n').filter(line => line.startsWith('::error '))
  assert.equal(error.length, 1, run.says + run.errors)
  assert.match(error[0], new RegExp(`^::error title=手機版沒有發出去：${title}::.+線上的手機版沒有動，電腦版不受影響。$`))
  assert.deepEqual(listing(run.assets), listing(run.before), '線上的檔一個都不能動')
  assert.ok(!run.calls.some(call => /^release (upload|create|edit|delete)/.test(call)), run.calls.join('\n'))
}

function assertDesktopUntouched(run) {
  for (const [name, content] of Object.entries(DESKTOP)) assert.equal(run.assets[name]?.toString(), content, `電腦版的 ${name} 不能動`)
}

test('簽章一樣：放行；開關沒開時只放 MindFlow.apk，別的檔都不動、不報錯', { skip }, () => {
  prepare()
  for (const settings of [{ certificateSha256: '', offerUpdateInApp: false }, RELEASE()]) {
    const run = publish({ online: { 'MindFlow.apk': apk('a') }, settings, fresh: Buffer.concat([apk('a')]) })
    assert.ok(run.ok, run.says + run.errors)
    assert.match(run.says, /MindFlow\.apk：簽章一樣，手機可以直接更新。/)
    assert.deepEqual(Object.keys(run.assets).sort(), [...Object.keys(DESKTOP), 'MindFlow.apk'].sort())
    assertDesktopUntouched(run)
    assert.match(run.uploadSays, /::notice title=手機 App 不會自己跳有新版::/)
    assert.match(run.summary, new RegExp(`^### 手機版已經放上去：${CODE}\\n\\n- 這次的簽章：\`${fingerprints.a}\`\\n`))
  }
  // 線上本來就有帶版號的檔：開關關著時也不刪
  const kept = publish({ online: { 'MindFlow.apk': apk('a'), 'MindFlow-10040.apk': apk('a') }, settings: RELEASE() })
  assert.ok(kept.ok, kept.says + kept.errors)
  assert.deepEqual(Object.keys(kept.assets).sort(), [...Object.keys(DESKTOP), 'MindFlow-10040.apk', 'MindFlow.apk'].sort())
})

test('開關打開：兩個檔都放，只刪舊的帶版號手機檔，電腦版的檔不動', { skip }, () => {
  prepare()
  const run = publish({ online: { 'MindFlow.apk': apk('a'), 'MindFlow-10040.apk': apk('a') }, settings: { ...RELEASE(), offerUpdateInApp: true } })
  assert.ok(run.ok, run.says + run.errors)
  assert.deepEqual(Object.keys(run.assets).sort(), [...Object.keys(DESKTOP), 'MindFlow.apk', `MindFlow-${CODE}.apk`].sort())
  assert.equal(digest(run.assets['MindFlow.apk']), digest(apk('a')))
  assert.match(run.summary, /^### 手機版已經放上去/)
  assertDesktopUntouched(run)
  // 同一次重跑：線上那個帶版號的檔就是這一版，不能傳完又把自己刪掉
  const again = publish({ online: { 'MindFlow.apk': apk('a'), [`MindFlow-${CODE}.apk`]: apk('a') }, settings: { ...RELEASE(), offerUpdateInApp: true } })
  assert.ok(again.ok, again.says + again.errors)
  assert.deepEqual(Object.keys(again.assets).sort(), [...Object.keys(DESKTOP), 'MindFlow.apk', `MindFlow-${CODE}.apk`].sort())
  assert.ok(!again.calls.some(call => call.startsWith('release delete-asset')))
})

test('線上有一個上傳到一半斷掉的檔：不拿它來比，也不說線上的壞掉了', { skip }, () => {
  prepare()
  const online = { 'MindFlow.apk': apk('a'), 'MindFlow-10040.apk': apk('b').subarray(0, 900) }
  const run = publish({ online, unfinished: 'MindFlow-10040.apk', settings: RELEASE() })
  assert.ok(run.ok, run.says + run.errors)
  assert.ok(!run.calls.some(call => call.includes('--pattern MindFlow-10040.apk')))
  // 傳完的那幾個照樣要比
  assertStopped(publish({ online: { 'MindFlow.apk': apk('b'), 'MindFlow-10040.apk': apk('a') }, unfinished: 'MindFlow-10040.apk' }), '簽章跟線上的不一樣')
  // 唯一的那一個沒傳完：等於線上沒有手機版
  assertStopped(publish({ online: { 'MindFlow.apk': apk('a') }, unfinished: 'MindFlow.apk' }), '線上沒有手機版可以比對')
})

test('做安裝檔的時候不用別次執行留下的 gradle 快取', () => {
  assert.doesNotMatch(workflow, /cache: gradle|gradle\/actions|actions\/cache/)
})

test('簽章不一樣：停下來，講原因和下一步，線上的檔不動', { skip }, () => {
  prepare()
  const run = publish({ online: { 'MindFlow.apk': apk('b') } })
  assertStopped(run, '簽章跟線上的不一樣')
  for (const word of [fingerprints.a, fingerprints.b, '手機會說不能安裝', '下一步']) assert.ok(run.says.includes(word), word)
  // 兩個檔裡有一個不一樣也要停
  assertStopped(publish({ online: { 'MindFlow.apk': apk('a'), 'MindFlow-10040.apk': apk('b') } }), '簽章跟線上的不一樣')
})

test('換簽章的那一次：設定檔寫了這一把才放行，只放 MindFlow.apk；別把都不行', { skip }, () => {
  prepare()
  const run = publish({ online: { 'MindFlow.apk': apk('b') }, settings: RELEASE() })
  assert.ok(run.ok, run.says + run.errors)
  assert.match(run.says, /::warning title=這一版換了簽章::/)
  assert.deepEqual(Object.keys(run.assets).sort(), [...Object.keys(DESKTOP), 'MindFlow.apk'].sort())
  assert.equal(digest(run.assets['MindFlow.apk']), digest(apk('a')))
  assertDesktopUntouched(run)
  // 設定檔寫的是別把：線上剛好一樣也要停（金鑰可能被換過）
  for (const online of ['a', 'b', 'c']) assertStopped(publish({ online: { 'MindFlow.apk': apk(online) }, settings: { certificateSha256: fingerprints.c, offerUpdateInApp: false } }), '簽章跟設定檔寫的不是同一把')
})

test('線上還沒有手機版：設定檔寫了這一把才發', { skip }, () => {
  prepare()
  for (const online of [null, {}]) {
    assertStopped(publish({ online }), '線上沒有手機版可以比對')
    const run = publish({ online, settings: RELEASE() })
    assert.ok(run.ok, run.says + run.errors)
    assert.equal(digest(run.assets['MindFlow.apk']), digest(apk('a')))
  }
})

test('線上的檔查不到、抓不到、沒抓完整、壞掉：都停下來，就算設定檔寫了這一把', { skip }, () => {
  prepare()
  for (const settings of [undefined, RELEASE()]) {
    for (const [mode, title] of [['release-500', '查不到線上現在是哪一版'], ['release-offline', '查不到線上現在是哪一版'], ['release-garbage', '看不懂線上的檔案清單'], ['download-fail', '線上的 MindFlow.apk 抓不下來'], ['short', '線上的 MindFlow.apk 沒有抓完整']]) {
      assertStopped(publish({ mode, settings }), title)
    }
  }
  const good = apk('b')
  for (const broken of [Buffer.from('not an apk'), Buffer.alloc(0), good.subarray(0, good.length - 40), UNSIGNED, Buffer.concat([good.subarray(0, 60), Buffer.from([good[60] ^ 1]), good.subarray(61)])]) {
    assertStopped(publish({ online: { 'MindFlow.apk': broken }, settings: RELEASE() }), '線上的 MindFlow.apk 壞掉了')
  }
})

test('這次的檔沒有簽章、設定檔讀不到或寫錯：都停下來', { skip }, () => {
  prepare()
  assertStopped(publish({ fresh: UNSIGNED }), '這次做好的安裝檔讀不出簽章')
  assertStopped(publish({ mode: 'settings-fail' }), '讀不到簽章設定檔')
  assertStopped(publish({ settings: null }), '讀不到簽章設定檔')
  for (const settings of ['', 'not json', '[]', '{}', '{"certificateSha256":""}', '{"certificateSha256":null,"offerUpdateInApp":false}', '{"certificateSha256":"","offerUpdateInApp":"true"}']) assertStopped(publish({ settings }), '簽章設定檔寫錯了')
  const colons = fingerprints.a.toUpperCase().match(/../g).join(':')
  for (const certificateSha256 of [colons, fingerprints.a.toUpperCase(), ` ${fingerprints.a}`, fingerprints.a.slice(1)]) assertStopped(publish({ settings: { certificateSha256, offerUpdateInApp: false } }), '簽章設定檔的指紋格式不對')
})

test('main 已經往前走、或根本不是 main：不發', { skip }, () => {
  prepare()
  const stale = publish({ online: { 'MindFlow.apk': apk('a') }, main: 'f'.repeat(40) })
  assert.ok(stale.ok)
  // 綠燈，但一定要講沒有放上去：旁邊的警告和摘要第一行都要有
  assert.match(stale.uploadSays, /^::warning title=這次沒有放上去::main 已經有更新的版本.*線上的手機版沒有換。下一步：.*沒有.*就按 Run workflow，選 main 再跑一次/m)
  assert.match(stale.summary, /^### 這次沒有放上去/)
  assert.match(workflow, /\n {2}workflow_dispatch:/)
  assert.deepEqual(listing(stale.assets), listing(stale.before))
  const other = publish({ online: { 'MindFlow.apk': apk('a') }, ref: 'refs/heads/MAIN' })
  assert.equal(other.checked, false)
  assert.deepEqual(listing(other.assets), listing(other.before))
})

test('main 發版時四個值少任何一個：停下來，不做出任何簽好的檔，也沒有一次性金鑰', { skip }, () => {
  prepare()
  const values = { ANDROID_KEYSTORE_BASE64: readFileSync(`${root}/a.jks`).toString('base64'), ANDROID_KEYSTORE_PASSWORD: STORE_PASSWORD, ANDROID_KEY_ALIAS: 'mindflow', ANDROID_KEY_PASSWORD: STORE_PASSWORD }
  const sign = env => {
    const dir = `${root}/sign-${runs += 1}`
    mkdirSync(`${dir}/temp/unsigned`, { recursive: true })
    writeFileSync(`${dir}/temp/unsigned/app-release-unsigned.apk`, UNSIGNED)
    const done = bashRun(script('Sign with the release key'), { ...env, RUNNER_TEMP: `${dir}/temp`, GITHUB_OUTPUT: `${dir}/output`, GITHUB_STEP_SUMMARY: `${dir}/summary`, VERSION_CODE: CODE, VERSION_NAME: '1.1.57' }, dir)
    return { ...done, dist: existsSync(`${dir}/temp/dist`) ? readdirSync(`${dir}/temp/dist`) : [], left: readdirSync(`${dir}/temp`), dir }
  }
  for (const names of [...Object.keys(values).map(name => [name]), Object.keys(values)]) {
    // 沒設的 secret 在 GitHub 會變成空字串
    const run = sign({ ...values, ...Object.fromEntries(names.map(name => [name, ''])) })
    assert.equal(run.status, 1, names.join())
    assert.ok(run.stdout.includes(`::error title=手機版沒有發出去：簽章還沒設好::release 環境少了 ${names.join(' ')}。`), run.stdout)
    assert.match(run.stdout, /線上的手機版沒有動，電腦版照常發，不受影響。下一步：/)
    assert.deepEqual([run.dist, run.left], [[], ['unsigned']])
    for (const secret of [values.ANDROID_KEYSTORE_BASE64, STORE_PASSWORD]) assert.ok(!(run.stdout + run.stderr).includes(secret))
  }
  const good = sign(values)
  assert.equal(good.status, 0, good.stdout + good.stderr)
  assert.deepEqual(good.dist, [`MindFlow-${CODE}.apk`])
  assert.ok(good.stdout.includes(`certificate SHA-256 digest: ${fingerprints.a}`))
  assert.ok(!good.left.includes('mindflow-release.keystore'))
  for (const secret of [values.ANDROID_KEYSTORE_BASE64, STORE_PASSWORD]) assert.ok(!(good.stdout + good.stderr).includes(secret))
  // 簽好的檔接著走發佈：設定檔放行才發得出去
  const fresh = readFileSync(`${good.dir}/temp/dist/MindFlow-${CODE}.apk`)
  assertStopped(publish({ fresh }), '簽章跟線上的不一樣')
  assert.ok(publish({ fresh, settings: RELEASE() }).ok)
})

test('程式庫裡的簽章設定檔：格式對，更新提示的開關預設關著', () => {
  const settings = JSON.parse(readFileSync(settingsPath, 'utf8'))
  assert.deepEqual(Object.keys(settings), ['certificateSha256', 'offerUpdateInApp'])
  assert.match(settings.certificateSha256, /^([0-9a-f]{64})?$/)
  assert.equal(typeof settings.offerUpdateInApp, 'boolean')
  // 還沒寫指紋就不可能有「大家都換好了」
  if (settings.certificateSha256 === '') assert.equal(settings.offerUpdateInApp, false)
})
