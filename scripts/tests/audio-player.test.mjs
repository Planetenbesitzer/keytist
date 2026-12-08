/* eslint-env node, es2022 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const component = await readFile(new URL('../../src/views/components/element/AudioElement/AudioPlayer.vue', import.meta.url), 'utf8')
const script = component.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1]
const compiled = ts.transpileModule(script, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
const controls = ['volume', 'paused', 'currentTime', 'duration', 'loaded', 'playedBarWidth', 'loadedBarWidth', 'play', 'pause', 'toggle', 'seek', 'handlePlayed', 'handlePaused', 'handleVolumechange', 'handleDurationchange', 'handleTimeupdate', 'handleEnded', 'handleError', 'handleMousedownPlayBar', 'handleMousedownVolumeBar']
const run = new Function('require', 'exports', 'defineProps', 'withDefaults', 'defineExpose', 'document', compiled + `\nreturn {${controls.join(',')}}`)
const settle = () => new Promise(resolve => setImmediate(resolve))
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

// Run the production component script. Only media decoding and Vue lifecycle
// mounting are seams; its promise handling, controls, and event callbacks run unchanged.
const fixture = ({ autoplay = false, loop = false, play } = {}) => {
  const mounted = [], unmounting = [], watchers = [], notices = [], listeners = new Map(), references = new Map()
  const props = { src: 'data:audio/wav;base64,fixture', autoplay, loop }
  const audio = {
    paused: true, volume: 1, muted: false, currentTime: 0, duration: 10, playCalls: 0, pauseCalls: 0,
    play() {
      this.playCalls++
      if (play) return play(this)
      this.paused = false
      return Promise.resolve()
    },
    pause() {
      this.pauseCalls++
      this.paused = true
    },
  }
  const vue = {
    ref: value => ({ value }), computed: getter => ({ get value() {
      return getter()
    } }),
    useTemplateRef: name => {
      const value = { value: name === 'audioRef' ? audio : null }
      references.set(name, value)
      return value
    },
    onMounted: callback => mounted.push(callback), onBeforeUnmount: callback => unmounting.push(callback),
    watch: (getter, callback) => watchers.push({ getter, callback }),
  }
  const document = {
    addEventListener: (type, listener) => {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(listener)
    },
    removeEventListener: (type, listener) => listeners.get(type)?.delete(listener),
  }
  const dependencies = { vue, '@/i18n': { t: value => value }, '@/utils/message': { default: {
    error: text => notices.push({ type: 'error', text }), warning: text => notices.push({ type: 'warning', text }),
  } } }
  const state = run(name => {
    assert.ok(name in dependencies, `Unexpected dependency: ${name}`)
    return dependencies[name]
  }, {}, () => props, (values, defaults) => Object.assign(values, { ...defaults, ...values }), () => {}, document)
  const events = new Map([...component.match(/<audio\b[\s\S]*?<\/audio>/)[0].matchAll(/@(\w+)="(\w+)\(\)"/g)].map(([, event, handler]) => [event, handler]))
  return {
    state, audio, notices, references, listeners,
    mount: () => mounted.forEach(callback => callback()),
    unmount: () => unmounting.forEach(callback => callback()),
    changeSource: source => {
      props.src = source
      watchers.forEach(({ callback }) => callback())
    },
    emit: event => {
      assert.ok(events.has(event), `Missing audio ${event} handler`)
      state[events.get(event)]()
    },
  }
}

test('initial audio volume matches its control and manual mode does not start playback', () => {
  const player = fixture()
  player.mount()
  assert.equal(player.audio.volume, player.state.volume.value)
  assert.equal(player.audio.volume, 0.5)
  assert.equal(player.audio.playCalls, 0)
  assert.equal(player.state.paused.value, true)
  assert.equal(player.state.playedBarWidth.value, '0%')
  assert.equal(player.state.loadedBarWidth.value, '0%')
})

test('autoplay rejection keeps a usable paused control and a later manual retry succeeds', async () => {
  let blocked = true
  const player = fixture({ autoplay: true, play: audio => {
    if (blocked) return Promise.reject(Object.assign(new Error('User activation required'), { name: 'NotAllowedError' }))
    audio.paused = false
    return Promise.resolve()
  } })
  player.mount()
  await settle()
  assert.equal(player.audio.playCalls, 1)
  assert.equal(player.state.paused.value, true)
  assert.equal(player.notices.length, 1)
  assert.equal(player.notices[0].type, 'warning')
  assert.match(player.notices[0].text, /点击播放按钮/)
  blocked = false
  player.state.toggle()
  await settle()
  assert.equal(player.audio.playCalls, 2)
  assert.equal(player.state.paused.value, false)
  assert.equal(player.notices.length, 1)
})

test('play state follows media events, including pauses made outside the custom control', async () => {
  const gate = deferred()
  const player = fixture({ play: () => gate.promise })
  const operation = player.state.play()
  assert.equal(player.state.paused.value, true, 'requesting play must not claim successful playback')
  player.audio.paused = false
  player.emit('play')
  assert.equal(player.state.paused.value, false)
  player.audio.paused = true
  player.emit('pause')
  assert.equal(player.state.paused.value, true)
  gate.resolve()
  await operation
  assert.equal(player.state.paused.value, true, 'a completed play promise cannot undo a later media pause')
  player.audio.volume = 0.25
  player.emit('volumechange')
  assert.equal(player.state.volume.value, 0.25)
  player.audio.muted = true
  player.emit('volumechange')
  assert.equal(player.state.volume.value, 0)
})

test('pending play can be cancelled and its late rejection does not report a failure', async () => {
  const gate = deferred()
  const player = fixture({ play: () => gate.promise })
  player.state.toggle()
  player.state.toggle()
  assert.equal(player.audio.playCalls, 1)
  assert.equal(player.audio.pauseCalls, 1)
  assert.equal(player.state.paused.value, true)
  gate.reject(Object.assign(new Error('Interrupted by pause'), { name: 'AbortError' }))
  await settle()
  assert.deepEqual(player.notices, [])
})

test('decode failures report audio errors and an error event does not duplicate a rejected play', async () => {
  const rejected = fixture({ play: () => Promise.reject(new Error('Decode failure')) })
  await rejected.state.play()
  assert.equal(rejected.state.paused.value, true)
  assert.equal(rejected.notices.length, 1)
  assert.match(rejected.notices[0].text, /音频播放失败/)

  const gate = deferred(), failed = fixture({ play: () => gate.promise })
  const operation = failed.state.play()
  failed.emit('error')
  gate.reject(new Error('Media resource unavailable'))
  await operation
  assert.equal(failed.state.paused.value, true)
  assert.equal(failed.notices.length, 1)
  assert.match(failed.notices[0].text, /音频加载失败/)
})

test('leaving a slide pauses audio, removes drag listeners and ignores pending failures', async () => {
  const gate = deferred(), player = fixture({ play: () => gate.promise })
  const operation = player.state.play()
  player.state.handleMousedownPlayBar()
  player.state.handleMousedownVolumeBar()
  assert.equal([...player.listeners.values()].reduce((sum, set) => sum + set.size, 0), 8)
  player.unmount()
  assert.equal(player.audio.pauseCalls, 1)
  assert.equal([...player.listeners.values()].reduce((sum, set) => sum + set.size, 0), 0)
  gate.reject(new Error('Detached media'))
  await operation
  assert.deepEqual(player.notices, [])
  assert.equal(player.state.paused.value, true)
})

test('replacing a source discards old progress and pending play errors', async () => {
  const gate = deferred(), player = fixture({ play: () => gate.promise })
  player.state.duration.value = 10
  player.state.currentTime.value = 4
  player.state.loaded.value = 6
  const operation = player.state.play()
  player.changeSource('data:audio/wav;base64,new')
  gate.reject(new Error('The previous resource vanished'))
  await operation
  assert.equal(player.state.paused.value, true)
  assert.equal(player.state.duration.value, 0)
  assert.equal(player.state.currentTime.value, 0)
  assert.equal(player.state.loaded.value, 0)
  assert.deepEqual(player.notices, [])
})

test('seeking waits for metadata and looping restarts from the beginning', async () => {
  const player = fixture({ loop: true })
  player.state.seek(5)
  assert.equal(player.audio.currentTime, 0)
  player.emit('durationchange')
  player.state.seek(12)
  assert.equal(player.audio.currentTime, 10)
  player.state.seek(Number.NaN)
  assert.equal(player.audio.currentTime, 10)
  player.emit('ended')
  await settle()
  assert.equal(player.audio.currentTime, 0)
  assert.equal(player.audio.playCalls, 1)
  assert.equal(player.state.paused.value, false)
})
