/* eslint-env node, es2022 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { computed, effectScope, markRaw, nextTick, reactive, ref, watch } from 'vue'
import ts from 'typescript'

const component = await readFile(new URL('../../src/components/HtmlSlide.vue', import.meta.url), 'utf8')
const script = component.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1]
const compiled = ts.transpileModule(script, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText

const fixture = async () => {
  const mounted = [], unmounting = [], paint = [], messages = new Set(), loads = []
  const props = reactive({ source: '<html><body>Interactive counter</body></html>', width: 1000, height: 562.5, interactive: true, keyboardNavigation: false })
  class HTMLElement {}
  const frame = markRaw({
    contentWindow: {}, addEventListener() {}, removeEventListener() {}, blur() {},
    get srcdoc() {
      return loads.at(-1)
    },
    set srcdoc(value) {
      loads.push(value)
    },
  })
  const scope = effectScope()
  const dependencies = {
    vue: { computed, ref, watch, nextTick, onMounted: callback => mounted.push(callback), onBeforeUnmount: callback => unmounting.push(callback) },
    '@/i18n': { t: value => value },
    '@/utils/htmlPlacement': { getHtmlPlacementTransform: () => '' },
    '@/utils/presentationKeyboard': { presentationKey: () => '', withPresentationKeyboard: source => source + '<script>bridge</script>' },
  }
  const document = { addEventListener() {}, removeEventListener() {}, activeElement: null }
  const window = { addEventListener: (name, callback) => {
    if (name === 'message') messages.add(callback)
  }, removeEventListener: (name, callback) => {
    if (name === 'message') messages.delete(callback)
  } }
  const run = new Function('require', 'exports', 'defineProps', 'withDefaults', 'defineEmits', 'document', 'window', 'HTMLElement', 'requestAnimationFrame', 'cancelAnimationFrame', compiled + '\nreturn {frameElement,ready,handleLoad}')
  const state = scope.run(() => run(name => dependencies[name], {}, () => props, (value, defaults) => {
    for (const [name, fallback] of Object.entries(defaults)) if (!(name in value)) value[name] = fallback
    return value
  }, () => () => {}, document, window, HTMLElement, callback => paint.push(callback), () => {}))
  state.frameElement.value = frame
  mounted.forEach(callback => callback())
  await nextTick()
  const token = JSON.parse(frame.srcdoc.match(/studioViewport:("[^"]+")/)[1])
  for (const callback of messages) callback({ source: frame.contentWindow, data: { studioViewport: token, width: 1000, height: 563 } })
  state.handleLoad()
  while (paint.length) paint.shift()()
  assert.equal(state.ready.value, true)
  return {
    props, loads, state,
    stop: () => {
      unmounting.forEach(callback => callback())
      scope.stop()
    },
  }
}

test('locking and unlocking a PDF preview preserves its loaded interactive state', async () => {
  const page = await fixture()
  try {
    const before = [...page.loads]
    page.props.interactive = false
    await nextTick()
    await nextTick()
    assert.equal(page.state.ready.value, true)
    assert.deepEqual(page.loads, before, 'freezing must not reload the iframe and reset its controls')
    page.props.interactive = true
    await nextTick()
    await nextTick()
    assert.deepEqual(page.loads, before, 'finishing or retrying must keep the same preview')
  }
  finally {
    page.stop()
  }
})

test('source or effective keyboard-bridge changes still reload the HTML frame', async () => {
  for (const change of [page => page.props.source = '<p>New page</p>', page => page.props.keyboardNavigation = true]) {
    const page = await fixture()
    try {
      const before = page.loads.length
      change(page)
      await nextTick()
      await nextTick()
      assert.ok(page.loads.length > before)
      assert.equal(page.state.ready.value, false)
    }
    finally {
      page.stop()
    }
  }
})
