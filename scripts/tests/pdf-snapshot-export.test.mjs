/* eslint-env node, es2022 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { computed, effectScope, nextTick, ref, shallowRef, watch } from 'vue'
import ts from 'typescript'

const component = await readFile(new URL('../../src/views/Editor/ExportDialog/PdfSnapshotExport.vue', import.meta.url), 'utf8')
const source = component.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1]
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => {
    resolve = yes; reject = no
  })
  return { promise, resolve, reject }
}

// Run the component's orchestration with real Vue refs/watchers. Browser pixel
// rendering is a seam; capture order, busy guards, limits and lifecycle are not.
const fixture = (configuration = {}) => {
  const scope = effectScope(), unmounting = [], downloads = [], captures = [], pdfs = []
  let sequence = 0, epoch = 1, imageFailure = false
  const original = {
    title: 'PDF lifecycle fixture', width: 1000, height: 562.5,
    slides: [{ id: 'first', elements: [], html: { source: '<button>Stateful page</button>' } }, { id: 'second', elements: [] }],
  }
  const t = (value, replacements = {}) => value.replace(/\{(\w+)\}/g, (_, key) => replacements[key] ?? `{${key}}`)
  const document = {
    fonts: { ready: configuration.fontsReady || Promise.resolve() },
    createElement: name => name === 'img' ? { src: '', decode: async () => {
      if (configuration.decode) await configuration.decode()
    } } : {
      width: 0, height: 0,
      getContext: () => ({ fillRect() {}, drawImage() {} }),
      toDataURL: () => `data:image/png;base64,frame-${++sequence}`,
    },
  }
  const dependencies = {
    vue: { computed, nextTick, ref, shallowRef, watch, onBeforeUnmount: callback => unmounting.push(callback), onMounted() {}, useTemplateRef: () => shallowRef({ querySelector: () => ({}) }) },
    'file-saver': { saveAs: (...values) => downloads.push(values) },
    'html-to-image': { getFontEmbedCSS: () => Promise.resolve(''), toSvg: configuration.toSvg || (() => Promise.resolve('<svg/>')) },
    '@/store': { useSlidesStore: () => ({ slideIndex: 0 }) },
    '@/services/localDocument': { getLocalDocument: () => structuredClone(original) },
    '@/store/snapshot': { getSnapshotHistoryEpoch: () => epoch },
    '@/i18n': { t },
    '@/utils/exportImageReadiness': { assertExportImagesReady: () => imageFailure ? Promise.reject(new Error('Fixture missing image')) : Promise.resolve() },
    '@/utils/htmlPdfSnapshot': {
      buildHtmlPdfSnapshotSource: source => source,
      captureHtmlPdfSnapshot: async (frame, options) => {
        captures.push(options)
        if (configuration.capture) return await configuration.capture(frame, options)
        return { dataUrl: 'captured-current-state', width: 2000, height: 1125 }
      },
    },
    '@/utils/htmlSnapshotAppearance': { createHtmlSnapshotAppearance: () => svg => Promise.resolve(svg) },
    '@/utils/htmlSnapshotFonts': { embedHtmlSnapshotExtraFonts: () => Promise.resolve('') },
    '@/utils/pdfSnapshotSlide': { createPdfSnapshotSlide: slide => Promise.resolve({ ...slide, html: undefined }) },
    '@/utils/snapshotPdf': { SNAPSHOT_PDF_MAX_FRAMES: 300, createSnapshotPdf: async (frames, options) => {
      pdfs.push({ frames, options })
      options.onProgress(0, frames.length)
      if (configuration.pdf) await configuration.pdf()
      options.onProgress(frames.length, frames.length)
      return new Blob(['pdf fixture'])
    } },
    '@/components/Button.vue': {}, '@/views/components/ThumbnailSlide/index.vue': {},
  }
  const run = new Function('require', 'exports', 'defineEmits', 'document', 'requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout', compiled + '\nreturn {deck,freezeCurrent,exportPdf,removeFrame,previewIndex,frames,error,busy,range,count,density,padding,frameCount,currentFrames}')
  const state = scope.run(() => run(name => {
    assert.ok(name in dependencies, `Unexpected dependency: ${name}`)
    return dependencies[name]
  }, {}, () => () => {}, document, callback => {
    if (!configuration.pausedPaint) queueMicrotask(callback)
    return 1
  }, () => {}, (callback, delay) => setTimeout(callback, Math.min(delay, configuration.fastTimeout ? 10 : 1000)), clearTimeout))
  return {
    state, captures, downloads, pdfs, original,
    failImage: value => imageFailure = value,
    switchDocument: () => epoch++,
    stop: () => {
      unmounting.forEach(callback => callback())
      scope.stop()
    },
  }
}

test('multiple freezes, deletion and PDF grouping preserve capture order and the source document', async () => {
  const f = fixture()
  try {
    const before = JSON.stringify(f.original)
    await f.state.freezeCurrent()
    await f.state.freezeCurrent()
    assert.equal(f.state.currentFrames.value.length, 2)
    const first = f.state.currentFrames.value[0]
    f.state.removeFrame(first.id)
    assert.equal(f.state.currentFrames.value.length, 1)
    const retained = f.state.currentFrames.value[0]
    f.state.count.value = 2
    f.state.padding.value = true
    await f.state.exportPdf()
    assert.equal(f.pdfs[0].frames.length, 2)
    assert.equal(f.pdfs[0].frames[0].id, retained.id)
    assert.equal(f.pdfs[0].options.count, 2)
    assert.equal(f.pdfs[0].options.margin, 50)
    assert.equal(f.captures.length, 2, 'export must reuse frozen HTML states')
    assert.equal(f.downloads.length, 1)
    assert.equal(JSON.stringify(f.original), before)
    assert.equal(JSON.stringify(f.state.deck), before)
  }
  finally {
    f.stop()
  }
})

test('a failed freeze retains existing frames and a subsequent retry succeeds', async () => {
  const f = fixture()
  try {
    await f.state.freezeCurrent()
    f.failImage(true)
    await f.state.freezeCurrent()
    assert.equal(f.state.currentFrames.value.length, 1)
    assert.match(f.state.error.value, /missing image/)
    assert.equal(f.state.busy.value, false)
    f.failImage(false)
    await f.state.freezeCurrent()
    assert.equal(f.state.currentFrames.value.length, 2)
    assert.equal(f.state.error.value, '')
  }
  finally {
    f.stop()
  }
})

test('busy guards reject duplicate capture and export requests', async () => {
  const gate = deferred(), f = fixture({ capture: () => gate.promise })
  try {
    const pending = f.state.freezeCurrent()
    await nextTick()
    await f.state.freezeCurrent()
    await f.state.exportPdf()
    assert.equal(f.captures.length, 1)
    assert.equal(f.pdfs.length, 0)
    gate.resolve({ dataUrl: 'captured', width: 2000, height: 1125 })
    await pending
    assert.equal(f.state.currentFrames.value.length, 1)
  }
  finally {
    f.stop()
  }
})

test('closing during a pending native render cancels without downloading or retaining a late frame', async () => {
  const gate = deferred(), f = fixture({ toSvg: () => gate.promise })
  const pending = f.state.exportPdf()
  await new Promise(resolve => setImmediate(resolve))
  f.stop()
  await pending
  gate.resolve('<svg/>')
  await nextTick()
  assert.equal(f.downloads.length, 0)
  assert.equal(f.state.busy.value, false)
  assert.equal(f.state.currentFrames.value.length, 0)
})

test('a switched document aborts the old export without altering either document', async () => {
  const gate = deferred(), f = fixture({ capture: () => gate.promise })
  try {
    const pending = f.state.exportPdf()
    await nextTick()
    f.switchDocument()
    gate.resolve({ dataUrl: 'captured', width: 2000, height: 1125 })
    await pending
    assert.match(f.state.error.value, /文稿已切换/)
    assert.equal(f.downloads.length, 0)
    assert.equal(f.state.busy.value, false)
  }
  finally {
    f.stop()
  }
})

test('native font, SVG and image decoding stalls release busy state with a visible error', async () => {
  for (const config of [
    { fontsReady: new Promise(() => {}) },
    { toSvg: () => new Promise(() => {}) },
    { decode: () => new Promise(() => {}) },
  ]) {
    const f = fixture({ ...config, fastTimeout: true })
    try {
      await f.state.freezeCurrent()
      assert.equal(f.state.busy.value, false)
      assert.match(f.state.error.value, /超时/)
      assert.equal(f.state.currentFrames.value.length, 0)
    }
    finally {
      f.stop()
    }
  }
})

test('offscreen paint fallback and large HTML source viewports still produce a bounded capture', async () => {
  const f = fixture({ pausedPaint: true })
  try {
    f.state.deck.slides[0].html.width = 5000
    f.state.deck.slides[0].html.height = 5000
    await f.state.freezeCurrent()
    const { width, height, pixelRatio } = f.captures[0]
    assert.ok(Math.floor(width * pixelRatio) <= 8192)
    assert.ok(Math.floor(width * pixelRatio) * Math.floor(height * pixelRatio) <= 32 * 1024 * 1024)
    assert.equal(f.state.currentFrames.value.length, 1)
  }
  finally {
    f.stop()
  }
})

test('failure on an offscreen slide reports its original number and preserves a manually frozen preview', async () => {
  let reject = false
  const f = fixture({ capture: () => {
    if (reject) throw new Error('Canvas timed out')
    return { dataUrl: 'stub', width: 2000, height: 1125 }
  } })
  try {
    f.state.previewIndex.value = 1
    await nextTick()
    await f.state.freezeCurrent()
    const frame = f.state.currentFrames.value[0]
    reject = true
    await f.state.exportPdf()
    assert.match(f.state.error.value, /第 1 页冻结失败.*Canvas timed out/)
    assert.equal(f.state.currentFrames.value[0], frame)
    assert.equal(f.downloads.length, 0)
    reject = false
    await f.state.exportPdf()
    assert.equal(f.downloads.length, 1)
    assert.equal(f.pdfs[0].frames[1], frame)
  }
  finally {
    f.stop()
  }
})
