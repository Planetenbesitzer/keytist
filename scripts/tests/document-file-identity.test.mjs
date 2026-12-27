/* eslint-env node, es2020 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

// Execute the complete production service. Only the browser, stores and I/O are
// seams; open/save queues, validation, identity and persistence run unchanged.
const source = await readFile(new URL('../../src/services/localDocument.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText
const nativeRevisionSource = await readFile(new URL('../../src/utils/nativeFileRevision.ts', import.meta.url), 'utf8')
const nativeRevisionCompiled = ts.transpileModule(nativeRevisionSource, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText
const nativeRevision = {}
new Function('exports', nativeRevisionCompiled)(nativeRevision)
const nativeAudioSource = await readFile(new URL('../../src/utils/nativeAudio.ts', import.meta.url), 'utf8')
const nativeAudio = {}
new Function('exports', ts.transpileModule(nativeAudioSource, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText)(nativeAudio)
const nativeVideoSource = await readFile(new URL('../../src/utils/nativeVideo.ts', import.meta.url), 'utf8')
const nativeVideo = {}
new Function('exports', ts.transpileModule(nativeVideoSource, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText)(nativeVideo)
const nativeMediaSource = await readFile(new URL('../../src/utils/nativeMedia.ts', import.meta.url), 'utf8')
const nativeMedia = {}
new Function('require', 'exports', ts.transpileModule(nativeMediaSource, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText)(id => ({ './nativeAudio': nativeAudio, './nativeVideo': nativeVideo }[id]), nativeMedia)
const positions = {}
new Function('exports', ts.transpileModule(await readFile(new URL('../../src/services/documentPositions.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText)(positions)
let nextId = 0
const clone = value => JSON.parse(JSON.stringify(value))
const theme = { themeColors: ['#123456'], backgroundColor: '#fff', fontColor: '#000', fontName: 'Arial', outline: {}, shadow: {} }
const documentFor = (title = 'tevworkshop_v2', slideId = title) => ({
  title, width: 1000, height: 562.5, theme: clone(theme),
  slides: [{ id: slideId, elements: [] }], embeddedFonts: [],
})
const deferred = () => {
  let resolve
  const promise = new Promise(done => resolve = done)
  return { promise, resolve }
}
const tick = () => new Promise(resolve => setImmediate(resolve))
const handleFor = (name, document, { permission = 'granted', onWritable } = {}) => {
  const writes = [], permissions = [], temporaryWrites = []
  let contents = JSON.stringify(document), lastModified = 123, readError
  let writableCount = 0, abortCount = 0
  const handle = {
    name, writes, permissions, temporaryWrites,
    get contents() {
      return contents
    },
    get writableCount() {
      return writableCount
    },
    get abortCount() {
      return abortCount
    },
    externalWrite: (value, options = {}) => {
      contents = typeof value === 'string' ? value : JSON.stringify(value)
      lastModified = options.lastModified ?? lastModified
    },
    failReads: error => readError = error,
    getFile: () => readError ? Promise.reject(readError) : Promise.resolve(new File([contents], name, { type: 'application/json', lastModified })),
    requestPermission: options => {
      permissions.push(options); return Promise.resolve(permission)
    },
    createWritable: async () => {
      writableCount++
      if (onWritable) await onWritable()
      let pending
      return {
        write: value => {
          temporaryWrites.push(value); pending = value; return Promise.resolve()
        },
        close: () => {
          contents = pending; lastModified++
          writes.push(JSON.parse(pending)); return Promise.resolve()
        },
        abort: () => {
          abortCount++; return Promise.resolve()
        },
      }
    },
  }
  return handle
}
const storageFor = record => ({ record, other: new Map(), positions: new Map(), puts: [], rejectHandles: false, failWith: undefined })
const createHarness = async ({ storage = storageFor(), native = true, serverUnavailable = false, readOutputFile } = {}) => {
  const subscribers = new Set()
  let fonts = []
  let nextOpen, nextSave
  const calls = { open: [], pickSave: [], server: [], downloads: [] }
  const store = {
    title: 'Starter', viewportSize: 1000, viewportRatio: 0.5625,
    theme: clone(theme), slides: [{ id: 'starter', elements: [] }], slideIndex: 0,
    get currentSlide() {
      return this.slides[this.slideIndex]
    },
    $patch(value) {
      Object.assign(this, value); for (const subscriber of subscribers) subscriber()
    },
    $subscribe(callback) {
      subscribers.add(callback)
    },
    updateSlideIndex(index) {
      this.slideIndex = index
      for (const subscriber of subscribers) subscriber({ type: 'direct' })
    },
    setTitle(value) {
      this.title = value; for (const subscriber of subscribers) subscriber()
    },
  }
  class MemoryDatabase {
    documents = {
      get: key => Promise.resolve(key === 'current' ? storage.record : storage.other.get(key)),
      where: () => ({ equals: key => ({ count: () => Promise.resolve(Number(storage.other.has(key))) }) }),
      delete: key => Promise.resolve(storage.other.delete(key)),
      put: record => {
        storage.puts.push(record)
        if (storage.failWith) throw storage.failWith
        if (storage.rejectHandles && record.fileHandle) throw new DOMException('Handle cannot be cloned', 'DataCloneError')
        if (record.id === 'current') storage.record = { ...record, document: clone(record.document) }
        else storage.other.set(record.id, record)
        return Promise.resolve()
      },
    }
    positions = {
      orderBy: () => ({ reverse: () => ({ toArray: () => Promise.resolve([...storage.positions.values()].reverse()) }) }),
      get: key => Promise.resolve(storage.positions.get(key)),
      delete: key => Promise.resolve(storage.positions.delete(key)),
      put: entry => Promise.resolve(storage.positions.set(entry.key, entry)),
    }
    heads = {
      get: () => Promise.resolve(storage.head),
      put: value => Promise.resolve(storage.head = value),
    }
    transaction(...args) {
      return args.at(-1)()
    }
    version() {
      return { stores() {} }
    }
  }
  const window = new EventTarget()
  if (native) {
    window.showOpenFilePicker = options => {
      calls.open.push(options)
      if (nextOpen instanceof Error) return Promise.reject(nextOpen)
      return Promise.resolve([nextOpen])
    }
    window.showSaveFilePicker = options => {
      calls.pickSave.push(options)
      if (nextSave instanceof Error) return Promise.reject(nextSave)
      return Promise.resolve(typeof nextSave === 'function' ? nextSave() : nextSave)
    }
  }
  const dom = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  const dependencies = {
    dexie: { default: MemoryDatabase },
    vue: { reactive: value => value },
    nanoid: { nanoid: () => 'id-' + ++nextId },
    'file-saver': { saveAs: (blob, name) => calls.downloads.push({ blob, name }) },
    '@/store': {
      useSlidesStore: () => store,
      useMainStore: () => ({ setActiveElementIdList() {} }),
      useSnapshotStore: () => ({ initSnapshotDatabase: async () => {}, addSnapshot: async () => {} }),
    },
    '@/utils/localFonts': { getEmbeddedFonts: () => fonts, restoreEmbeddedFonts: value => Promise.resolve(fonts = value) },
    '@/utils/latex': { renderLatex: () => assert.fail('No formula fixture') },
    '@/utils/inlineMath': { normalizeInlineMathHTML: value => value },
    '@/services/outputFiles': {
      preloadOutputConfiguration: () => Promise.resolve({ outputDirectory: '/isolated' }),
      readOutputFile,
      saveOutputFile: (contents, name, binding) => {
        calls.server.push({ document: JSON.parse(contents), name, binding })
        if (serverUnavailable) return Promise.resolve(null)
        return Promise.resolve({ method: 'server', fileName: name, path: `/isolated/${name}`, fileKey: `test-key-${name}`, revision: 'test-revision' })
      },
    },
    '@/utils/imageShadow': { normalizeImageShadow: value => value },
    '@/services/htmlDocument': { normalizeHtmlSlide: value => value },
    '@/utils/pageNumbers': { synchronizeAutoPageNumbers: value => value },
    '@/utils/historySnapshots': { flushPendingHistorySnapshots: async () => {} },
    '@/utils/nativeFileRevision': nativeRevision,
    '@/utils/nativeAudio': nativeAudio,
    '@/utils/nativeVideo': nativeVideo,
    '@/utils/nativeMedia': nativeMedia,
    '@/services/documentPositions': positions,
  }
  const exports = {}
  new Function('require', 'exports', 'window', 'document', compiled)(id => {
    assert.ok(id in dependencies, `Unexpected production dependency ${id}`)
    return dependencies[id]
  }, exports, window, dom)
  await exports.initializeLocalDocument(() => Promise.resolve({
    title: 'Starter', theme: clone(theme), slides: [{ id: 'starter', elements: [] }], viewportSize: 1000, viewportRatio: 0.5625,
  }))
  return { api: exports, store, storage, calls, window,
    chooseOpen: value => nextOpen = value, chooseSave: value => nextSave = value,
    close: () => exports.flushLocalDocument().catch(() => undefined) }
}

test('opening a renamed JSON uses its filename as title and writes back to that exact native handle', async () => {
  const h = await createHarness()
  try {
    const handle = handleFor('DiFF4Yukawa.json', documentFor('tevworkshop_v2', 'DiFF-content'))
    h.chooseOpen(handle)
    await h.api.openLocalDocumentPicker()
    assert.equal(h.api.getLocalDocument().title, 'DiFF4Yukawa')
    assert.equal(h.api.localDocumentState.fileName, 'DiFF4Yukawa.json')
    assert.equal(h.api.localDocumentState.nativeFileBound, true)
    assert.equal(h.storage.record.nativeFileRevision, await nativeRevision.getNativeFileRevision(await handle.getFile()))
    assert.equal(Object.hasOwn(h.api.getLocalDocument(), 'nativeFileRevision'), false)
    const result = await h.api.saveLocalDocumentFile()
    assert.equal(result.fileName, 'DiFF4Yukawa.json')
    assert.equal(handle.writes.length, 1)
    assert.equal(handle.writes[0].title, 'DiFF4Yukawa')
    assert.equal(handle.writes[0].slides[0].id, 'DiFF-content')
    assert.deepEqual(handle.permissions, [{ mode: 'readwrite' }])
    assert.equal(h.calls.server.length, 0)
  }
  finally {
    await h.close()
  }
})

test('native file identity survives a fresh service instance instead of falling back to the old title', async () => {
  const storage = storageFor()
  const first = await createHarness({ storage })
  const handle = handleFor('DiFF4Yukawa.JSON', documentFor('tevworkshop_v2', 'DiFF-content'))
  first.chooseOpen(handle)
  await first.api.openLocalDocumentPicker()
  await first.close()
  const restored = await createHarness({ storage })
  try {
    assert.equal(restored.api.localDocumentState.nativeFileBound, true)
    assert.equal(restored.api.localDocumentState.needsSaveTarget, false)
    assert.equal(restored.api.getLocalDocument().title, 'DiFF4Yukawa')
    await restored.api.saveLocalDocumentFile()
    assert.equal(handle.writes.length, 1)
    assert.equal(handle.writes[0].slides[0].id, 'DiFF-content')
    assert.equal(restored.calls.server.length, 0)
    assert.equal(restored.calls.pickSave.length, 0)
  }
  finally {
    await restored.close()
  }
})

test('file-input open saves under the selected basename while API document loads retain their explicit title', async () => {
  const h = await createHarness({ native: false })
  try {
    await h.api.openLocalDocumentFile(new File([JSON.stringify(documentFor('tevworkshop_v2'))], 'DiFF4Yukawa.json'))
    assert.equal(h.api.getLocalDocument().title, 'DiFF4Yukawa')
    h.store.setTitle('Another presentation title')
    await h.api.saveLocalDocumentFile()
    assert.equal(h.calls.server[0].name, 'DiFF4Yukawa.json', 'Title changes must not change the bound filename')
    await h.api.loadLocalDocument(documentFor('Explicit API title'))
    assert.equal(h.api.getLocalDocument().title, 'Explicit API title')
    assert.equal(h.api.localDocumentState.fileName, '')
  }
  finally {
    await h.close()
  }
})

const legacyRecord = () => ({ id: 'current', document: documentFor('tevworkshop_v2', 'DiFF-content'), slideIndex: 0, updatedAt: 1, fileName: 'DiFF4Yukawa.json' })

test('static download keeps an opened filename even when the document carries a different title', async () => {
  const record = { ...legacyRecord(), nativeFileBound: false }
  const h = await createHarness({ storage: storageFor(record), native: false, serverUnavailable: true })
  try {
    const result = await h.api.saveLocalDocumentFile()
    assert.equal(result.method, 'download')
    assert.equal(h.calls.downloads[0].name, 'DiFF4Yukawa.json')
    assert.equal(JSON.parse(await h.calls.downloads[0].blob.text()).slides[0].id, 'DiFF-content')
  }
  finally {
    await h.close()
  }
})

test('legacy opened-file titles migrate once while later deliberate title edits survive reload', async () => {
  const storage = storageFor(legacyRecord())
  const first = await createHarness({ storage })
  assert.equal(first.api.getLocalDocument().title, 'DiFF4Yukawa')
  first.store.setTitle('Deliberate title edit')
  await first.close()
  const restored = await createHarness({ storage })
  try {
    assert.equal(restored.api.getLocalDocument().title, 'Deliberate title edit')
    assert.equal(restored.api.localDocumentState.fileName, 'DiFF4Yukawa.json')
  }
  finally {
    await restored.close()
  }
})

test('a static browser save picker also suggests the opened basename instead of the old title', async () => {
  const record = { ...legacyRecord(), nativeFileBound: false }
  const h = await createHarness({ storage: storageFor(record), serverUnavailable: true })
  try {
    const selected = handleFor('DiFF4Yukawa.json', documentFor())
    h.chooseSave(selected)
    await h.api.saveLocalDocumentFile()
    assert.equal(h.calls.pickSave[0].suggestedName, 'DiFF4Yukawa.json')
    assert.equal(selected.writes.length, 1)
    assert.equal(selected.writes[0].slides[0].id, 'DiFF-content')
    assert.equal(h.calls.downloads.length, 0)
  }
  finally {
    await h.close()
  }
})

test('legacy records without a native handle require a confirmed target and cancellation writes nothing', async () => {
  const h = await createHarness({ storage: storageFor(legacyRecord()) })
  try {
    assert.equal(h.api.localDocumentState.needsSaveTarget, true)
    h.chooseSave(new DOMException('Cancelled', 'AbortError'))
    await assert.rejects(h.api.saveLocalDocumentFile(), { name: 'AbortError' })
    assert.equal(h.calls.pickSave[0].suggestedName, 'DiFF4Yukawa.json')
    assert.equal(h.calls.server.length, 0)
    assert.equal(h.api.localDocumentState.needsSaveTarget, true)
    assert.equal(h.api.localDocumentState.fileName, 'DiFF4Yukawa.json')
    const confirmed = handleFor('DiFF4Yukawa.json', documentFor())
    h.chooseSave(confirmed)
    await h.api.saveLocalDocumentFile()
    assert.equal(confirmed.writes.length, 1)
    assert.equal(confirmed.writes[0].slides[0].id, 'DiFF-content')
    assert.equal(h.calls.server.length, 0)
    assert.equal(h.api.localDocumentState.needsSaveTarget, false)
  }
  finally {
    await h.close()
  }
})

test('a browser that cannot clone handles still preserves the document and requests a target after reload', async () => {
  const storage = storageFor()
  storage.rejectHandles = true
  const first = await createHarness({ storage })
  const handle = handleFor('DiFF4Yukawa.json', documentFor('tevworkshop_v2', 'DiFF-content'))
  first.chooseOpen(handle)
  await first.api.openLocalDocumentPicker()
  await first.close()
  assert.equal(storage.record.document.title, 'DiFF4Yukawa')
  assert.equal(storage.record.fileHandle, undefined)
  assert.equal(storage.record.nativeFileBound, true)
  assert.equal(first.api.localDocumentState.error, '')
  const restored = await createHarness({ storage })
  try {
    assert.equal(restored.api.localDocumentState.needsSaveTarget, true)
    restored.chooseSave(new DOMException('Cancelled', 'AbortError'))
    await assert.rejects(restored.api.saveLocalDocumentFile(), { name: 'AbortError' })
    assert.equal(restored.calls.server.length, 0)
  }
  finally {
    await restored.close()
  }
})

test('permission denial keeps the existing target and never writes to an unrelated server file', async () => {
  const h = await createHarness()
  try {
    const handle = handleFor('DiFF4Yukawa.json', documentFor(), { permission: 'denied' })
    h.chooseOpen(handle)
    await h.api.openLocalDocumentPicker()
    await assert.rejects(h.api.saveLocalDocumentFile(), /写入权限/)
    assert.equal(handle.writes.length, 0)
    assert.equal(h.calls.server.length, 0)
    assert.equal(h.api.localDocumentState.fileName, 'DiFF4Yukawa.json')
    assert.equal(h.api.localDocumentState.nativeFileBound, true)
  }
  finally {
    await h.close()
  }
})

test('external native JSON changes with unchanged size and time block Save without losing local edits or the binding', async () => {
  const h = await createHarness()
  try {
    const handle = handleFor('DiFF4Yukawa.json', documentFor('Old title', 'DiFF-content'))
    h.chooseOpen(handle)
    await h.api.openLocalDocumentPicker()
    const before = await handle.getFile()
    const baseline = h.storage.record.nativeFileRevision
    h.store.setTitle('Unsaved local edits')
    const external = handle.contents.replace('Old title', 'New title')
    handle.externalWrite(external)
    const changed = await handle.getFile()
    assert.equal(changed.size, before.size)
    assert.equal(changed.lastModified, before.lastModified)
    await assert.rejects(h.api.saveLocalDocumentFile(), /文件已在外部修改或替换/)
    assert.equal(handle.writableCount, 0)
    assert.equal(handle.contents, external)
    assert.equal(h.api.getLocalDocument().title, 'Unsaved local edits')
    assert.equal(h.api.localDocumentState.fileName, 'DiFF4Yukawa.json')
    assert.equal(h.api.localDocumentState.nativeFileBound, true)
    assert.equal(h.storage.record.nativeFileRevision, baseline)
    assert.equal(h.storage.record.fileHandle, handle)
    assert.equal(h.calls.server.length + h.calls.downloads.length, 0)
  }
  finally {
    await h.close()
  }
})

test('a native revision restored from browser storage still detects later external changes', async () => {
  const storage = storageFor()
  const first = await createHarness({ storage })
  const handle = handleFor('DiFF4Yukawa.json', documentFor('Old title', 'DiFF-content'))
  first.chooseOpen(handle)
  await first.api.openLocalDocumentPicker()
  await first.close()
  const baseline = storage.record.nativeFileRevision
  handle.externalWrite(documentFor('External title', 'external-content'))
  const restored = await createHarness({ storage })
  try {
    assert.equal(restored.api.localDocumentState.needsSaveTarget, false)
    await assert.rejects(restored.api.saveLocalDocumentFile(), /文件已在外部修改或替换/)
    assert.equal(handle.writes.length, 0)
    assert.equal(restored.api.getLocalDocument().slides[0].id, 'DiFF-content')
    assert.equal(restored.api.localDocumentState.fileName, 'DiFF4Yukawa.json')
    assert.equal(storage.record.nativeFileRevision, baseline)
    assert.equal(storage.record.fileHandle, handle)
    assert.equal(restored.calls.server.length + restored.calls.downloads.length, 0)
  }
  finally {
    await restored.close()
  }
})

test('successful native saves advance the stored revision for subsequent saves', async () => {
  const h = await createHarness()
  try {
    const handle = handleFor('DiFF4Yukawa.json', documentFor('Old title', 'DiFF-content'))
    h.chooseOpen(handle)
    await h.api.openLocalDocumentPicker()
    let baseline = h.storage.record.nativeFileRevision
    for (const title of ['First local edit', 'Second local edit']) {
      h.store.setTitle(title)
      await h.api.saveLocalDocumentFile()
      const savedRevision = h.storage.record.nativeFileRevision
      assert.notEqual(savedRevision, baseline)
      assert.equal(savedRevision, await nativeRevision.getNativeFileRevision(await handle.getFile()))
      baseline = savedRevision
    }
    assert.equal(handle.writes.length, 2)
    assert.equal(JSON.parse(handle.contents).title, 'Second local edit')
    assert.equal(h.calls.server.length + h.calls.downloads.length, 0)
  }
  finally {
    await h.close()
  }
})

test('a change after opening the native writable stream aborts before close and keeps the external file', async () => {
  const h = await createHarness()
  const external = documentFor('External during write', 'external-content')
  const handle = handleFor('DiFF4Yukawa.json', documentFor('Old title', 'DiFF-content'), { onWritable: () => handle.externalWrite(external) })
  try {
    h.chooseOpen(handle)
    await h.api.openLocalDocumentPicker()
    const baseline = h.storage.record.nativeFileRevision
    await assert.rejects(h.api.saveLocalDocumentFile(), /文件已在外部修改或替换/)
    assert.equal(handle.temporaryWrites.length, 1)
    assert.equal(handle.abortCount, 1)
    assert.equal(handle.writes.length, 0)
    assert.deepEqual(JSON.parse(handle.contents), external)
    assert.equal(h.storage.record.nativeFileRevision, baseline)
    assert.equal(h.storage.record.fileHandle, handle)
    assert.equal(h.calls.server.length + h.calls.downloads.length, 0)
  }
  finally {
    await h.close()
  }
})

test('Save As resolves an external conflict only after a new target succeeds', async () => {
  const h = await createHarness()
  try {
    const original = handleFor('DiFF4Yukawa.json', documentFor('Old title', 'DiFF-content'))
    h.chooseOpen(original)
    await h.api.openLocalDocumentPicker()
    const baseline = h.storage.record.nativeFileRevision
    h.store.setTitle('Unsaved local edits')
    const external = documentFor('External title', 'external-content')
    original.externalWrite(external)
    await assert.rejects(h.api.saveLocalDocumentFile(), /文件已在外部修改或替换/)

    const denied = handleFor('Denied.json', documentFor(), { permission: 'denied' })
    h.chooseSave(denied)
    await assert.rejects(h.api.saveLocalDocumentFile({ saveAs: true }), /写入权限/)
    h.chooseSave(new DOMException('Cancelled', 'AbortError'))
    await assert.rejects(h.api.saveLocalDocumentFile({ saveAs: true }), { name: 'AbortError' })
    assert.equal(denied.writes.length, 0)
    assert.equal(h.api.localDocumentState.fileName, original.name)
    assert.equal(h.storage.record.fileHandle, original)
    assert.equal(h.storage.record.nativeFileRevision, baseline)

    const copy = handleFor('DiFF4Yukawa-copy.json', documentFor('Chosen existing target'))
    h.chooseSave(copy)
    await h.api.saveLocalDocumentFile({ saveAs: true })
    assert.equal(copy.writes.length, 1)
    assert.equal(copy.writes[0].title, 'Unsaved local edits')
    assert.equal(h.api.localDocumentState.fileName, copy.name)
    assert.equal(h.storage.record.fileHandle, copy)
    assert.equal(h.storage.record.nativeFileRevision, await nativeRevision.getNativeFileRevision(await copy.getFile()))
    assert.deepEqual(JSON.parse(original.contents), external)
    await h.api.saveLocalDocumentFile()
    assert.equal(copy.writes.length, 2)
    assert.equal(original.writes.length, 0)
    assert.equal(h.calls.server.length + h.calls.downloads.length, 0)
  }
  finally {
    await h.close()
  }
})

test('an older stored native handle without a revision requires target confirmation and cancellation changes nothing', async () => {
  const original = handleFor('DiFF4Yukawa.json', documentFor('Old title', 'DiFF-content'))
  const record = { ...legacyRecord(), fileHandle: original, nativeFileBound: true }
  const h = await createHarness({ storage: storageFor(record) })
  try {
    assert.equal(h.api.localDocumentState.needsSaveTarget, true)
    h.chooseSave(new DOMException('Cancelled', 'AbortError'))
    await assert.rejects(h.api.saveLocalDocumentFile(), { name: 'AbortError' })
    assert.equal(original.writes.length, 0)
    assert.equal(h.api.localDocumentState.fileName, original.name)
    assert.equal(h.storage.record.fileHandle, original)
    assert.equal(h.storage.record.nativeFileRevision, undefined)
    h.chooseSave(original)
    await h.api.saveLocalDocumentFile()
    assert.equal(original.writes.length, 1)
    assert.equal(h.api.localDocumentState.needsSaveTarget, false)
    assert.equal(h.storage.record.nativeFileRevision, await nativeRevision.getNativeFileRevision(await original.getFile()))
    assert.equal(h.calls.server.length + h.calls.downloads.length, 0)
  }
  finally {
    await h.close()
  }
})

test('a native read failure preserves the old target and revision rather than saving elsewhere', async () => {
  const h = await createHarness()
  try {
    const handle = handleFor('DiFF4Yukawa.json', documentFor('Old title', 'DiFF-content'))
    h.chooseOpen(handle)
    await h.api.openLocalDocumentPicker()
    const baseline = h.storage.record.nativeFileRevision
    handle.failReads(new DOMException('Denied', 'NotAllowedError'))
    await assert.rejects(h.api.saveLocalDocumentFile(), /无法读取原文件/)
    assert.equal(handle.writableCount, 0)
    assert.equal(h.storage.record.fileHandle, handle)
    assert.equal(h.storage.record.nativeFileRevision, baseline)
    assert.equal(h.api.localDocumentState.fileName, handle.name)
    assert.equal(h.calls.server.length + h.calls.downloads.length, 0)
    handle.failReads(undefined)
    await h.api.saveLocalDocumentFile()
    assert.equal(handle.writes.length, 1)
  }
  finally {
    await h.close()
  }
})

test('a Save As target changed after picker selection is rejected without replacing the old binding', async () => {
  const h = await createHarness()
  try {
    const original = handleFor('DiFF4Yukawa.json', documentFor('Old title', 'DiFF-content'))
    h.chooseOpen(original)
    await h.api.openLocalDocumentPicker()
    const baseline = h.storage.record.nativeFileRevision
    const chosen = handleFor('Copy.json', documentFor('Existing copy'))
    const external = documentFor('Changed after selection', 'external-copy')
    chosen.requestPermission = () => {
      chosen.externalWrite(external); return Promise.resolve('granted')
    }
    h.chooseSave(chosen)
    await assert.rejects(h.api.saveLocalDocumentFile({ saveAs: true }), /文件已在外部修改或替换/)
    assert.equal(chosen.writableCount, 0)
    assert.deepEqual(JSON.parse(chosen.contents), external)
    assert.equal(h.api.localDocumentState.fileName, original.name)
    assert.equal(h.storage.record.fileHandle, original)
    assert.equal(h.storage.record.nativeFileRevision, baseline)
    assert.equal(h.calls.server.length + h.calls.downloads.length, 0)
  }
  finally {
    await h.close()
  }
})

test('open A, open B and Save are serialized so B content can never reach A handle', async () => {
  const h = await createHarness()
  const gate = deferred()
  try {
    const a = handleFor('A.json', documentFor('Old A title', 'A-content'))
    const b = handleFor('B.json', documentFor('Old B title', 'B-content'))
    const aFile = new File([JSON.stringify(documentFor('Old A title', 'A-content'))], 'A.json')
    aFile.text = () => gate.promise
    const openA = h.api.openLocalDocumentFile(aFile, a)
    const openB = h.api.openLocalDocumentFile(await b.getFile(), b)
    const save = h.api.saveLocalDocumentFile()
    await tick()
    assert.equal(a.writes.length + b.writes.length, 0)
    gate.resolve(JSON.stringify(documentFor('Old A title', 'A-content')))
    await Promise.all([openA, openB, save])
    assert.equal(a.writes.length, 0)
    assert.equal(b.writes.length, 1)
    assert.equal(b.writes[0].title, 'B')
    assert.equal(b.writes[0].slides[0].id, 'B-content')
    assert.equal(h.api.localDocumentState.fileName, 'B.json')
  }
  finally {
    gate.resolve('{}'); await h.close()
  }
})

test('an ongoing save finishes against its original snapshot before a new document and target are applied', async () => {
  const h = await createHarness()
  const gate = deferred()
  const started = deferred()
  try {
    const a = handleFor('A.json', documentFor('Old A title', 'A-content'), { onWritable: () => {
      started.resolve(); return gate.promise
    } })
    const b = handleFor('B.json', documentFor('Old B title', 'B-content'))
    h.chooseOpen(a)
    await h.api.openLocalDocumentPicker()
    const saveA = h.api.saveLocalDocumentFile()
    await started.promise
    const openB = h.api.openLocalDocumentFile(await b.getFile(), b)
    await tick()
    assert.equal(h.api.getLocalDocument().title, 'A')
    gate.resolve()
    await Promise.all([saveA, openB])
    assert.equal(a.writes[0].slides[0].id, 'A-content')
    await h.api.saveLocalDocumentFile()
    assert.equal(b.writes[0].slides[0].id, 'B-content')
    assert.equal(a.writes.length, 1)
    assert.equal(b.writes.length, 1)
  }
  finally {
    gate.resolve(); await h.close()
  }
})

test('failed opens preserve the previous document, title, native handle and subsequent Save target', async () => {
  const h = await createHarness()
  try {
    const original = handleFor('DiFF4Yukawa.json', documentFor('Old title', 'DiFF-content'))
    h.chooseOpen(original)
    await h.api.openLocalDocumentPicker()
    for (const contents of ['not JSON', JSON.stringify({ title: 'Broken', slides: [] })]) {
      await assert.rejects(h.api.openLocalDocumentFile(new File([contents], 'tevworkshop.json')))
      assert.equal(h.api.getLocalDocument().title, 'DiFF4Yukawa')
      assert.equal(h.api.localDocumentState.fileName, 'DiFF4Yukawa.json')
      assert.equal(h.api.localDocumentState.nativeFileBound, true)
    }
    const contents = JSON.stringify(documentFor('Bad read'))
    const unreadable = new File([contents], 'Bad-read.json')
    // Node 20 implements Blob.text() through arrayBuffer(), while Node 25
    // reads its backing bytes directly. Isolate the revision-read
    // failure from text decoding so both runtimes exercise the intended path.
    unreadable.text = () => Promise.resolve(contents)
    unreadable.arrayBuffer = () => Promise.reject(new Error('Cannot read bytes'))
    await assert.rejects(h.api.openLocalDocumentFile(unreadable, handleFor(unreadable.name, documentFor('Bad read'))), /无法读取原文件/)
    assert.equal(h.api.getLocalDocument().title, 'DiFF4Yukawa')
    assert.equal(h.api.localDocumentState.fileName, original.name)
    await h.api.saveLocalDocumentFile()
    assert.equal(original.writes.length, 1)
    assert.equal(original.writes[0].slides[0].id, 'DiFF-content')
    assert.equal(h.calls.server.length, 0)
  }
  finally {
    await h.close()
  }
})

test('a failed text read preserves the previous document and subsequent native Save target', async () => {
  const h = await createHarness()
  try {
    const original = handleFor('DiFF4Yukawa.json', documentFor('Old title', 'DiFF-content'))
    h.chooseOpen(original)
    await h.api.openLocalDocumentPicker()
    const before = h.api.getLocalDocument()
    const contents = JSON.stringify(documentFor('Bad text read'))
    const unreadable = new File([contents], 'Bad-text-read.json')
    const readError = new Error('Cannot read document text')
    unreadable.text = () => Promise.reject(readError)
    unreadable.arrayBuffer = () => Promise.resolve(new TextEncoder().encode(contents).buffer)
    await assert.rejects(h.api.openLocalDocumentFile(unreadable, handleFor(unreadable.name, documentFor('Bad text read'))), error => error === readError)
    assert.deepEqual(h.api.getLocalDocument(), before)
    assert.equal(h.api.localDocumentState.fileName, original.name)
    assert.equal(h.api.localDocumentState.nativeFileBound, true)
    await h.api.saveLocalDocumentFile()
    assert.equal(original.writes.length, 1)
    assert.equal(original.writes[0].slides[0].id, 'DiFF-content')
    assert.equal(h.calls.server.length, 0)
  }
  finally {
    await h.close()
  }
})

// A small valid PCM WAV keeps the persistence tests independent of sample decks.
const audioBytes = Buffer.alloc(60)
audioBytes.write('RIFF', 0); audioBytes.writeUInt32LE(52, 4); audioBytes.write('WAVEfmt ', 8)
audioBytes.writeUInt32LE(16, 16); audioBytes.writeUInt16LE(1, 20); audioBytes.writeUInt16LE(1, 22)
audioBytes.writeUInt32LE(8000, 24); audioBytes.writeUInt32LE(16000, 28)
audioBytes.writeUInt16LE(2, 32); audioBytes.writeUInt16LE(16, 34); audioBytes.write('data', 36); audioBytes.writeUInt32LE(16, 40)
for (let index = 0; index < 8; index++) audioBytes.writeInt16LE(index % 2 ? 1000 : -1000, 44 + index * 2)
const audioDocument = src => {
  const document = documentFor('Audio fixture', 'audio-slide')
  document.slides[0].elements = [{ id: 'sound', type: 'audio', src, ext: 'wav', left: 20, top: 20, width: 50, height: 50, rotate: 0, fixedRatio: true, color: '#123456', autoplay: true, loop: true }]
  return document
}
const assertAudioBytes = async document => {
  const element = document.slides[0].elements[0]
  assert.match(element.src, /^data:audio\/wav;base64,/)
  assert.deepEqual(Buffer.from(await (await fetch(element.src)).arrayBuffer()), audioBytes)
  assert.equal(element.autoplay, true)
  assert.equal(element.loop, true)
}

test('an uploaded audio file survives native JSON save and reopening in a fresh service', async () => {
  const first = await createHarness()
  const handle = handleFor('audio-copy.json', documentFor('Temporary copy'))
  let reopened
  try {
    first.chooseOpen(handle)
    await first.api.openLocalDocumentPicker()
    const encoded = await nativeAudio.readAudioFile(new File([audioBytes], 'voice.wav', { type: 'audio/wav' }))
    first.store.$patch({ slides: audioDocument(encoded.src).slides })
    await first.api.saveLocalDocumentFile()
    await first.close()
    assert.equal(handle.writes.length, 1)
    reopened = await createHarness()
    await reopened.api.openLocalDocumentFile(await handle.getFile())
    await assertAudioBytes(reopened.api.getLocalDocument())
    assert.equal(reopened.api.getLocalDocument().title, 'audio-copy')
  }
  finally {
    await first.close(); await reopened?.close()
  }
})

test('legacy live blob audio is embedded in native files before its original URL disappears', async () => {
  const url = URL.createObjectURL(new Blob([audioBytes], { type: 'audio/wav' }))
  const first = await createHarness()
  const handle = handleFor('legacy-audio-copy.json', audioDocument(url))
  let reopened
  try {
    first.chooseOpen(handle)
    await first.api.openLocalDocumentPicker()
    await first.api.saveLocalDocumentFile()
    await first.close()
    URL.revokeObjectURL(url)
    await assert.rejects(fetch(url), /fetch failed/)
    reopened = await createHarness()
    await reopened.api.openLocalDocumentFile(await handle.getFile())
    await assertAudioBytes(reopened.api.getLocalDocument())
    assert.equal(handle.writes.length, 1)
  }
  finally {
    URL.revokeObjectURL(url)
    await first.close(); await reopened?.close()
  }
})

test('autosaved audio restores from IndexedDB in a new service after the creator URL is revoked', async () => {
  const url = URL.createObjectURL(new Blob([audioBytes], { type: 'audio/wav' }))
  const storage = storageFor(), first = await createHarness({ storage })
  let restored
  try {
    await first.api.loadLocalDocument(audioDocument(url))
    await first.api.flushLocalDocument()
    await first.close()
    URL.revokeObjectURL(url)
    restored = await createHarness({ storage })
    assert.equal(restored.api.localDocumentState.restored, true)
    await assertAudioBytes(restored.api.getLocalDocument())
    assert.equal(first.calls.server.length + first.calls.downloads.length, 0, 'Autosave does not require a manual file save')
  }
  finally {
    URL.revokeObjectURL(url)
    // The closed service still holds the legacy URL; avoid flushing it over the
    // successfully restored record after its URL has been released.
    await restored?.close()
  }
})

test('JSON download includes the audio bytes instead of depending on its original browser session', async () => {
  const url = URL.createObjectURL(new Blob([audioBytes], { type: 'audio/wav' }))
  const first = await createHarness({ native: false })
  let reopened
  try {
    await first.api.loadLocalDocument(audioDocument(url))
    await first.api.downloadLocalDocument()
    await first.close()
    assert.equal(first.calls.downloads.length, 1)
    const download = first.calls.downloads[0]
    URL.revokeObjectURL(url)
    reopened = await createHarness({ native: false })
    await reopened.api.openLocalDocumentFile(new File([download.blob], download.name, { type: 'application/json' }))
    await assertAudioBytes(reopened.api.getLocalDocument())
    assert.equal(first.calls.server.length, 0)
  }
  finally {
    URL.revokeObjectURL(url)
    await first.close(); await reopened?.close()
  }
})

test('the local-server save path receives a portable audio snapshot and retains the live editor source', async () => {
  const url = URL.createObjectURL(new Blob([audioBytes], { type: 'audio/wav' }))
  const h = await createHarness({ native: false })
  try {
    await h.api.loadLocalDocument(audioDocument(url))
    const result = await h.api.saveLocalDocumentFile()
    assert.equal(result.method, 'server')
    assert.equal(h.calls.server.length, 1)
    assert.equal(h.api.getLocalDocument().slides[0].elements[0].src, url)
    await h.close()
    URL.revokeObjectURL(url)
    await assertAudioBytes(h.calls.server[0].document)
    assert.equal(h.calls.downloads.length, 0)
  }
  finally {
    URL.revokeObjectURL(url)
    await h.close()
  }
})

test('expired audio prevents save, autosave and download without replacing an intact native file', async () => {
  const h = await createHarness()
  const handle = handleFor('safe-copy.json', documentFor('Original content'))
  const url = URL.createObjectURL(new Blob([audioBytes], { type: 'audio/wav' }))
  try {
    h.chooseOpen(handle)
    await h.api.openLocalDocumentPicker()
    const originalContents = handle.contents, originalRecord = clone(h.storage.record.document)
    const baseline = h.storage.record.nativeFileRevision, savedAt = h.api.localDocumentState.fileSavedAt
    h.store.$patch({ slides: audioDocument(url).slides })
    URL.revokeObjectURL(url)
    await assert.rejects(h.api.saveLocalDocumentFile(), /临时地址已失效.*重新导入/)
    await assert.rejects(h.api.flushLocalDocument(), /临时地址已失效.*重新导入/)
    await assert.rejects(h.api.downloadLocalDocument(), /临时地址已失效.*重新导入/)
    assert.equal(handle.contents, originalContents)
    assert.equal(handle.writableCount, 0)
    assert.deepEqual(h.storage.record.document, originalRecord)
    assert.equal(h.storage.record.nativeFileRevision, baseline)
    assert.equal(h.api.localDocumentState.fileSavedAt, savedAt)
    assert.match(h.api.localDocumentState.error, /自动保存失败.*音频/)
    assert.equal(h.api.localDocumentState.pending, true)
    assert.equal(h.calls.server.length + h.calls.downloads.length, 0)
  }
  finally {
    URL.revokeObjectURL(url)
    await h.close()
  }
})

test('opening malformed audio rejects the whole import before replacing the current document', async () => {
  const h = await createHarness()
  try {
    const before = h.api.getLocalDocument()
    for (const invalid of [{ src: '' }, { autoplay: 'yes' }, { loop: 1 }, { ext: 7 }]) {
      const document = audioDocument('https://example.test/voice.wav')
      Object.assign(document.slides[0].elements[0], invalid)
      await assert.rejects(h.api.openLocalDocumentFile(new File([JSON.stringify(document)], 'bad-audio-copy.json')), /音频/)
      assert.deepEqual(h.api.getLocalDocument(), before)
    }
  }
  finally {
    await h.close()
  }
})

const videoBytes = Buffer.from('MP4 byte preservation fixture')
const videoDocument = src => {
  const document = documentFor('Video fixture', 'video-slide')
  document.slides[0].elements = [{ id: 'movie', type: 'video', src, ext: 'mp4', left: 20, top: 20, width: 100, height: 80, rotate: 0, autoplay: false }]
  return document
}
const assertVideoBytes = async document => {
  const element = document.slides[0].elements[0]
  assert.match(element.src, /^data:video\/mp4;base64,/)
  assert.deepEqual(Buffer.from(await (await fetch(element.src)).arrayBuffer()), videoBytes)
}

test('legacy video survives native save, download and autosave after its object URL expires', async () => {
  const url = URL.createObjectURL(new Blob([videoBytes], { type: 'video/mp4' }))
  const first = await createHarness()
  const handle = handleFor('video-copy.json', videoDocument(url))
  let reopened, restored
  try {
    first.chooseOpen(handle)
    await first.api.openLocalDocumentPicker()
    await first.api.saveLocalDocumentFile()
    await first.api.downloadLocalDocument()
    await first.close()
    URL.revokeObjectURL(url)
    reopened = await createHarness()
    await reopened.api.openLocalDocumentFile(await handle.getFile())
    await assertVideoBytes(reopened.api.getLocalDocument())
    restored = await createHarness({ storage: first.storage })
    await assertVideoBytes(restored.api.getLocalDocument())
    await assertVideoBytes(JSON.parse(await first.calls.downloads[0].blob.text()))
    assert.equal(first.api.getLocalDocument().slides[0].elements[0].src, url, 'Detached saves preserve the live document')
  }
  finally {
    URL.revokeObjectURL(url)
    await reopened?.close(); await restored?.close()
  }
})

test('expired video cannot overwrite a native file or the last intact autosave', async () => {
  const h = await createHarness()
  const handle = handleFor('safe-video-copy.json', documentFor('Original content'))
  const url = URL.createObjectURL(new Blob([videoBytes], { type: 'video/mp4' }))
  try {
    h.chooseOpen(handle)
    await h.api.openLocalDocumentPicker()
    const originalContents = handle.contents, originalRecord = clone(h.storage.record.document)
    h.store.$patch({ slides: videoDocument(url).slides })
    URL.revokeObjectURL(url)
    await assert.rejects(h.api.saveLocalDocumentFile(), /视频临时地址已失效/)
    await assert.rejects(h.api.flushLocalDocument(), /视频临时地址已失效/)
    await assert.rejects(h.api.downloadLocalDocument(), /视频临时地址已失效/)
    assert.equal(handle.contents, originalContents)
    assert.equal(handle.writableCount, 0)
    assert.deepEqual(h.storage.record.document, originalRecord)
    assert.equal(h.calls.server.length + h.calls.downloads.length, 0)
  }
  finally {
    URL.revokeObjectURL(url)
    await h.close()
  }
})

const nativeObjectDocument = element => {
  const document = documentFor('Native object fixture', 'native-object-slide')
  document.slides[0].elements = [{ id: 'native-object', left: 20, top: 20, width: 100, height: 80, rotate: 0, ...element }]
  return document
}
const validNativeObjects = [
  { type: 'shape', viewBox: [100, 80], path: 'M 0 0 L 100 0 L 100 80 Z', fill: '#123456' },
  { type: 'chart', chartType: 'bar', themeColors: ['#123456'], data: { labels: ['A'], legends: ['Series'], series: [[1]] } },
  { type: 'table', colWidths: [1], cellMinHeight: 24, outline: {}, data: [[{ id: 'cell', rowspan: 1, colspan: 1, text: 'A' }]] },
]

test('missing native render fields reject imports before changing document, binding or autosave', async () => {
  const h = await createHarness()
  const handle = handleFor('intact-native.json', documentFor('Original content'))
  try {
    h.chooseOpen(handle)
    await h.api.openLocalDocumentPicker()
    const before = h.api.getLocalDocument(), record = clone(h.storage.record.document)
    const malformed = [
      { type: 'shape' }, { ...validNativeObjects[0], viewBox: [0, 80] },
      { type: 'chart' }, { ...validNativeObjects[1], data: { labels: [], legends: [], series: [null] } },
      { ...validNativeObjects[1], chartType: 'pie', data: { labels: [], legends: [], series: [] } },
      { type: 'table' }, { ...validNativeObjects[2], data: [[null]] },
      { ...validNativeObjects[2], colWidths: [] },
    ]
    for (const element of malformed) {
      const document = nativeObjectDocument(element)
      assert.throws(() => h.api.loadLocalDocument(document), /形状|图表|表格/)
      await assert.rejects(h.api.openLocalDocumentFile(new File([JSON.stringify(document)], 'malformed.json')), /形状|图表|表格/)
      assert.deepEqual(h.api.getLocalDocument(), before)
      assert.deepEqual(h.storage.record.document, record)
      assert.equal(h.api.localDocumentState.fileName, 'intact-native.json')
    }
    await h.api.saveLocalDocumentFile()
    assert.equal(handle.writes.length, 1)
    assert.deepEqual(handle.writes[0], before)
  }
  finally {
    await h.close()
  }
})

test('valid legacy shapes, charts and merged-table data keep their fields and metadata', async () => {
  const mergedTable = {
    ...validNativeObjects[2], colWidths: [0.4, 0.6],
    data: [[{ id: 'merged', rowspan: 1, colspan: 2, text: 'Merged' }, { id: 'hidden', rowspan: 1, colspan: 1, text: '' }]],
  }
  const h = await createHarness()
  try {
    for (const element of [...validNativeObjects, mergedTable]) {
      const document = nativeObjectDocument({ ...element, legacyMetadata: { retain: true } })
      await h.api.loadLocalDocument(document)
      assert.deepEqual(h.api.getLocalDocument(), document)
      assert.deepEqual(h.storage.record.document, document)
    }
  }
  finally {
    await h.close()
  }
})

const deck = (count = 12) => ({
  ...documentFor('Deck'),
  slides: Array.from({ length: count }, (_, i) => ({
    id: 's' + i, elements: [{ id: 'e' + i, type: 'text', left: 4, top: 6, width: 130, height: 26, rotate: 0, content: '<p>Topic ' + i + '</p>' }],
  })),
})

test('a clean restart adopts an external insertion, resolves slide ID and advances the save baseline', async () => {
  const storage = storageFor(), first = await createHarness({ storage })
  const doc = deck(), handle = handleFor('Deck.json', doc)
  await first.api.openLocalDocumentFile(handle.getFile(), handle)
  first.store.updateSlideIndex(7)
  await first.close()
  doc.slides.unshift({ id: 'before', elements: [] })
  handle.externalWrite(doc)
  const next = await createHarness({ storage })
  assert.equal(next.store.slideIndex, 8)
  assert.equal(next.store.currentSlide.id, 's7')
  assert.equal(next.api.localDocumentState.dirty, false)
  assert.equal(handle.writes.length, 0)
  await next.api.saveLocalDocumentFile()
  assert.deepEqual(handle.writes[0], doc)
  await next.close()
})

test('discard adopts only the reviewed disk version without creating a hidden backup or writing to disk', async () => {
  const h = await createHarness()
  const doc = deck(), handle = handleFor('Deck.json', doc)
  await h.api.openLocalDocumentFile(handle.getFile(), handle)
  h.store.setTitle('unsaved')
  await h.api.flushLocalDocument()
  doc.slides.splice(3, 1)
  doc.slides[1].elements[0].content = 'changed'
  handle.externalWrite(doc)
  await h.api.refreshLocalDocument()
  assert.equal(h.store.title, 'unsaved')
  assert.deepEqual(h.api.localDocumentState.conflict.changes, { added: [], removed: [4], changed: [2], reordered: false })
  h.api.dismissConflict()
  await assert.rejects(h.api.saveLocalDocumentFile(), /文件已在外部修改/)
  assert.equal(handle.writes.length, 0)
  handle.failReads(new Error('file unavailable'))
  await assert.rejects(h.api.discardDraftAndOpenDisk(), /file unavailable/)
  assert.equal(h.store.title, 'unsaved')
  assert.ok(h.api.localDocumentState.conflict)
  handle.failReads(undefined)
  await h.api.discardDraftAndOpenDisk()
  assert.deepEqual(h.api.getLocalDocument(), doc)
  assert.deepEqual(h.storage.record.document, doc)
  assert.equal(h.storage.other.size, 0)
  assert.equal(h.api.localDocumentState.hasBackup, false)
  assert.equal(h.api.localDocumentState.dirty, false)
  assert.equal(h.api.localDocumentState.conflict, null)
  assert.equal(handle.writes.length, 0)
  await h.api.saveLocalDocumentFile()
  await h.close()
})

test('discard keeps a legacy conflict backup accessible and unchanged', async () => {
  const storage = storageFor()
  const prior = { id: 'backup', fileName: 'Earlier.json', document: deck(2) }
  storage.other.set('backup', prior)
  const h = await createHarness({ storage })
  const handle = handleFor('Deck.json', deck())
  await h.api.openLocalDocumentFile(handle.getFile(), handle)
  h.store.setTitle('unsaved')
  handle.externalWrite(deck(6))
  await h.api.refreshLocalDocument()
  await h.api.discardDraftAndOpenDisk()
  assert.equal(h.store.slides.length, 6)
  assert.equal(storage.other.get('backup'), prior)
  assert.equal(h.api.localDocumentState.hasBackup, true)
  await h.api.downloadDraftBackup()
  assert.equal(h.calls.downloads[0].name, 'Earlier-draft.json')
  assert.deepEqual(JSON.parse(await h.calls.downloads[0].blob.text()), prior.document)
  await h.close()
})

test('conflict Save As keeps both versions on cancel, failure and choosing the original, then binds only the copy', async () => {
  const h = await createHarness()
  const original = handleFor('Deck.json', deck())
  await h.api.openLocalDocumentFile(original.getFile(), original)
  const oldKey = h.storage.record.positionKey
  h.store.setTitle('Edited')
  original.externalWrite(deck(6))
  await h.api.refreshLocalDocument()
  const saveCopy = () => h.api.saveLocalDocumentFile({ saveAs: true })
  h.chooseSave(new DOMException('Cancelled', 'AbortError'))
  const pending = saveCopy()
  assert.equal(h.calls.pickSave[0].suggestedName, 'Edited-copy.json')
  await assert.rejects(pending, { name: 'AbortError' })
  h.chooseSave(original)
  await assert.rejects(saveCopy(), /请选择其他文件/)
  const alias = handleFor('Other.json', deck())
  alias.isSameEntry = other => Promise.resolve(other === original)
  h.chooseSave(alias)
  await assert.rejects(saveCopy(), /请选择其他文件/)
  assert.equal(alias.writableCount, 0)
  h.chooseSave(handleFor('Denied.json', deck(), { permission: 'denied' }))
  await assert.rejects(saveCopy(), /写入权限/)
  h.chooseSave(handleFor('Full.json', deck(), { onWritable: () => Promise.reject(new Error('full')) }))
  await assert.rejects(saveCopy(), /full/)
  assert.equal(h.api.localDocumentState.conflictVisible, true)
  assert.equal(h.storage.record.fileHandle, original)
  assert.equal(h.store.title, 'Edited')
  const copy = handleFor('Deck.json', deck())
  copy.isSameEntry = () => Promise.resolve(false)
  h.chooseSave(copy)
  await saveCopy()
  assert.equal(copy.writes[0].title, 'Edited')
  assert.equal(h.api.localDocumentState.conflict, null)
  assert.equal(h.api.localDocumentState.dirty, false)
  assert.equal(h.storage.record.fileHandle, copy)
  assert.notEqual(h.storage.record.positionKey, oldKey)
  assert.equal(h.storage.other.size, 0)
  await h.api.saveLocalDocumentFile()
  assert.equal(copy.writes.length, 2)
  assert.equal(original.writableCount, 0)
  assert.deepEqual(JSON.parse(original.contents), deck(6))
  await h.close()
})

test('without a picker, conflict Save As creates a separate server file without the old binding', async () => {
  const h = await createHarness({ native: false, readOutputFile: () => Promise.resolve({
    revision: 'new-revision', contents: JSON.stringify(deck(3)), modified: Date.now(),
  }) })
  await h.api.loadLocalDocument(deck())
  await h.api.saveLocalDocumentFile()
  const original = h.storage.record.outputBinding
  const originalKey = h.storage.record.positionKey
  h.store.setTitle('讲稿'.repeat(70))
  await h.api.refreshLocalDocument()
  assert.ok(h.api.localDocumentState.conflict)
  const saved = await h.api.saveLocalDocumentFile({ saveAs: true })
  assert.equal(saved.method, 'server')
  assert.ok(saved.fileName.endsWith('-copy.json'))
  assert.ok(Buffer.byteLength(saved.fileName) <= 240)
  assert.equal(h.calls.server[1].binding, undefined)
  assert.notEqual(h.storage.record.outputBinding.fileKey, original.fileKey)
  assert.notEqual(h.storage.record.positionKey, originalKey)
  assert.equal(h.api.localDocumentState.conflict, null)
  await h.api.saveLocalDocumentFile()
  assert.equal(h.calls.server[2].binding.fileKey, saved.fileKey)
  await h.close()
})

test('an unconfirmed browser download never discards the draft or overwrites the original', async () => {
  const h = await createHarness({ native: false, serverUnavailable: true })
  const open = count => h.api.openLocalDocumentFile(new File([JSON.stringify(deck(count))], 'Deck.json'))
  await open(12)
  h.store.setTitle('Working')
  await open(9)
  const saved = await h.api.saveLocalDocumentFile({ saveAs: true })
  assert.equal(saved.method, 'download')
  assert.equal(h.calls.downloads[0].name, 'Working-copy.json')
  assert.equal(JSON.parse(await h.calls.downloads[0].blob.text()).title, 'Working')
  assert.equal(h.api.localDocumentState.conflictVisible, false)
  assert.equal(h.store.title, 'Working')
  assert.equal(h.api.localDocumentState.dirty, true)
  assert.equal(h.storage.record.fileHandle, undefined)
  await h.close()
})

test('a denied or malformed external file never replaces the valid draft or authorizes a save', async () => {
  const h = await createHarness(), handle = handleFor('Deck.json', deck())
  await h.api.openLocalDocumentFile(handle.getFile(), handle)
  const original = h.storage.record.nativeFileRevision
  handle.queryPermission = () => Promise.resolve('prompt')
  await h.api.refreshLocalDocument()
  assert.equal(h.api.localDocumentState.reconnect, true)
  assert.equal(handle.permissions.length, 0)
  handle.queryPermission = () => Promise.resolve('granted')
  handle.externalWrite('{')
  await h.api.refreshLocalDocument()
  assert.equal(h.api.localDocumentState.reconnect, true)
  assert.deepEqual(h.api.getLocalDocument(), deck())
  assert.equal(h.storage.record.nativeFileRevision, original)
  await assert.rejects(h.api.saveLocalDocumentFile(), /文件已在外部修改/)
  await h.close()
})

test('per-file memory distinguishes identical same-name native copies and remembers unsaved edits', async () => {
  const h = await createHarness()
  const a = handleFor('same.json', deck()), b = handleFor('same.json', deck())
  const open = handle => h.api.openLocalDocumentFile(handle.getFile(), handle)
  await open(a)
  h.store.updateSlideIndex(5)
  h.store.setTitle('work in progress')
  await open(b)
  assert.equal(h.store.slideIndex, 0)
  h.store.updateSlideIndex(7)
  await open(a)
  assert.equal(h.store.slideIndex, 5)
  assert.equal(h.store.title, 'work in progress')
  await open(b)
  assert.equal(h.store.slideIndex, 7)
  assert.equal(h.store.title, 'same')
  await h.close()
})

test('a stale tab cannot replace a later committed browser draft or its position', async () => {
  const storage = storageFor(), a = await createHarness({ storage })
  await a.api.loadLocalDocument(deck())
  const b = await createHarness({ storage })
  b.store.updateSlideIndex(6)
  b.store.setTitle('latest')
  await b.api.flushLocalDocument()
  a.store.setTitle('old window')
  await assert.rejects(a.api.flushLocalDocument(), /另一个窗口/)
  assert.equal(storage.record.document.title, 'latest')
  assert.equal(storage.positions.get(storage.record.positionKey).position.page.id, 's6')
  await b.close()
})

test('presentation and API inspection do not change the human position, explicit targets win', async () => {
  const h = await createHarness()
  await h.api.loadLocalDocument(deck())
  h.store.updateSlideIndex(6)
  h.api.beginPresentation()
  h.store.updateSlideIndex(0)
  h.store.updateSlideIndex(2)
  h.api.finishPresentation()
  assert.equal(h.store.slideIndex, 6)
  h.window.keynoteLocal.selectSlide(1)
  await h.api.flushLocalDocument()
  assert.equal(h.storage.record.slideIndex, 6)
  const more = deck()
  more.slides.reverse()
  await h.api.loadLocalDocument(more, { preserveView: true })
  assert.equal(h.store.currentSlide.id, 's6')
  await h.api.loadLocalDocument(more, { slide: 's9' })
  assert.equal(h.store.currentSlide.id, 's9')
  await assert.rejects(h.api.loadLocalDocument(more, { slide: 100 }), /幻灯片不存在/)
  assert.equal(h.store.currentSlide.id, 's9')
  await h.close()
})

test('unique content can restore regenerated IDs, ambiguous duplicates defer to neighbors and remove stale selection', () => {
  const { slides } = deck()
  slides[5].elements[0].content = '<b>Evidence for the second mechanism</b>'
  const view = { order: slides.map(s => s.id), page: positions.anchorAt(slides, 5), selected: ['e5'], viewport: { x: .7, y: .6, zoom: 150 } }
  const different = clone(slides)
  different[5].id = 'replacement'
  different.reverse()
  const exact = positions.restorePosition(view, different)
  assert.equal(exact.page.id, 'replacement')
  assert.deepEqual(exact.selected, ['e5'])
  assert.deepEqual(exact.viewport, view.viewport)
  different.push({ ...different[6], id: 'duplicate' })
  const near = positions.restorePosition(view, different)
  assert.equal(near.page.id, 's6')
  assert.deepEqual(near.selected, [])
  assert.equal(near.viewport, undefined)
  assert.equal(positions.restorePosition(view, slides.slice(0, 3)).page.index, 2)
  assert.equal(positions.restorePosition(view, [{ id: 'unrelated', elements: [] }]).page.index, 0)
  assert.ok(!JSON.stringify(view).includes('mechanism'))
})

test('a user-picked fallback File can resolve a conflict without acquiring a write binding', async () => {
  const h = await createHarness({ native: false })
  const doc = deck()
  const open = () => h.api.openLocalDocumentFile(new File([JSON.stringify(doc)], 'Deck.json'))
  await open()
  h.store.updateSlideIndex(4)
  h.store.setTitle('keep this draft')
  doc.slides.unshift({ id: 'insert', elements: [] })
  await open()
  assert.equal(h.api.localDocumentState.conflictVisible, true)
  await h.api.discardDraftAndOpenDisk()
  assert.equal(h.storage.other.has('backup'), false)
  assert.equal(h.store.currentSlide.id, 's4')
  assert.equal(h.store.slideIndex, 5)
  assert.equal(h.api.localDocumentState.nativeFileBound, false)
  assert.equal(h.calls.server.length, 0)
  await h.close()
})

test('derived text height and auto layout are not author edits, text and fixed geometry remain significant', () => {
  const { slides } = deck()
  const measured = clone(slides)
  measured[1].elements[0].height += 20
  assert.deepEqual(positions.comparePages(slides, measured).changed, [])
  measured[2].elements[0].content = 'different'
  measured[3].elements[0].fixedHeight = true
  assert.deepEqual(positions.comparePages(slides, measured).changed, [3, 4])
})

test('a new external edit during conflict review requires rechecking the version', async () => {
  const h = await createHarness()
  const doc = deck(), handle = handleFor('Deck.json', doc)
  await h.api.openLocalDocumentFile(handle.getFile(), handle)
  h.store.setTitle('unsaved')
  await h.api.flushLocalDocument()
  doc.slides.pop()
  handle.externalWrite(doc)
  await h.api.refreshLocalDocument()
  doc.slides.pop()
  handle.externalWrite(doc)
  await h.api.discardDraftAndOpenDisk()
  assert.equal(h.api.localDocumentState.conflict.diskCount, 10)
  assert.equal(h.store.title, 'unsaved')
  assert.equal(handle.writes.length, 0)
  await h.api.discardDraftAndOpenDisk()
  assert.equal(h.store.slides.length, 10)
  assert.equal(h.storage.other.has('backup'), false)
  await h.close()
})
