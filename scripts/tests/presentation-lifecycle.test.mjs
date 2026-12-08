/* eslint-env node, es2022 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const source = await readFile(new URL('../../src/views/Screen/hooks/useExecPlay.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText

const animation = (elId, trigger = 'click') => ({ elId, effect: 'fadeIn', duration: 1000, type: 'in', trigger })
const group = (elId, autoNext = false) => ({ animations: [animation(elId)], autoNext })

// Execute the production hook with controlled DOM animation events and lifecycle
// callbacks, including callbacks already queued when navigation cancels a run.
const fixture = (sequences = [[group('a', true), group('b')], []]) => {
  const mounted = [], unmounted = [], watchers = [], throttles = [], messages = []
  const listeners = new Map(), elements = new Map()
  const ref = value => ({ value })
  const slideIndex = ref(0)
  const slides = ref(sequences.map((_, index) => ({ id: `slide-${index}` })))
  const references = {
    slides, slideIndex, viewportSize: ref(1000), viewportRatio: ref(0.5625),
    formatedAnimations: { get value() {
      return sequences[slideIndex.value] || []
    } },
  }
  const addListener = (map, type, listener) => {
    if (!map.has(type)) map.set(type, new Set())
    map.get(type).add(listener)
  }
  for (const sequence of sequences) {
    for (const item of sequence) {
      for (const { elId } of item.animations) {
        const callbacks = new Map(), classes = new Set()
        const element = {
          style: { removeProperty() {}, setProperty() {} },
          classList: {
            [Symbol.iterator]: () => classes[Symbol.iterator](),
            add: (...names) => names.forEach(name => classes.add(name)),
            remove: (...names) => names.forEach(name => classes.delete(name)),
            contains: name => classes.has(name),
          },
          addEventListener: (type, callback) => addListener(callbacks, type, callback),
          removeEventListener: (type, callback) => callbacks.get(type)?.delete(callback),
          callbacks,
          finish: (override = {}) => {
            for (const callback of [...(callbacks.get('animationend') || [])]) callback({ target: element, animationName: 'animate__fadeIn', ...override })
          },
        }
        elements.set(elId, element)
      }
    }
  }
  const document = {
    querySelector: selector => selector.startsWith('#screen-element-')
      ? elements.get(selector.match(/^#screen-element-(\S+) /)[1]) || null
      : { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) },
    addEventListener: (type, callback) => addListener(listeners, type, callback),
    removeEventListener: (type, callback) => listeners.get(type)?.delete(callback),
  }
  class BroadcastChannel {
    postMessage(value) {
      if (this.closed) throw new Error('BroadcastChannel is closed')
      messages.push(value)
    }
    close() {
      this.closed = true
    }
  }
  const dependencies = {
    vue: {
      ref,
      onMounted: callback => mounted.push(callback),
      onUnmounted: callback => unmounted.push(callback),
      watch: (value, callback) => watchers.push({ value, callback }),
    },
    lodash: { throttle: callback => {
      const throttled = Object.assign((...args) => callback(...args), { cancelled: false, cancel() {
        this.cancelled = true
      } })
      throttles.push(throttled)
      return throttled
    } },
    pinia: { storeToRefs: () => references },
    '@/store': { useSlidesStore: () => ({ updateSlideIndex: index => slideIndex.value = index }) },
    '@/configs/hotkey': { KEYS: {} },
    '@/configs/animation': { ANIMATION_CLASS_PREFIX: 'animate__' },
    '@/utils/message': { default: { success() {} } },
    '@/utils/presentationKeyboard': { presentationKey: () => undefined },
  }
  const exports = {}
  new Function('require', 'exports', 'window', 'document', 'BroadcastChannel', compiled)(name => {
    assert.ok(name in dependencies, `Unexpected dependency: ${name}`)
    return dependencies[name]
  }, exports, { location: { search: '' } }, document, BroadcastChannel)
  const player = exports.default()
  return {
    player, slideIndex, elements, messages, listeners, throttles,
    mount: () => mounted.forEach(callback => callback()),
    unmount: () => unmounted.forEach(callback => callback()),
    setLaser: active => {
      player.laserPen.value = active
      watchers.find(item => item.value === player.laserPen).callback(active)
    },
  }
}

test('jumping during an auto-next animation discards its late completion', () => {
  const state = fixture()
  state.player.execNext()
  const element = state.elements.get('a')
  const queued = [...element.callbacks.get('animationend')][0]
  state.player.turnSlideToIndex(1)
  assert.equal(element.callbacks.get('animationend').size, 0)
  assert.doesNotThrow(() => queued({ target: element, animationName: 'animate__fadeIn' }))
  assert.equal(state.slideIndex.value, 1)
  assert.equal(state.player.animationIndex.value, 0)
})

test('a new slide can animate immediately without inheriting the old run', () => {
  const state = fixture([[group('a', true), group('b')], [group('c')]])
  state.player.execNext()
  const element = state.elements.get('a')
  const queued = [...element.callbacks.get('animationend')][0]
  state.player.turnSlideToId('slide-1')
  state.player.execNext()
  assert.equal(state.player.animationIndex.value, 1)
  queued({ target: element, animationName: 'animate__fadeIn' })
  assert.equal(state.player.animationIndex.value, 1)
  state.elements.get('c').finish()
  assert.equal(state.player.animationIndex.value, 1)
})

test('reversing and replaying an animation does not retain the cancelled callback', () => {
  const state = fixture()
  state.player.execNext()
  const element = state.elements.get('a')
  const queued = [...element.callbacks.get('animationend')][0]
  state.player.execPrev()
  assert.equal(state.player.animationIndex.value, 0)
  state.player.execNext()
  queued({ target: element, animationName: 'animate__fadeIn' })
  assert.equal(state.player.animationIndex.value, 1)
  element.finish()
  assert.equal(state.player.animationIndex.value, 2)
})

test('only the expected element animation advances an auto-next sequence', () => {
  const state = fixture()
  state.player.execNext()
  const element = state.elements.get('a')
  element.finish({ target: {} })
  element.finish({ animationName: 'unrelated-animation' })
  assert.equal(state.player.animationIndex.value, 1)
  element.finish()
  assert.equal(state.player.animationIndex.value, 2)
  state.elements.get('b').finish()
  state.player.execNext()
  assert.equal(state.slideIndex.value, 1)
})

test('cancelling a running exit animation preserves its final CSS state until reversal', () => {
  const exiting = group('a')
  exiting.animations[0].type = 'out'
  const state = fixture([[exiting], []])
  state.player.execNext()
  state.player.execNext()
  const element = state.elements.get('a')
  assert.equal(state.slideIndex.value, 1)
  assert.equal(element.callbacks.get('animationend').size, 0)
  assert.equal(element.classList.contains('animate__fadeIn'), true)
  state.player.execPrev()
  assert.equal(state.player.animationIndex.value, 1)
  state.player.execPrev()
  assert.equal(state.player.animationIndex.value, 0)
  assert.equal(element.classList.contains('animate__fadeIn'), false)
})

test('a missing render target cannot leave subsequent animations blocked', () => {
  const state = fixture([[group('a'), group('b')], []])
  state.elements.delete('a')
  state.player.execNext()
  state.player.execNext()
  assert.equal(state.player.animationIndex.value, 2)
  assert.equal(state.elements.get('b').callbacks.get('animationend').size, 1)
})

test('direct previous and next navigation stays in bounds and synchronizes the audience', () => {
  const state = fixture([[], []])
  state.player.turnPrevSlide()
  assert.equal(state.slideIndex.value, 0)
  assert.equal(state.messages.length, 0)
  state.player.turnNextSlide()
  assert.equal(state.slideIndex.value, 1)
  assert.deepEqual(state.messages.at(-1), { type: 'TURN_TO_INDEX', index: 1 })
  for (const index of [2, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) state.player.turnSlideToIndex(index)
  assert.equal(state.slideIndex.value, 1)
  assert.equal(state.messages.length, 1)
  state.player.turnPrevSlide()
  assert.deepEqual(state.messages.at(-1), { type: 'TURN_TO_INDEX', index: 0 })
})

test('leaving presentation removes laser and animation listeners and cancels trailing work', () => {
  const state = fixture()
  state.mount()
  state.player.execNext()
  const element = state.elements.get('a')
  const queued = [...element.callbacks.get('animationend')][0]
  state.setLaser(true)
  assert.equal(state.listeners.get('mousemove').size, 1)
  state.unmount()
  assert.equal(state.listeners.get('mousemove').size, 0)
  assert.equal(state.listeners.get('keydown').size, 0)
  assert.equal(element.callbacks.get('animationend').size, 0)
  assert.ok(state.throttles.every(item => item.cancelled))
  queued({ target: element, animationName: 'animate__fadeIn' })
  assert.equal(state.player.animationIndex.value, 1)
})
