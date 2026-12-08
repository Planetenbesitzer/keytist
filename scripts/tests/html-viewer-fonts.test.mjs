/* eslint-env node, es2022 */
import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const compiled = await build({ entryPoints: ['src/utils/htmlViewer.ts'], absWorkingDir: root, bundle: true, write: false, platform: 'node', format: 'esm' })
const { htmlViewerScript, loadViewerFontCss } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`)
const minified = await build({ entryPoints: ['src/utils/htmlViewer.ts'], absWorkingDir: root, bundle: true, write: false, platform: 'node', format: 'esm', minify: true })
const { htmlViewerScript: minifiedViewerScript } = await import(`data:text/javascript;base64,${Buffer.from(minified.outputFiles[0].text).toString('base64')}`)
const css = '@font-face{font-family:"Fixture";src:url(data:font/woff2;base64,AA==);font-weight:700;font-style:italic;unicode-range:U+20-7E;}'
const tick = () => new Promise(resolve => setImmediate(resolve))
const deferred = () => {
  let resolve, reject; const promise = new Promise((yes, no) => {
    resolve = yes; reject = no
  }); return { promise, resolve, reject }
}

const fakeDocument = () => {
  const declarations = { fontFamily: '"Fixture"', fontWeight: '700', fontStyle: 'italic', fontStretch: '', getPropertyValue: name => name === 'src' ? 'url(data:font/woff2;base64,AA==)' : name === 'unicode-range' ? 'U+20-7E' : '' }
  class Element {
    constructor(tag = 'div') {
      this.tag = tag; this.children = []; this.style = {}; this.dataset = {}; this.attributes = {}; this.listeners = new Map(); this.contentWindow = { messages: [], postMessage(data) {
        this.messages.push(data)
      } }; this.isConnected = false
      this.classList = { add() {}, remove() {} }
    }
    appendChild(child) {
      this.children.push(child); child.parent = this; child.isConnected = true; return child
    }
    insertBefore(child) {
      return this.appendChild(child)
    }
    remove() {
      if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this)
      const disconnect = element => {
        element.isConnected = false; element.children.forEach(disconnect)
      }
      disconnect(this)
    }
    setAttribute(name, value) {
      this.attributes[name] = value
    }
    addEventListener(name, callback) {
      if (!this.listeners.has(name)) this.listeners.set(name, []); this.listeners.get(name).push(callback)
    }
    querySelector(selector) {
      const content = this.children.find(child => child.className === 'html-content'); return selector.includes('iframe') ? content?.children.find(child => child.tag === 'iframe') : content
    }
    querySelectorAll() {
      return []
    }
    set textContent(value) {
      this.text = value; if (this.tag === 'style') this.sheet = { cssRules: value ? [{ type: 5, style: declarations }] : [] }
    }
    get textContent() {
      return this.text || ''
    }
  }
  const nodes = new Map(['stage', 'page-number', 'previous', 'next', 'fullscreen', 'print', 'slide-studio-viewer'].map(id => [id, new Element()]))
  const fonts = { ready: Promise.resolve(), values: [], add(face) {
    this.values.push(face)
  } }
  const document = { head: new Element('head'), body: new Element('body'), fonts, images: [], getElementById: id => nodes.get(id), createElement: tag => new Element(tag), addEventListener() {} }
  nodes.get('stage').clientWidth = 1000; nodes.get('stage').clientHeight = 562.5
  return { document, nodes, Element }
}

const viewer = (payload, fontGate, script = htmlViewerScript) => {
  const environment = fakeDocument(), listeners = new Map(), faces = []
  environment.nodes.get('slide-studio-viewer').textContent = JSON.stringify(payload)
  class Face {
    constructor(family, source, descriptors) {
      this.family = family; this.source = source; this.descriptors = descriptors; faces.push(this)
    }
    load() {
      return fontGate.promise.then(() => this)
    }
  }
  const window = { addEventListener(name, fn) {
    if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(fn)
  }, removeEventListener(name, fn) {
    listeners.get(name)?.delete(fn)
  } }
  const context = vm.createContext({ document: environment.document, window, FontFace: Face, location: { hash: '' }, history: { replaceState() {} }, setTimeout() {}, requestAnimationFrame: callback => callback(), console })
  vm.runInContext(script, context)
  return { ...environment, window, listeners, faces, context }
}

const receiveMessage = (state, source, data) => {
  for (const callback of [...state.listeners.get('message') || []]) callback({ source, data })
}

const runKeyboardBridge = source => {
  const script = source.slice(source.lastIndexOf('<script>') + '<script>'.length, source.lastIndexOf('</script>'))
  let keydown
  const messages = []
  vm.runInNewContext(script, {
    window: { addEventListener: (name, callback) => {
      assert.equal(name, 'keydown'); keydown = callback
    } },
    parent: { postMessage: data => messages.push(JSON.parse(JSON.stringify(data))) },
  })
  assert.equal(typeof keydown, 'function')
  return key => {
    const event = { key, composedPath: () => [], preventDefault() {
      this.defaultPrevented = true
    } }
    keydown(event)
    return { event, message: messages.at(-1) }
  }
}

const readyFrame = (state, index, original) => {
  const frame = state.nodes.get('stage').children[index].querySelector(':scope > .html-content > iframe')
  const probe = frame.srcdoc.match(/<script>([\s\S]*)<\/script>/)[1], messages = []
  vm.runInNewContext(probe, { innerWidth: 1000, innerHeight: 563, parent: { postMessage: data => messages.push(data) }, setTimeout() {} })
  assert.equal(messages.length, 1)
  receiveMessage(state, frame.contentWindow, messages[0])
  assert.ok(frame.srcdoc.startsWith(original), 'the original page remains unchanged before the runtime bridge')
  const press = runKeyboardBridge(frame.srcdoc)
  return { frame, token: messages[0].studioViewport, press }
}

test('native pages stay hidden until every declared webfont finishes loading', async () => {
  const gate = deferred(), state = viewer({ width: 1000, height: 562.5, fontCss: css, pages: [{ id: 'native', markup: '' }] }, gate)
  assert.equal(state.nodes.get('stage').children[0].style.visibility, 'hidden')
  assert.equal(state.window.__slideStudioFontStatus.state, 'loading')
  assert.equal(state.faces[0].descriptors.weight, '700')
  assert.equal(state.faces[0].descriptors.style, 'italic')
  gate.resolve(); await tick()
  assert.equal(state.nodes.get('stage').children[0].style.visibility, '')
  assert.equal(state.window.__slideStudioFontStatus.state, 'ready')
  assert.equal(state.document.fonts.values.length, 1)
  assert.equal(state.nodes.get('page-number').textContent, '1 / 1')
})

test('a rejected native font shows an explicit error and never presents fallback text', async () => {
  const gate = deferred(), state = viewer({ width: 1000, height: 562.5, fontCss: css, pages: [{ id: 'native', markup: '' }] }, gate)
  gate.reject(new Error('font resource rejected')); await tick()
  assert.equal(state.window.__slideStudioFontStatus.state, 'error')
  assert.equal(state.nodes.get('stage').children[0].style.visibility, 'hidden')
  assert.match(state.nodes.get('stage').children[1].textContent, /停止展示.*font resource rejected/)
  assert.equal(state.document.fonts.values.length, 0)
})

test('iframe protocol waits for fonts, validates source and token, and restores loaded faces before adding playback navigation', async () => {
  const original = '<!doctype html><style>body{font-family:Fixture}</style><script>window.originalScript = "kept verbatim"</script>'
  const parentGate = deferred(); parentGate.resolve()
  const state = viewer({ width: 1000, height: 562.5, pages: [{ id: 'web', source: original, fontCss: css, markup: '' }, { id: 'native', markup: '' }] }, parentGate)
  const frame = state.nodes.get('stage').children[0].children[0].children[0]
  assert.equal(frame.attributes.sandbox, 'allow-scripts allow-forms')
  assert.notEqual(frame.srcdoc, original)
  const probe = frame.srcdoc.match(/<script>([\s\S]*)<\/script>/)[1]
  const child = fakeDocument(), childGate = deferred(), messages = [], childListeners = new Map(), faces = []
  const parent = { postMessage: data => messages.push(data) }
  class Face {
    constructor() {
      faces.push(this)
    } load() {
      return childGate.promise.then(() => this)
    }
  }
  const writes = []
  child.document.open = () => {
    child.document.fonts.values = []
  }
  child.document.write = source => writes.push({ source, loadedFaces: [...child.document.fonts.values] })
  child.document.close = () => {}
  const childWindow = {}, childContext = vm.createContext({ document: child.document, window: childWindow, parent, FontFace: Face, innerWidth: 1000, innerHeight: 563, setTimeout() {}, addEventListener: (name, fn) => childListeners.set(name, fn), removeEventListener: name => childListeners.delete(name) })
  vm.runInContext(probe, childContext)
  await tick(); assert.equal(messages.length, 0); assert.equal(writes.length, 0)
  childGate.resolve(); await tick()
  assert.equal(messages.length, 1); assert.equal(messages[0].fontCount, 1)
  for (const callback of state.listeners.get('message')) callback({ source: frame.contentWindow, data: messages[0] })
  assert.equal(frame.contentWindow.messages.length, 1)
  const sourceMessage = frame.contentWindow.messages[0], receive = childListeners.get('message')
  receive({ source: {}, data: sourceMessage }); assert.equal(writes.length, 0)
  receive({ source: parent, data: { ...sourceMessage, studioSource: 'incorrect' } }); assert.equal(writes.length, 0)
  receive({ source: parent, data: sourceMessage })
  assert.equal(writes.length, 1)
  assert.ok(writes[0].source.startsWith(original))
  assert.match(writes[0].source.slice(original.length), /studioSlideKey/)
  assert.deepEqual(writes[0].loadedFaces, faces)
  assert.equal(childWindow.__slideStudioPreloadedFonts, 1)
  assert.equal(childListeners.has('message'), false)
  const { event, message } = runKeyboardBridge(writes[0].source)('PageDown')
  assert.equal(event.defaultPrevented, true)
  assert.equal(message.studioSlideKey, sourceMessage.studioSource)
  receiveMessage(state, frame.contentWindow, message)
  assert.equal(state.nodes.get('page-number').textContent, '2 / 2')
})

test('standalone viewer accepts navigation only from the active frame with its current token', () => {
  const original = '<!doctype html><html><body><button>Run</button></body></html>'
  const pages = ['first', 'second', 'third'].map(id => ({ id, source: original, markup: '' }))
  const gate = deferred(); gate.resolve()
  const state = viewer({ width: 1000, height: 562.5, pages }, gate)
  const first = readyFrame(state, 0, original), counter = state.nodes.get('page-number')
  const valid = first.press('PageDown').message
  for (const [source, data] of [
    [{}, valid],
    [first.frame.contentWindow, { ...valid, studioSlideKey: 'wrong-token' }],
    [first.frame.contentWindow, { ...valid, key: 'Delete' }],
    [first.frame.contentWindow, { ...valid, key: 1 }],
    [first.frame.contentWindow, null],
  ]) {
    receiveMessage(state, source, data)
    assert.equal(counter.textContent, '1 / 3')
  }
  receiveMessage(state, first.frame.contentWindow, valid)
  assert.equal(counter.textContent, '2 / 3')
  assert.equal(state.nodes.get('stage').children[0].hidden, true)
  assert.equal(first.frame.isConnected, false)
  receiveMessage(state, first.frame.contentWindow, valid)
  assert.equal(counter.textContent, '2 / 3', 'a queued message from the hidden page must not skip the next slide')

  const second = readyFrame(state, 1, original)
  receiveMessage(state, first.frame.contentWindow, second.press('PageDown').message)
  assert.equal(counter.textContent, '2 / 3', 'even the current token cannot authorize a different frame')
  receiveMessage(state, second.frame.contentWindow, second.press('PageUp').message)
  assert.equal(counter.textContent, '1 / 3')
  const replacement = readyFrame(state, 0, original)
  assert.notEqual(replacement.token, first.token)
  receiveMessage(state, replacement.frame.contentWindow, valid)
  receiveMessage(state, first.frame.contentWindow, replacement.press('PageDown').message)
  assert.equal(counter.textContent, '1 / 3', 'revisiting the same slide does not revive its previous frame or token')
  receiveMessage(state, replacement.frame.contentWindow, replacement.press('PageDown').message)
  assert.equal(counter.textContent, '2 / 3')
  assert.ok(pages.every(page => page.source === original))
})

test('a detached active iframe cannot advance the standalone viewer', () => {
  const original = '<button>Run</button>', gate = deferred(); gate.resolve()
  const state = viewer({ width: 1000, height: 562.5, pages: [{ id: 'web', source: original, markup: '' }, { id: 'next', markup: '' }] }, gate)
  const current = readyFrame(state, 0, original), message = current.press('PageDown').message
  current.frame.remove()
  receiveMessage(state, current.frame.contentWindow, message)
  assert.equal(state.nodes.get('page-number').textContent, '1 / 2')
})

test('production-minified viewer installs a working standalone iframe bridge without module closures', () => {
  const original = '<!doctype html><html><body>Production fixture</body></html>', gate = deferred(); gate.resolve()
  const state = viewer({ width: 1000, height: 562.5, pages: [{ id: 'web', source: original, markup: '' }, { id: 'next', markup: '' }] }, gate, minifiedViewerScript)
  const current = readyFrame(state, 0, original), { event, message } = current.press('PageDown')
  assert.equal(event.defaultPrevented, true)
  receiveMessage(state, current.frame.contentWindow, message)
  assert.equal(state.nodes.get('page-number').textContent, '2 / 2')
})

test('HTML playback starts only after source load, stops before leaving and does not reactivate stale frames', async () => {
  const original = '<html><body>Sound fixture</body></html>', gate = deferred(); gate.resolve()
  const state = viewer({ width: 1000, height: 562.5, pages: ['first', 'second'].map(id => ({ id, source: original, markup: '' })) }, gate)
  const first = readyFrame(state, 0, original).frame
  assert.equal(first.attributes.allow, 'autoplay')
  assert.equal(first.attributes.sandbox, 'allow-scripts allow-forms')
  assert.deepEqual(first.contentWindow.messages, [], 'the viewport probe alone must not start audio')
  for (const callback of first.listeners.get('load') || []) callback()
  await tick()
  assert.deepEqual(JSON.parse(JSON.stringify(first.contentWindow.messages)), [{ type: 'keytist:playback', active: true }])

  state.nodes.get('next').listeners.get('click')[0]()
  assert.equal(first.contentWindow.messages.at(-1).active, false)
  assert.equal(first.isConnected, false)
  const second = readyFrame(state, 1, original).frame
  // Leave before this source finishes loading, then complete its late load.
  state.nodes.get('previous').listeners.get('click')[0]()
  for (const callback of second.listeners.get('load') || []) callback()
  await tick()
  assert.equal(second.contentWindow.messages.some(message => message.active === true), false)
  const replacement = readyFrame(state, 0, original).frame
  for (const callback of replacement.listeners.get('load') || []) callback()
  await tick()
  assert.deepEqual(JSON.parse(JSON.stringify(replacement.contentWindow.messages)), [{ type: 'keytist:playback', active: true }])
})

test('print preparation suspends audio and print-mounted frames stay inactive until normal viewing resumes', async () => {
  const original = '<html><body>Sound fixture</body></html>', gate = deferred(); gate.resolve()
  const state = viewer({ width: 1000, height: 562.5, pages: ['first', 'second'].map(id => ({ id, source: original, markup: '' })) }, gate, minifiedViewerScript)
  const first = readyFrame(state, 0, original).frame
  for (const callback of first.listeners.get('load') || []) callback()
  await tick()
  for (const callback of state.listeners.get('beforeprint') || []) callback()
  assert.equal(first.contentWindow.messages.at(-1).active, false)
  const second = readyFrame(state, 1, original).frame
  for (const callback of second.listeners.get('load') || []) callback()
  await tick()
  assert.deepEqual(JSON.parse(JSON.stringify(second.contentWindow.messages)), [{ type: 'keytist:playback', active: false }])
  for (const callback of state.listeners.get('afterprint') || []) callback()
  await tick()
  assert.equal(first.contentWindow.messages.at(-1).active, true)
  assert.equal(second.isConnected, false)
})

test('an explicit sound-ready handshake receives state only for its own connected frame', () => {
  const original = '<body>Ready sound fixture</body>', gate = deferred(); gate.resolve()
  const state = viewer({ width: 1000, height: 562.5, pages: [{ id: 'first', source: original, markup: '' }] }, gate)
  const frame = readyFrame(state, 0, original).frame, ready = { type: 'keytist:playback-ready' }
  receiveMessage(state, {}, ready)
  assert.equal(frame.contentWindow.messages.length, 0)
  receiveMessage(state, frame.contentWindow, ready)
  assert.equal(frame.contentWindow.messages.at(-1).active, true)
  for (const callback of state.listeners.get('beforeprint') || []) callback()
  receiveMessage(state, frame.contentWindow, ready)
  assert.equal(frame.contentWindow.messages.at(-1).active, false)
})

test('font CSS helper removes its parsing stylesheet even when a font rejects', async () => {
  const { document } = fakeDocument(), gate = deferred()
  class Face {
    load() {
      return gate.promise
    }
  }
  const context = vm.createContext({ document, FontFace: Face })
  const operation = vm.runInContext(`(${loadViewerFontCss.toString()})(${JSON.stringify(css)})`, context)
  assert.equal(document.head.children.length, 0)
  gate.reject(new Error('invalid font'))
  await assert.rejects(operation, /invalid font/)
  assert.equal(document.fonts.values.length, 0)
})
