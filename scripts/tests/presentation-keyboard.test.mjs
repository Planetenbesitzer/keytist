/* eslint-env node, es2022 */
import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const compiled = await build({ entryPoints: ['src/utils/presentationKeyboard.ts'], absWorkingDir: root, bundle: true, write: false, platform: 'node', format: 'esm' })
const { presentationKey, withPresentationKeyboard } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`)

// A small element tree supports the tag/attribute selectors used by the bridge.
// Tests exercise the emitted script in its own realm, like the opaque iframe.
class Element {
  constructor(tag = 'div', attributes = {}, parent = null) {
    this.tag = tag; this.attributes = attributes; this.parentElement = parent
  }
  get isContentEditable() {
    const value = this.attributes.contenteditable
    if (value !== undefined) return value !== 'false'
    return this.parentElement?.isContentEditable || false
  }
  matches(selector) {
    const excluded = selector.match(/:not\(([^)]+)\)$/)
    if (excluded && this.matches(excluded[1])) return false
    const simple = selector.replace(/:not\([^)]+\)$/, '')
    const attribute = simple.match(/^([a-z-]+)?\[([^=\]]+)(?:="([^"]*)")?\]$/)
    return attribute
      ? (!attribute[1] || this.tag === attribute[1]) && Object.hasOwn(this.attributes, attribute[2]) && (attribute[3] === undefined || this.attributes[attribute[2]] === attribute[3])
      : this.tag === simple
  }
  closest(selectors) {
    if (selectors.split(',').some(selector => this.matches(selector))) return this
    return this.parentElement?.closest(selectors) || null
  }
}

const keyboardEvent = (key, target = new Element(), overrides = {}) => ({
  key, target, defaultPrevented: false, isComposing: false, altKey: false, ctrlKey: false, metaKey: false,
  composedPath: () => [target],
  preventDefault() {
    this.defaultPrevented = true
  },
  ...overrides,
})

const bridge = (mode = 'screen', source = '<!doctype html><html><body><button>Run</button></body></html>') => {
  const token = 'fixture-7e5c', output = withPresentationKeyboard(source, token, mode, presentationKey.toString())
  assert.equal(output.slice(0, source.length), source)
  const script = output.slice(source.length).match(/^<script>([\s\S]*)<\/script>$/)?.[1]
  assert.ok(script, 'a complete bridge script follows the original source')
  const listeners = [], messages = []
  const window = { addEventListener(type, listener, options) {
    listeners.push({ type, listener, options })
  } }
  vm.runInNewContext(script, { window, Element, parent: { postMessage(data, origin) {
    messages.push({ data: JSON.parse(JSON.stringify(data)), origin })
  } } })
  assert.equal(listeners.length, 1)
  assert.equal(listeners[0].type, 'keydown')
  assert.ok(listeners[0].options !== true && !listeners[0].options?.capture, 'controls receive their key events before the bridge')
  return { messages, token, send: event => listeners[0].listener(event) }
}

test('ordinary button clicks leave arrow navigation available across the iframe boundary', () => {
  const state = bridge(), button = new Element('button'), label = new Element('span', {}, button)
  for (const key of ['ArrowLeft', 'ArrowRight']) {
    const event = keyboardEvent(key, label)
    state.send(event)
    assert.equal(event.defaultPrevented, true, 'forwarded navigation suppresses the child default')
    assert.deepEqual(state.messages.at(-1), { data: { studioSlideKey: state.token, key }, origin: '*' })
  }
  assert.equal(state.messages.length, 2)
})

test('button, link, summary and ARIA activation keys remain local', () => {
  const state = bridge()
  const targets = [new Element('button'), new Element('a', { href: '#details' }), new Element('summary'),
    ...['button', 'checkbox', 'radio'].map(role => new Element('div', { role }))]
  for (const target of targets) {
    for (const key of [' ', 'Enter']) {
      const event = keyboardEvent(key, new Element('span', {}, target))
      state.send(event)
      assert.equal(event.defaultPrevented, false, `${target.tag} ${JSON.stringify(target.attributes)} retains ${JSON.stringify(key)}`)
    }
  }
  assert.deepEqual(state.messages, [])
})

test('input, range, select, media and rich-text controls keep their arrow keys', () => {
  const state = bridge()
  const targets = [new Element('input'), new Element('input', { type: 'range' }), new Element('textarea'),
    new Element('select'), new Element('video'), new Element('audio'),
    ...['', 'true', 'plaintext-only'].map(contenteditable => new Element('div', { contenteditable }))]
  for (const target of targets) {
    for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) {
      const event = keyboardEvent(key, new Element('span', {}, target))
      state.send(event)
      assert.equal(event.defaultPrevented, false)
    }
  }
  assert.deepEqual(state.messages, [])
})

test('ARIA controls keep arrows and a shadow-root input is inspected through the composed path', () => {
  const state = bridge()
  for (const role of ['slider', 'spinbutton', 'textbox', 'combobox', 'listbox', 'menu', 'tree', 'grid', 'tablist']) {
    const event = keyboardEvent('ArrowRight', new Element('span', {}, new Element('div', { role })))
    state.send(event)
    assert.equal(event.defaultPrevented, false, role)
  }
  const host = new Element('custom-editor'), input = new Element('input')
  state.send(keyboardEvent('ArrowRight', host, { composedPath: () => [{ nodeType: 3 }, input, {}, host] }))
  assert.deepEqual(state.messages, [])
})

test('PageUp and PageDown provide slide navigation while a control owns the arrows', () => {
  for (const mode of ['screen', 'viewer']) {
    const state = bridge(mode)
    for (const target of [new Element('input', { type: 'range' }), new Element('textarea'), new Element('div', { role: 'slider' })]) {
      for (const key of ['PageUp', 'PageDown']) {
        const event = keyboardEvent(key, target)
        state.send(event)
        assert.equal(event.defaultPrevented, true)
        assert.equal(state.messages.at(-1).data.key, key)
      }
    }
    assert.equal(state.messages.length, 6)
  }
})

test('consumed events, composition and browser shortcuts never reach the parent', () => {
  const state = bridge()
  for (const flag of ['defaultPrevented', 'isComposing', 'altKey', 'ctrlKey', 'metaKey']) {
    for (const key of ['ArrowRight', 'PageDown', 'Escape']) {
      const event = keyboardEvent(key, new Element('button'), { [flag]: true })
      state.send(event)
      assert.equal(event.defaultPrevented, flag === 'defaultPrevented', `${flag}: ${key}`)
    }
  }
  assert.deepEqual(state.messages, [])
})

test('screen and standalone viewer keep their existing shortcut sets', () => {
  const screen = bridge(), viewer = bridge('viewer')
  for (const key of ['ArrowUp', 'ArrowDown', 'Enter', 'Escape']) {
    screen.send(keyboardEvent(key)); viewer.send(keyboardEvent(key))
  }
  assert.deepEqual(screen.messages.map(message => message.data.key), ['ArrowUp', 'ArrowDown', 'Enter', 'Escape'])
  assert.deepEqual(viewer.messages, [])
  for (const key of ['Home', 'End']) {
    screen.send(keyboardEvent(key)); viewer.send(keyboardEvent(key))
  }
  assert.equal(screen.messages.length, 4)
  assert.deepEqual(viewer.messages.map(message => message.data.key), ['Home', 'End'])
  for (const key of ['Tab', 'a', 'Backspace', 'F5']) {
    screen.send(keyboardEvent(key)); viewer.send(keyboardEvent(key))
  }
  assert.equal(screen.messages.length, 4)
  assert.equal(viewer.messages.length, 2)
})

test('unfocused document events and noneditable content still navigate', () => {
  const state = bridge()
  state.send(keyboardEvent('ArrowRight', undefined, { composedPath: () => [] }))
  state.send(keyboardEvent('ArrowLeft', new Element('div', { contenteditable: 'false' })))
  state.send(keyboardEvent(' '))
  assert.deepEqual(state.messages.map(message => message.data.key), ['ArrowRight', 'ArrowLeft', ' '])
})

test('the injected playback copy preserves original HTML, inline scripts and Unicode byte-for-byte', () => {
  const original = '<!doctype html><html><head><style>button{color:blue}</style></head><body><button>月球</button><script>window.original = "keep me";</script></body></html>'
  const state = bridge('viewer', original)
  state.send(keyboardEvent('ArrowRight', new Element('button')))
  assert.equal(state.messages.length, 1)
  assert.equal(original.includes('studioSlideKey'), false)
})
