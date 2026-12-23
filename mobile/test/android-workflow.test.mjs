import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'

const workflowsUrl = new URL('../../.github/workflows/', import.meta.url)
const workflowUrl = new URL('android.yml', workflowsUrl)

// Windows 上 core.autocrlf=true 的 checkout 是 CRLF：先統一成 LF，下面的比對才與平台無關。
const toLf = text => text.replace(/\r\n/g, '\n')

async function readWorkflow() {
  return toLf(await readFile(workflowUrl, 'utf8'))
}

async function readAllWorkflows() {
  const names = (await readdir(workflowsUrl)).filter(name => /\.ya?ml$/.test(name)).sort()
  return Promise.all(names.map(async name => ({ name, text: toLf(await readFile(new URL(name, workflowsUrl), 'utf8')) })))
}

function jobBlock(workflow, name) {
  // Top-level jobs are indented by two spaces; a job ends where the next one starts.
  const start = workflow.indexOf(`\n  ${name}:\n`)
  assert.ok(start >= 0, `job ${name} must exist`)
  const next = workflow.slice(start + 1).search(/\n {2}[a-z][\w-]*:\n/)
  return next < 0 ? workflow.slice(start) : workflow.slice(start, start + 1 + next)
}

const withoutComments = text => text.split('\n').filter(line => !/^\s*#/.test(line)).join('\n')

// 只拿掉 YAML 的整行註解；run: | 區塊裡以 # 開頭的行是腳本內容（裡面的 ${{ }} 照樣會被代換），要留著
function withoutYamlComments(text) {
  const kept = []
  let blockIndent = null
  for (const line of text.split('\n')) {
    const indent = line.match(/^ */)[0].length
    if (blockIndent !== null) {
      if (line.trim() === '' || indent > blockIndent) {
        kept.push(line)
        continue
      }
      blockIndent = null
    }
    if (/^\s*#/.test(line)) continue
    kept.push(line)
    const opener = line.match(/^( *)(- )?[\w-]+: *[|>][-+]?\d*\s*(?:#.*)?$/)
    if (opener) blockIndent = opener[1].length + (opener[2] ? 2 : 0)
  }
  return kept.join('\n')
}

test('Android workflow builds main and PRs with the Capacitor 8 toolchain', async () => {
  const workflow = await readWorkflow()

  assert.match(workflow, /\n {2}push:\n {4}branches:\n {6}- main\n/)
  // v* 標籤拿不到正式金鑰（environment 只准 main），標籤的發行頁又是大家下載的地方，所以手機版不跟標籤發
  assert.doesNotMatch(withoutYamlComments(workflow), /^ {4}tags:/m)
  assert.match(workflow, /\n {2}pull_request:\n {4}paths:\n/)
  assert.match(workflow, /\n {2}workflow_dispatch:\n/)
  assert.match(workflow, /java-version: "21"/)
  assert.match(workflow, /"platforms;android-36"/)
  assert.match(workflow, /code=\$\(\(10000 \+ RUN_NUMBER\)\)/)
  assert.match(workflow, /name="1\.1\.\$\{RUN_NUMBER\}"/)
})

test('Android workflow pins the exact permission set of the built APK', async () => {
  const workflow = await readWorkflow()
  // 每個會簽 APK 的 job，都要在簽之前檢查未簽章 APK 的權限；兩個 job 的檢查一字不差
  const signingJobs = parseJobs(workflow).filter(job => job.steps.some(step => /"\$apksigner" sign/.test(step.run ?? '')))
  assert.deepEqual(signingJobs.map(job => job.id), ['sign-release', 'sign-throwaway'])
  const checks = signingJobs.map(job => {
    const check = job.steps.findIndex(step => step.name === 'Check the unsigned APK')
    const sign = job.steps.findIndex(step => /"\$apksigner" sign/.test(step.run ?? ''))
    assert.ok(check >= 0 && check < sign, `${job.id}：要先檢查未簽章 APK 再簽`)
    return job.steps[check].run
  })
  assert.equal(checks[0], checks[1], '兩個簽章 job 的 APK 檢查要一字不差')
  const block = checks[0].match(/expected_permissions="\$\(printf '%s\\n' \\\n([\s\S]*?)\)"/)?.[1]
  assert.ok(block, 'expected_permissions whitelist must exist')
  const permissions = block.split(/\\?\n/).map(line => line.trim()).filter(Boolean)
  assert.deepEqual(permissions, [
    'android.permission.ACCESS_NETWORK_STATE',
    'android.permission.INTERNET',
    'com.mindflow.app.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION'
  ])
  assert.ok(!permissions.includes('android.permission.CAMERA'))
  assert.match(checks[0], /"\$actual_permissions" != "\$expected_permissions"/)
})

test('Android workflow keeps secrets out of logs and PRs away from releases', async () => {
  const workflow = await readWorkflow()

  // Secrets may only be mapped into env vars of the same name, never interpolated into a run script.
  // (YAML comments are not part of the workflow; comment lines inside run: | scripts are, and stay checked.)
  for (const line of withoutYamlComments(workflow).split('\n').filter(text => text.includes('secrets.'))) {
    assert.match(line, /^\s+(ANDROID_[A-Z0-9_]+): \$\{\{ secrets\.\1 \}\}$/, line)
  }
  assert.doesNotMatch(workflow, /set -x|set -o xtrace|bash -x/)
  assert.match(workflow, /::warning title=Throwaway signing key::/)

  assert.match(workflow, /\npermissions:\n {2}contents: read\n/)
  const build = jobBlock(workflow, 'build')
  const release = jobBlock(workflow, 'sign-release')
  const throwaway = jobBlock(workflow, 'sign-throwaway')
  const publish = jobBlock(workflow, 'publish')
  assert.match(build, /permissions:\n {6}contents: read/)
  assert.doesNotMatch(withoutYamlComments(build), /contents: write|gh release|secrets\.|environment:/)
  assert.match(build, /name: mindflow-apk-unsigned\n {10}path: mobile\/android\/app\/build\/outputs\/apk\/release\/app-release-unsigned\.apk\n/)
  assert.match(throwaway, /actions\/upload-artifact@[0-9a-f]{40} # v4\./)
  assert.match(throwaway, /retention-days: 14/)
  assert.match(throwaway, /MindFlow-pr\$\{PR_NUMBER\}-\$\{VERSION_CODE\}/)
  assert.match(release, /retention-days: 14/)

  assert.match(publish, /permissions:\n {6}contents: write/)
  assert.doesNotMatch(publish, /pull_request|refs\/tags|throwaway key (?:build|APK is)/)
  assert.match(publish, /"\$main_sha" != "\$GITHUB_SHA"/, 'latest must keep the stale-run guard')
  assert.match(publish, /gh release upload latest "\$stable" "\$versioned" --clobber/)
  assert.match(publish, /gh release delete-asset latest/)
})

test('一次性金鑰的 APK 進不了大家下載的位置：main 不會用到它，發佈 job 只收 sign-release 的檔', async () => {
  const jobs = parseJobs(await readWorkflow())
  const publish = jobs.find(job => job.id === 'publish')
  assert.deepEqual(publish.needs, ['sign-release'])
  assert.deepEqual(publish.steps.map(step => step.name), ['Compute the APK name', 'Download APK artifact', 'Compare the certificate with the published APK', 'Upload APK to the rolling latest release'])
  // 會寫到發行頁的指令只在最後一步
  for (const job of jobs) {
    for (const step of job.steps.filter(item => item.run && /\bgh (?:release (?:upload|create|edit|delete)|api\b[^\n]*(?:-X|--method))/.test(item.run))) {
      assert.equal(`${job.id}/${step.name}`, 'publish/Upload APK to the rolling latest release')
    }
  }
  // 測試用的檔名跟正式的不一樣，拿錯也看得出來
  const throwaway = jobs.find(job => job.id === 'sign-throwaway')
  assert.match(throwaway.text, /artifact="MindFlow-test-\$\{VERSION_CODE\}"/)
  assert.doesNotMatch(throwaway.text, /artifact="MindFlow-\$\{VERSION_CODE\}"/)
})

// ---------------------------------------------------------------------------
// 第 2 輪外審（2026-10-20）：正式簽章金鑰
// - 必修 1：4 個 ANDROID_* secrets 只放在 environment「release」（部署分支規則只准 main），沒有 repo／org 層的同名值。
// - 必修 2：獨立的簽章 job（新的 runner、environment: release）只下載 build job 的未簽章 APK；不 checkout、
//   不跑 npm／Gradle／專案腳本、不還原快取；build job 不引用任何簽章 secrets。
// - 必修 3：運算式比字串不分大小寫（MAIN、Main 都等於 main；V1 標籤也通過 startsWith），所以另外用不讀
//   secrets 的 bash 步驟做大小寫完全相同的檢查，不對就讓 job 失敗。
// - 應修 5／6：下面的直譯器照官方文件：env／with 沒有 ${{ }} 的就是字串；取不存在的屬性是空字串；
//   if: 沒用到狀態函式時等於 success() && (...)，並模擬失敗、略過、取消。
// - 建議 7：keystore 用完一定刪；每個 action 釘完整 commit SHA。
// 模擬整個 run（4 個 job、每一步）在各種觸發、secrets 狀態與 environment 規則下的結果，不只比對字串。
// ---------------------------------------------------------------------------

// ---- 讀 workflow：只處理本專案用到的 YAML 寫法（兩格縮排、單行 if:、run: | 區塊） ----

// YAML 純量：'單引號'、"雙引號"、或不加引號（後面的「 #」註解不算值）
function yamlScalar(raw) {
  const text = raw.trim()
  if (text.startsWith("'")) {
    assert.ok(text.length >= 2 && text.endsWith("'"), `單引號字串沒有結束：${raw}`)
    return text.slice(1, -1).replace(/''/g, "'")
  }
  if (text.startsWith('"')) {
    assert.ok(text.length >= 2 && text.endsWith('"'), `雙引號字串沒有結束：${raw}`)
    return text.slice(1, -1).replace(/\\(["\\])/g, '$1')
  }
  return text.replace(/\s+#.*$/, '')
}

// 某一行（例如「        env:」）底下、縮排剛好 indent 格的 key: value；整行註解略過
function entriesAfter(text, header, indent) {
  const lines = text.split('\n')
  const at = lines.indexOf(header)
  const entries = {}
  if (at < 0) return entries
  const pad = ' '.repeat(indent)
  for (const line of lines.slice(at + 1)) {
    if (line.startsWith(`${pad}#`)) continue
    const entry = line.match(new RegExp(`^${pad}([A-Za-z_][\\w-]*): ?(.*)$`))
    if (!entry) break
    entries[entry[1]] = entry[2]
  }
  return entries
}

function runOf(stepText) {
  const lines = stepText.split('\n')
  const at = lines.findIndex(line => /^(?: {6}- | {8})run: /.test(line))
  if (at < 0) return undefined
  const inline = lines[at].replace(/^(?: {6}- | {8})run: /, '')
  if (inline !== '|') return inline
  const body = []
  for (const line of lines.slice(at + 1)) {
    if (line.trim() === '') {
      body.push('')
      continue
    }
    if (!line.startsWith(' '.repeat(10))) break
    body.push(line.slice(10))
  }
  return `${body.join('\n').replace(/\n+$/, '')}\n`
}

// 一個 job 裡的步驟：每一步從 6 格縮排的「- 」開始；接在步驟後面的整行註解屬於下一步，先拿掉
function stepsOf(job) {
  return job.split(/\n(?= {6}- )/).slice(1).map(raw => {
    const text = raw.replace(/(?:\n(?: {6}#.*)?)+$/, '')
    const field = key => text.match(new RegExp(`^(?: {6}- | {8})${key}: (.+)$`, 'm'))?.[1]
    const condition = field('if')
    assert.ok(condition === undefined || !/^[>|]/.test(condition), `「${field('name')}」的 if: 要寫成一行`)
    return {
      text,
      name: field('name'),
      id: field('id'),
      if: condition,
      uses: field('uses') === undefined ? undefined : yamlScalar(field('uses')),
      usesLine: field('uses'),
      env: entriesAfter(text, '        env:', 10),
      with: entriesAfter(text, '        with:', 10),
      run: runOf(text)
    }
  })
}

function jobPermissions(text) {
  const inline = text.match(/^ {4}permissions:(.*)$/m)
  if (!inline) return undefined
  const value = inline[1].trim()
  if (value === '{}') return {}
  if (value !== '') return value
  return Object.fromEntries(Object.entries(entriesAfter(text, '    permissions:', 6)).map(([key, raw]) => [key, yamlScalar(raw)]))
}

const parsedJobs = new Map()

function parseJobs(workflow) {
  if (parsedJobs.has(workflow)) return parsedJobs.get(workflow)
  const at = workflow.indexOf('\njobs:\n')
  assert.ok(at >= 0, 'workflow 要有 jobs:')
  const ids = [...workflow.slice(at).matchAll(/^ {2}([a-z][\w-]*):$/gm)].map(match => match[1])
  const jobs = ids.map(id => {
    const text = jobBlock(workflow, id)
    const field = key => text.match(new RegExp(`^ {4}${key}:(.*)$`, 'm'))?.[1].trim()
    const needs = field('needs')
    const environment = field('environment')
    return {
      id,
      text,
      if: field('if') || undefined,
      needs: needs === undefined ? [] : (needs.match(/^\[(.*)\]$/)?.[1] ?? needs).split(',').map(item => item.trim()).filter(Boolean),
      // environment: release 或 environment:\n  name: release
      environment: environment === undefined ? undefined : environment === '' ? entriesAfter(text, '    environment:', 6).name : environment,
      runsOn: field('runs-on'),
      permissions: jobPermissions(text),
      env: entriesAfter(text, '    env:', 6),
      outputs: entriesAfter(text, '    outputs:', 6),
      steps: stepsOf(text)
    }
  })
  parsedJobs.set(workflow, jobs)
  return jobs
}

function workflowEnv(workflow) {
  return entriesAfter(workflow, 'env:', 2)
}

// on: 底下的觸發名稱（支援 on: x、on: [x, y] 與區塊寫法）
function triggersOf(text) {
  const inline = text.match(/^on: *(\S.*)$/m)
  if (inline) return (inline[1].match(/^\[(.*)\]$/)?.[1] ?? inline[1]).split(',').map(item => item.trim()).filter(Boolean)
  const at = text.split('\n').indexOf('on:')
  assert.ok(at >= 0, 'workflow 要有 on:')
  const names = []
  for (const line of text.split('\n').slice(at + 1)) {
    if (line.trim() === '' || /^\s*#/.test(line)) continue
    if (!line.startsWith(' ')) break
    const key = line.match(/^ {2}([a-z_]+):/)
    if (key) names.push(key[1])
  }
  return names
}

// ---- GitHub Actions 運算式（官方文件：Expressions、Contexts） ----
// - 字串比較不分大小寫；型別不同時轉成數字再比（null 與 '' 都是 0，不是數字的字串是 NaN）
// - && 與 || 回傳運算元本身；false、0、''、null 當作 false
// - 取不存在的屬性得到空字串（不是 null）
// - 支援 ! == != && ||、括號、屬性存取、startsWith／endsWith／contains 與 success／failure／cancelled／always
// 遇到不支援的語法或不認得的 context 直接丟錯，不默默算錯。
const EXPRESSION_TOKEN = /\s*(?:('(?:[^']|'')*')|(&&|\|\||==|!=|[!().,])|([A-Za-z_][\w-]*)|(\d+(?:\.\d+)?))/y
const STATUS_FUNCTIONS = new Set(['success', 'failure', 'cancelled', 'always'])
const CONTEXT_NAMES = new Set(['github', 'env', 'vars', 'job', 'jobs', 'steps', 'runner', 'secrets', 'strategy', 'matrix', 'needs', 'inputs'])

function tokenize(text) {
  const tokens = []
  EXPRESSION_TOKEN.lastIndex = 0
  while (!/^\s*$/.test(text.slice(EXPRESSION_TOKEN.lastIndex))) {
    const at = EXPRESSION_TOKEN.lastIndex
    const match = EXPRESSION_TOKEN.exec(text)
    if (!match) throw new Error(`運算式在第 ${at} 個字元看不懂：${text}`)
    if (match[1] !== undefined) tokens.push({ kind: 'value', value: match[1].slice(1, -1).replace(/''/g, "'") })
    else if (match[2] !== undefined) tokens.push({ kind: 'op', value: match[2] })
    else if (match[3] !== undefined) tokens.push({ kind: 'name', value: match[3] })
    else tokens.push({ kind: 'value', value: Number(match[4]) })
  }
  return tokens
}

const truthy = value => !(value === false || value === null || value === '' || value === 0 || Number.isNaN(value))

function toNumber(value) {
  if (value === null) return 0
  if (typeof value === 'boolean') return value ? 1 : 0
  if (typeof value === 'number') return value
  if (typeof value === 'string') return value === '' ? 0 : Number(value)
  return NaN
}

function looseEquals(left, right) {
  if (typeof left === 'string' && typeof right === 'string') return left.toLowerCase() === right.toLowerCase()
  if (typeof left === typeof right && left !== null && right !== null) return left === right
  return toNumber(left) === toNumber(right)
}

function callFunction(name, args, source, status) {
  const lower = name.toLowerCase()
  if (STATUS_FUNCTIONS.has(lower)) {
    if (args.length > 0) throw new Error(`${name}() 不接參數：${source}`)
    if (lower === 'always') return true
    if (status === undefined) throw new Error(`${name}() 只能用在 if:：${source}`)
    return status[lower]
  }
  const text = value => (value === null ? '' : String(value)).toLowerCase()
  switch (lower) {
    case 'startswith':
      return text(args[0]).startsWith(text(args[1]))
    case 'endswith':
      return text(args[0]).endsWith(text(args[1]))
    case 'contains':
      return text(args[0]).includes(text(args[1]))
    default:
      throw new Error(`直譯器不支援 ${name}()：${source}`)
  }
}

function evaluateExpression(source, context, status) {
  const tokens = tokenize(source)
  let at = 0
  const isOp = value => tokens[at]?.kind === 'op' && tokens[at].value === value
  const expect = value => {
    if (!isOp(value)) throw new Error(`運算式少了 ${value}：${source}`)
    at++
  }
  const or = () => {
    let value = and()
    while (isOp('||')) {
      at++
      const right = and()
      value = truthy(value) ? value : right
    }
    return value
  }
  const and = () => {
    let value = equality()
    while (isOp('&&')) {
      at++
      const right = equality()
      value = truthy(value) ? right : value
    }
    return value
  }
  const equality = () => {
    let value = unary()
    while (isOp('==') || isOp('!=')) {
      const negate = tokens[at++].value === '!='
      const equal = looseEquals(value, unary())
      value = negate ? !equal : equal
    }
    return value
  }
  const unary = () => {
    if (!isOp('!')) return primary()
    at++
    return !truthy(unary())
  }
  const primary = () => {
    const token = tokens[at++]
    if (!token) throw new Error(`運算式不完整：${source}`)
    if (token.kind === 'value') return token.value
    if (token.kind === 'op' && token.value === '(') {
      const value = or()
      expect(')')
      return value
    }
    if (token.kind !== 'name') throw new Error(`運算式不支援 ${token.value}：${source}`)
    if (token.value === 'true' || token.value === 'false') return token.value === 'true'
    if (token.value === 'null') return null
    if (isOp('(')) {
      at++
      const args = []
      if (!isOp(')')) {
        args.push(or())
        while (isOp(',')) {
          at++
          args.push(or())
        }
      }
      expect(')')
      return callFunction(token.value, args, source, status)
    }
    if (!CONTEXT_NAMES.has(token.value) || !Object.hasOwn(context, token.value)) throw new Error(`不認得的 context ${token.value}：${source}`)
    let value = context[token.value]
    while (isOp('.')) {
      at++
      const property = tokens[at++]
      if (property?.kind !== 'name') throw new Error(`屬性名稱有誤：${source}`)
      // 官方文件（Contexts）：取不存在的屬性會得到空字串
      value = value !== null && typeof value === 'object' && Object.hasOwn(value, property.value) ? value[property.value] : ''
    }
    return value
  }
  const value = or()
  if (at !== tokens.length) throw new Error(`運算式後面有多餘的內容：${source}`)
  return value
}

function stringify(value, source) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number' || typeof value === 'string') return String(value)
  throw new Error(`運算式的結果是物件，不能直接當字串：${source}`)
}

// env:、with:、outputs: 的值：只有 ${{ }} 裡面是運算式，其餘照字面（Workflow syntax：env 的值是字串）
function interpolate(raw, context) {
  const text = yamlScalar(raw)
  let out = ''
  let at = 0
  for (;;) {
    const start = text.indexOf('${{', at)
    if (start < 0) return out + text.slice(at)
    const end = text.indexOf('}}', start)
    if (end < 0) throw new Error(`\${{ 沒有結束：${raw}`)
    out += text.slice(at, start) + stringify(evaluateExpression(text.slice(start + 3, end), context), raw)
    at = end + 2
  }
}

// if: 一律當運算式，可以整個包在 ${{ }} 裡（以 ! 開頭時一定要包，否則 YAML 會當成標籤）；
// 沒用到 success／failure／cancelled／always 時，GitHub 會自動加上 success() &&（官方文件：Expressions）
function evaluateIf(raw, context, status) {
  assert.ok(status && typeof status.success === 'boolean', '求 if: 要給狀態（前面的步驟或 job 成功、失敗、取消）')
  let source = yamlScalar(raw).trim()
  const wrapped = source.match(/^\$\{\{([\s\S]*)\}\}$/)
  if (wrapped) source = wrapped[1]
  else if (source.includes('${{')) throw new Error(`if: 要嘛整個包在 \${{ }} 裡，要嘛完全不包：${raw}`)
  else if (source.startsWith('!')) throw new Error(`if: 以 ! 開頭時要包在 \${{ }} 裡：${raw}`)
  const tokens = tokenize(source)
  const usesStatus = tokens.some((token, index) => token.kind === 'name' && STATUS_FUNCTIONS.has(token.value.toLowerCase()) && tokens[index + 1]?.kind === 'op' && tokens[index + 1].value === '(')
  const value = truthy(evaluateExpression(source, context, status))
  return usesStatus ? value : status.success && value
}

// ---- guard 用到的 bash 子集 ----
// [[ A op B ]]（op 是 == != =），[[ ]] 之間用 || 或 &&（同優先、由左到右），[[ ]] 裡 && 比 || 先。
// 右邊加引號的部分照字面比，沒加引號的 * 與 ? 是萬用字元；比較分大小寫（bash 預設沒開 nocasematch）。
// 變數支援 $X、${X}、${X,,}（轉小寫）、${X^^}（轉大寫）。其他語法（-z、=~、!、括號、[...]、shopt）一律丟錯。
const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')

function bashTokens(source, env) {
  if (/\bshopt\b|nocasematch/.test(source)) throw new Error(`bash 檢查不支援 shopt：${source}`)
  const tokens = []
  let i = 0
  const lookup = name => {
    if (!Object.hasOwn(env, name)) throw new Error(`bash 檢查用到沒設定的變數 ${name}：${source}`)
    return env[name]
  }
  const variable = () => {
    if (source[i + 1] === '{') {
      const end = source.indexOf('}', i)
      const inner = source.slice(i + 2, end)
      const match = end > 0 && inner.match(/^([A-Za-z_]\w*)(,,|\^\^)?$/)
      if (!match) throw new Error(`bash 檢查不支援 \${${inner}}：${source}`)
      i = end + 1
      const value = lookup(match[1])
      return match[2] === ',,' ? value.toLowerCase() : match[2] === '^^' ? value.toUpperCase() : value
    }
    const name = source.slice(i + 1).match(/^[A-Za-z_]\w*/)?.[0]
    if (!name) throw new Error(`bash 檢查看不懂 $：${source}`)
    i += 1 + name.length
    return lookup(name)
  }
  const WORD_CHAR = /[A-Za-z0-9_/.*?:@+-]/
  while (i < source.length) {
    if (/\s/.test(source[i])) {
      i++
      continue
    }
    const two = source.slice(i, i + 2)
    const separated = offset => i + offset >= source.length || /\s/.test(source[i + offset])
    if (['[[', ']]', '&&', '||', '==', '!='].includes(two) && separated(2)) {
      tokens.push({ op: two })
      i += 2
      continue
    }
    if (source[i] === '=' && separated(1)) {
      tokens.push({ op: '==' })
      i++
      continue
    }
    const segments = []
    while (i < source.length && !/\s/.test(source[i])) {
      if (source[i] === '"') {
        i++
        let text = ''
        while (source[i] !== '"') {
          if (i >= source.length) throw new Error(`雙引號沒有結束：${source}`)
          if (source[i] === '\\') {
            text += source[i + 1]
            i += 2
          } else if (source[i] === '$') {
            text += variable()
          } else if (source[i] === '`') {
            throw new Error(`bash 檢查不支援反引號：${source}`)
          } else {
            text += source[i++]
          }
        }
        i++
        segments.push({ text, quoted: true })
      } else if (source[i] === "'") {
        const end = source.indexOf("'", i + 1)
        if (end < 0) throw new Error(`單引號沒有結束：${source}`)
        segments.push({ text: source.slice(i + 1, end), quoted: true })
        i = end + 1
      } else if (source[i] === '$') {
        segments.push({ text: variable(), quoted: false })
      } else if (WORD_CHAR.test(source[i])) {
        let text = ''
        while (i < source.length && WORD_CHAR.test(source[i])) text += source[i++]
        segments.push({ text, quoted: false })
      } else {
        throw new Error(`bash 檢查不支援「${source[i]}」：${source}`)
      }
    }
    tokens.push({ word: segments })
  }
  return tokens
}

function bashCondition(source, env) {
  const tokens = bashTokens(source, env)
  let at = 0
  const isOp = op => tokens[at]?.op === op
  const word = () => {
    const token = tokens[at++]
    if (!token?.word) throw new Error(`bash 檢查這裡應該是一個字：${source}`)
    if (token.word.some(segment => !segment.quoted && /^-/.test(segment.text))) throw new Error(`bash 檢查不支援 ${segmentText(token.word)}：${source}`)
    return token.word
  }
  const segmentText = segments => segments.map(segment => segment.text).join('')
  const compare = () => {
    const left = segmentText(word())
    const op = tokens[at++]?.op
    if (op !== '==' && op !== '!=') throw new Error(`bash 檢查只支援 == 與 !=：${source}`)
    const right = word()
    const pattern = right.map(segment => (segment.quoted ? escapeRegExp(segment.text) : [...segment.text].map(char => (char === '*' ? '.*' : char === '?' ? '.' : escapeRegExp(char))).join(''))).join('')
    return new RegExp(`^${pattern}$`, 's').test(left) === (op === '==')
  }
  const andTest = () => {
    let value = compare()
    while (isOp('&&')) {
      at++
      const right = compare()
      value = value && right
    }
    return value
  }
  const orTest = () => {
    let value = andTest()
    while (isOp('||')) {
      at++
      const right = andTest()
      value = value || right
    }
    return value
  }
  const bracket = () => {
    if (!isOp('[[')) throw new Error(`bash 檢查要用 [[ ]]：${source}`)
    at++
    const value = orTest()
    if (!isOp(']]')) throw new Error(`bash 檢查少了 ]]：${source}`)
    at++
    return value
  }
  let value = bracket()
  while (isOp('||') || isOp('&&')) {
    const op = tokens[at++].op
    const right = bracket()
    value = op === '||' ? value || right : value && right
  }
  if (at !== tokens.length) throw new Error(`bash 檢查後面有看不懂的內容：${source}`)
  return value
}

// run 腳本開頭（set -euo pipefail 之後）的「if [[ ... ]]; then echo "::error ..."; exit 1; fi」
function leadingGuard(script) {
  const lines = script.split('\n').map(line => line.trim()).filter(line => line !== '' && !line.startsWith('#'))
  const at = lines[0] === 'set -euo pipefail' ? 1 : 0
  const head = lines[at]?.match(/^if (\[\[.*\]\]); then$/)
  if (!head) return null
  const end = lines.indexOf('fi', at)
  assert.ok(end > at, `if 沒有對應的 fi：${script}`)
  const body = lines.slice(at + 1, end)
  if (!body.includes('exit 1')) return null
  for (const line of body) assert.ok(line === 'exit 1' || /^echo "::error title=[^:]+::.*"$/.test(line), `檢查區塊裡只能有 echo "::error ..." 與 exit 1：${line}`)
  return { condition: head[1], rest: lines.slice(end + 1) }
}

// ---- 觸發情境 ----
const RUN_NUMBER = 57
const CODE = String(10000 + RUN_NUMBER)

// 只有這兩種情況可以用正式金鑰
const TRUSTED_TRIGGERS = [
  { event_name: 'push', ref: 'refs/heads/main' },
  { event_name: 'workflow_dispatch', ref: 'refs/heads/main' }
]
// 其他情況一律拋棄式金鑰；ref 照 GitHub 對各事件的定義（pull_request 是 refs/pull/<編號>/merge）
const UNTRUSTED_TRIGGERS = [
  { event_name: 'pull_request', ref: 'refs/pull/7/merge', base_ref: 'main', head_ref: 'feature', pr: 7 },
  { event_name: 'pull_request', ref: 'refs/pull/8/merge', base_ref: 'main', head_ref: 'main', pr: 8, fork: true },
  { event_name: 'push', ref: 'refs/heads/feature' },
  { event_name: 'workflow_dispatch', ref: 'refs/heads/feature' },
  { event_name: 'push', ref: 'refs/tags/v1.2.0' },
  { event_name: 'workflow_dispatch', ref: 'refs/tags/v1.2.0' },
  // 運算式比字串不分大小寫：這三種會通過 if:，要靠 environment 規則與 bash 檢查擋
  { event_name: 'workflow_dispatch', ref: 'refs/heads/MAIN' },
  { event_name: 'push', ref: 'refs/heads/Main' },
  { event_name: 'workflow_dispatch', ref: 'refs/tags/V1.2.0' },
  { event_name: 'push', ref: 'refs/heads/main-backup' },
  { event_name: 'push', ref: 'refs/heads/feature/refs/heads/main' },
  // 不在 on: 裡（另有測試擋），但就算有人加上去也拿不到金鑰：這幾種事件的 ref 都是預設分支
  { event_name: 'pull_request_target', ref: 'refs/heads/main', base_ref: 'main', head_ref: 'feature', pr: 9 },
  { event_name: 'workflow_run', ref: 'refs/heads/main' },
  { event_name: 'schedule', ref: 'refs/heads/main' },
  { event_name: 'merge_group', ref: 'refs/heads/gh-readonly-queue/main/pr-7-0123abc' }
]
const ALL_TRIGGERS = [...TRUSTED_TRIGGERS, ...UNTRUSTED_TRIGGERS]
const describeTrigger = trigger => `${trigger.event_name} ${trigger.ref}${trigger.fork ? '（fork）' : ''}${trigger.head_ref ? `（來源分支 ${trigger.head_ref}）` : ''}`
const isPushOrManual = trigger => trigger.event_name === 'push' || trigger.event_name === 'workflow_dispatch'
const exactMain = trigger => isPushOrManual(trigger) && trigger.ref === 'refs/heads/main'
const otherCaseMain = trigger => isPushOrManual(trigger) && trigger.ref !== 'refs/heads/main' && trigger.ref.toLowerCase() === 'refs/heads/main'

function contextFor(trigger, { needs = {}, steps = {}, secrets = {} } = {}) {
  const github = {
    event_name: trigger.event_name,
    ref: trigger.ref,
    ref_name: trigger.ref.replace(/^refs\/(?:heads|tags)\//, '').replace(/^refs\/pull\//, ''),
    ref_type: trigger.ref.startsWith('refs/tags/') ? 'tag' : 'branch',
    base_ref: trigger.base_ref ?? '',
    head_ref: trigger.head_ref ?? '',
    run_number: RUN_NUMBER,
    repository: 'jason4233/mindflow',
    token: 'fake-github-token',
    event: trigger.pr === undefined ? {} : { pull_request: { number: trigger.pr } }
  }
  return { github, needs, steps, secrets, env: {}, vars: {}, inputs: {}, job: {}, jobs: {}, runner: { temp: '/home/runner/work/_temp', os: 'Linux' }, strategy: {}, matrix: {} }
}

// ---- 模擬整個 run ----
// 假的 secrets（沒有、也不需要真的金鑰）。valid：4 個值都對；invalid：都有設，但打不開 keystore；missing：沒設。
const SIGNING_SECRETS = ['ANDROID_KEYSTORE_BASE64', 'ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS', 'ANDROID_KEY_PASSWORD']
const SECRET_VALUES = {
  valid: Object.fromEntries(SIGNING_SECRETS.map(name => [name, `valid:fake-${name.toLowerCase()}`])),
  invalid: Object.fromEntries(SIGNING_SECRETS.map(name => [name, `invalid:fake-${name.toLowerCase()}`])),
  missing: {},
  none: {}
}
const SIGN_STEP = 'sign-release/Sign with the release key'

// environment「release」的部署分支規則只有一條 Branch：main。規則比對分不分大小寫，官方文件沒寫（待實測），兩種都模擬。
function environmentAllows(ref, envRule) {
  return envRule === 'casefold' ? ref.toLowerCase() === 'refs/heads/main' : ref === 'refs/heads/main'
}

function versionOutputs(script, env, trigger) {
  assert.match(script, /code=\$\(\(10000 \+ RUN_NUMBER\)\)/)
  const code = String(10000 + Number(env.RUN_NUMBER))
  const outputs = { code }
  if (/^name="1\.1\.\$\{RUN_NUMBER\}"$/m.test(script)) {
    const pr = trigger.event_name === 'pull_request' && /name="\$\{name\}-pr\$\{PR_NUMBER\}"/.test(script)
    outputs.name = `1.1.${env.RUN_NUMBER}${pr ? `-pr${env.PR_NUMBER}` : ''}`
  }
  if (/^echo "artifact=MindFlow-\$code" >> "\$GITHUB_OUTPUT"$/m.test(script)) outputs.artifact = `MindFlow-${code}`
  return outputs
}

// 一步的效果：依步驟內容辨認（不認得的步驟在 build 以外一律丟錯）
function executeStep({ job, step, env, inputs, trigger, run, state }) {
  if (step.uses !== undefined) {
    const action = step.uses.replace(/@.*$/, '')
    if (action === 'actions/download-artifact') {
      const artifact = run.artifacts.find(item => item.name === inputs.name)
      if (!artifact) return { ok: false }
      state.apk = artifact.kind
      return { ok: true }
    }
    if (action === 'actions/upload-artifact') {
      // 同一個 run 裡 artifact 名稱不能重複（v4 起）；沒有檔案時 if-no-files-found: error 會失敗
      if (!inputs.name || state.apk === null || run.artifacts.some(item => item.name === inputs.name)) return { ok: false }
      run.artifacts.push({ name: inputs.name, kind: state.apk, job: job.id })
      return { ok: true }
    }
    return { ok: true }
  }
  const script = step.run
  assert.ok(script !== undefined, `「${step.name}」沒有 uses: 也沒有 run:`)
  if (/\bshopt\b/.test(script)) throw new Error(`模擬器不支援 shopt：${step.name}`)
  const guard = leadingGuard(script)
  if (guard) {
    if (bashCondition(guard.condition, { GITHUB_REF: trigger.ref, GITHUB_EVENT_NAME: trigger.event_name })) return { ok: false, refused: 'guard' }
    if (guard.rest.length === 0) return { ok: true }
  }
  if (/\bgradlew\b[^\n]*\bassembleRelease\b/.test(script)) {
    const gradleSigns = ['MINDFLOW_KEYSTORE_PATH', 'MINDFLOW_KEYSTORE_PASSWORD', 'MINDFLOW_KEY_ALIAS', 'MINDFLOW_KEY_PASSWORD'].every(name => env[name])
    state.apk = gradleSigns ? 'release' : 'unsigned'
    return { ok: true }
  }
  if (/"\$apksigner" sign/.test(script)) {
    if (state.apk === null) return { ok: false }
    if (/--ks-pass env:/.test(script)) {
      const values = SIGNING_SECRETS.map(name => env[name] ?? '')
      if (values.some(value => value === '')) {
        // 少一個就要停（exit 1），不能放過；真的執行這段腳本的測試在 android-release-signature.test.mjs
        const branch = script.match(/if \(\( \$\{#missing\[@\]\} > 0 \)\); then\n([\s\S]*?)\nfi\n/)?.[1] ?? ''
        return { ok: !/^ *exit 1$/m.test(branch) }
      }
      run.keystore.push(`${job.id}:written`)
      if (/^trap 'rm -f "\$keystore"' EXIT$/m.test(script)) run.keystore.push(`${job.id}:trap`)
      if (!values.every(value => value.startsWith('valid:'))) return { ok: false }
      state.apk = 'release'
      return { ok: true }
    }
    if (/--ks-pass pass:android/.test(script)) {
      state.apk = 'throwaway'
      if (script.includes('::warning title=Throwaway signing key::')) run.warnings.push(`${job.id}:Throwaway signing key`)
      const outputs = {}
      if (/artifact="MindFlow-pr\$\{PR_NUMBER\}-\$\{VERSION_CODE\}"/.test(script) && /artifact="MindFlow-test-\$\{VERSION_CODE\}"/.test(script)) {
        outputs.artifact = trigger.event_name === 'pull_request' ? `MindFlow-pr${env.PR_NUMBER}-${env.VERSION_CODE}` : `MindFlow-test-${env.VERSION_CODE}`
      }
      return { ok: true, outputs }
    }
    throw new Error(`模擬器不認得「${step.name}」的簽章方式`)
  }
  if (/dump badging/.test(script)) {
    if (state.apk === null) return { ok: false }
    return { ok: true, outputs: versionOutputs(script, env, trigger) }
  }
  if (/^certificate\(\) \{$/m.test(script)) {
    if (state.apk === null || !env.VERSION_CODE) return { ok: false }
    return { ok: true, outputs: { offer: 'false' } }
  }
  if (/gh release upload latest/.test(script)) {
    if (state.apk === null || !env.VERSION_CODE) return { ok: false }
    run.latest.push(state.apk)
    return { ok: true }
  }
  if (/^rm -f "\$RUNNER_TEMP\/mindflow-release\.keystore"$/m.test(script)) {
    run.keystore.push(`${job.id}:cleanup`)
    return { ok: true }
  }
  if (/code=\$\(\(10000 \+ RUN_NUMBER\)\)/.test(script)) return { ok: true, outputs: versionOutputs(script, env, trigger) }
  if (job.id === 'build') return { ok: true } // sdkmanager、npm ci、npm test、npm run sync
  throw new Error(`模擬器不認得 ${job.id} 的「${step.name}」這一步`)
}

// 照 needs 的順序跑每個 job：job 的 if:（沒有狀態函式時要所有上游 job 成功）、environment 的部署分支規則、
// 每一步的 if:（前面有步驟失敗時 success() 是 false）、always() 的清理、取消。
// 記錄：哪一步讀到簽章 secrets、上傳了哪些 artifact（什麼簽章）、發佈到標籤 Release／latest 的內容、keystore 的寫入與刪除。
function simulateRun(workflow, trigger, { secrets = 'valid', repoSecrets = 'none', envRule = 'exact', failStep, cancelAfter } = {}) {
  const jobs = parseJobs(workflow)
  const byId = Object.fromEntries(jobs.map(job => [job.id, job]))
  const run = { jobs: {}, artifacts: [], secretSteps: [], keyReached: [], latest: [], warnings: [], keystore: [] }
  const ancestorsOf = id => {
    const seen = new Set()
    const visit = current => {
      for (const need of byId[current].needs) {
        if (!seen.has(need)) {
          seen.add(need)
          visit(need)
        }
      }
    }
    visit(id)
    return [...seen]
  }
  const topEnv = workflowEnv(workflow)
  let cancelled = false
  for (const job of jobs) {
    for (const need of job.needs) assert.ok(run.jobs[need], `${job.id} 的 needs: ${need} 要是寫在前面的 job`)
    const ancestors = ancestorsOf(job.id)
    const jobStatus = { success: !cancelled && ancestors.every(id => run.jobs[id].result === 'success'), failure: ancestors.some(id => run.jobs[id].result === 'failure'), cancelled }
    const needs = Object.fromEntries(job.needs.map(id => [id, { result: run.jobs[id].result, outputs: run.jobs[id].outputs }]))
    const record = { result: 'skipped', outputs: {}, steps: [] }
    run.jobs[job.id] = record
    const runsJob = job.if === undefined ? jobStatus.success : evaluateIf(job.if, contextFor(trigger, { needs }), jobStatus)
    if (!runsJob) continue
    // fork 的 PR 拿不到任何 secrets；repoSecrets 模擬「repo 層也設了同名的值」這種錯誤設定
    let available = trigger.fork ? {} : { ...SECRET_VALUES[repoSecrets] }
    if (job.environment !== undefined) {
      // environment 名稱不分大小寫；不存在的名稱 GitHub 會自動建立，沒有規則也沒有 secrets
      if (interpolate(job.environment, contextFor(trigger, { needs })).toLowerCase() === 'release') {
        if (!environmentAllows(trigger.ref, envRule)) {
          record.result = 'failure'
          record.refused = 'environment'
          if (cancelAfter === job.id) cancelled = true
          continue
        }
        // 同名時 environment 的值優先
        if (!trigger.fork) available = { ...available, ...SECRET_VALUES[secrets] }
      }
    }
    const steps = {}
    const state = { apk: null, failed: false }
    for (const step of job.steps) {
      const stepStatus = { success: !cancelled && !state.failed, failure: state.failed, cancelled }
      const context = contextFor(trigger, { needs, steps, secrets: available })
      const entry = { name: step.name, outcome: 'skipped' }
      record.steps.push(entry)
      if (step.id) steps[step.id] = { outputs: {}, outcome: 'skipped', conclusion: 'skipped' }
      if (!(step.if === undefined ? stepStatus.success : evaluateIf(step.if, context, stepStatus))) continue
      const rawEnv = { ...topEnv, ...job.env, ...step.env }
      const env = Object.fromEntries(Object.entries(rawEnv).map(([key, raw]) => [key, interpolate(raw, context)]))
      const inputs = Object.fromEntries(Object.entries(step.with).map(([key, raw]) => [key, interpolate(raw, context)]))
      const referenced = [...`${Object.values(rawEnv).join('\n')}\n${step.text}`.matchAll(/\bsecrets\.([A-Za-z_]\w*)/g)].map(match => match[1])
      if (referenced.length > 0) {
        run.secretSteps.push(`${job.id}/${step.name}`)
        if (referenced.some(name => available[name])) run.keyReached.push(`${job.id}/${step.name}`)
      }
      const outcome = failStep === `${job.id}/${step.name}` ? { ok: false } : executeStep({ job, step, env, inputs, trigger, run, state })
      entry.outcome = outcome.ok ? 'success' : 'failure'
      if (outcome.refused) record.refused = outcome.refused
      if (step.id) steps[step.id] = { outputs: outcome.outputs ?? {}, outcome: entry.outcome, conclusion: entry.outcome }
      if (!outcome.ok) state.failed = true
    }
    record.result = state.failed ? 'failure' : 'success'
    // job 的輸出一律是字串：步驟沒跑或沒輸出時是空字串
    record.outputs = Object.fromEntries(Object.entries(job.outputs).map(([key, raw]) => [key, interpolate(raw, contextFor(trigger, { needs, steps }))]))
    if (cancelAfter === job.id) cancelled = true
  }
  return run
}

const jobResults = run => Object.fromEntries(Object.entries(run.jobs).map(([id, job]) => [id, job.result]))
const signedArtifacts = run => run.artifacts.filter(item => item.kind !== 'unsigned').map(item => `${item.name}:${item.kind}`)

// 寫過 keystore 的 job，之後一定有 trap 與 always() 的清理步驟刪掉它
function assertKeystoreDeleted(run, label) {
  run.keystore.forEach((event, index) => {
    if (!event.endsWith(':written')) return
    const job = event.slice(0, -':written'.length)
    const later = run.keystore.slice(index + 1)
    assert.ok(later.includes(`${job}:trap`), `${label}：簽章步驟結束時 trap 要刪 keystore`)
    assert.ok(later.includes(`${job}:cleanup`), `${label}：最後的清理步驟要刪 keystore`)
  })
}

// 每種觸發 × secrets 狀態的預期結果（規格表）
function expectedRun(trigger, secrets, repoSecrets) {
  const jobs = (signRelease, signThrowaway, publish) => ({ build: 'success', 'sign-release': signRelease, 'sign-throwaway': signThrowaway, publish })
  if (exactMain(trigger)) {
    // environment 沒設時，repo 層同名的值會被拿來用（所以文件要求 repo／org 層不能有同名 secrets）
    const effective = secrets !== 'missing' ? secrets : repoSecrets === 'valid' ? 'valid' : 'missing'
    if (effective === 'valid') return { jobs: jobs('success', 'skipped', 'success'), secretSteps: [SIGN_STEP], keyReached: [SIGN_STEP], signed: [`MindFlow-${CODE}:release`], latest: ['release'] }
    // 沒設好就停：不簽、不發，也不退回一次性金鑰
    return { jobs: jobs('failure', 'skipped', 'skipped'), secretSteps: [SIGN_STEP], keyReached: effective === 'missing' ? [] : [SIGN_STEP], signed: [], latest: [] }
  }
  if (otherCaseMain(trigger)) return { jobs: jobs('failure', 'skipped', 'skipped'), secretSteps: [], keyReached: [], signed: [], latest: [] }
  const artifact = trigger.event_name === 'pull_request' ? `MindFlow-pr${trigger.pr}-${CODE}` : `MindFlow-test-${CODE}`
  return { jobs: jobs('skipped', 'success', 'skipped'), secretSteps: [], keyReached: [], signed: [`${artifact}:throwaway`], latest: [] }
}

test('應修 5／6：運算式直譯器照官方文件自我驗證（env 純文字、沒設的輸出是空字串、隱含的 success()）', () => {
  const context = contextFor(TRUSTED_TRIGGERS[0], {
    steps: { skipped: { outputs: {}, outcome: 'skipped', conclusion: 'skipped' } },
    needs: { 'sign-release': { result: 'skipped', outputs: {} } }
  })
  const expressions = [
    ["github.ref == 'refs/heads/main'", true],
    ["github.ref == 'REFS/HEADS/MAIN'", true], // 字串比較不分大小寫：分支叫 MAIN 也會通過 if:
    ["github.ref != 'refs/heads/main'", false],
    ["github.event_name == 'push' && 'main' || 'other'", 'main'], // && 與 || 回傳運算元
    ["github.event_name == 'pull_request' && 'main' || 'other'", 'other'],
    ['!true == false', true], // ! 比 == 先算
    ['steps.skipped.outputs.mode', ''], // 取不存在的屬性是空字串，不是 null
    ['needs.sign-release.outputs.mode', ''],
    ['github.event.pull_request.number', ''],
    ["steps.skipped.outputs.mode || 'throwaway'", 'throwaway'],
    ["steps.skipped.outputs.mode != 'release'", true],
    ["steps.skipped.outputs.mode == ''", true],
    ["needs.sign-release.outputs.mode == 'release' && 'release' || 'throwaway'", 'throwaway'],
    ["needs.sign-release.result == 'skipped'", true],
    ["null == ''", true], // 型別不同時轉成數字：null 與 '' 都是 0
    ["'release' == 0", false], // 不是數字的字串是 NaN，跟什麼都不相等
    ["startsWith(github.ref, 'REFS/heads/')", true], // startsWith 不分大小寫
    ["startsWith('refs/tags/V1.2.0', 'refs/tags/v')", true], // 所以大寫 V 的標籤也會通過
    ["startsWith(github.ref, 'refs/tags/v')", false],
    ["contains(github.ref, 'main') && endsWith(github.ref, '/main')", true],
    ['github.run_number', RUN_NUMBER]
  ]
  for (const [expression, expected] of expressions) {
    assert.equal(evaluateExpression(expression, context), expected, expression)
  }
  for (const expression of ["github.ref < 'x'", "format('{0}', github.ref)", "githb.ref == 'refs/heads/main'", "github.ref == 'refs/heads/main' extra", 'success()', 'github.ref[0]']) {
    assert.throws(() => evaluateExpression(expression, context), Error, expression)
  }

  // env／with 的值：沒有 ${{ }} 的部分就是字串本身（應修 5）
  const values = [
    ["github.ref == 'refs/heads/main'", "github.ref == 'refs/heads/main'"],
    ["steps.skipped.outputs.mode || 'throwaway'", "steps.skipped.outputs.mode || 'throwaway'"],
    ['mindflow-apk-unsigned', 'mindflow-apk-unsigned'],
    ['14', '14'],
    ['${{ steps.skipped.outputs.mode }}', ''],
    ["${{ steps.skipped.outputs.mode || 'throwaway' }}", 'throwaway'],
    ["${{ needs.sign-release.outputs.mode == 'release' && 'release' || 'throwaway' }}", 'throwaway'],
    ['MindFlow-${{ github.run_number }}', `MindFlow-${RUN_NUMBER}`],
    ['${{ github.run_number }}', String(RUN_NUMBER)],
    ["${{ github.ref == 'refs/heads/main' }}", 'true'],
    ["'${{ github.event_name }}'", 'push'], // YAML 單引號字串
    ['${{ runner.temp }}/unsigned # 註解', '/home/runner/work/_temp/unsigned']
  ]
  for (const [raw, expected] of values) {
    assert.equal(interpolate(raw, context), expected, raw)
  }

  // if:：沒用到狀態函式時等於 success() && (...)（應修 6）
  const ok = { success: true, failure: false, cancelled: false }
  const failedBefore = { success: false, failure: true, cancelled: false }
  const cancelledRun = { success: false, failure: false, cancelled: true }
  const conditions = [
    ["github.ref == 'refs/heads/main'", ok, true],
    ["github.ref == 'refs/heads/main'", failedBefore, false],
    ["github.ref == 'refs/heads/main'", cancelledRun, false],
    ["${{ github.ref == 'refs/heads/main' }}", failedBefore, false],
    ["${{ !cancelled() && github.ref == 'refs/heads/main' }}", failedBefore, true],
    ["${{ !cancelled() && github.ref == 'refs/heads/main' }}", cancelledRun, false],
    ['always()', failedBefore, true],
    ['always()', cancelledRun, true],
    ['failure()', failedBefore, true],
    ['failure()', ok, false],
    ["success() || github.ref == 'refs/heads/main'", failedBefore, true], // 有狀態函式就不再自動加 success()
    ["steps.skipped.outputs.mode == 'release'", ok, false]
  ]
  for (const [raw, status, expected] of conditions) {
    assert.equal(evaluateIf(raw, context, status), expected, `${raw}（${JSON.stringify(status)}）`)
  }
  assert.throws(() => evaluateIf("${{ github.ref }} == 'refs/heads/main'", context, ok), Error, '只包一半')
  assert.throws(() => evaluateIf('!cancelled()', context, ok), Error, '! 開頭沒包')
  assert.throws(() => evaluateIf('always()', context), Error, '沒給狀態')
})

test('必修 3：bash 檢查只認大小寫完全相同的 main，運算式的 if: 只負責先過濾', async () => {
  // 先驗證 bash 子集本身
  const env = { GITHUB_REF: 'refs/heads/MAIN', GITHUB_EVENT_NAME: 'workflow_dispatch', A: 'x', B: 'n', C: 'n' }
  const samples = [
    ['[[ "$GITHUB_REF" != "refs/heads/main" ]]', true], // [[ ]] 的比較分大小寫
    ['[[ "${GITHUB_REF,,}" != "refs/heads/main" ]]', false], // ,, 先轉小寫就分不出來了
    ['[[ "$GITHUB_REF" == refs/heads/* ]]', true], // 沒加引號的右邊是萬用字元
    ['[[ "$GITHUB_REF" == "refs/heads/*" ]]', false], // 加了引號就照字面
    ['[[ "$GITHUB_EVENT_NAME" != "push" && "$GITHUB_EVENT_NAME" != "workflow_dispatch" ]]', false],
    ['[[ "$A" == "x" ]] || [[ "$B" == "y" ]] && [[ "$C" == "z" ]]', false], // [[ ]] 之間同優先、由左到右
    ['[[ "$A" == "x" || "$B" == "y" && "$C" == "z" ]]', true] // [[ ]] 裡 && 比 || 先
  ]
  for (const [source, expected] of samples) assert.equal(bashCondition(source, env), expected, source)
  for (const source of ['[[ -z "$GITHUB_REF" ]]', '[[ "$GITHUB_REF" =~ main ]]', '[[ "$UNSET" == x ]]', '[[ ( "$A" == x ) ]]', '[[ "$GITHUB_REF" == [Mm]ain ]]', '[[ ! "$A" == x ]]', 'shopt -s nocasematch; [[ "$A" == X ]]']) {
    assert.throws(() => bashCondition(source, env), Error, source)
  }

  const workflow = await readWorkflow()
  const jobs = parseJobs(workflow)
  const release = jobs.find(job => job.id === 'sign-release')
  const publish = jobs.find(job => job.id === 'publish')
  const releaseGuard = leadingGuard(release.steps[0].run ?? '')
  const compareGuard = leadingGuard(publish.steps.find(step => step.name === 'Compare the certificate with the published APK')?.run ?? '')
  const latestGuard = leadingGuard(publish.steps.find(step => step.name === 'Upload APK to the rolling latest release')?.run ?? '')
  assert.ok(releaseGuard && releaseGuard.rest.length === 0, 'sign-release 的第一步只做這道檢查')
  assert.ok(compareGuard && latestGuard, '比對簽章和發佈一開始都要先檢查大小寫')

  const ok = { success: true, failure: false, cancelled: false }
  for (const trigger of ALL_TRIGGERS) {
    const label = describeTrigger(trigger)
    const shell = { GITHUB_REF: trigger.ref, GITHUB_EVENT_NAME: trigger.event_name }
    // 每一層各自檢查：bash 只放行大小寫完全相同的 main
    assert.equal(bashCondition(releaseGuard.condition, shell), !exactMain(trigger), `${label}：sign-release 的 bash 檢查`)
    assert.equal(bashCondition(compareGuard.condition, shell), trigger.ref !== 'refs/heads/main', `${label}：比對簽章的 bash 檢查`)
    assert.equal(bashCondition(latestGuard.condition, shell), trigger.ref !== 'refs/heads/main', `${label}：latest 發佈的 bash 檢查`)
    // sign-release 的 if: 只在 push／手動執行到 main（大小寫被運算式忽略）時成立，其他一律不成立
    const jobIf = evaluateIf(release.if, contextFor(trigger), ok)
    if (exactMain(trigger)) assert.equal(jobIf, true, `${label}：sign-release 的 if: 要成立`)
    else if (otherCaseMain(trigger)) assert.equal(jobIf, true, `${label}：運算式不分大小寫，MAIN 也會通過 if:，所以才需要 bash 檢查與 environment 規則`)
    else assert.equal(jobIf, false, `${label}：sign-release 的 if: 不能成立`)
  }
})

test('必修 1／2：簽章 secrets 只在 sign-release 的簽章步驟出現；build、其他 job 與其他 workflow 都碰不到', async () => {
  // 先驗證拿掉註解的方式：YAML 註解拿掉，run: | 腳本裡的 # 行（${{ }} 照樣會被代換）留著
  const sample = '      # yaml comment secrets.A\n      - name: x\n        run: |\n          # ${{ secrets.B }}\n          echo hi\n\n        # yaml comment secrets.C\n      - run: |\n          # ${{ secrets.D }}\n'
  assert.deepEqual(withoutYamlComments(sample).split('\n').filter(line => line.includes('secrets.')).map(line => line.trim()), ['# ${{ secrets.B }}', '# ${{ secrets.D }}'])

  const workflow = await readWorkflow()
  const jobs = parseJobs(workflow)
  const release = jobs.find(job => job.id === 'sign-release')
  const signing = release?.steps.find(step => step.name === 'Sign with the release key')
  assert.ok(signing, 'sign-release 要有簽章步驟')
  const secretLines = text => withoutYamlComments(text).split('\n').filter(line => /\bsecrets\./.test(line))
  // 整個 workflow 的 secrets 都在這一步的 env 裡，剛好是這 4 個、名稱相同
  assert.deepEqual(secretLines(workflow), secretLines(signing.text))
  for (const line of secretLines(workflow)) assert.match(line, /^ {10}(ANDROID_[A-Z0-9_]+): \$\{\{ secrets\.\1 \}\}$/, `secrets 只能寫成這一步的 env：${line.trim()}`)
  // run: 腳本裡一律不直接嵌 ${{ }}（連 bash 註解裡的也會被代換進腳本）；值都先放 env，再用 "$VAR"
  for (const job of jobs) {
    for (const step of job.steps.filter(item => item.run)) assert.doesNotMatch(step.run, /\$\{\{/, `${job.id}「${step.name}」的 run: 不能直接嵌 \${{ }}`)
  }
  assert.deepEqual(
    Object.entries(signing.env).filter(([, raw]) => /\bsecrets\./.test(raw)).map(([key, raw]) => `${key}=${raw}`),
    SIGNING_SECRETS.map(name => `${name}=\${{ secrets.${name} }}`)
  )
  // 只有 sign-release 用 environment，而且是字串形式的 release（不改成 deployment: false，部署分支規則才一定生效）
  for (const job of jobs) assert.equal(job.environment, job.id === 'sign-release' ? 'release' : undefined, `${job.id} 的 environment`)
  assert.doesNotMatch(release.text, /^ {6}(?:name|deployment):/m)
  assert.deepEqual(workflowEnv(workflow), {}, 'workflow 層級不能有 env:')
  for (const job of jobs) assert.deepEqual(job.env, {}, `${job.id} 不能有 job 層級的 env:`)
  // 其他 workflow 不准用 environment，也不准碰 ANDROID_* secrets
  for (const { name, text } of await readAllWorkflows()) {
    if (name === 'android.yml') continue
    assert.doesNotMatch(withoutYamlComments(text), /^\s+environment:/m, `${name} 不能用 environment`)
    assert.doesNotMatch(withoutYamlComments(text), /secrets\.ANDROID_/, `${name} 不能碰簽章 secrets`)
  }
  // build：不碰 secrets、不簽章，只上傳未簽章的 APK
  const build = jobs.find(job => job.id === 'build')
  assert.doesNotMatch(withoutYamlComments(build.text), /\bsecrets\.|apksigner|keytool|MINDFLOW_KEY|environment:/)
  assert.deepEqual(
    build.steps.filter(step => step.uses?.startsWith('actions/upload-artifact@')).map(step => [yamlScalar(step.with.name), yamlScalar(step.with.path)]),
    [['mindflow-apk-unsigned', 'mobile/android/app/build/outputs/apk/release/app-release-unsigned.apk']]
  )
  // 每個 job 只能引用自己 needs: 列出的 job
  for (const job of jobs) {
    for (const id of new Set([...job.text.matchAll(/\bneeds\.([a-z][\w-]*)/g)].map(match => match[1]))) {
      assert.ok(job.needs.includes(id), `${job.id} 引用 needs.${id}，但 needs: 沒有它`)
    }
  }
  // 「Throwaway signing key」只由 sign-throwaway 發
  const warningSteps = title => jobs.flatMap(job => job.steps.filter(step => step.text.includes(`::warning title=${title}::`)).map(step => `${job.id}/${step.name}`))
  assert.deepEqual(warningSteps('Throwaway signing key'), ['sign-throwaway/Sign with a throwaway key'])
})

test('必修 2：sign-release 只下載未簽章 APK 再簽，不 checkout、不跑 npm／Gradle／專案腳本、不還原快取', async () => {
  const workflow = await readWorkflow()
  const jobs = parseJobs(workflow)
  const release = jobs.find(job => job.id === 'sign-release')
  const throwaway = jobs.find(job => job.id === 'sign-throwaway')
  assert.deepEqual(release.needs, ['build'])
  assert.deepEqual(throwaway.needs, ['build'])
  // 用 runner 映像內建的 Android SDK（build-tools 36.0.0）；ubuntu-latest 2026 年 11 月會改成 26.04，所以釘版本
  assert.equal(release.runsOn, 'ubuntu-24.04')
  assert.equal(throwaway.runsOn, 'ubuntu-24.04')
  for (const job of [release, throwaway]) {
    const yaml = withoutYamlComments(job.text)
    for (const [pattern, what] of [[/actions\/checkout@/, 'checkout'], [/actions\/setup-|android-actions\//, 'setup-*'], [/actions\/cache@|^\s+cache:/m, '快取'], [/working-directory:/, 'working-directory']]) {
      assert.doesNotMatch(yaml, pattern, `${job.id} 不能有 ${what}`)
    }
    assert.deepEqual([...new Set(job.steps.filter(step => step.uses).map(step => step.uses.replace(/@.*$/, '')))].sort(), ['actions/download-artifact', 'actions/upload-artifact'], `${job.id} 只能用 artifact 的 action`)
    for (const step of job.steps.filter(item => item.run)) {
      for (const [pattern, what] of [[/\bnpm\b|\bnpx\b|\bnode\b/, 'npm／node'], [/\bgradlew?\b/, 'Gradle'], [/\bsdkmanager\b/, 'sdkmanager'], [/\bgit\b/, 'git'], [/GITHUB_WORKSPACE/, '工作目錄'], [/^\s*(?:bash|sh|source|\.)\s|\.\//m, '執行專案腳本']]) {
        assert.doesNotMatch(withoutComments(step.run), pattern, `${job.id}「${step.name}」不能有 ${what}`)
      }
    }
    // 先下載 build 的未簽章 APK，檢查過再簽
    const download = job.steps.findIndex(step => step.uses?.startsWith('actions/download-artifact@'))
    assert.equal(yamlScalar(job.steps[download].with.name), 'mindflow-apk-unsigned')
    const check = job.steps[download + 1]
    assert.equal(check?.name, 'Check the unsigned APK')
    assert.match(check.run, /^package_line="\$\(grep -m1 '\^package: ' <<< "\$badging" \|\| true\)"$/m)
    assert.match(check.run, /^expected_package="package: name='com\.mindflow\.app' versionCode='\$code' versionName='\$name'"$/m)
    assert.match(check.run, /^if \[\[ "\$package_line" != "\$expected_package" && "\$package_line" != "\$expected_package "\* \]\]; then$/m)
  }
  // sign-release 不看 needs.* 的輸出：build job 會跑 PR 的程式，它的輸出不可信；版本號自己從 github.run_number 算
  assert.doesNotMatch(withoutYamlComments(release.text), /\bneeds\./)
  // 第一步就是大小寫完全相同的檢查（不讀 secrets、不用 action），第二步才下載
  const [guard, download] = release.steps
  assert.ok(guard.uses === undefined && Object.keys(guard.env).length === 0 && !/\bsecrets\./.test(guard.text), '第一步不能讀 secrets 或用 action')
  assert.ok(leadingGuard(guard.run)?.rest.length === 0, '第一步只做大小寫檢查')
  assert.ok(download.uses?.startsWith('actions/download-artifact@'))
  // 讀 secrets 的只有簽章那一步
  assert.deepEqual(release.steps.filter(step => /\bsecrets\./.test(step.text)).map(step => step.name), ['Sign with the release key'])
  // 少一個值就讓 job 失敗，沒有「改用一次性金鑰」的出口
  assert.deepEqual(release.outputs, {})
  assert.doesNotMatch(withoutComments(release.text), /mode=|throwaway/)
})

test('建議 7：密碼只走環境變數、不印出金鑰，keystore 寫在 RUNNER_TEMP 並一定刪掉', async () => {
  const workflow = await readWorkflow()
  const release = parseJobs(workflow).find(job => job.id === 'sign-release')
  const signing = release.steps.find(step => step.name === 'Sign with the release key')
  const script = signing.run
  const lines = script.split('\n').map(line => line.trim())
  // 密碼只用 env: 傳給 keytool 與 apksigner，命令列上看不到
  assert.match(script, /-storepass:env ANDROID_KEYSTORE_PASSWORD\b/)
  assert.match(script, /--ks-pass env:ANDROID_KEYSTORE_PASSWORD\b/)
  assert.match(script, /--key-pass env:ANDROID_KEY_PASSWORD\b/)
  assert.doesNotMatch(withoutYamlComments(release.text), /\bpass:|-storepass(?!:env)|-keypass\b|--ks-pass (?!env:)|--key-pass (?!env:)/)
  assert.doesNotMatch(withoutYamlComments(release.text), /\$\{?!?ANDROID_(?:KEYSTORE_PASSWORD|KEY_PASSWORD)\b/, '密碼變數不能被展開')
  // base64 只在解碼成 keystore 的那一行用到；其他地方不 echo、不 cat、不印 secrets
  const decode = `if ! printf '%s' "$ANDROID_KEYSTORE_BASE64" | tr -d '\\r\\n\\t ' | base64 --decode > "$keystore" 2>/dev/null; then`
  assert.deepEqual(lines.filter(line => /ANDROID_KEYSTORE_BASE64\b/.test(line) && /\$/.test(line.replace(/^for name in .*$/, ''))), [decode])
  for (const line of lines) {
    if (line === decode) continue
    assert.ok(!(/\b(?:echo|cat|tee|printf|printenv|declare|export|xxd|od|hexdump)\b/.test(line) && /\$\{?!?ANDROID_|\$\{!/.test(line)), `不能印出 secrets：${line}`)
  }
  assert.doesNotMatch(withoutYamlComments(release.text), /\bprintenv\b|^\s*env\s*$|declare -p|export -p|set -x|set -o xtrace/m)
  // keystore：umask 077、寫在 RUNNER_TEMP、trap 保證這一步結束就刪、簽完立刻刪
  const at = text => lines.indexOf(text)
  assert.ok(at('umask 077') >= 0 && at('umask 077') < at('keystore="$RUNNER_TEMP/mindflow-release.keystore"'), '先 umask 077 再寫 keystore')
  assert.equal(at(`trap 'rm -f "$keystore"' EXIT`), at('keystore="$RUNNER_TEMP/mindflow-release.keystore"') + 1, '定義 keystore 後馬上設 trap')
  assert.ok(at(decode) > at(`trap 'rm -f "$keystore"' EXIT`), '設好 trap 才解碼')
  assert.ok(at('rm -f "$keystore"') > lines.findIndex(line => line.startsWith('if ! "$apksigner" sign')), '簽完就刪 keystore')
  const allowed = new Set([
    'keystore="$RUNNER_TEMP/mindflow-release.keystore"',
    `trap 'rm -f "$keystore"' EXIT`,
    decode,
    'if ! keytool -list -keystore "$keystore" -storepass:env ANDROID_KEYSTORE_PASSWORD -alias "$ANDROID_KEY_ALIAS" > /dev/null 2>&1; then',
    '--ks "$keystore" \\',
    'rm -f "$keystore"'
  ])
  for (const line of lines.filter(text => text.includes('$keystore'))) assert.ok(allowed.has(line), `keystore 只能這樣用：${line}`)
  // 最後一步不管前面成功、失敗或取消都會刪 keystore（RUNNER_TEMP 每個 job 結束也會清，這裡不依賴它）
  const cleanup = release.steps.at(-1)
  assert.equal(cleanup.if, 'always()')
  assert.equal(cleanup.run, 'rm -f "$RUNNER_TEMP/mindflow-release.keystore"')
  assert.ok(!/\bsecrets\./.test(cleanup.text))
})

test('建議 7：每個 action 都釘完整 commit SHA 並註明版本', async () => {
  const workflow = await readWorkflow()
  const pins = new Map()
  const usesLines = workflow.split('\n').filter(line => /^\s+(?:- )?uses: /.test(line))
  assert.ok(usesLines.length >= 8)
  for (const line of usesLines) {
    const match = line.match(/^\s+(?:- )?uses: ([\w.-]+\/[\w.-]+)@([0-9a-f]{40}) # (v\d+\.\d+\.\d+)$/)
    assert.ok(match, `要釘完整 SHA 並註明版本：${line.trim()}`)
    const [, action, sha, version] = match
    assert.ok(!pins.has(action) || pins.get(action) === `${sha} ${version}`, `${action} 每次都要釘同一個 SHA`)
    pins.set(action, `${sha} ${version}`)
  }
})

test('權限最小化：頂層唯讀、只有 publish 能寫 contents，兩個簽章 job 沒有任何權限', async () => {
  const workflow = await readWorkflow()
  assert.match(workflow, /\npermissions:\n {2}contents: read\n(?! {2}\S)/)
  const expected = { build: { contents: 'read' }, 'sign-release': {}, 'sign-throwaway': {}, publish: { contents: 'write' } }
  const jobs = parseJobs(workflow)
  assert.deepEqual(jobs.map(job => job.id), Object.keys(expected))
  for (const job of jobs) assert.deepEqual(job.permissions, expected[job.id], `${job.id} 的 permissions`)
})

test('沒有 pull_request_target、workflow_run 這類會用 main 的權限跑別人程式碼的觸發', async () => {
  const workflows = await readAllWorkflows()
  assert.ok(workflows.some(item => item.name === 'android.yml'))
  for (const { name, text } of workflows) {
    for (const trigger of ['pull_request_target', 'workflow_run', 'issue_comment']) {
      assert.doesNotMatch(withoutYamlComments(text), new RegExp(`\\b${trigger}\\b`), `${name} 不能用 ${trigger}`)
    }
  }
  assert.deepEqual(triggersOf(workflows.find(item => item.name === 'android.yml').text), ['push', 'pull_request', 'workflow_dispatch'])
})

test('必修 1／3：模擬各種觸發（含分支叫 MAIN）× secrets 狀態 × environment 規則大小寫，正式金鑰只在大小寫完全相同的 main 用到', async () => {
  const workflow = await readWorkflow()
  for (const trigger of ALL_TRIGGERS) {
    for (const secrets of ['valid', 'missing', 'invalid']) {
      for (const repoSecrets of ['none', 'valid']) {
        for (const envRule of ['exact', 'casefold']) {
          const label = `${describeTrigger(trigger)}，environment secrets=${secrets}，repo 同名 secrets=${repoSecrets}，規則比對=${envRule}`
          const run = simulateRun(workflow, trigger, { secrets, repoSecrets, envRule })
          const expected = expectedRun(trigger, secrets, repoSecrets)
          assert.deepEqual(jobResults(run), expected.jobs, `${label}：各 job 的結果`)
          assert.deepEqual(run.secretSteps, expected.secretSteps, `${label}：跑到的讀 secrets 步驟`)
          assert.deepEqual(run.keyReached, expected.keyReached, `${label}：拿到金鑰值的步驟`)
          assert.deepEqual(run.artifacts.filter(item => item.kind === 'unsigned').map(item => `${item.name}:${item.job}`), ['mindflow-apk-unsigned:build'], `${label}：build 只上傳未簽章 APK`)
          assert.deepEqual(signedArtifacts(run), expected.signed, `${label}：簽好的 APK`)
          assert.deepEqual(run.latest, expected.latest, `${label}：latest`)
          if (otherCaseMain(trigger)) assert.equal(run.jobs['sign-release'].refused, envRule === 'exact' ? 'environment' : 'guard', `${label}：要被 environment 規則或 bash 檢查擋下`)
          // 每個拋棄式 APK 的執行頁面都有黃色警告
          assert.equal(run.warnings.length, expected.signed.filter(item => item.endsWith(':throwaway')).length, `${label}：Throwaway signing key 警告`)
          assertKeystoreDeleted(run, label)
        }
      }
    }
  }
})

test('應修 6：建置失敗、金鑰錯、下載失敗、取消時都不會發出 APK，keystore 一定刪掉', async () => {
  const workflow = await readWorkflow()
  const main = TRUSTED_TRIGGERS[0]
  const pr = UNTRUSTED_TRIGGERS[0]
  const tag = UNTRUSTED_TRIGGERS.find(trigger => trigger.event_name === 'push' && trigger.ref === 'refs/tags/v1.2.0')
  const results = (signRelease, signThrowaway, build = 'success') => ({ build, 'sign-release': signRelease, 'sign-throwaway': signThrowaway, publish: 'skipped' })
  const cases = [
    ['main：Gradle 建置失敗', main, { failStep: 'build/Build unsigned release APK' }, results('skipped', 'skipped', 'failure')],
    ['main：secrets 有設但打不開 keystore', main, { secrets: 'invalid' }, results('failure', 'skipped')],
    ['main：下載未簽章 APK 失敗', main, { failStep: 'sign-release/Download unsigned APK' }, results('failure', 'skipped')],
    ['main：APK 檢查不過', main, { failStep: 'sign-release/Check the unsigned APK' }, results('failure', 'skipped')],
    ['main：上傳正式簽章 APK 失敗', main, { failStep: 'sign-release/Upload release-signed APK' }, results('failure', 'skipped')],
    ['main：沒設 secrets', main, { secrets: 'missing' }, results('failure', 'skipped')],
    ['main：建置完成後取消', main, { cancelAfter: 'build' }, results('skipped', 'skipped')],
    ['PR：Gradle 建置失敗', pr, { failStep: 'build/Build unsigned release APK' }, results('skipped', 'skipped', 'failure')],
    ['PR：建置完成後取消', pr, { cancelAfter: 'build' }, results('skipped', 'skipped')],
    ['v* 標籤：上傳拋棄式 APK 失敗', tag, { failStep: 'sign-throwaway/Upload APK workflow artifact' }, results('skipped', 'failure')]
  ]
  for (const [label, trigger, scenario, expected] of cases) {
    const run = simulateRun(workflow, trigger, scenario)
    assert.deepEqual(jobResults(run), expected, label)
    assert.deepEqual(signedArtifacts(run), [], `${label}：不能有簽好的 APK`)
    assert.deepEqual(run.latest, [], `${label}：不能發佈`)
    const release = run.jobs['sign-release']
    if (release.result !== 'skipped' && release.refused !== 'environment') assert.equal(release.steps.find(step => step.name === 'Delete the release keystore')?.outcome, 'success', `${label}：刪 keystore 的步驟要跑`)
    assertKeystoreDeleted(run, label)
  }
  // 「secrets 有設但打不開」是唯一拿到金鑰值又失敗的情況：keystore 寫了，也刪了
  const invalid = simulateRun(workflow, main, { secrets: 'invalid' })
  assert.deepEqual(invalid.keystore, ['sign-release:written', 'sign-release:trap', 'sign-release:cleanup'])
  // 下載或檢查失敗時，簽章那一步根本不會跑（隱含的 success()），金鑰值不會進任何步驟
  for (const failStep of ['sign-release/Download unsigned APK', 'sign-release/Check the unsigned APK']) {
    assert.deepEqual(simulateRun(workflow, main, { failStep }).keyReached, [], failStep)
  }
})

test('發佈 job：只有 main 的 push／手動執行，而且 sign-release 成功才會跑；一次性金鑰的 APK 永遠到不了', async () => {
  const workflow = await readWorkflow()
  const publish = parseJobs(workflow).find(job => job.id === 'publish')
  assert.ok(publish?.if, 'publish job 要有自己的 if:')
  for (const trigger of ALL_TRIGGERS) {
    const label = describeTrigger(trigger)
    for (const result of ['success', 'failure', 'skipped']) {
      const context = contextFor(trigger, { needs: { 'sign-release': { result, outputs: {} } } })
      const status = { success: result === 'success', failure: result === 'failure', cancelled: false }
      const expected = isPushOrManual(trigger) && trigger.ref.toLowerCase() === 'refs/heads/main' && result === 'success'
      assert.equal(evaluateIf(publish.if, context, status), expected, `${label}，sign-release ${result}：發佈 job ${expected ? '應該' : '不該'}跑`)
      assert.equal(evaluateIf(publish.if, context, { ...status, success: false, cancelled: true }), false, `${label}：取消後不發佈`)
    }
    for (const secrets of ['valid', 'missing', 'invalid']) {
      const run = simulateRun(workflow, trigger, { secrets })
      assert.deepEqual(run.latest, exactMain(trigger) && secrets === 'valid' ? ['release'] : [], `${label}，secrets=${secrets}：latest`)
    }
  }
  // 比對簽章沒過，後面的上傳就不會跑
  const blocked = simulateRun(workflow, TRUSTED_TRIGGERS[0], { failStep: 'publish/Compare the certificate with the published APK' })
  assert.deepEqual([blocked.jobs.publish.result, blocked.latest], ['failure', []])
})

test('手機版停下來時電腦版照常發：兩個 workflow 各跑各的', async () => {
  const release = (await readAllWorkflows()).find(item => item.name === 'release.yml').text
  assert.deepEqual(triggersOf(release), ['push', 'workflow_dispatch'])
  assert.doesNotMatch(withoutYamlComments(release), /ANDROID_|\.apk|android\.yml|workflow_call|mindflow-android/)
})
