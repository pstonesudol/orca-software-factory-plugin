// Minimal DOM stub for running the panel script under node --test without a dependency.
// It covers only the node and event features the panel uses.

class FakeNode {
  constructor(tagName, ownerDocument) {
    this.ownerDocument = ownerDocument
    this.parentNode = null
    this.childNodes = []
    this._text = ''
    this._attrs = new Map()
    this._listeners = new Map()
    this._styles = new Map()
    this.offsetHeight = 0
    this.offsetWidth = 0

    if (tagName === null) {
      this.nodeType = 3
      this.tagName = '#text'
    } else {
      this.nodeType = 1
      this.tagName = tagName.toUpperCase()
      this.hidden = false
      this.disabled = false
      this.open = false
      this.value = ''
      this.type = ''
    }
  }

  get children() {
    return this.childNodes.filter((node) => node.nodeType === 1)
  }

  get firstChild() {
    return this.childNodes.length > 0 ? this.childNodes[0] : null
  }

  get options() {
    return this.childNodes.filter((node) => node.nodeType === 1 && node.tagName === 'OPTION')
  }

  get textContent() {
    if (this.nodeType === 3) return this._text
    return this.childNodes.map((node) => node.textContent).join('')
  }

  set textContent(value) {
    const text = value === null || value === undefined ? '' : String(value)
    if (this.nodeType === 3) {
      this._text = text
      return
    }
    this._detachChildren()
    if (text.length > 0) {
      const textNode = new FakeNode(null, this.ownerDocument)
      textNode._text = text
      textNode.parentNode = this
      this.childNodes.push(textNode)
    }
  }

  get style() {
    const node = this
    return {
      setProperty: function (name, value) {
        node._styles.set(String(name), String(value))
      },
      getPropertyValue: function (name) {
        return node._styles.get(String(name)) || ''
      },
      removeProperty: function (name) {
        const key = String(name)
        const before = node._styles.get(key) || ''
        node._styles.delete(key)
        return before
      },
    }
  }

  getBoundingClientRect() {
    return {
      top: 0,
      left: 0,
      right: this.offsetWidth,
      bottom: this.offsetHeight,
      width: this.offsetWidth,
      height: this.offsetHeight,
    }
  }

  get id() {
    return this._attrs.get('id') || ''
  }

  set id(value) {
    this._attrs.set('id', String(value))
  }

  get className() {
    return this._attrs.get('class') || ''
  }

  set className(value) {
    this._attrs.set('class', String(value))
  }

  get classList() {
    const node = this
    function names() {
      return node.className.split(/\s+/).filter(Boolean)
    }
    return {
      add: function () {
        const set = new Set(names())
        for (const name of arguments) set.add(String(name))
        node.className = Array.from(set).join(' ')
      },
      remove: function () {
        const set = new Set(names())
        for (const name of arguments) set.delete(String(name))
        node.className = Array.from(set).join(' ')
      },
      contains: function (name) {
        return names().indexOf(String(name)) !== -1
      },
      toggle: function (name, force) {
        const wanted = force === undefined ? !this.contains(name) : Boolean(force)
        if (wanted) this.add(name)
        else this.remove(name)
        return wanted
      },
    }
  }

  _detachChildren() {
    for (const child of this.childNodes) child.parentNode = null
    this.childNodes = []
  }

  appendChild(node) {
    if (node.parentNode) node.parentNode.removeChild(node)
    node.parentNode = this
    this.childNodes.push(node)
    return node
  }

  removeChild(node) {
    const index = this.childNodes.indexOf(node)
    if (index === -1) throw new Error('node is not a child')
    this.childNodes.splice(index, 1)
    node.parentNode = null
    return node
  }

  setAttribute(name, value) {
    const key = String(name)
    const text = String(value)
    if (key === 'class') this.className = text
    else if (key === 'id') this.id = text
    else if (key === 'hidden') this.hidden = true
    else if (key === 'disabled') this.disabled = true
    else if (key === 'open') this.open = true
    else this._attrs.set(key, text)
  }

  getAttribute(name) {
    const key = String(name)
    if (this._attrs.has(key)) return this._attrs.get(key)
    if (key === 'class') return null
    if (key === 'id') return null
    return null
  }

  hasAttribute(name) {
    return this._attrs.has(String(name))
  }

  removeAttribute(name) {
    const key = String(name)
    if (key === 'hidden') this.hidden = false
    else if (key === 'disabled') this.disabled = false
    else if (key === 'open') this.open = false
    else this._attrs.delete(key)
  }

  addEventListener(type, listener) {
    const key = String(type)
    if (!this._listeners.has(key)) this._listeners.set(key, [])
    this._listeners.get(key).push(listener)
  }

  removeEventListener(type, listener) {
    const key = String(type)
    const list = this._listeners.get(key)
    if (!list) return
    const index = list.indexOf(listener)
    if (index !== -1) list.splice(index, 1)
  }

  dispatchEvent(type, event) {
    let name = type
    let details = event
    if (type && typeof type === 'object') {
      details = type
      name = type.type
    }
    const evt = details || {
      type: name,
      target: this,
      currentTarget: this,
      preventDefault: function () {},
      stopPropagation: function () {},
    }
    const list = this._listeners.get(String(name)) || []
    for (const listener of list.slice()) listener.call(this, evt)
    return true
  }

  focus(options) {
    this.ownerDocument.activeElement = this
    this._focusOptions = options && typeof options === 'object' ? options : null
  }

  blur() {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null
  }

  click() {
    this.dispatchEvent('click', {
      type: 'click',
      target: this,
      currentTarget: this,
      preventDefault: function () {},
      stopPropagation: function () {},
    })
  }
}

export function createDocument() {
  const document = {
    createElement: function (tag) {
      return new FakeNode(tag, document)
    },
    createTextNode: function (text) {
      const node = new FakeNode(null, document)
      node._text = String(text)
      return node
    },
    getElementById: function (id) {
      function find(node, wanted) {
        if (node.nodeType === 1 && node.id === wanted) return node
        for (const child of node.childNodes) {
          const found = find(child, wanted)
          if (found) return found
        }
        return null
      }
      return find(document.documentElement, String(id))
    },
    activeElement: null,
    body: null,
    documentElement: null,
  }
  const html = new FakeNode('html', document)
  const body = new FakeNode('body', document)
  html.appendChild(body)
  document.documentElement = html
  document.body = body
  return document
}

export function createPanelDocument() {
  const document = createDocument()

  const title = document.createElement('h1')
  title.textContent = 'Software Factory'

  const statusLine = document.createElement('p')
  statusLine.id = 'status-line'
  statusLine.className = 'status'

  const statusDot = document.createElement('span')
  statusDot.id = 'status-dot'
  statusDot.className = 'status-dot'
  statusDot.setAttribute('aria-hidden', 'true')
  statusDot.hidden = true

  const statusLive = document.createElement('span')
  statusLive.id = 'status-live'
  statusLive.className = 'status-words'
  statusLive.setAttribute('role', 'status')
  statusLive.textContent = 'Reading factory status...'

  const statusAge = document.createElement('span')
  statusAge.id = 'status-age'
  statusAge.className = 'status-age'

  statusLine.appendChild(statusDot)
  statusLine.appendChild(statusLive)
  statusLine.appendChild(statusAge)

  const filterRow = document.createElement('div')
  filterRow.id = 'filter-row'
  filterRow.className = 'filter-row'
  filterRow.hidden = true

  const label = document.createElement('label')
  label.setAttribute('for', 'repo-filter')
  label.textContent = 'Project'

  const select = document.createElement('select')
  select.id = 'repo-filter'

  filterRow.appendChild(label)
  filterRow.appendChild(select)

  const headerActions = document.createElement('div')
  headerActions.className = 'header-actions'

  const refresh = document.createElement('button')
  refresh.id = 'refresh'
  refresh.className = 'icon-button'
  refresh.type = 'button'
  refresh.setAttribute('title', 'Refresh')
  const refreshGlyph = document.createElement('span')
  refreshGlyph.setAttribute('aria-hidden', 'true')
  refreshGlyph.textContent = '\u21bb'
  const refreshHidden = document.createElement('span')
  refreshHidden.className = 'visually-hidden'
  refreshHidden.textContent = 'Refresh'
  const refreshWord = document.createElement('span')
  refreshWord.id = 'refresh-word'
  refreshWord.className = 'refresh-word'
  refreshWord.setAttribute('aria-hidden', 'true')
  refreshWord.hidden = true
  refreshWord.textContent = 'Refresh'
  refresh.appendChild(refreshGlyph)
  refresh.appendChild(refreshHidden)
  refresh.appendChild(refreshWord)

  const openSettings = document.createElement('button')
  openSettings.id = 'open-settings'
  openSettings.type = 'button'
  openSettings.textContent = 'Settings'
  headerActions.appendChild(refresh)
  headerActions.appendChild(openSettings)

  const header = document.createElement('header')
  header.id = 'app-header'
  header.appendChild(title)
  header.appendChild(statusLine)
  header.appendChild(filterRow)
  header.appendChild(headerActions)

  const notices = document.createElement('div')
  notices.id = 'notices'

  const demoBanner = document.createElement('div')
  demoBanner.id = 'demo-banner'
  demoBanner.className = 'banner'
  demoBanner.hidden = true
  demoBanner.textContent = 'Sample data (demo mode)'

  const content = document.createElement('main')
  content.id = 'content'

  const sessionStatus = document.createElement('p')
  sessionStatus.id = 'session-status'
  sessionStatus.className = 'visually-hidden'
  sessionStatus.setAttribute('role', 'status')
  sessionStatus.setAttribute('aria-live', 'polite')

  document.body.appendChild(header)
  document.body.appendChild(notices)
  document.body.appendChild(demoBanner)
  document.body.appendChild(content)
  document.body.appendChild(sessionStatus)

  return {
    document,
    header,
    title,
    statusLine,
    statusDot,
    statusLive,
    statusAge,
    openSettings,
    refresh,
    refreshGlyph,
    refreshHidden,
    refreshWord,
    demoBanner,
    filterRow,
    label,
    select,
    notices,
    content,
    sessionStatus,
  }
}

export function walk(root, visit) {
  const nodes = []
  function step(node) {
    nodes.push(node)
    if (visit) visit(node)
    for (const child of node.childNodes) step(child)
  }
  step(root)
  return nodes
}

export function passEventThroughNodeThenWindow(node, windowListeners, event) {
  const details = event || {}
  let propagationStopped = false
  const evt = {
    type: details.type || 'keydown',
    key: details.key || '',
    repeat: details.repeat === true,
    target: node,
    currentTarget: node,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true
    },
    stopPropagation() {
      propagationStopped = true
    },
  }
  if (typeof details.preventDefault === 'function') {
    evt.preventDefault = details.preventDefault.bind(evt)
  }
  if (typeof details.stopPropagation === 'function') {
    evt.stopPropagation = details.stopPropagation.bind(evt)
  }
  node.dispatchEvent(evt.type, evt)
  if (!propagationStopped) {
    const listeners = (windowListeners && windowListeners[evt.type]) || []
    for (const listener of listeners.slice()) {
      evt.currentTarget = evt.target
      listener.call(node, evt)
      if (propagationStopped) break
    }
  }
  return evt
}

export function bubbleEventThroughAncestorsThenWindow(node, windowListeners, event) {
  const details = event || {}
  let propagationStopped = false
  let immediateStopped = false
  const evt = {
    type: details.type || 'keydown',
    key: details.key || '',
    repeat: details.repeat === true,
    target: node,
    currentTarget: node,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true
    },
    stopPropagation() {
      propagationStopped = true
    },
    stopImmediatePropagation() {
      immediateStopped = true
      propagationStopped = true
    },
  }
  if (typeof details.preventDefault === 'function') {
    evt.preventDefault = details.preventDefault.bind(evt)
  }
  if (typeof details.stopPropagation === 'function') {
    evt.stopPropagation = details.stopPropagation.bind(evt)
  }
  let current = node
  while (current && !propagationStopped) {
    evt.currentTarget = current
    const listeners = (current._listeners && current._listeners.get(evt.type)) || []
    for (const listener of listeners.slice()) {
      listener.call(current, evt)
      if (immediateStopped) break
    }
    if (immediateStopped) break
    current = current.parentNode
  }
  if (!propagationStopped) {
    const listeners = (windowListeners && windowListeners[evt.type]) || []
    for (const listener of listeners.slice()) {
      evt.currentTarget = evt.target
      listener.call(node, evt)
      if (immediateStopped) break
    }
  }
  return evt
}

export { FakeNode }
