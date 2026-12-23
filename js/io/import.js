/**
 * MindFlow 文件的純邏輯匯入器；解析 JSON／TXT／Markdown，不存取 DOM 或檔案系統。
 */
import { backupDocuments, parseBackupPayload } from '../mobile-backup.mjs'
import { isLayoutName } from '../editor/layout.js'
import { FLOATING_PREFIX, deserializeDoc } from '../editor/model.js'
import { getCustomThemeList, themeIds } from '../editor/themes.js'
import { GUESS_NOTICE, OLE_MESSAGE, decodeText, guessedBig5, isOleFile } from './decode.js'
import { ImportError, LIMITS, checkTextSize } from './formats/common.js'
import { LINK_PREFIX, NOTE_PREFIX, readSignature } from './signature.js'

const DEFAULT_TIMESTAMP = '1970-01-01T00:00:00.000Z'
const DEFAULT_TITLE = '未命名'
const INDEPENDENT_IMPORT_GAP = 520 // 匯入多張圖時彼此錯開的世界座標間距
const MAX_LOOSE_LINES = 8 // 最上層超過這麼多行就是一般清單，不是多張心智圖
const MIN_PLAIN_LINES = 3 // 每一行都沒有下級時，這麼多行就算清單
const VALID_LAYOUTS = new Set([
  'mindmap-right', 'mindmap-left', 'mindmap-both', 'org',
  'tree-left', 'tree-right', 'timeline-h', 'fishbone'
])

/** 匯入原生 MindFlow JSON；保留舊 stub 的字串或物件輸入相容性。 */
export function importDocumentJson(json) {
  const raw = typeof json === 'string' ? JSON.parse(stripBom(json)) : json
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TypeError('MindFlow JSON 必須是文件物件')
  }
  const hasRoot = Boolean(raw.root) && typeof raw.root === 'object' && !Array.isArray(raw.root)
  // 有 root 的就是一張圖（裡面多了什麼欄位都不管）；沒有的才看是不是整份備份，講清楚要去哪裡放回來
  const backup = hasRoot ? null : parseBackupPayload(raw)
  if (backup) {
    throw new ImportError(`這是整份備份（裡面有 ${backupDocuments(backup.entries).length} 份圖），不是單一張圖。請在手機的 MindFlow 打開「設定 → 手機備份 → 從檔案還原」放回去。`)
  }
  if (!hasRoot) {
    throw new ImportError('這不是 MindFlow 的檔：裡面沒有心智圖')
  }
  // 整份沒有一個節點有內容的空殼，匯進來只會是一張空白的圖
  if (!hasContent(raw.root)) throw new ImportError('這不是 MindFlow 的檔：裡面沒有心智圖')
  return deserializeDoc(raw)
}

// 空字串的文字也算（本來就是空白的圖）
function hasContent(node) {
  if (!node || typeof node !== 'object') return false
  if (typeof node.text === 'string' || node.richText || node.image || node.notes || node.link || node.icons?.length) return true
  return Array.isArray(node.children) && node.children.some(hasContent)
}

/**
 * 匯入 .mindflow／.json 檔。.mindflow 一律是自己的；
 * .json 誰都能寫：中心主題、版型名稱、主題名稱都認得才算（own），不然照別家的檔處理。
 */
export function importNativeFile(extension, source) {
  const doc = importDocumentJson(source)
  if (extension === '.mindflow') return { ...doc, own: true }
  const raw = JSON.parse(stripBom(source))
  const known = typeof raw.root.text === 'string' && Array.isArray(raw.root.children) && isLayoutName(raw.layout)
    && (themeIds.includes(raw.themeId) || getCustomThemeList().some(item => item.id === raw.themeId))
  return known ? { ...doc, own: true } : doc
}

/** 匯入純文字縮排大綱。 */
export function importDocumentTxt(source, options = {}) {
  return importOutline(source, { ...options, format: 'txt' })
}

/** 匯入 Markdown 標題／縮排清單大綱。 */
export function importDocumentMarkdown(source, options = {}) {
  return importOutline(source, { ...options, format: 'markdown' })
}

// 別家的檔也可能有這些字（例如電腦裡的路徑），分不出來就照原樣，只講清楚
const OLD_TEXT_NOTICE = '這個檔裡有 \\n、\\0、\\s 或 \\\\。如果是舊版 MindFlow 匯出的文字檔，那是換行、空白節點、空格和反斜線的記號，現在照原樣留著、沒有換回來；要完整搬，請從舊版匯出 MindFlow 檔（.mindflow）。'

/** 首頁匯入 .txt／.md：解碼、擋空檔與加密檔、套上限。 */
export function importTextFile(extension, bytes, name) {
  checkTextSize(extension, bytes.length)
  if (isOleFile(bytes)) throw new ImportError(OLE_MESSAGE)
  const source = decodeText(bytes)
  if (!source.trim()) throw new ImportError('這個檔是空的')
  const doc = importOutline(source, {
    format: extension === '.md' ? 'markdown' : 'txt',
    fileName: String(name || '').replace(/\.[^.]*$/, ''),
    limits: LIMITS
  })
  const notices = []
  if (guessedBig5(bytes)) notices.push(GUESS_NOTICE)
  if (!doc.own && /\\[n0s\\]/u.test(source)) notices.push(OLD_TEXT_NOTICE)
  if (notices.length) doc.notice = notices.join('\n')
  const pictures = extension === '.md' && !doc.own ? webImages(source) : []
  if (pictures.length) doc.dropped = pictures.map(name => `圖片：「${name}」（網路圖片，沒有下載，網址留在文字裡）`)
  return doc
}

// 前面有反斜線的是跳脫；括號寫法要收尾才算。說明裡的中括號、網址裡的圓括號各容一層
const MARKDOWN_IMAGE = /(?<!\\)(?:!\[((?:[^[\]\n]|\[[^[\]\n]*\])*)\](?:\([ \t]*(?:<([^<>\n]*)>|((?:[^\s()]|\([^\s()]*\))+))(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*\)|\[([^\]\n]*)\]|(?![[(]))|<img\b(?:"[^"]*"|'[^']*'|[^>"'])*>)/giu

// 屬性一個一個讀過去，引號裡的字才不會被當成另一個屬性。同名的取第一個
function tagAttributes(tag) {
  const found = new Map()
  for (const [, name, double, single, bare] of tag.slice(4).matchAll(/([^\s"'=<>/`]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gu)) {
    const key = name.toLowerCase()
    if (!found.has(key)) found.set(key, double ?? single ?? bare ?? '')
  }
  return found
}

/** Markdown 裡的網路圖片叫什麼（說明文字，沒有就用檔名）；只點名，不下載。 */
function webImages(source) {
  // 程式碼與註解裡的寫法只是舉例，不是圖。縮排四格的清單項目是節點，其他縮排四格的當程式碼（寧可少報）
  const text = source
    .replace(/^[ \t]*(`{3,}|~{3,})[\s\S]*?(?:^[ \t]*\1.*$|(?![\s\S]))/gmu, '')
    .replace(/^(?: {4}|\t)(?![ \t]*(?:[-*+]|\d+[.)])[ \t]).*$/gmu, '')
    .replace(/<!--[\s\S]*?-->|`[^`\n]*`/gu, '')
  const key = label => label.trim().replace(/\s+/gu, ' ').toLowerCase()
  const refs = new Map([...text.matchAll(/^[ \t]{0,3}\[([^\]]+)\]:[ \t]*<?([^\s>]+)/gmu)].map(match => [key(match[1]), match[2]]))
  const found = new Map()
  for (const match of text.matchAll(MARKDOWN_IMAGE)) {
    const tag = match[0].startsWith('<')
    const attributes = tag ? tagAttributes(match[0]) : null
    const alt = (tag ? attributes.get('alt') : match[1])?.trim()
    // 括號寫法、參照寫法、只寫 ![名稱] 的簡短參照
    const url = tag ? attributes.get('src') : match[2] ?? match[3] ?? refs.get(key(match[4] || match[1]))
    if (/^(?:https?:)?\/\//iu.test(url || '')) found.set(`${alt}\n${url}`, alt || fileNameOf(url))
  }
  return [...found.values()]
}

function fileNameOf(url) {
  const last = url.split(/[?#]/u)[0].split('/').filter(Boolean).pop() || url
  try { return decodeURIComponent(last) } catch { return last }
}

/**
 * 將大綱文字轉成 Doc。
 * 預設 metadata 與 ID 都由輸入內容決定，確保相同輸入可得到相同輸出；
 * UI 若要每次匯入成新文件，可由 options 傳入 id、timestamp 或 idFactory。
 */
export function importOutline(source, options = {}) {
  const { body: text, own, format: signed } = readSignature(stripBom(String(source ?? '')).replace(/\r\n?/g, '\n'))
  // 自家檔照記號上的格式讀（改了副檔名也一樣）；匯得出去就要匯得回來，不套上限
  const format = signed || normalizeFormat(options.format, text)
  const limits = own ? undefined : options.limits
  const tokens = own ? tokenizeOwn(text, format) : tokenizeOutline(text, format, options)
  const hash = hashString(`${format}\n${text}`)
  const makeId = createIdProvider(options.idFactory, hash)
  const fileName = String(options.fileName || '').trim()
  const { root, wrapped } = buildTree(tokens, makeId, fileName, own)
  if (limits) checkLimits(root, limits)
  const timestamp = validDateString(options.timestamp) ? options.timestamp : DEFAULT_TIMESTAMP
  const derivedTitle = (wrapped ? root.text : root.text.split('\n')[0]).trim().slice(0, 100) || DEFAULT_TITLE
  const title = typeof options.title === 'string' && options.title.trim()
    ? options.title.trim()
    : derivedTitle

  return {
    // 自家匯出、原封不動的檔才有這個欄位
    ...(own ? { own: true } : {}),
    id: typeof options.id === 'string' && options.id ? options.id : `doc_import_${hash}`,
    title,
    createdAt: validDateString(options.createdAt) ? options.createdAt : timestamp,
    updatedAt: validDateString(options.updatedAt) ? options.updatedAt : timestamp,
    root,
    layout: VALID_LAYOUTS.has(options.layout) ? options.layout : 'mindmap-both',
    themeId: typeof options.themeId === 'string' && options.themeId ? options.themeId : 'classic-blue',
    relations: [],
    summaries: [],
    canvas: {
      background: typeof options.background === 'string' ? options.background : '#f5f5f5',
      watermark: Boolean(options.watermark)
    }
  }
}

// 自家格式照匯出的寫法逐行讀，不猜
function tokenizeOwn(source, format) {
  const tokens = []
  for (const line of source.split('\n')) {
    const content = line.replace(/^ +/u, '')
    const spaces = line.length - content.length
    const previous = tokens[tokens.length - 1]
    if (previous && content.startsWith(NOTE_PREFIX)) {
      const note = unescapeOutlineText(content.slice(NOTE_PREFIX.length))
      previous.notes = previous.notes === undefined ? note : `${previous.notes}\n${note}`
    } else if (previous && content.startsWith(LINK_PREFIX)) previous.link = content.slice(LINK_PREFIX.length)
    else if (format !== 'markdown') tokens.push({ depth: spaces / 2, text: unescapeOutlineText(content) })
    else if (content.startsWith('# ')) tokens.push({ depth: 0, text: unescapeOutlineText(content.slice(2)) })
    else if (content.startsWith('- ')) tokens.push({ depth: spaces / 2 + 1, text: unescapeOutlineText(content.slice(2)) })
  }
  return tokens
}

// 別家的檔一個字都不動：反斜線、\n 照原樣
function tokenizeOutline(source, format, options) {
  const tabSize = clampInteger(options.tabSize, 1, 16, 2)
  const lines = source.split('\n')
  const tokens = []
  let indentLevels = [0]
  let activeHeadingDepth = null

  for (let at = 0; at < lines.length; at += 1) {
    const rawLine = lines[at]
    if (/^[ \t]*$/u.test(rawLine)) continue
    // 每一行最多一個節點，超過就不用再讀下去
    if (options.limits && tokens.length > options.limits.nodes) throw tooManyNodes(options.limits)

    // 程式碼區塊整塊原樣放進上一個節點的備註，裡面的 #、- 不解讀
    const fence = format === 'markdown' ? rawLine.match(/^[ \t]*(`{3,}(?=[^`]*$)|~{3,})/u) : null
    if (fence) {
      const end = closingFence(lines, at, fence[1])
      const block = lines.slice(at, end + 1).join('\n')
      const previous = tokens[tokens.length - 1]
      if (previous) previous.notes = previous.notes ? `${previous.notes}\n\n${block}` : block
      else tokens.push({ depth: 0, text: block })
      at = end
      continue
    }

    if (format === 'markdown') {
      const heading = rawLine.match(/^[ \t]{0,3}(#{1,6})[ \t]+(.*)$/u)
      if (heading) {
        const depth = heading[1].length - 1
        tokens.push({ depth, text: heading[2], heading: true })
        activeHeadingDepth = depth
        indentLevels = [0]
        continue
      }
    }

    const list = format === 'markdown'
      ? rawLine.match(/^([ \t]*)(?:[-+*]|\d+[.)])[ \t]+(.*)$/u)
      : null
    const leading = list ? list[1] : (rawLine.match(/^[ \t]*/u)?.[0] || '')
    const content = list ? list[2] : rawLine.slice(leading.length)
    const column = indentationWidth(leading, tabSize)
    const relativeDepth = resolveIndentDepth(column, indentLevels)
    const baseDepth = format === 'markdown' && activeHeadingDepth !== null
      ? activeHeadingDepth + 1
      : 0
    const token = { depth: baseDepth + relativeDepth, text: content }
    tokens.push(token)

    // 「- ```js」開頭的清單項：後面真的有收尾才當成區塊
    const opened = list ? content.match(/^(`{3,}(?=[^`]*$)|~{3,})/u) : null
    if (opened) {
      const end = closingFence(lines, at, opened[1])
      if (end < lines.length) {
        token.notes = lines.slice(at + 1, end + 1).join('\n')
        at = end
      }
    }
  }
  return tokens
}

// 回傳收尾那一行的索引；沒有收尾就是整份剩下的都算（回傳 lines.length）
function closingFence(lines, start, mark) {
  const closing = new RegExp(`^[ \\t]*${mark[0]}{${mark.length},}[ \\t]*$`, 'u')
  for (let at = start + 1; at < lines.length; at += 1) if (closing.test(lines[at])) return at
  return lines.length
}

function resolveIndentDepth(column, levels) {
  if (column <= 0) return 0
  const exact = levels.indexOf(column)
  if (exact >= 0) {
    levels.length = exact + 1
    return exact
  }

  while (levels.length > 1 && column < levels[levels.length - 1]) levels.pop()
  if (column > levels[levels.length - 1]) levels.push(column)
  return levels.length - 1
}

function indentationWidth(value, tabSize) {
  let column = 0
  for (const character of value) {
    if (character === '\t') column += tabSize - (column % tabSize)
    else column += 1
  }
  return column
}

function buildTree(tokens, makeId, fileName, own = false) {
  if (tokens.length === 0) return { root: createImportedNode('', makeId(0)), wrapped: false }

  // 每個零層項目和它底下的內容是一組；第一個一級標題那組當中心
  const groups = []
  tokens.forEach((token, index) => {
    if (groups.length === 0 || token.depth <= 0) groups.push([])
    groups[groups.length - 1].push({ ...token, index })
  })
  const titled = groups.findIndex(group => group[0].heading && group[0].depth === 0)
  const loose = groups.length - (titled >= 0 ? 1 : 0)
  // 自家檔的每個零層項目就是一張圖；「清單掛在檔名底下」只用在別家的檔
  const wrapped = !own && (loose > MAX_LOOSE_LINES || (groups.length >= MIN_PLAIN_LINES && groups.every(group => group.length === 1)))

  if (wrapped) {
    // 沒有一級標題時用檔名當中心，最高層的標題和零層行同一層
    if (titled < 0) {
      const headings = tokens.filter(token => token.heading).map(token => token.depth)
      const lift = headings.length ? Math.min(...headings) : 0
      if (lift > 0) {
        const first = tokens.findIndex(token => token.heading)
        const lifted = tokens.map((token, index) => index < first ? token : { ...token, depth: token.depth - lift })
        return buildTree(lifted.map(token => ({ ...token, heading: false })), makeId, fileName)
      }
    }
    const nodes = groups.map(group => buildGroup(group, makeId))
    const root = titled >= 0 ? nodes[titled] : createImportedNode(fileName || DEFAULT_TITLE, makeId(tokens.length))
    const before = titled >= 0 ? nodes.slice(0, titled) : nodes
    const after = titled >= 0 ? nodes.slice(titled + 1) : []
    root.children = [...before, ...root.children, ...after]
    return { root, wrapped: titled < 0 }
  }

  // 匯出端會把每張獨立心智圖輸出成另一個零層段落；匯入時要還原成獨立心智圖
  // （root 的直屬子節點 + 座標 token），並讓它底下的縮排項目掛在它身上，
  // 而不是全部拉平成主圖的子節點。
  const nodes = groups.map(group => buildGroup(group, makeId))
  const [root] = nodes.splice(Math.max(0, titled), 1)
  nodes.forEach((node, index) => {
    node.icons = [`${FLOATING_PREFIX}${INDEPENDENT_IMPORT_GAP * (index + 1)},${-INDEPENDENT_IMPORT_GAP}`]
    root.children.push(node)
  })
  return { root, wrapped: false }
}

function buildGroup(tokens, makeId) {
  const create = token => {
    const node = createImportedNode(token.text, makeId(token.index))
    if (token.notes !== undefined) node.notes = token.notes
    if (token.link) node.link = token.link
    return node
  }
  const root = create(tokens[0])
  const stack = [root]
  for (let index = 1; index < tokens.length; index += 1) {
    const node = create(tokens[index])
    const depth = Math.max(1, Math.min(tokens[index].depth, stack.length))
    stack[depth - 1].children.push(node)
    stack[depth] = node
    stack.length = depth + 1
  }
  return root
}

const tooManyNodes = limits => new ImportError(`節點超過 ${limits.nodes} 個，太大了，沒有匯入。請拆成幾個檔再匯入`)

function checkLimits(root, limits) {
  const nodes = [root]
  const depths = [0]
  for (let index = 0; index < nodes.length; index += 1) {
    const { children } = nodes[index]
    if (children.length && depths[index] >= limits.depth) throw new ImportError(`層數超過 ${limits.depth} 層，沒有匯入`)
    for (const child of children) {
      nodes.push(child)
      depths.push(depths[index] + 1)
    }
    if (nodes.length > limits.nodes) throw tooManyNodes(limits)
  }
}

function createImportedNode(text, id) {
  return {
    id,
    text: String(text ?? ''),
    children: [],
    collapsed: false,
    side: null,
    style: {},
    notes: null,
    link: null,
    icons: [],
    image: null
  }
}

function createIdProvider(factory, hash) {
  const used = new Set()
  return index => {
    const proposed = typeof factory === 'function' ? factory(index) : `node_${hash}_${index.toString(36)}`
    const base = typeof proposed === 'string' && proposed ? proposed : `node_${hash}_${index.toString(36)}`
    let id = base
    let suffix = 1
    while (used.has(id)) {
      id = `${base}_${suffix}`
      suffix += 1
    }
    used.add(id)
    return id
  }
}

function unescapeOutlineText(value) {
  const source = String(value ?? '')
  if (source === '\\0') return ''
  let result = ''
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]
    if (character !== '\\' || index === source.length - 1) {
      result += character
      continue
    }

    const next = source[index + 1]
    if (next === '\\') result += '\\'
    else if (next === 'n') result += '\n'
    else if (next === 'r') result += '\r'
    else if (next === 't') result += '\t'
    else if (next === 's') result += ' '
    else if (next === '0') result += '\0'
    else if (next === 'u' && /^[0-9a-f]{4}$/iu.test(source.slice(index + 2, index + 6))) {
      result += String.fromCharCode(Number.parseInt(source.slice(index + 2, index + 6), 16))
      index += 4
    } else {
      // 未知跳脫保持原字面，避免匯入一般文字時吞掉反斜線。
      result += `\\${next}`
    }
    index += 1
  }
  return result
}

function normalizeFormat(format, source) {
  if (format === 'txt' || format === 'text') return 'txt'
  if (format === 'md' || format === 'markdown') return 'markdown'
  return /^(?:[ \t]{0,3}#{1,6}[ \t]+|[ \t]*(?:[-+*]|\d+[.)])[ \t]+)/mu.test(source)
    ? 'markdown'
    : 'txt'
}

function stripBom(value) {
  return value.charCodeAt(0) === 0xfeff ? value.slice(1) : value
}

function validDateString(value) {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value))
}

function clampInteger(value, min, max, fallback) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.trunc(number))) : fallback
}

// FNV-1a 32-bit 足以提供短而穩定的匯入 ID；索引再保證同文件內唯一。
function hashString(value) {
  let hash = 0x811c9dc5
  for (const character of String(value)) {
    const codePoint = character.codePointAt(0)
    hash ^= codePoint
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36).padStart(7, '0')
}
