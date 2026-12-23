/**
 * 空的手機從備份檔整份放回來（js/whole-restore.mjs）：移除舊 App、裝新的之後，圖和設定照原樣回來。
 * 備份檔是真的舊版（e222ccb）按「匯出備份」做出來的；手機是會被關掉、會斷電的假手機，操作都從畫面上按。
 *
 * 規矩：
 *   一、這台一份文件都沒有（回收筒也沒有）才整份放回；不然照舊以副本加入，原本的一個字都不動。
 *   二、寫到一半被關掉、斷電、空間不足：要嘛全部在，要嘛還是空的，同一個檔可以重來。
 *   三、說了「放回來了」之後馬上被關掉，localStorage 還沒真的寫進磁碟：剛存的自動備份會救回來，跟平常資料不見時一樣。
 *   四、同步的記號和權杖不帶；接上同步之後認得是同一份，不多出副本；別台永久刪除過的不會回到清單。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { TOKEN, createWorld, hasBuild } from './helpers/crash-device.mjs'

const RELEASED = 'e222ccb'
const noBuild = hasBuild(RELEASED) ? false : `這個 clone 抓不到正式版 ${RELEASED} 的原始碼，沒有跑（CI 要設 fetch-depth: 0）`
/** 入口關著的時候（手機換固定簽章那次再打開），只考「跟正式版一樣以副本加入」。 */
const OPEN = readFileSync(new URL('../js/mobile-settings.mjs', import.meta.url), 'utf8').includes('restoreFromScreen')
const missing = noBuild || (OPEN ? false : '整份放回的入口關著')
if (noBuild && process.env.CI) test('整份放回一定要跑到', () => assert.fail(noBuild))

const WHOLE = /已把備份整份放回來：(\d+) 份文件（其中 (\d+) 份在回收筒）/u
const INDEX = 'mindflow.docs.index'
/** 手機的 localStorage 最多這麼多字；設定放完至少要剩 ROOM，自己取名的版本放完至少要剩一半。 */
const FULL = 5 * 1024 * 1024
const ROOM = 200_000
const HALF = 2_600_000
/** 放回來之後加的那一句。 */
const WAIT = '先不要關掉 App，等一分鐘讓它存好。'
/** 跟文件一起搬的：版本紀錄、單獨設過的排法、檢視方式、主題、常用顏色、小地圖。 */
const EXTRAS = {
  'mindflow.history.a': JSON.stringify([{ id: 'snap-1', createdAt: '2026-12-01T00:00:00.000Z', title: '合約', nodeCount: 3, document: { id: 'a', title: '合約', root: { id: 'a-root', text: '舊的合約', children: [] } } }]),
  'mindflow.gamma.b': JSON.stringify({ layout: 'timeline-v', docLayout: 'mindmap-both', structures: { 'b-1': 'org' } }),
  'mindflow.viewmode.b': 'outline',
  'mindflow.theme.custom': JSON.stringify([{ id: 'custom-1', name: '我的主題', palette: ['#7c2d12'] }]),
  'mindflow.theme.default': 'custom-1',
  'mindflow.theme.pinned': '["custom-1"]',
  'mindflow.colors.recent': '["#7c2d12","#fde68a"]',
  'mindflow.minimap.open': 'true'
}

/** 舊手機：四份（一份收藏、一份在回收筒），有同步過的話雲端也有。回傳備份檔的內容和裡面有什麼。 */
async function oldPhone(world, { sync = false } = {}) {
  const phone = world.device('舊手機')
  const page = await phone.boot({ page: 'home', build: RELEASED })
  await page.create('合約', ['甲', '乙'], { id: 'a' })
  await page.create('開店流程', ['一月', '二月'], { id: 'b' })
  await page.create('週會', ['提醒'], { id: 'c' })
  await page.create('丟掉的', ['舊價目'], { id: 'd' })
  await page.favorite('c')
  await page.toTrash('d')
  for (const [key, value] of Object.entries(EXTRAS)) page.scope.localStorage.setItem(key, value)
  if (sync) { await page.configure(); await page.sync() }
  return { ...await exported(page), phone, page }
}
/** 按「匯出備份」，拿到那個檔。 */
async function exported(page) {
  const { files } = page.device.native
  for (const name of [...files.keys()]) if (/exports\/MindFlow-backup/u.test(name)) files.delete(name)
  await page.click('匯出備份')
  const text = files.get([...files.keys()].find(name => /exports\/MindFlow-backup/u.test(name)))
  return { text, entries: JSON.parse(text).entries }
}

const answer = page => page.scope.document.querySelector('[data-backup-feedback]').textContent
/** 同步設定 → 從檔案還原 → 選這個檔。回傳畫面上說的話；中途被關掉就沒有。 */
async function restoreFile(page, text) {
  const input = page.scope.document.querySelector('[data-backup-file-input]')
  input.files = [{ name: 'MindFlow-backup.json', text: async () => text }]
  input.fire('change')
  await page.device.settle()
  return page.alive ? answer(page) : null
}
/** 按「從自動備份還原…」，選最上面那一份。 */
async function restoreAutomatic(page) {
  await page.click('從自動備份還原…')
  page.scope.document.querySelector('[data-backup-items]').querySelector('button').click()
  await page.device.settle()
  return answer(page)
}

const parse = text => JSON.parse(text ?? 'null')
const rows = list => (list ?? []).map(({ id, title, updatedAt, createdAt, deletedAt = null }) => ({ id, title, updatedAt, createdAt, deletedAt }))
const stored = (page, key) => page.scope.localStorage.getItem(key)
/** 新手機跟備份檔比：每一份的內容一字不差、清單和回收筒和收藏一樣、其他設定一樣。 */
function assertSame(page, entries) {
  const [was, now] = [parse(entries[INDEX]), parse(stored(page, INDEX))]
  assert.deepEqual(rows(now?.docs), rows(was.docs), '清單上是同樣那幾份、同樣順序')
  assert.deepEqual(rows(now.trash), rows(was.trash), '回收筒是同樣那幾份')
  assert.deepEqual([...now.favorites].sort(), [...was.favorites].sort(), '收藏')
  for (const [key, value] of Object.entries(entries)) if (key !== INDEX && !key.startsWith('mindflow.history.')) assert.equal(stored(page, key), value, `${key} 一個字都不差`)
  assertVersions(page, entries)
}
/** 自動留的歷史版本不帶；每一份當場留一個，內容跟放回來的那一份一樣（沒列在 keys 的一份都沒有）。 */
function assertVersions(page, entries, keys = Object.keys(entries).filter(key => key.startsWith('mindflow.doc.'))) {
  const { memory } = page.device.storage
  assert.deepEqual([...memory.keys()].filter(key => key.startsWith('mindflow.history.')).sort(), keys.map(key => key.replace('.doc.', '.history.')).sort())
  for (const key of keys) assert.deepEqual(parse(stored(page, key.replace('.doc.', '.history.'))).map(({ document }) => document.root), [parse(entries[key]).root], key)
}
/** 畫面還在開的時候，他就先開了一份新的。 */
function startOwn(page) {
  const doc = { id: 'n', title: '搶先開的', root: { id: 'n-root', text: '搶先開的', children: [] }, createdAt: '2026-12-02T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z' }
  page.scope.localStorage.setItem('mindflow.doc.n', JSON.stringify(doc))
  page.scope.localStorage.setItem(INDEX, JSON.stringify({ version: 2, docs: [{ id: 'n', title: doc.title, createdAt: doc.createdAt, updatedAt: doc.updatedAt, thumbnail: '' }], trash: [], favorites: [] }))
}
/** 最新的那份自動備份。 */
const latestBackup = phone => [...phone.native.files].filter(([, text]) => parse(text)?.entries).sort(([, x], [, y]) => parse(y).createdAt.localeCompare(parse(x).createdAt))[0]?.[0]
/** 用別的東西把空間占到只剩這麼多字。 */
function fillTo(phone, page, room) {
  page.scope.localStorage.removeItem('other.big')
  page.scope.localStorage.setItem('other.big', 'x'.repeat(FULL - phone.storageUsed() - room - 'other.big'.length))
}
const isEmpty = page => page.store.listDocuments().length + page.store.listTrashedDocuments().length === 0
const home = phone => phone.boot({ page: 'home' })
const listed = async page => (await page.docs()).filter(({ where }) => where === '清單').map(({ id }) => id)

test('入口關著：空的手機選備份檔，問的話、說的話、放進來的每一份都跟正式版一樣', { skip: noBuild || (OPEN && '入口開著') }, async t => {
  const seen = {}
  for (const build of ['195226ca', 'dev']) {
    const world = await createWorld(t)
    const { text } = await oldPhone(world)
    const phone = world.device('新手機')
    const page = await phone.boot({ page: 'home', build })
    const said = await restoreFile(page, text)
    const docs = await page.docs()
    seen[build] = { said, docs: (await Promise.all(docs.map(async ({ id, title, where }) => [title, where, (await page.read(id)).root.children.map(node => node.text)]))).sort(([one], [other]) => one.localeCompare(other)) }
  }
  assert.equal(seen.dev.docs.length, 4)
  assert.deepEqual(seen.dev, seen['195226ca'])
})

test('空的手機：整份照原樣放回，說出幾份、回收筒幾份；重開還在', { skip: missing }, async t => {
  const world = await createWorld(t)
  const { text, entries } = await oldPhone(world)
  const phone = world.device('新手機')
  let page = await home(phone)
  const asked = []
  page.scope.confirm = message => asked.push(message)
  const said = await restoreFile(page, text)
  assert.match(asked.join(), /^這台現在是空的。要把 \d\d-\d\d \d\d:\d\d 的備份（4 份文件）整份照原樣放回來嗎？以前自動留的歷史版本不會一起放。$/u)
  assert.equal(said, `已把備份整份放回來：4 份文件（其中 1 份在回收筒）。${WAIT}`)
  assertSame(page, entries)
  assert.equal(page.scope.document.querySelector('[data-sync-sidebar-detail]').textContent, '4 份文件', '同步那一格的數字也要跟著變')
  await phone.quit()
  page = await home(phone)
  assertSame(page, entries)
})

test('問的時候按取消：什麼都沒放', { skip: missing }, async t => {
  const world = await createWorld(t)
  const { text } = await oldPhone(world)
  const phone = world.device('新手機')
  let page = await home(phone)
  page.scope.confirm = () => false
  await restoreFile(page, text)
  await phone.quit()
  page = await home(phone)
  assert.equal(isEmpty(page), true)
})

for (const [name, prepare] of [
  ['有一份自己的圖', page => page.create('新的想法', ['剛打的'], { id: 'mine' })],
  ['只有回收筒裡有一份', async page => { await page.create('新的想法', ['剛打的'], { id: 'mine' }); await page.toTrash('mine') }]
]) {
  test(`不是空的（${name}）：照舊以副本加入，原本的一個字都不動，設定也不蓋掉`, { skip: missing }, async t => {
    const world = await createWorld(t)
    const { text } = await oldPhone(world)
    const page = await home(world.device('新手機'))
    await prepare(page)
    page.scope.localStorage.setItem('mindflow.theme.default', 'my-own')
    const before = await page.docs()
    const asked = []
    page.scope.confirm = message => asked.push(message)
    const said = await restoreFile(page, text)
    assert.match(said, /已還原 4 份文件（以副本加入）/u)
    assert.match(asked.join(), /^這台已經有文件（回收筒裡的也算），所以不能整份照原樣放回來。要把 .*以副本加入/u, '要先講清楚為什麼不是照原樣放回來')
    const after = await page.docs()
    for (const item of before) assert.deepEqual(after.find(({ id }) => id === item.id), item)
    assert.equal(after.length, before.length + 4)
    assert.equal(after.some(({ id }) => ['a', 'b', 'c', 'd'].includes(id)), false, '編號都是新的')
    assert.equal(stored(page, 'mindflow.theme.default'), 'my-own')
  })
}

test('自己把圖全部永久刪掉、清空了：一樣算空的，從自動備份也能整份放回來', { skip: missing }, async t => {
  const world = await createWorld(t)
  const phone = world.device('手機')
  const page = await home(phone)
  await page.create('合約', ['甲'], { id: 'a' })
  await phone.advance(3 * 60_000)
  const { entries } = await exported(page)
  await page.deleteForever('a')
  assert.match(await restoreAutomatic(page), WHOLE)
  assertSame(page, entries)
})

for (const [name, key, change] of [
  ['目錄不見、但文件本體還在，內容跟備份不同', 'mindflow.doc.a', entries => JSON.stringify({ ...parse(entries['mindflow.doc.a']), title: '這台後來改的' })],
  ['回收筒列著一份、本體不見了', INDEX, entries => JSON.stringify({ version: 2, docs: [], trash: parse(entries[INDEX]).trash, favorites: [] })]
]) {
  test(`${name}：不算空的，不蓋掉`, { skip: missing }, async t => {
    const world = await createWorld(t)
    const { text, entries } = await oldPhone(world)
    const page = await home(world.device('新手機'))
    const mine = change(entries)
    page.scope.localStorage.setItem(key, mine)
    assert.match(await restoreFile(page, text), /以副本加入/u)
    if (key !== INDEX) assert.equal(stored(page, key), mine)
    assert.equal(stored(page, 'mindflow.doc.b'), null)
  })
}

for (const saved of [false, true]) {
  for (const power of [false, true]) {
    test(`寫到一半${power ? '斷電（剛寫的檔案也只剩一截）' : 'App 被關掉'}，localStorage ${saved ? '寫了多少磁碟就有多少' : '一個字都還沒進磁碟'}：每一個寫入點都試`, { skip: missing }, async t => {
      const world = await createWorld(t)
      const { text, entries } = await oldPhone(world)
      const phone = world.device('新手機')
      await home(phone)
      await phone.quit()
      const fresh = phone.snapshot()
      const seen = { 全部在: 0, 空的: 0 }
      const at = new Set()
      for (const when of ['before', 'after', 'delivered']) {
        for (let nth = 1; ; nth += 1) {
          phone.restore(fresh)
          let page = await home(phone)
          const plan = phone.crashAt({ nth, when, saved })
          const said = await restoreFile(page, text)
          phone.plan = null
          // 做完之後馬上被關掉也算：說好了就要真的在。
          if (!plan.fired) { if (saved) phone.flushDisk(); phone.crash() }
          const backup = latestBackup(phone)
          if (power && backup) phone.native.files.set(backup, phone.native.files.get(backup).slice(0, 200))
          page = await home(phone)
          const where = plan.fired ? `${when} ${plan.at}` : '說完好了之後'
          at.add(plan.at)
          if (isEmpty(page)) {
            // 整支手機斷電、自動備份和 localStorage 都還沒進磁碟：沒有東西可以救，但看得出來是空的，同一個檔再選一次。
            assert.equal(plan.fired || (power && !saved), true, '說好了卻是空的')
            seen.空的 += 1
            assert.match(await restoreFile(page, text), WHOLE, `${where}：重來一次`)
          } else seen.全部在 += 1
          assert.doesNotThrow(() => assertSame(page, entries), `${where}：${said}`)
          if (!plan.fired) break
        }
      }
      assert.ok(at.size > Object.keys(entries).filter(key => !key.startsWith('mindflow.history.')).length, `每一個寫入點都要關到：${[...at].join('、')}`)
      // 自動備份和 localStorage 都還沒進磁碟就斷電：只會是空的。其他時候兩種都要碰到。
      assert.ok(seen.空的 > 0 && (seen.全部在 > 0) === (!power || saved), JSON.stringify(seen))
    })
  }
}

const quota = key => name => name.startsWith(key)
for (const [name, fail] of [
  ['文件放不下', phone => { phone.localStorageFails = quota('mindflow.doc.c') }],
  ['目錄放不下', phone => { phone.localStorageFails = quota(INDEX) }],
  ['真的只剩一點點', (phone, page) => fillTo(phone, page, 300)]
]) {
  test(`${name}：說沒有放回來、還是空的；好了之後同一個檔重來一次就好`, { skip: missing }, async t => {
    const world = await createWorld(t)
    const { text, entries } = await oldPhone(world)
    const phone = world.device('新手機')
    let page = await home(phone)
    const mine = { 'mindflow.theme.custom': JSON.stringify([{ id: 'mine-1', name: '這台自己的主題'.repeat(50) }, { id: 'mine-2', name: '另一個' }]), 'mindflow.theme.default': 'mine-1' }
    for (const [key, value] of Object.entries(mine)) page.scope.localStorage.setItem(key, value)
    fail(phone, page)
    const before = [...phone.storage.memory]
    assert.equal(await restoreFile(page, text), '沒有放回來（App 的空間不夠），這台還是原來的樣子。備份檔沒有動。')
    assert.equal(isEmpty(page), true)
    assert.deepEqual([...phone.storage.memory].sort(), before.sort(), '每一個 key 都跟按下去之前一樣，自己的主題也是')
    phone.localStorageFails = null
    page.scope.localStorage.removeItem('other.big')
    for (const key of Object.keys(mine)) page.scope.localStorage.removeItem(key)
    // 看到那句話馬上滑掉，不管那一刻有沒有寫進磁碟
    if (name.startsWith('文件')) phone.crash()
    else await phone.quit()
    page = await home(phone)
    assert.equal(isEmpty(page), true, '說了沒有放回來，就不會自己跑出來')
    assert.match(await restoreFile(page, text), WHOLE)
    assertSame(page, entries)
    await phone.quit()
    page = await home(phone)
    assertSame(page, entries)
  })
}

test('放好之後換了一頁、馬上被關掉：還是整份都在', { skip: missing }, async t => {
  const world = await createWorld(t)
  const { text, entries } = await oldPhone(world)
  const phone = world.device('新手機')
  assert.match(await restoreFile(await home(phone), text), WHOLE)
  await home(phone)
  phone.crash()
  const page = await home(phone)
  assertSame(page, entries)
  assert.deepEqual(page.scope.document.querySelectorAll('.document-card').map(card => card.dataset.documentId).sort(), ['a', 'b', 'c'], '畫面上也要看得到，不是空的')
  // 自己補齊之後換一頁、又馬上被關掉：一樣。
  await home(phone)
  phone.crash()
  assertSame(await home(phone), entries)
})

test('放好、重開過之後，他永久刪掉或改掉的，不會被放回來的那份蓋回去', { skip: missing }, async t => {
  const world = await createWorld(t)
  const { text } = await oldPhone(world)
  const phone = world.device('新手機')
  let page = await home(phone)
  assert.match(await restoreFile(page, text), WHOLE)
  await page.deleteForever('a')
  await page.write('b', 'b-1', '改過的')
  page.scope.localStorage.removeItem('mindflow.theme.default')
  for (let round = 0; round < 3; round += 1) {
    await phone.quit()
    page = await home(phone)
    assert.deepEqual(await listed(page), ['b', 'c'])
    assert.equal(await page.text('b', 'b-1'), '改過的')
    for (const key of ['mindflow.doc.a', 'mindflow.history.a', 'mindflow.theme.default']) assert.equal(stored(page, key), null, key)
  }
  // 之後哪天手機的資料整個不見：用後來的自動備份，不是當初放回來的那份。
  phone.loseLocalStorage()
  page = await home(phone)
  assert.deepEqual(await listed(page), ['b', 'c'])
  assert.equal(await page.text('b', 'b-1'), '改過的')
})

test('放好之後 App 一直開著、改了東西，手機的資料才整個不見：用比較新的自動備份', { skip: missing }, async t => {
  const world = await createWorld(t)
  const { text } = await oldPhone(world)
  const phone = world.device('新手機')
  let page = await home(phone)
  assert.match(await restoreFile(page, text), WHOLE)
  await page.write('b', 'b-1', '改過的')
  await page.create('新的', ['後來加的'], { id: 'n' })
  await phone.advance(3 * 60_000)
  phone.loseLocalStorage()
  page = await home(phone)
  assert.equal(await page.text('b', 'b-1'), '改過的')
  assert.deepEqual(await listed(page), ['a', 'b', 'c', 'n'])
})

test('問的時候剛好多了同一份（同步拉下來的）：一份都不蓋，說沒有放回來', { skip: missing }, async t => {
  const world = await createWorld(t)
  const { text } = await oldPhone(world)
  const phone = world.device('新手機')
  let page = await home(phone)
  page.scope.confirm = () => { page.store.createDocument({ ...parse(JSON.parse(text).entries['mindflow.doc.a']), title: '剛剛收到的' }); return true }
  assert.equal(await restoreFile(page, text), '沒有放回來（這台剛剛多了文件）。備份檔沒有動，再選一次就會以副本加入。')
  await phone.quit()
  page = await home(phone)
  assert.deepEqual((await page.docs()).map(({ id, title }) => ({ id, title })), [{ id: 'a', title: '剛剛收到的' }])
})

test('同步的記號、權杖不帶進來', { skip: missing }, async t => {
  const world = await createWorld(t)
  const { text } = await oldPhone(world)
  const phone = world.device('新手機')
  const page = await home(phone)
  const mark = stored(page, 'mindflow.sync.storeEpoch')
  const dirty = JSON.parse(text)
  Object.assign(dirty.entries, { 'mindflow.sync.storeEpoch': 'old-epoch', 'mindflow.sync.config': JSON.stringify({ token: TOKEN }), 'mindflow.backup.restored': '1', 'mindflow.mobile.update': '{"seen":99}', 'other.app': 'x' })
  assert.match(await restoreFile(page, JSON.stringify(dirty)), WHOLE)
  const everything = JSON.stringify([...phone.storage.memory, ...phone.native.preferences, ...phone.native.secure, ...phone.native.files])
  assert.equal(everything.includes(TOKEN) || everything.includes('old-epoch'), false)
  assert.notEqual(stored(page, 'mindflow.sync.storeEpoch'), mark, '換一個新的記號，同步才會當成第一次、只加不刪')
  for (const key of ['mindflow.backup.restored', 'mindflow.mobile.update', 'other.app']) assert.notEqual(stored(page, key), dirty.entries[key], key)
})

test('放回之後接上同步：認得是同一份，不多出副本，回收筒和收藏都對；電腦也沒有多', { skip: missing }, async t => {
  const world = await createWorld(t)
  const { text, entries } = await oldPhone(world, { sync: true })
  // 舊同步的電腦版跟手機共用同一套合併規則（js/sync-plan.mjs）：這裡用另一台手機當電腦。
  const desk = await home(world.device('電腦'))
  await desk.configure()
  await desk.sync()
  const onDesk = await desk.docs()
  assert.equal(onDesk.length, 4)
  const page = await home(world.device('新手機'))
  assert.match(await restoreFile(page, text), WHOLE)
  await page.configure()
  for (const each of [page, desk, page]) await each.sync()
  assert.deepEqual(rows(parse(stored(page, INDEX)).docs).sort((x, y) => x.id.localeCompare(y.id)), rows(parse(entries[INDEX]).docs).sort((x, y) => x.id.localeCompare(y.id)))
  for (const [key, value] of Object.entries(entries)) if (key !== INDEX && !key.startsWith('mindflow.history.')) assert.equal(stored(page, key), value, key)
  assert.deepEqual((await desk.docs()).map(({ id, where, favorite }) => ({ id, where, favorite })), onDesk.map(({ id, where, favorite }) => ({ id, where, favorite })))
})

test('備份之後電腦又改過：接上同步，電腦改的字不會被備份蓋回去；舊的那版另外留一份，寫明是衝突副本', { skip: missing }, async t => {
  const world = await createWorld(t)
  const { text } = await oldPhone(world, { sync: true })
  const desk = await home(world.device('電腦'))
  await desk.configure()
  await desk.sync()
  await desk.write('a', 'a-1', '甲（電腦後來改的）')
  await desk.sync()
  const page = await home(world.device('新手機'))
  assert.match(await restoreFile(page, text), WHOLE)
  await page.configure()
  for (const each of [page, desk, page, desk]) await each.sync()
  for (const each of [page, desk]) {
    assert.equal(await each.text('a', 'a-1'), '甲（電腦後來改的）')
    const copies = (await each.docs()).filter(({ id }) => !['a', 'b', 'c', 'd'].includes(id))
    assert.deepEqual(copies.map(({ title }) => title.replace(/（.*/u, '（')), ['合約（'])
    assert.match(copies[0].title, /衝突副本/u)
  }
})

test('備份之前手機有還沒送出去的字：放回再接同步就到電腦上', { skip: missing }, async t => {
  const world = await createWorld(t)
  const { page: old } = await oldPhone(world, { sync: true })
  await old.write('a', 'a-1', '甲（手機最後打的）')
  await old.create('手機新的', ['還沒送出去'], { id: 'f' })
  const { text } = await exported(old)
  const desk = await home(world.device('電腦'))
  await desk.configure()
  await desk.sync()
  const page = await home(world.device('新手機'))
  assert.match(await restoreFile(page, text), WHOLE)
  await page.configure()
  for (const each of [page, desk, page]) await each.sync()
  for (const each of [page, desk]) {
    assert.deepEqual((await each.docs()).filter(({ id }) => !id.startsWith('conflict-')).map(({ id }) => id), ['a', 'b', 'c', 'd', 'f'])
    assert.equal(await each.text('a', 'a-1'), '甲（手機最後打的）')
  }
})

test('備份之後在電腦上永久刪除的：放回再接同步，不會回到清單，留在回收筒；之後再刪一次就真的沒了', { skip: missing }, async t => {
  const world = await createWorld(t)
  const { text, entries } = await oldPhone(world, { sync: true })
  const desk = await home(world.device('電腦'))
  await desk.configure()
  await desk.sync()
  await desk.deleteForever('b')
  await desk.sync()
  const phone = world.device('新手機')
  let page = await home(phone)
  assert.match(await restoreFile(page, text), WHOLE)
  await phone.quit()
  page = await home(phone)
  await page.configure()
  for (const each of [page, desk, page]) await each.sync()
  for (const each of [page, desk]) {
    assert.deepEqual((await each.docs()).map(({ id, where }) => [id, where]), [['a', '清單'], ['b', '回收筒'], ['c', '清單'], ['d', '回收筒']])
    assert.equal(stored(each, 'mindflow.doc.b'), entries['mindflow.doc.b'], '內容沒有少')
  }
  // 接上之後就跟平常一樣：從回收筒還原的留著，在電腦上永久刪除的手機也跟著刪。
  world.tick(60_000)
  await page.restore('b')
  for (const each of [page, desk, page]) await each.sync()
  assert.deepEqual(await listed(desk), ['a', 'b', 'c'])
  await desk.deleteForever('b')
  for (const each of [desk, page, desk]) await each.sync()
  for (const each of [page, desk]) assert.deepEqual(await listed(each), ['a', 'c'])
  assert.equal(stored(page, 'mindflow.doc.b'), null)
})

test('接過同步之後才換到另一個雲端：那邊以前刪過同一份，照舊兩邊相加，不會因為曾經整份放回就收進回收筒', { skip: missing }, async t => {
  const world = await createWorld(t, { repos: ['me/x', 'me/y'] })
  const { text } = await oldPhone(world)
  const other = await home(world.device('別台'))
  assert.match(await restoreFile(other, text), WHOLE)
  await other.configure({ repo: 'me/y' })
  await other.sync()
  await other.deleteForever('b')
  await other.sync()
  const page = await home(world.device('新手機'))
  assert.match(await restoreFile(page, text), WHOLE)
  await page.configure({ repo: 'me/x' })
  await page.sync()
  await page.configure({ repo: 'me/y' })
  await page.sync()
  assert.deepEqual(await listed(page), ['a', 'b', 'c'])
})

test('壞掉的備份檔、裡面有打不開的一份：不說全部都好', { skip: missing }, async t => {
  const world = await createWorld(t)
  const { text } = await oldPhone(world)
  const page = await home(world.device('新手機'))
  assert.match(await restoreFile(page, text.slice(0, text.length / 2)), /不是 MindFlow 的備份檔，或檔案已損壞/u)
  assert.equal(isEmpty(page), true)
  const holed = JSON.parse(text)
  holed.entries['mindflow.doc.b'] = holed.entries['mindflow.doc.b'].slice(0, 40)
  assert.equal(await restoreFile(page, JSON.stringify(holed)), '已把備份整份放回來：3 份文件（其中 1 份在回收筒）；《開店流程》在備份檔裡就打不開，沒有放回來。' + WAIT)
  assert.deepEqual(await listed(page), ['a', 'c'])
})

test('備份的目錄壞掉：找得到的文件都放回清單', { skip: missing }, async t => {
  const world = await createWorld(t)
  const { text } = await oldPhone(world)
  const page = await home(world.device('新手機'))
  const holed = JSON.parse(text)
  holed.entries[INDEX] = holed.entries[INDEX].slice(0, 40)
  assert.match(await restoreFile(page, JSON.stringify(holed)), /已把備份整份放回來：4 份文件（其中 0 份在回收筒）/u)
  assert.deepEqual(await listed(page), ['a', 'b', 'c', 'd'])
})

test('較新版本的 App 寫的備份：不整份放回，請他先更新', { skip: missing }, async t => {
  const world = await createWorld(t)
  const { text } = await oldPhone(world)
  const page = await home(world.device('新手機'))
  const newer = JSON.parse(text)
  newer.entries['mindflow.doc.a'] = JSON.stringify({ ...JSON.parse(newer.entries['mindflow.doc.a']), schemaVersion: 999, version: 999 })
  const said = await restoreFile(page, JSON.stringify(newer))
  assert.match(said, /較新版本.*更新/u)
  assert.doesNotMatch(said, WHOLE)
})

// ── 丙版外審（reviews/astra-planc.md）──

const said = page => page.scope.document.querySelector('#dashboard-toast').textContent

test('沒有放回來，真的跟沒按過一樣：離線時永久刪除的，接上同步照樣刪掉，不會跑回清單', { skip: missing }, async t => {
  const world = await createWorld(t)
  const phone = world.device('手機')
  let page = await home(phone)
  await page.create('合約', ['甲'], { id: 'a' })
  await page.configure()
  await page.sync()
  await phone.quit()
  page = await home(phone)
  const { text } = await exported(page)
  await page.deleteForever('a')
  assert.equal(isEmpty(page), true)
  const epoch = stored(page, 'mindflow.sync.storeEpoch')
  phone.localStorageFails = quota('mindflow.doc.')
  assert.match(await restoreFile(page, text), /^沒有放回來/u)
  phone.localStorageFails = null
  assert.equal(stored(page, 'mindflow.sync.storeEpoch'), epoch)
  await page.sync()
  await page.sync()
  assert.deepEqual(await listed(page), [])
})

test('接著同步的手機自己把圖刪光、後悔了再從備份放回：同步之後留在清單，兩台都是', { skip: missing }, async t => {
  const world = await createWorld(t)
  const page = await home(world.device('手機'))
  const desk = await home(world.device('電腦'))
  await page.create('合約', ['甲'], { id: 'a' })
  await page.create('週會', ['乙'], { id: 'b' })
  for (const each of [page, desk]) { await each.configure(); await each.sync() }
  const { text } = await exported(page)
  world.tick(60_000)
  await page.deleteForever('a')
  await page.deleteForever('b')
  for (const each of [page, desk]) await each.sync()
  assert.deepEqual(await listed(desk), [])
  world.tick(60_000)
  assert.match(await restoreFile(page, text), WHOLE)
  for (const each of [page, desk, page]) await each.sync()
  for (const each of [page, desk]) assert.deepEqual((await each.docs()).map(({ id, where }) => [id, where]), [['a', '清單'], ['b', '清單']])
})

test('空間快滿了：圖一定放，設定放完至少要剩 20 萬字、自己取名的版本放完至少要剩一半；沒放的照實說，之後打的字存得進去', { skip: missing }, async t => {
  const world = await createWorld(t)
  const { text, entries } = await oldPhone(world)
  const backup = JSON.parse(text)
  backup.entries['mindflow.named.a'] = JSON.stringify([{ id: 'named-1', name: '定稿', document: { note: 'x'.repeat(40_000) } }])
  const size = keys => keys.reduce((sum, key) => sum + key.length + backup.entries[key].length, 0)
  const documents = size(Object.keys(backup.entries).filter(key => key.startsWith('mindflow.doc.') || key === INDEX))
  const seen = new Set()
  // 從剛好放得下圖，到全部都放得下
  for (const room of [documents + 400, documents + 100_000, documents + ROOM, documents + ROOM + 500, documents + ROOM + 20_000, documents + ROOM + 60_000, documents + HALF, documents + HALF + 60_000]) {
    const phone = world.device(`新手機${room}`)
    let page = await home(phone)
    fillTo(phone, page, room)
    const answer = await restoreFile(page, JSON.stringify(backup))
    assert.match(answer, WHOLE)
    for (const key of Object.keys(entries)) if (key.startsWith('mindflow.doc.')) assert.equal(stored(page, key), entries[key], key)
    assert.deepEqual((await page.docs()).map(({ id }) => id), ['a', 'b', 'c', 'd'])
    const settings = Object.keys(backup.entries).filter(key => key !== INDEX && !/^mindflow\.(?:doc|history)\./u.test(key))
    const placed = settings.filter(key => stored(page, key) === backup.entries[key])
    assert.equal(answer.includes('有些自己取名的版本或設定沒有放回來（圖和字都在）'), placed.length < settings.length, `${room}：${answer}`)
    const spare = FULL - phone.storageUsed()
    if (placed.length) assert.ok(spare >= ROOM, `放了 ${placed.length} 個設定，只剩 ${spare}`)
    if (placed.includes('mindflow.named.a')) assert.ok(spare >= HALF, `放了取名的版本，只剩 ${spare}`)
    seen.add(placed.length === 0 ? '沒放' : placed.length === settings.length ? '全放' : '放一些')
    if (room >= documents + ROOM) {
      page.scope.localStorage.setItem('other.typed', 'x'.repeat(ROOM - 1000))
      await phone.quit()
      page = await home(phone)
      assert.equal(stored(page, 'other.typed').length, ROOM - 1000)
    }
  }
  assert.deepEqual([...seen].sort(), ['全放', '放一些', '沒放'].sort())
})

test('這台已經有自動備份的：從清單上選一份放回來，十份一份都不少、一個字都沒動，也不換位置', { skip: missing }, async t => {
  const world = await createWorld(t)
  const phone = world.device('手機')
  const page = await home(phone)
  await page.create('合約', ['只有最早那份有的字'], { id: 'a' })
  for (let count = 0; count < 12; count += 1) {
    await phone.advance(121_000)
    await page.write('a', 'a-1', `第 ${count} 次`)
  }
  const backups = () => [...phone.native.files].filter(([, text]) => parse(text)?.entries).sort()
  await page.deleteForever('a')
  assert.equal(isEmpty(page), true)
  const before = backups()
  assert.equal(before.length, 10)
  assert.match(await restoreAutomatic(page), WHOLE)
  assert.deepEqual(backups(), before)
})

test('剛裝好的手機，說放好了就馬上被關掉：跟平常資料不見時一樣，從剛存的自動備份救回來', { skip: missing }, async t => {
  const world = await createWorld(t)
  const { text, entries } = await oldPhone(world)
  const phone = world.device('新手機')
  assert.match(await restoreFile(await home(phone), text), WHOLE)
  phone.crash()
  const page = await home(phone)
  assertSame(page, entries)
  assert.equal(said(page), '本機資料不見了，已自動從手機備份還原。')
})

test('舊手機的自動歷史版本不帶過來：之後一直改大張的，別張圖的新字還是放得下', { skip: missing }, async t => {
  const world = await createWorld(t)
  const { text } = await oldPhone(world)
  const backup = JSON.parse(text)
  const big = parse(EXTRAS['mindflow.history.a'])[0]
  backup.entries['mindflow.history.a'] = JSON.stringify(Array.from({ length: 30 }, (_, index) => ({ ...big, id: `snap-${index}`, document: { ...big.document, note: 'x'.repeat(80_000) } })))
  const phone = world.device('新手機')
  let page = await home(phone)
  phone.storageQuota = FULL
  assert.match(await restoreFile(page, JSON.stringify(backup)), WHOLE)
  assertVersions(page, backup.entries)
  for (let count = 0; count < 13; count += 1) {
    await page.write('b', 'b-1', '長'.repeat(200_000 + count))
    await phone.advance(361_000)
  }
  await page.write('c', 'c-1', '新'.repeat(3000))
  await phone.quit()
  page = await home(phone)
  assert.equal(await page.text('c', 'c-1'), '新'.repeat(3000))
})

test('放回來之後一直改到快滿：占的空間跟正式版以副本加入一樣多，不會比較早存不進別張圖的新字', { skip: missing }, async t => {
  const left = {}
  for (const build of [RELEASED, 'dev']) {
    const world = await createWorld(t)
    const old = await world.device('舊手機').boot({ page: 'home', build: RELEASED })
    await old.create('大的', ['大'.repeat(190_000)], { id: 'b' })
    await old.create('小的', ['原來的字'], { id: 'c' })
    const { text } = await exported(old)
    const phone = world.device('新手機')
    let page = await phone.boot({ page: 'home', build })
    phone.storageQuota = FULL
    await restoreFile(page, text)
    const of = async title => (await page.docs()).find(doc => doc.title.startsWith(title)).id
    const write = async (title, words) => { const id = await of(title); await page.write(id, (await page.read(id)).root.children[0].id, words) }
    await phone.advance(61_000)
    for (let count = 0; count < 25; count += 1) {
      await write('大的', '大'.repeat(200_581 + count))
      await phone.advance(361_000)
    }
    left[build] = FULL - phone.storageUsed()
    await write('小的', '新'.repeat(3000))
    await phone.quit()
    page = await phone.boot({ page: 'home', build })
    assert.equal((await page.read(await of('小的'))).root.children[0].text, '新'.repeat(3000), build)
  }
  assert.ok(left.dev >= left[RELEASED] - 500, `正式版剩 ${left[RELEASED]}、這版剩 ${left.dev}`)
})

test('圖多到留不下每一份的版本：圖和設定照放，版本一個都不留', { skip: missing }, async t => {
  const world = await createWorld(t)
  const { text, entries } = await oldPhone(world)
  const phone = world.device('新手機')
  let page = await home(phone)
  const documents = Object.keys(entries).filter(key => key.startsWith('mindflow.doc.') || key === INDEX).reduce((sum, key) => sum + key.length + entries[key].length, 0)
  fillTo(phone, page, documents + 1000)
  assert.match(await restoreFile(page, text), WHOLE)
  assertVersions(page, entries, [])
  await phone.quit()
  page = await home(phone)
  for (const key of Object.keys(entries)) if (key.startsWith('mindflow.doc.')) assert.equal(stored(page, key), entries[key], key)
  assertVersions(page, entries, [])
})

test('放回來之後的自動備份存不進去：一樣說先不要關；馬上被關掉就還是空的，同一個檔再選一次', { skip: missing }, async t => {
  const world = await createWorld(t)
  const { text, entries } = await oldPhone(world)
  const phone = world.device('新手機')
  let page = await home(phone)
  phone.fileFails = ({ op }) => (op === 'writeFile' ? 'error' : null)
  assert.match(await restoreFile(page, text), new RegExp(`${WAIT}$`, 'u'))
  phone.fileFails = null
  phone.crash()
  page = await home(phone)
  assert.equal(isEmpty(page), true)
  assert.match(await restoreFile(page, text), WHOLE)
  await phone.quit()
  assertSame(await home(phone), entries)
})

test('放回來之後照常用：後來存的版本、改的字、設定，重開幾次都不會被備份蓋掉', { skip: missing }, async t => {
  const world = await createWorld(t)
  const { text } = await oldPhone(world)
  const phone = world.device('新手機')
  let page = await home(phone)
  assert.match(await restoreFile(page, text), WHOLE)
  const later = { 'mindflow.history.a': JSON.stringify([{ id: 'unique2', createdAt: '2026-01-01T00:00:00.000Z', title: '合約', nodeCount: 1, document: { id: 'a', title: '合約', root: { id: 'a-root', text: '後來的', children: [] } } }]), 'mindflow.theme.default': 'my-own' }
  for (const [key, value] of Object.entries(later)) page.scope.localStorage.setItem(key, value)
  await phone.advance(121_000)
  phone.crash()
  for (let round = 0; round < 3; round += 1) {
    page = await home(phone)
    for (const [key, value] of Object.entries(later)) assert.equal(stored(page, key), value, `${key} 第 ${round + 1} 次`)
    await phone.quit()
  }
})

test('放到一半被關掉、重開是空的，他先建了一張新圖才再選同一個檔：每一份都拿得到，話也對（每一個寫入點）', { skip: missing }, async t => {
  const world = await createWorld(t)
  const { text, entries } = await oldPhone(world)
  const was = [...parse(entries[INDEX]).docs, ...parse(entries[INDEX]).trash].map(({ title }) => title)
  const phone = world.device('新手機')
  await home(phone)
  await phone.quit()
  const fresh = phone.snapshot()
  let halfway = 0
  for (let nth = 1; ; nth += 1) {
    phone.restore(fresh)
    let page = await home(phone)
    const plan = phone.crashAt({ nth, saved: true })
    await restoreFile(page, text)
    phone.plan = null
    if (!plan.fired) break
    page = await home(phone)
    const bodies = [...phone.storage.memory.keys()].filter(key => key.startsWith('mindflow.doc.')).length
    if (isEmpty(page) && bodies) halfway += 1
    await page.create('新的', ['新字'], { id: 'n' })
    const answer = await restoreFile(page, text)
    await phone.quit()
    page = await home(phone)
    const titles = (await page.docs()).map(({ title }) => title)
    for (const title of [...was, '新的']) assert.ok(titles.some(each => each.startsWith(title)), `第 ${nth} 點（${plan.at}）少了《${title}》：${answer}`)
  }
  assert.ok(halfway >= 3, `要真的碰到只有一半的情形：${halfway}`)
})
