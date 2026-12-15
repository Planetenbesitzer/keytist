/* eslint-env node, es2022 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const source = await readFile(new URL('../../src/views/Screen/hooks/useExecPlay.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText
const animations = {}
const animationSource = await readFile(new URL('../../src/utils/slideAnimations.ts', import.meta.url), 'utf8')
new Function('exports', ts.transpileModule(animationSource, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText)(animations)

const animation = (elId, trigger = 'click') => ({ elId, effect: 'fadeIn', duration: 1000, type: 'in', trigger })
const group = (elId, autoNext = false) => ({ animations: [animation(elId)], autoNext })

test('offline builds support stepping, automatic continuation and restoring the current step after printing', async () => {
  const viewer = {}
  const viewerSource = await readFile(new URL('../../src/utils/viewerAnimations.ts', import.meta.url), 'utf8')
  new Function('exports', 'window', ts.transpileModule(viewerSource, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText)(viewer, { matchMedia: () => ({ matches: true }) })
  const nodes = ['arrow', 'caption', 'detail'].map(buildId => ({ dataset: { buildId }, style: {}, firstElementChild: {} }))
  const visible = () => nodes.filter(node => node.style.display !== 'none').map(node => node.dataset.buildId)
  const player = viewer.createViewerAnimations({ querySelectorAll: () => nodes },
    [group('arrow', true), group('caption'), group('detail')], animations.startWipe, () => {})
  player.enter(false)
  assert.deepEqual(visible(), [])
  assert.equal(player.step(-1), false)
  assert.equal(player.step(1), true)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(visible(), ['arrow', 'caption'])
  player.suspend()
  assert.deepEqual(visible(), ['arrow', 'caption', 'detail'])
  player.render()
  assert.deepEqual(visible(), ['arrow', 'caption'])
  player.step(-1)
  assert.deepEqual(visible(), ['arrow'])
  player.enter(true)
  assert.equal(player.step(1), false)
  assert.deepEqual(visible(), ['arrow', 'caption', 'detail'])
})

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
    '@/utils/slideAnimations': animations,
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

test('simultaneous wipes share a slide-space edge, followed by the actual CSS keyframe name', () => {
  const slide = {
    elements: [
      { id: 'left', type: 'text', left: 70, width: 200 },
      { id: 'right', type: 'image', left: 650, width: 100 },
      { id: 'arrow', type: 'line', left: 90, width: 4, start: [0, 0], end: [800, 0], points: ['', 'arrow'] },
      { id: 'after', type: 'text', left: 200, width: 100 },
    ],
    animations: ['arrow', 'left', 'right'].map((id, i) => ({
      ...animation(id, i ? 'meantime' : 'click'), effect: 'wipeRight', duration: i ? 500 : 1500,
    })).concat(animation('after', 'auto')),
  }
  const before = JSON.stringify(slide)
  const groups = animations.groupSlideAnimations(slide)
  assert.equal(groups.length, 2)
  assert.equal(groups[0].autoNext, true)
  for (const item of groups[0].animations) {
    const x = slide.elements.find(el => el.id === item.elId).left
    assert.equal(item.duration, 1500)
    assert.equal(item.wipe.start + x, 70)
    assert.equal(item.wipe.end + x, 890)
  }
  assert.equal(groups[0].animations[0].wipe.arrowLength, 800)
  assert.equal(JSON.stringify(slide), before)
  const state = fixture([[group('a', true), group('b')]])
  state.player.execNext()
  state.elements.get('a').finish({ animationName: 'fadeIn' })
  assert.equal(state.player.animationIndex.value, 2)
})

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
