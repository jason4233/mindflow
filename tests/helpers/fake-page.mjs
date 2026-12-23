/**
 * 假網頁（只給 tests/helpers/crash-device.mjs 用）：剛好夠讓真的 js/dashboard.js、js/settings.js 在 Node 裡跑起來。
 */

const camel = name => name.replace(/-([a-z])/gu, (_match, letter) => letter.toUpperCase())

class FakeClassList {
  #names = new Set()
  add(...names) { names.forEach(name => this.#names.add(name)) }
  remove(...names) { names.forEach(name => this.#names.delete(name)) }
  toggle(name, force = !this.#names.has(name)) { force ? this.add(name) : this.remove(name); return force }
  contains(name) { return this.#names.has(name) }
  set(value) { this.#names = new Set(String(value).split(/\s+/u).filter(Boolean)) }
  toString() { return [...this.#names].join(' ') }
}

export class FakeNode extends EventTarget {}

const VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'link', 'meta', 'source'])
/** 夠用的 html：標籤、雙引號的屬性、文字。 */
function parseInto(parent, html) {
  const open = [parent]
  for (const [token] of html.matchAll(/<!--[\s\S]*?-->|<\/?[a-z][^>]*>|[^<]+/giu)) {
    if (token.startsWith('<!--')) continue
    const tag = /^<(\/?)([\w-]+)([^>]*)>$/u.exec(token)
    if (!tag) {
      if (token.trim()) open.at(-1).append(parent.ownerDocument.createTextNode(token.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')))
    } else if (tag[1]) {
      const from = open.findLastIndex(({ tagName }) => tagName === tag[2].toUpperCase())
      if (from > 0) open.length = from
    } else {
      const element = parent.ownerDocument.createElement(tag[2])
      for (const [, name, value = ''] of tag[3].matchAll(/([\w:-]+)(?:="([^"]*)")?/gu)) element.setAttribute(name, value)
      open.at(-1).append(element)
      if (!VOID_TAGS.has(tag[2]) && !tag[3].endsWith('/')) open.push(element)
    }
  }
}

/** 一個元素；事件會往上層冒泡（handler 屬性不支援，程式都用 addEventListener）。 */
export class FakeElement extends FakeNode {
  #text = ''
  #html = null
  constructor(document, tagName = 'div') {
    super()
    this.ownerDocument = document
    this.tagName = tagName.toUpperCase()
    this.children = []
    this.parentElement = null
    this.dataset = {}
    this.attributes = {}
    this.classList = new FakeClassList()
    this.style = { setProperty(name, value) { this[name] = value }, removeProperty(name) { delete this[name] } }
    this.hidden = false
    this.value = ''
    this.contentEditable = 'inherit'
    if (tagName === 'template') this.content = new FakeElement(document, 'fragment')
  }
  get className() { return this.classList.toString() }
  set className(value) { this.classList.set(value) }
  get parentNode() { return this.parentElement }
  get childNodes() { return this.children }
  get firstChild() { return this.children[0] ?? null }
  get isConnected() { return this === this.ownerDocument.documentElement || Boolean(this.parentElement?.isConnected) }
  get isContentEditable() { return this.contentEditable === 'true' }

  get textContent() { return this.children.length ? this.children.map(child => child.textContent).join('') : this.#text }
  set textContent(value) { this.replaceChildren(); this.#text = String(value ?? ''); this.#html = null }
  get innerText() { return this.textContent }
  set innerText(value) { this.textContent = value }
  get innerHTML() { return this.#html ?? this.textContent.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') }
  set innerHTML(value) {
    this.textContent = ''
    parseInto(this, String(value))
    this.#html = String(value)
  }

  append(...items) {
    for (const item of items) {
      if (!(item instanceof FakeElement)) { this.#text += String(item); continue }
      item.remove()
      item.parentElement = this
      this.children.push(item)
    }
  }
  appendChild(item) { this.append(item); return item }
  prepend(...items) { const rest = this.children.splice(0); this.append(...items, ...rest) }
  insertBefore(item) { this.append(item); return item }
  replaceChildren(...items) { for (const child of this.children.splice(0)) child.parentElement = null; this.append(...items) }
  removeChild(item) { item.remove(); return item }
  insertAdjacentElement(_position, item) { this.parentElement.append(item); return item }
  scrollIntoView() {}
  add(option) { this.append(option) }
  before(...items) {
    const parent = this.parentElement
    const { children } = parent
    parent.append(...items)
    children.splice(children.indexOf(this), 0, ...children.splice(-items.length))
  }
  get firstElementChild() { return this.children[0] ?? null }
  remove() {
    const siblings = this.parentElement?.children
    if (siblings) siblings.splice(siblings.indexOf(this), 1)
    this.parentElement = null
  }
  contains(other) {
    if (!(other instanceof FakeElement)) return false
    for (let node = other; node; node = node.parentElement) if (node === this) return true
    return false
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value)
    if (name.startsWith('data-')) this.dataset[camel(name.slice(5))] = String(value)
    if (name === 'class') this.className = value
    if (['id', 'value'].includes(name)) this[name] = String(value)
    if (['hidden', 'open'].includes(name)) this[name] = true
  }
  getAttribute(name) { return this.attributes[name] ?? null }
  hasAttribute(name) { return name in this.attributes }
  removeAttribute(name) { delete this.attributes[name] }

  /** 只認單一節點的選擇器：標籤、#id、.class、[data-x]、[data-x="值"]，可以連寫、可以用逗號分開；其他一律不相符。 */
  matches(selector) {
    return String(selector).split(',').some(part => {
      const text = part.trim()
      const tokens = text.match(/^[a-z][a-z0-9]*|#[\w-]+|\.[\w-]+|\[[\w-]+(?:="[^"]*")?\]/giu) ?? []
      if (!tokens.length || tokens.join('') !== text) return false
      return tokens.every(token => {
        if (token[0] === '#') return this.id === token.slice(1)
        if (token[0] === '.') return this.classList.contains(token.slice(1))
        if (token[0] !== '[') return this.tagName === token.toUpperCase()
        const [, name, value] = /^\[([\w-]+)(?:="([^"]*)")?\]$/u.exec(token)
        const actual = name.startsWith('data-') ? this.dataset[camel(name.slice(5))] : this.attributes[name]
        return value === undefined ? actual !== undefined : actual === value
      })
    })
  }
  closest(selector) {
    for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node
    return null
  }
  querySelectorAll(selector) {
    const found = []
    const visit = node => { for (const child of node.children) { if (child.matches(selector)) found.push(child); visit(child) } }
    visit(this)
    return found
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null }

  focus() {
    const previous = this.ownerDocument.activeElement
    if (previous === this) return
    this.ownerDocument.activeElement = this
    previous?.dispatchEvent(new Event('blur'))
    this.dispatchEvent(new Event('focus'))
  }
  blur() {
    if (this.ownerDocument.activeElement !== this) return
    this.ownerDocument.activeElement = this.ownerDocument.body
    this.dispatchEvent(new Event('blur'))
  }
  click() { if (!this.disabled) this.fire('click') }
  select() {}
  showModal() { this.open = true }
  close(value = this.returnValue) {
    Object.assign(this, { open: false, returnValue: value })
    this.dispatchEvent(new Event('close'))
  }
  getBoundingClientRect() { return { left: 0, top: 0, right: 100, bottom: 30, width: 100, height: 30, x: 0, y: 0 } }
  get offsetWidth() { return 100 }
  get offsetHeight() { return 30 }
  get clientWidth() { return 1280 }
  get clientHeight() { return 800 }

  /** 使用者的動作：從這個元素開始往上冒泡到 document 與 window。 */
  fire(type, init = {}) {
    let stopped = false
    const event = {
      type, target: this, defaultPrevented: false, isComposing: false, repeat: false,
      ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, key: '', code: '',
      preventDefault() { this.defaultPrevented = true },
      stopPropagation() { stopped = true },
      stopImmediatePropagation() { stopped = true },
      ...init
    }
    const path = []
    for (let node = this; node; node = node.parentElement) path.push(node)
    path.push(this.ownerDocument.defaultView)
    for (const target of path) {
      if (stopped) break
      target?.dispatchEvent(Object.assign(new Event(type), { realEvent: event }))
    }
    return event
  }
  /** 監聽者要看到上面組好的事件物件（target 是最初的元素），不是 Node 的 Event。 */
  addEventListener(type, listener, options) {
    if (typeof listener !== 'function') return
    this.wrapped ??= new Map()
    // 真的瀏覽器把監聽者丟的錯印在主控台就算了；測試預設要看得到，故意讓它出錯的那幾格自己設 document.uncaught = []。
    const wrapped = event => {
      try { return listener.call(this, event.realEvent ?? event) } catch (error) {
        const { uncaught } = this.ownerDocument
        if (!uncaught) throw error
        uncaught.push(error)
      }
    }
    this.wrapped.set(`${type}:${this.#listenerId(listener)}`, wrapped)
    super.addEventListener(type, wrapped, options)
  }
  removeEventListener(type, listener, options) {
    const wrapped = this.wrapped?.get(`${type}:${this.#listenerId(listener)}`)
    if (wrapped) super.removeEventListener(type, wrapped, options)
  }
  #listenerIds = new WeakMap()
  #nextListenerId = 1
  #listenerId(listener) {
    if (typeof listener !== 'function') return 0
    if (!this.#listenerIds.has(listener)) this.#listenerIds.set(listener, this.#nextListenerId++)
    return this.#listenerIds.get(listener)
  }
}

export class FakeDocument extends FakeElement {
  constructor() {
    super(null, 'document')
    this.ownerDocument = this
    this.defaultView = null
    this.visibilityState = 'visible'
    this.documentElement = new FakeElement(this, 'html')
    this.head = new FakeElement(this, 'head')
    this.body = new FakeElement(this, 'body')
    this.activeElement = this.body
    this.title = ''
    this.append(this.documentElement)
    this.documentElement.append(this.head, this.body)
  }
  get hidden() { return this.visibilityState === 'hidden' }
  set hidden(_value) { /* 由 visibilityState 決定 */ }
  element(id, parent = this.body) {
    const element = new FakeElement(this, 'div')
    element.id = id
    parent.append(element)
    return element
  }
  createElement(tagName) { return new FakeElement(this, tagName) }
  createElementNS(_namespace, tagName) { return new FakeElement(this, tagName) }
  createDocumentFragment() { return new FakeElement(this, 'fragment') }
  createTextNode(text) { const node = new FakeElement(this, '#text'); node.textContent = text; return node }
  createRange() { return inert('range') }
  execCommand() { return false }
  queryCommandState() { return false }
  /** html 裡寫死的 #id 元素：第一次問就建一個空的。 */
  querySelector(selector) {
    const found = super.querySelector(selector)
    if (found || !/^#[\w-]+$/u.test(selector)) return found
    return this.element(selector.slice(1))
  }
  getElementById(id) { return this.querySelector(`#${id}`) }
}

/** 什麼都不做的替身：可以呼叫、可以 new、取任何屬性都還是替身。 */
export function inert(name = 'inert') {
  const target = function () {}
  return new Proxy(target, {
    get(_target, key) {
      if (key === 'then') return undefined
      if (key === Symbol.toPrimitive) return () => ''
      if (key === Symbol.iterator) return function * () {}
      if (key === 'toString') return () => `[替身 ${name}]`
      return inert(name)
    },
    set: () => true,
    has: () => true,
    apply: () => inert(name),
    construct: () => inert(name)
  })
}
