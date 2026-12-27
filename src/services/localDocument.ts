import Dexie, { type EntityTable } from 'dexie'
import { reactive } from 'vue'
import { nanoid } from 'nanoid'
import { saveAs } from 'file-saver'
import { useMainStore, useSlidesStore, useSnapshotStore } from '@/store'
import type { AutomaticPageNumberConfig, PPTElement, Slide, SlideTheme } from '@/types/slides'
import { getEmbeddedFonts, restoreEmbeddedFonts, type EmbeddedFont } from '@/utils/localFonts'
import { renderLatex } from '@/utils/latex'
import { normalizeInlineMathHTML } from '@/utils/inlineMath'
import {
  anchorAt, authoredSlide, canvasView, comparePages, findPosition, isMeasuringText, relatedSlides, resolveAnchor, restorePosition, thumbnailView,
  type EditorPosition, type PositionRecord, type SlideAnchor,
} from '@/services/documentPositions'
import { preloadOutputConfiguration, readOutputFile, saveOutputFile, type OutputFileBinding } from '@/services/outputFiles'
import { assertNativeFileUnchanged, getNativeFileRevision } from '@/utils/nativeFileRevision'
import { normalizeImageShadow } from '@/utils/imageShadow'
import { normalizeHtmlSlide, parseHtmlDocumentAsync, type ImportHtmlOptions, type HtmlViewport } from '@/services/htmlDocument'
import { getPageNumberText, inheritAutoPageNumbers, normalizeAutomaticPageNumberConfig, synchronizeAutoPageNumbers } from '@/utils/pageNumbers'
import { flushPendingHistorySnapshots } from '@/utils/historySnapshots'
import { normalizeAudioElement } from '@/utils/nativeAudio'
import { normalizeVideoElement } from '@/utils/nativeVideo'
import { embedMediaSources } from '@/utils/nativeMedia'

/** Native document data. The original PPTist fields remain directly editable. */
export interface LocalDocument {
  title: string
  width: number
  height: number
  theme: SlideTheme
  slides: Slide[]
  embeddedFonts: EmbeddedFont[]
  [key: string]: unknown
}

interface StarterDocument {
  title: string
  theme: SlideTheme
  slides: Slide[]
  viewportSize: number
  viewportRatio: number
  slideIndex?: number
}

interface WritableDocumentFile {
  name: string
  getFile(): Promise<File>
  isSameEntry?: (other: unknown) => Promise<boolean>
  queryPermission?: (options: { mode: 'read' }) => Promise<PermissionState>
  requestPermission?: (options: { mode: 'readwrite' | 'read' }) => Promise<PermissionState>
  createWritable(): Promise<{
    write(data: string): Promise<void>
    close(): Promise<void>
    abort(): Promise<void>
  }>
}

interface FilePickerWindow {
  showOpenFilePicker?: (options: unknown) => Promise<WritableDocumentFile[]>
  showSaveFilePicker?: (options: unknown) => Promise<WritableDocumentFile>
}

interface SelectedDocumentFile {
  handle: WritableDocumentFile
  revision: string
}

interface StoredDocument {
  id: string
  document: LocalDocument
  slideIndex: number
  updatedAt: number
  fileName: string
  filePath?: string
  fileSavedAt?: number
  outputBinding?: OutputFileBinding
  fileHandle?: WritableDocumentFile
  nativeFileBound?: boolean
  nativeFileRevision?: string
  positionKey?: string
  cleanDigest?: string
  generation?: string
}

interface DiskVersion {
  picked?: OpenedFile
  document: LocalDocument
  revision: string
  modified: number
}

interface LoadOptions {
  preserveView?: boolean
  slide?: string | number
}

interface FileConflict {
  localTime: number
  diskTime: number
  localCount: number
  diskCount: number
  changes: ReturnType<typeof comparePages>
}

// Keep this database separate from the temporary per-session undo database.
const documentDatabase = new Dexie('KeynoteLocalDocuments') as Dexie & {
  documents: EntityTable<StoredDocument, 'id'>
  positions: EntityTable<PositionRecord, 'key'>
  heads: EntityTable<{ id: string; generation: string; positionKey?: string }, 'id'>
}
documentDatabase.version(1).stores({ documents: 'id' })
documentDatabase.version(2).stores({ positions: 'key, updatedAt', heads: 'id' })

const preference = 'keytist:restore-view'
const readPreference = () => {
  try {
    return window.localStorage.getItem(preference) !== 'off'
  }
  catch {
    return true
  }
}

export const localDocumentState = reactive({
  ready: false,
  saving: false,
  pending: false,
  restored: false,
  restoreView: readPreference(),
  lastEditedId: '',
  dirty: false,
  checking: false,
  reconnect: false,
  conflict: null as FileConflict | null,
  conflictVisible: false,
  switching: false,
  hasBackup: false,
  lastSavedAt: 0,
  fileSavedAt: 0,
  fileName: '',
  filePath: '',
  outputDirectory: '',
  nativeFileBound: false,
  needsSaveTarget: false,
  error: '',
})

let fileHandle: WritableDocumentFile | undefined
let nativeFileRevision: string | undefined
let outputBinding: OutputFileBinding | undefined
let extraDocumentFields: Record<string, unknown> = {}
let starterTheme: SlideTheme | undefined
let saveTimer: ReturnType<typeof setTimeout> | undefined
let maxSaveTimer: ReturnType<typeof setTimeout> | undefined
let pendingWrite: Promise<void> = Promise.resolve()
let documentOperation: Promise<unknown> = Promise.resolve()
let queuedWrites = 0
let positionKey = nanoid()
let cleanDigest: string | undefined
let expectedGeneration: string | undefined
let activeView: EditorPosition | undefined
let lastEdited: SlideAnchor | undefined
let programmatic = false
let presenting = false
let preview = false
let observedIndex = 0
let viewTimer: ReturnType<typeof setTimeout> | undefined
let lastInteraction = 0
let viewPending = false
let conflictVersion: DiskVersion | undefined
let documentSession = 0
let revision = 0
let applyingDocument = false
let initialized = false
const subscribers = new Set<(document: LocalDocument) => void>()
const enqueueDocumentOperation = <T>(operation: () => Promise<T>): Promise<T> => {
  const next = documentOperation.catch(() => undefined).then(operation)
  documentOperation = next
  return next
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value))
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const positiveNumber = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0
const reservedFields = new Set(['title', 'width', 'height', 'theme', 'slides', 'embeddedFonts'])

/** Validate before replacing a document so malformed files cannot erase the canvas. */
export const normalizeLocalDocument = (input: unknown): LocalDocument => {
  const data: unknown = typeof input === 'string' ? JSON.parse(input) : clone(input)
  if (!isObject(data) || !Array.isArray(data.slides) || !data.slides.length) {
    throw new Error('文稿需要至少一张幻灯片，以及完整的 slides 数据。')
  }
  if (!positiveNumber(data.width) || !positiveNumber(data.height)) {
    throw new Error('文稿的 width 和 height 必须为正数。')
  }
  if (!isObject(data.theme) || !Array.isArray(data.theme.themeColors) || !data.theme.themeColors.length || data.theme.themeColors.some(color => typeof color !== 'string')) {
    throw new Error('文稿缺少有效的 theme.themeColors。')
  }
  for (const field of ['backgroundColor', 'fontColor', 'fontName']) {
    if (typeof data.theme[field] !== 'string') throw new Error(`文稿缺少有效的 theme.${field}。`)
  }
  if (!isObject(data.theme.outline) || !isObject(data.theme.shadow)) throw new Error('文稿缺少主题边框或阴影设置。')

  const slideIds = new Set<string>()
  const elementTypes = new Set(['text', 'shape', 'image', 'line', 'chart', 'table', 'latex', 'video', 'audio'])
  for (const slide of data.slides) {
    if (!isObject(slide) || typeof slide.id !== 'string' || !slide.id || !Array.isArray(slide.elements) || slideIds.has(slide.id)) {
      throw new Error('每张幻灯片需要唯一 id 和 elements 数组。')
    }
    slideIds.add(slide.id)
    if (slide.html !== undefined) slide.html = normalizeHtmlSlide(slide.html)
    const elementIds = new Set<string>()
    for (const element of slide.elements) {
      if (!isObject(element) || typeof element.id !== 'string' || !element.id || elementIds.has(element.id) || !elementTypes.has(String(element.type))) {
        throw new Error(`幻灯片 ${slide.id} 包含无效类型或重复 id 的元素。`)
      }
      elementIds.add(element.id)
      for (const field of ['left', 'top', 'width']) {
        if (typeof element[field] !== 'number' || !Number.isFinite(element[field])) throw new Error(`元素 ${element.id} 的 ${field} 必须是有限数值。`)
      }
      if (element.type === 'line') {
        if ((element.width as number) < 0) throw new Error(`线条 ${element.id} 的 width 不能为负数。`)
        for (const field of ['start', 'end']) {
          const point = element[field]
          if (!Array.isArray(point) || point.length !== 2 || point.some(value => typeof value !== 'number' || !Number.isFinite(value))) throw new Error(`线条 ${element.id} 的 ${field} 必须是坐标对。`)
        }
      }
      else {
        if (!positiveNumber(element.width) || !positiveNumber(element.height)) throw new Error(`元素 ${element.id} 的 width 和 height 必须为正数。`)
        if (typeof element.rotate !== 'number' || !Number.isFinite(element.rotate)) throw new Error(`元素 ${element.id} 的 rotate 必须是有限数值。`)
      }
      if (element.type === 'text' && typeof element.content !== 'string') throw new Error(`文本框 ${element.id} 缺少 HTML content。`)
      if (element.type === 'text') element.content = normalizeInlineMathHTML(element.content as string)
      // These fields are dereferenced during rendering. Reject malformed native
      // objects before replacing the canvas, history, file binding or autosave.
      if (element.type === 'shape') {
        if (!Array.isArray(element.viewBox) || element.viewBox.length !== 2 || !element.viewBox.every(positiveNumber)) throw new Error(`形状 ${element.id} 缺少有效的 viewBox 坐标范围。`)
        if (typeof element.path !== 'string') throw new Error(`形状 ${element.id} 缺少 SVG path。`)
      }
      if (element.type === 'chart') {
        const chart = element.data
        if (!isObject(chart) || !Array.isArray(chart.labels) || !Array.isArray(chart.legends) || !Array.isArray(chart.series) || chart.series.some(series => !Array.isArray(series))) throw new Error(`图表 ${element.id} 缺少有效的 data.labels、data.legends 或 data.series。`)
        if (['pie', 'ring', 'scatter'].includes(String(element.chartType)) && !chart.series.length) throw new Error(`图表 ${element.id} 至少需要一组 series 数据。`)
        if (!Array.isArray(element.themeColors) || !element.themeColors.length || element.themeColors.some(color => typeof color !== 'string')) throw new Error(`图表 ${element.id} 缺少有效的 themeColors。`)
      }
      if (element.type === 'table') {
        if (!Array.isArray(element.data) || element.data.some(row => !Array.isArray(row) || row.some(cell => !isObject(cell) || typeof cell.text !== 'string'))) throw new Error(`表格 ${element.id} 缺少有效的 data 行和单元格文本。`)
        if (!Array.isArray(element.colWidths) || !element.colWidths.length || element.colWidths.some(width => typeof width !== 'number' || !Number.isFinite(width) || width < 0)) throw new Error(`表格 ${element.id} 缺少有效的 colWidths。`)
        if (!isObject(element.outline)) throw new Error(`表格 ${element.id} 缺少 outline 设置。`)
      }
      if (element.autoPageNumber !== undefined) {
        if (element.type !== 'text') throw new Error(`元素 ${element.id} 的自动页码只能用于文本框。`)
        normalizeAutomaticPageNumberConfig(element.autoPageNumber)
      }
      if (element.type === 'shape' && isObject(element.text) && typeof element.text.content === 'string') {
        element.text.content = normalizeInlineMathHTML(element.text.content)
      }
      if (element.type === 'image') {
        if (typeof element.src !== 'string') throw new Error(`图片 ${element.id} 缺少 src。`)
        if (element.shadow !== undefined) element.shadow = normalizeImageShadow(element.shadow)
      }
      if (element.type === 'audio') normalizeAudioElement(element)
      if (element.type === 'video') normalizeVideoElement(element)
      if (element.type === 'latex') {
        if (typeof element.latex !== 'string' || !element.latex.trim()) throw new Error(`公式 ${element.id} 缺少非空 LaTeX 源码。`)
        // LaTeX is authoritative: agent JSON edits must never retain a stale or
        // untrusted SVG. Keep slide geometry while rebuilding local glyphs.
        const rendered = renderLatex(element.latex)
        element.latex = rendered.latex
        element.svg = rendered.svg
        element.path = ''
        element.viewBox = [rendered.w, rendered.h]
        element.color = typeof element.color === 'string' ? element.color : data.theme.fontColor
        element.strokeWidth = 0
        element.fixedRatio = typeof element.fixedRatio === 'boolean' ? element.fixedRatio : true
      }
    }
  }
  data.slides = synchronizeAutoPageNumbers(data.slides as Slide[])
  if (data.embeddedFonts !== undefined && !Array.isArray(data.embeddedFonts)) throw new Error('embeddedFonts 必须是数组。')
  for (const font of (data.embeddedFonts || []) as unknown[]) {
    if (!isObject(font) || ['id', 'family', 'name', 'mime', 'dataUrl'].some(field => typeof font[field] !== 'string') || !String(font.dataUrl).startsWith('data:')) {
      throw new Error('嵌入字体数据不完整。')
    }
  }
  return { ...data, title: typeof data.title === 'string' && data.title ? data.title : '未命名演示文稿', embeddedFonts: data.embeddedFonts || [] } as LocalDocument
}

export const getLocalDocument = (): LocalDocument => {
  const store = useSlidesStore()
  return clone({
    ...extraDocumentFields,
    title: store.title,
    width: store.viewportSize,
    height: store.viewportSize * store.viewportRatio,
    theme: store.theme,
    slides: store.slides,
    embeddedFonts: getEmbeddedFonts(),
  })
}

const positionFor = (slides: Slide[], index: number, edited?: SlideAnchor): EditorPosition => ({
  order: slides.map(s => s.id), page: anchorAt(slides, index), edited, selected: [],
})

const captureView = () => {
  if (applyingDocument || presenting || preview || programmatic) return activeView
  const store = useSlidesStore()
  if (!store.slides[store.slideIndex]) return activeView
  activeView = {
    ...positionFor(store.slides, store.slideIndex, lastEdited),
    selected: [...(useMainStore().activeElementIdList || [])],
    viewport: canvasView.read(), thumbnailOffset: thumbnailView.read(),
  }
  return activeView
}

const showView = (view: EditorPosition) => {
  activeView = view
  observedIndex = view.page.index
  preview = false
  lastEdited = view.edited
  localDocumentState.lastEditedId = lastEdited?.id || ''
  useMainStore().setActiveElementIdList([...view.selected])
  canvasView.restore(view.viewport)
  thumbnailView.restore(view.thumbnailOffset)
}

const positionRecord = (): PositionRecord | undefined => {
  if (!activeView) return
  // The binding is still needed to re-open an unsaved file draft even when
  // the user opts out of remembering editor coordinates.
  const position = localDocumentState.restoreView ? activeView : positionFor(useSlidesStore().slides, 0)
  return {
    key: positionKey, fileName: localDocumentState.fileName, fileKey: outputBinding?.fileKey,
    handle: fileHandle, updatedAt: lastInteraction, position,
  }
}

const putPosition = async (record: PositionRecord) => {
  const previous = await documentDatabase.positions.get(record.key)
  if (previous && previous.updatedAt > record.updatedAt) return
  try {
    await documentDatabase.positions.put(record)
  }
  catch (error) {
    if (!record.handle || (error as Error).name !== 'DataCloneError') throw error
    await documentDatabase.positions.put({ ...record, handle: undefined })
  }
}

// A delayed pagehide from another tab must never become a new interaction.
const flushView = async () => {
  clearTimeout(viewTimer)
  if (!viewPending || applyingDocument) return
  viewPending = false
  captureView()
  const record = positionRecord()
  if (!record) return
  await documentDatabase.transaction('rw', documentDatabase.heads, documentDatabase.positions, async () => {
    const head = await documentDatabase.heads.get('current')
    if (head?.generation === expectedGeneration) await putPosition(record)
  }).catch(() => {
    if (record.key === positionKey) viewPending = true
  })
}

const rememberView = () => {
  if (!localDocumentState.ready || !localDocumentState.restoreView || applyingDocument || preview || presenting || programmatic) return
  lastInteraction = Date.now()
  viewPending = true
  clearTimeout(viewTimer)
  viewTimer = setTimeout(() => void flushView(), 90)
}

export const toggleRestoreView = () => {
  localDocumentState.restoreView = !localDocumentState.restoreView
  try {
    window.localStorage.setItem(preference, localDocumentState.restoreView ? 'on' : 'off')
  }
  catch { /* Session-only when preferences are unavailable. */ }
  if (localDocumentState.restoreView) rememberView()
}

export const beginPresentation = () => {
  if (presenting) return
  captureView()
  presenting = true
}

export const finishPresentation = () => {
  if (!presenting) return
  if (activeView) {
    const store = useSlidesStore()
    const view = restorePosition(activeView, store.slides)
    store.updateSlideIndex(view.page.index)
    showView(view)
  }
  presenting = false
}

export const returnToLastEdit = () => {
  if (!lastEdited) return
  const store = useSlidesStore()
  const target = resolveAnchor(lastEdited, store.slides, activeView?.order || [])
  preview = false
  useMainStore().setActiveElementIdList([])
  store.updateSlideIndex(target.index)
  rememberView()
}

// The content token and the file revision are independent. Formatting,
// imported titles and regenerated glyphs need not match the bytes on disk.
const digest = (doc: LocalDocument) => globalThis.crypto?.subtle ?
  getNativeFileRevision(JSON.stringify({ ...doc, slides: doc.slides.map(authoredSlide) })) : Promise.resolve(undefined)

const commitDraft = (record: StoredDocument, view?: PositionRecord) =>
  documentDatabase.transaction('rw', documentDatabase.documents, documentDatabase.heads, documentDatabase.positions, async () => {
    const head = await documentDatabase.heads.get('current')
    if (head?.generation !== expectedGeneration) throw new Error('另一个窗口已更新草稿，请另存为以保留此窗口的修改。')
    if (view) {
      await putPosition(view)
      // Retain only the current unbound session, plus files that can be
      // opened again. Never evict a draft to make room for a position.
      if (head?.positionKey && head.positionKey !== view.key) {
        const old = await documentDatabase.positions.get(head.positionKey)
        if (old && !old.fileName) await documentDatabase.positions.delete(old.key)
      }
    }
    try {
      await documentDatabase.documents.put(record)
    }
    catch (error) {
      if (!record.fileHandle || (error as Error).name !== 'DataCloneError') throw error
      await documentDatabase.documents.put({ ...record, fileHandle: undefined })
    }
    await documentDatabase.heads.put({ id: 'current', generation: record.generation!, positionKey: record.positionKey })
  })

/** Await this to know that the latest document is durably stored in IndexedDB. */
export const flushLocalDocument = (): Promise<void> => {
  if (saveTimer) clearTimeout(saveTimer)
  if (maxSaveTimer) clearTimeout(maxSaveTimer)
  saveTimer = undefined
  maxSaveTimer = undefined
  if (!localDocumentState.ready || applyingDocument) return pendingWrite
  const document = getLocalDocument()
  const store = useSlidesStore()
  const writeRevision = revision
  const session = documentSession
  if (viewPending) captureView()
  const view = positionRecord()
  const record: StoredDocument = {
    id: 'current', generation: nanoid(), cleanDigest, positionKey,
    document,
    slideIndex: activeView?.page.index ?? store.slideIndex,
    updatedAt: Date.now(),
    fileName: localDocumentState.fileName,
    filePath: localDocumentState.filePath,
    fileSavedAt: localDocumentState.fileSavedAt,
    outputBinding: outputBinding ? { ...outputBinding } : undefined,
    fileHandle,
    nativeFileBound: localDocumentState.nativeFileBound || localDocumentState.needsSaveTarget,
    nativeFileRevision,
  }
  localDocumentState.saving = true
  queuedWrites++
  pendingWrite = pendingWrite.catch(() => undefined).then(async () => {
    try {
      await embedMediaSources(record.document)
      const dirty = record.cleanDigest ? await digest(record.document) !== record.cleanDigest : true
      await commitDraft(record, view)
      expectedGeneration = record.generation
      if (session !== documentSession) return
      if (writeRevision === revision) localDocumentState.dirty = dirty
      localDocumentState.lastSavedAt = record.updatedAt
      localDocumentState.error = ''
      if (writeRevision === revision) localDocumentState.pending = false
    }
    catch (error) {
      localDocumentState.error = `自动保存失败：${error instanceof Error ? error.message : '本地存储不可用'}。请保存或下载 JSON 备份。`
      throw error
    }
    finally {
      queuedWrites--
      localDocumentState.saving = queuedWrites > 0
    }
  })
  return pendingWrite
}

const scheduleLocalSave = () => {
  if (!localDocumentState.ready || applyingDocument) return
  revision++
  localDocumentState.pending = true
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    void flushLocalDocument().catch(() => undefined) 
  }, 350)
  if (!maxSaveTimer) {
    maxSaveTimer = setTimeout(() => {
      void flushLocalDocument().catch(() => undefined) 
    }, 1800)
  }
  window.dispatchEvent(new CustomEvent('keynote-local:change', { detail: { revision } }))
  if (subscribers.size) {
    const document = getLocalDocument()
    for (const subscriber of subscribers) {
      try {
        subscriber(document) 
      }
      catch { /* A consumer must not interrupt the editor's save path. */ }
    }
  }
}

const applyDocument = async (document: LocalDocument, slideIndex = 0, resetHistory = true, view?: EditorPosition) => {
  const previousFonts = getEmbeddedFonts()
  applyingDocument = true
  localDocumentState.switching = true
  try {
    await restoreEmbeddedFonts(document.embeddedFonts)
    const nextIndex = Math.min(Math.max(0, slideIndex), document.slides.length - 1)
    // The undo reset is transactional; failed writes leave the old undo history intact.
    // Do this before touching the canvas so a storage failure cannot half-load a file.
    if (resetHistory) await useSnapshotStore().initSnapshotDatabase(document.slides, nextIndex)
    extraDocumentFields = Object.fromEntries(Object.entries(document).filter(([key]) => !reservedFields.has(key)))
    const store = useSlidesStore()
    useMainStore().setActiveElementIdList([])
    store.$patch({
      title: document.title,
      theme: clone(document.theme),
      slides: clone(document.slides),
      viewportSize: document.width,
      viewportRatio: document.height / document.width,
      slideIndex: nextIndex,
    })
    showView(view ?? positionFor(store.slides, nextIndex))
    lastInteraction = Date.now()
  }
  catch (error) {
    await restoreEmbeddedFonts(previousFonts)
    throw error
  }
  finally {
    applyingDocument = false
    localDocumentState.switching = false
    // A debounce timer may have fired while a file/font was being prepared.
    // Resume any pending save even when that import ultimately failed.
    if (localDocumentState.ready && localDocumentState.pending) scheduleLocalSave()
  }
}

interface OpenedFile {
  file: File
  handle?: WritableDocumentFile
  revision?: string
}

const clearConflict = () => {
  conflictVersion = undefined
  localDocumentState.conflict = null
  localDocumentState.conflictVisible = false
  localDocumentState.reconnect = false
}

const beforeReplacement = async () => {
  if (!localDocumentState.ready) return
  await flushPendingHistorySnapshots()
  await flushView()
  if (localDocumentState.pending) await flushLocalDocument()
  await pendingWrite
}

const prepareOpen = async (document: LocalDocument, openedFile?: OpenedFile, options: LoadOptions = {}) => {
  const store = useSlidesStore()
  const previous = captureView()
  let view: EditorPosition | undefined
  let key = nanoid()
  if (openedFile) {
    const records = await documentDatabase.positions.orderBy('updatedAt').reverse().toArray().catch(() => [])
    const found = await findPosition(records, openedFile.file.name, document.slides, openedFile.handle)
    if (found) {
      key = found.key
      view = found.position
    }
  }
  else if (previous && (options.preserveView ?? (store.title === document.title && relatedSlides(previous.order, document.slides)))) {
    view = previous
  }
  let target: EditorPosition | undefined = view && (options.preserveView ?? localDocumentState.restoreView) ? restorePosition(view, document.slides) : undefined
  if (options.slide !== undefined) {
    const index = typeof options.slide === 'number' ? options.slide : document.slides.findIndex(s => s.id === options.slide)
    if (!Number.isInteger(index) || index < 0 || index >= document.slides.length) throw new Error('幻灯片不存在。')
    target = positionFor(document.slides, index, target?.edited)
  }
  return { key, target }
}

const replaceLocalDocument = async (document: LocalDocument, openedFile?: OpenedFile, options?: LoadOptions) => {
  await beforeReplacement()
  const { key, target } = await prepareOpen(document, openedFile, options)
  if (openedFile && await resumeDraft(key, openedFile, document)) return getLocalDocument()
  await archiveDraft(key)
  await applyDocument(document, target?.page.index, true, target)
  positionKey = key
  clearConflict()
  documentSession++
  fileHandle = openedFile?.handle
  nativeFileRevision = openedFile?.revision
  localDocumentState.nativeFileBound = !!fileHandle
  localDocumentState.needsSaveTarget = false
  outputBinding = undefined
  localDocumentState.fileName = openedFile?.file.name || ''
  localDocumentState.filePath = ''
  localDocumentState.fileSavedAt = 0
  cleanDigest = openedFile ? await digest(getLocalDocument()) : undefined
  scheduleLocalSave()
  await flushLocalDocument().catch(() => undefined)
  return getLocalDocument()
}

export const loadLocalDocument = (input: LocalDocument | string | unknown, options: LoadOptions = {}) => {
  const document = normalizeLocalDocument(input)
  return enqueueDocumentOperation(() => replaceLocalDocument(document, undefined, options))
}

export const openLocalDocumentFile = (file: File | Promise<File>, handle?: WritableDocumentFile) => {
  const selectedFile = Promise.resolve(file)
  void selectedFile.catch(() => undefined)
  return enqueueDocumentOperation(async () => {
    const source = await selectedFile
    const [contents, revision] = await Promise.all([source.text(), handle || globalThis.crypto?.subtle ? getNativeFileRevision(source) : undefined])
    const document = normalizeLocalDocument(contents)
    // A renamed/copied JSON can still carry another presentation's old title.
    // File-open identity follows the selected file; API loads retain their title.
    document.title = source.name.replace(/\.json$/i, '') || document.title
    return replaceLocalDocument(document, { file: source, handle, revision })
  })
}

const pickerWindow = window as Window & FilePickerWindow
export const supportsLocalFilePicker = () => !!pickerWindow.showOpenFilePicker
export const openLocalDocumentPicker = async () => {
  if (!pickerWindow.showOpenFilePicker) return false
  // Some macOS file associations classify .json as text or an unknown type.
  // Avoid native filtering; openLocalDocumentFile validates JSON and its schema
  // before replacing the current document or binding the selected file.
  const [handle] = await pickerWindow.showOpenFilePicker({
    multiple: false,
  })
  await openLocalDocumentFile(handle.getFile(), handle)
  return true
}

const documentFilename = (suffix = '') => {
  const encoder = new TextEncoder()
  const cleanTitle = [...useSlidesStore().title].map(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 ? '-' : character).join('')
  const title = cleanTitle.replace(/[\\/:*?"<>|]/g, '-').trim() || '未命名演示文稿'
  // Keep the server's 240-byte basename limit without splitting UTF-8 or emoji.
  // Roundtrip also replaces isolated surrogate code units with valid Unicode.
  const stem = new TextDecoder().decode(encoder.encode(title))
  const budget = 235 - encoder.encode(suffix).length
  let name = ''
  let bytes = 0
  for (const character of stem) {
    const length = encoder.encode(character).length
    if (bytes + length > budget) break
    name += character
    bytes += length
  }
  return `${name}${suffix}.json`
}

export const downloadLocalDocument = async () => {
  const document = getLocalDocument()
  const filename = documentFilename()
  await embedMediaSources(document)
  const blob = new Blob([JSON.stringify(document, null, 2)], { type: 'application/json;charset=utf-8' })
  saveAs(blob, filename)
}

const suggestedSaveName = (saveAs?: boolean) => saveAs ?
  documentFilename(conflictVersion ? '-copy' : '') : localDocumentState.fileName || documentFilename()

const writeLocalDocumentFile = async (options: { saveAs?: boolean }, nativeSelection?: Promise<SelectedDocumentFile>) => {
  const session = documentSession
  const document = getLocalDocument()
  const suggestedName = suggestedSaveName(options.saveAs)
  const copy = options.saveAs && conflictVersion
  await embedMediaSources(document)
  if (session !== documentSession) throw new Error('文稿已切换，请保存当前文稿。')
  const contents = JSON.stringify(document, null, 2)
  const selected = options.saveAs || localDocumentState.needsSaveTarget ? await nativeSelection : undefined
  let target = options.saveAs || localDocumentState.needsSaveTarget ? selected?.handle : fileHandle
  let expectedRevision = selected?.revision ?? nativeFileRevision
  if (localDocumentState.needsSaveTarget && !target && !copy) throw new Error('请重新选择此文稿的保存位置。')
  if (copy && target) {
    // A picker may return a different handle for the original file. Server
    // bindings and plain File inputs only expose the name and revision.
    const source = copy.picked?.handle ?? fileHandle
    const name = copy.picked?.file.name || localDocumentState.fileName
    const sameFile = source && target.isSameEntry ? await target.isSameEntry(source) :
      target.name.normalize().toLowerCase() === name.normalize().toLowerCase() || expectedRevision === copy.revision
    if (target === source || sameFile) throw new Error('请选择其他文件，避免覆盖磁盘版本。')
  }
  await flushLocalDocument().catch(() => undefined)
  if (!target && (!options.saveAs || copy)) {
    // Without a system picker, omit the binding so the server creates a
    // separate file and chooses a unique name if the copy already exists.
    const result = await saveOutputFile(contents, suggestedName, copy ? undefined : outputBinding)
    if (result) {
      if (session !== documentSession) return result
      cleanDigest = await digest(document)
      if (copy) {
        positionKey = nanoid()
        fileHandle = undefined
        nativeFileRevision = undefined
        localDocumentState.nativeFileBound = false
      }
      clearConflict()
      outputBinding = { fileName: result.fileName, fileKey: result.fileKey, revision: result.revision }
      localDocumentState.fileName = result.fileName
      localDocumentState.filePath = result.path
      localDocumentState.fileSavedAt = Date.now()
      localDocumentState.needsSaveTarget = false
      await flushLocalDocument().catch(() => undefined)
      return result
    }
    // The standalone/static build retains its ordinary browser save behavior.
    if (pickerWindow.showSaveFilePicker) {
      target = await pickerWindow.showSaveFilePicker({
        suggestedName,
        types: [{ description: 'Keytist 文稿', accept: { 'application/json': ['.json'] } }],
      })
      expectedRevision = await getNativeFileRevision(await target.getFile())
    }
  }
  if (!target) {
    saveAs(new Blob([contents], { type: 'application/json;charset=utf-8' }), suggestedName)
    // A static browser download cannot confirm a completed write. Keep the
    // draft available and never grant it write access to the disk version.
    if (copy) dismissConflict()
    return { method: 'download' as const, fileName: suggestedName }
  }
  if (target.requestPermission && await target.requestPermission({ mode: 'readwrite' }) !== 'granted') {
    throw new Error('未获得此文件的写入权限，请重新点击保存并允许访问，或选择另存为。')
  }
  if (session !== documentSession) throw new Error('文稿已切换，请保存当前文稿。')
  const nextNativeRevision = await getNativeFileRevision(contents)
  await assertNativeFileUnchanged(target, expectedRevision)
  const writable = await target.createWritable()
  try {
    await writable.write(contents)
    // The native stream writes a temporary file until close. Recheck the live
    // destination before committing, including edits made while writing.
    await assertNativeFileUnchanged(target, expectedRevision)
    await writable.close()
  }
  catch (error) {
    await writable.abort().catch(() => undefined)
    throw error
  }
  if (session !== documentSession) return { method: 'file' as const, fileName: target.name }
  if (target !== fileHandle && (!fileHandle || !await target.isSameEntry?.(fileHandle).catch(() => false))) positionKey = nanoid()
  cleanDigest = await digest(document)
  clearConflict()
  fileHandle = target
  nativeFileRevision = nextNativeRevision
  localDocumentState.nativeFileBound = true
  localDocumentState.needsSaveTarget = false
  outputBinding = undefined
  localDocumentState.fileName = target.name
  localDocumentState.filePath = ''
  localDocumentState.fileSavedAt = Date.now()
  await flushLocalDocument().catch(() => undefined)
  return { method: 'file' as const, fileName: target.name }
}

export const saveLocalDocumentFile = (options: { saveAs?: boolean } = {}) => {
  const session = documentSession
  // Save As must start its picker inside the click gesture, before queueing.
  const nativeSelection = (options.saveAs || localDocumentState.needsSaveTarget) && pickerWindow.showSaveFilePicker ? pickerWindow.showSaveFilePicker({
    suggestedName: suggestedSaveName(options.saveAs),
    types: [{ description: 'Keytist 文稿', accept: { 'application/json': ['.json'] } }],
  }).then(async handle => ({ handle, revision: await getNativeFileRevision(await handle.getFile()) })) : undefined
  void nativeSelection?.catch(() => undefined)
  return enqueueDocumentOperation(() => {
    if ((nativeSelection || options.saveAs) && session !== documentSession) throw new Error('文稿已切换，请保存当前文稿。')
    return writeLocalDocumentFile(options, nativeSelection)
  })
}

export const newLocalDocument = () => {
  const store = useSlidesStore()
  const theme = clone(starterTheme || store.theme)
  return loadLocalDocument({
    title: '未命名演示文稿', width: 1000, height: 562.5,
    theme,
    slides: [{ id: nanoid(10), elements: [], background: { type: 'solid', color: theme.backgroundColor } }],
    embeddedFonts: [],
  })
}

export const importHtmlDocument = async (source: string, options: ImportHtmlOptions = { mode: 'append' }) => {
  if (options.mode !== 'append' && options.mode !== 'replace') throw new Error('HTML 导入方式必须为 append 或 replace。')
  // Decompression must not hold the document queue or execute the exported JS.
  // Capture its target now, and check again inside the mutation queue: a file
  // opened while decoding must never receive an import intended for the old one.
  const session = documentSession
  const mode = options.mode
  const viewport = options.viewport ? { ...options.viewport } : undefined
  const parsed = await parseHtmlDocumentAsync(source)
  if (session !== documentSession) throw new Error('文稿已切换，未导入任何 HTML 页面，请在当前文稿中重新导入。')
  if (parsed.kind === 'html' && viewport) parsed.slides[0].html = normalizeHtmlSlide({ ...parsed.slides[0].html, ...viewport })
  const imported = parsed.kind === 'document' ? normalizeLocalDocument(parsed.document) : undefined
  return enqueueDocumentOperation(async () => {
    if (session !== documentSession) throw new Error('文稿已切换，未导入任何 HTML 页面，请在当前文稿中重新导入。')
    if (mode === 'replace') {
      const document = imported || normalizeLocalDocument({ ...getLocalDocument(), title: parsed.kind === 'html' ? parsed.title : 'HTML 页面', slides: parsed.kind === 'html' ? parsed.slides : [], embeddedFonts: [] })
      return replaceLocalDocument(document)
    }
    const document = getLocalDocument()
    if (imported && (imported.width !== document.width || imported.height !== document.height)) throw new Error('HTML 文稿的页面尺寸与当前文稿不同，请选择替换导入以保留原始版式。')
    const additions = clone(imported?.slides || (parsed.kind === 'html' ? parsed.slides : []))
    const ids = new Set(document.slides.map(slide => slide.id))
    const remapped = new Map<string, string>()
    for (const slide of additions) {
      const previous = slide.id
      while (ids.has(slide.id)) slide.id = nanoid(10)
      ids.add(slide.id)
      remapped.set(previous, slide.id)
    }
    for (const slide of additions) {
      for (const element of slide.elements) {
        if (element.link?.type === 'slide' && remapped.has(element.link.target)) element.link.target = remapped.get(element.link.target)!
      }
    }
    for (const font of imported?.embeddedFonts || []) {
      const existing = document.embeddedFonts.find(current => current.id === font.id || current.family === font.family)
      if (existing && (existing.family !== font.family || existing.dataUrl !== font.dataUrl)) throw new Error(`嵌入字体“${font.family}”与当前文稿冲突，请选择替换导入。`)
      if (!existing) document.embeddedFonts.push(font)
    }
    const firstAddedIndex = document.slides.length
    document.slides.push(...inheritAutoPageNumbers(additions, [...document.slides].reverse()))
    const checked = normalizeLocalDocument(document)
    await applyDocument(checked, firstAddedIndex, false)
    await useSnapshotStore().addSnapshot()
    await flushLocalDocument()
    return getLocalDocument()
  })
}

export const updateHtmlSlideSource = (slideId: string, source: string, viewport?: HtmlViewport) => {
  return enqueueDocumentOperation(async () => {
    const document = getLocalDocument()
    const slide = document.slides.find(slide => slide.id === slideId)
    if (!slide) throw new Error('指定 HTML 幻灯片不存在。')
    // Source/viewport edits must not reset the position chosen on the canvas.
    const html = normalizeHtmlSlide({ ...slide.html, source, width: viewport?.width, height: viewport?.height })
    slide.html = html
    normalizeLocalDocument(document)
    programmatic = true
    try {
      useSlidesStore().updateSlide({ html }, slideId)
    }
    finally {
      programmatic = false
    }
    await useSnapshotStore().addSnapshot()
    await flushLocalDocument()
    return getLocalDocument()
  })
}

const selectSlide = (idOrIndex: string | number, options: { remember?: boolean } = {}) => {
  const store = useSlidesStore()
  const index = typeof idOrIndex === 'number' ? idOrIndex : store.slides.findIndex(slide => slide.id === idOrIndex)
  if (!Number.isInteger(index) || index < 0 || index >= store.slides.length) throw new Error('幻灯片不存在。')
  if (!preview) captureView()
  preview = !options.remember
  useMainStore().setActiveElementIdList([])
  store.updateSlideIndex(index)
  if (options.remember) rememberView()
}

const updateElement = (slideId: string, elementId: string, props: Partial<PPTElement>) => {
  return enqueueDocumentOperation(async () => {
    const document = getLocalDocument()
    const slide = document.slides.find(slide => slide.id === slideId)
    const index = slide?.elements.findIndex(element => element.id === elementId) ?? -1
    if (!slide || index < 0) throw new Error('指定元素不存在。')
    const previous = slide.elements[index]
    const updated = { ...previous, ...clone(props), id: elementId } as PPTElement
    const detachNumber = previous.type === 'text' && previous.autoPageNumber && updated.type === 'text' && 'content' in props && !('autoPageNumber' in props) && getPageNumberText(updated.content) !== getPageNumberText(previous.content)
    if (detachNumber && updated.type === 'text') delete updated.autoPageNumber
    slide.elements[index] = updated
    const checked = normalizeLocalDocument(document)
    const normalizedElement = checked.slides.find(item => item.id === slideId)!.elements[index]
    const normalizedProps = { ...clone(props), id: elementId }
    if (detachNumber) Object.assign(normalizedProps, { autoPageNumber: undefined })
    if (normalizedElement.type === 'text' && 'content' in props) Object.assign(normalizedProps, { content: normalizedElement.content })
    if (normalizedElement.type === 'shape' && 'text' in props) Object.assign(normalizedProps, { text: normalizedElement.text })
    programmatic = true
    try {
      useSlidesStore().updateElement({ id: elementId, props: normalizedProps, slideId })
    }
    finally {
      programmatic = false
    }
    await useSnapshotStore().addSnapshot()
    await flushLocalDocument()
    return getLocalDocument()
  })
}

export const setAutomaticPageNumbers = (config: AutomaticPageNumberConfig, replaceExisting = false) => {
  const checked = normalizeAutomaticPageNumberConfig(config)
  const session = documentSession
  return enqueueDocumentOperation(async () => {
    if (session !== documentSession) throw new Error('文稿已切换，未修改自动页码，请在当前文稿中重新设置。')
    await flushPendingHistorySnapshots()
    useSlidesStore().setAutomaticPageNumbers(checked, replaceExisting)
    await useSnapshotStore().addSnapshot()
    await flushLocalDocument()
    return getLocalDocument()
  })
}

export const removeAutomaticPageNumbers = () => {
  const session = documentSession
  return enqueueDocumentOperation(async () => {
    if (session !== documentSession) throw new Error('文稿已切换，未移除自动页码，请在当前文稿中重新设置。')
    await flushPendingHistorySnapshots()
    useSlidesStore().removeAutomaticPageNumbers()
    await useSnapshotStore().addSnapshot()
    await flushLocalDocument()
    return getLocalDocument()
  })
}

const createAgentApi = () => Object.freeze({
  version: '1.0',
  getDocument: getLocalDocument,
  loadDocument: loadLocalDocument,
  setDocument: loadLocalDocument,
  save: saveLocalDocumentFile,
  flush: flushLocalDocument,
  download: downloadLocalDocument,
  newDocument: newLocalDocument,
  getStatus: () => clone(localDocumentState),
  getSelection: () => ({ slideIndex: useSlidesStore().slideIndex, slideId: useSlidesStore().currentSlide?.id, elementIds: [...useMainStore().activeElementIdList] }),
  selectSlide,
  updateElement,
  setAutomaticPageNumbers,
  removeAutomaticPageNumbers,
  importHtmlDocument,
  updateHtmlSlideSource,
  subscribe: (listener: (document: LocalDocument) => void) => {
    subscribers.add(listener)
    return () => {
      subscribers.delete(listener) 
    }
  },
})

const installAgentApi = () => {
  const api = createAgentApi()
  window.keynoteLocal = api
  window.dispatchEvent(new Event('keynote-local:ready'))
}

export type KeynoteLocalApi = ReturnType<typeof createAgentApi>

declare global {
  interface Window { keynoteLocal: KeynoteLocalApi }
}

// Only dirty, named files need an additional draft while another file is
// current. Positions are small and independent of those full snapshots.
const archiveDraft = async (nextKey: string) => {
  if (!localDocumentState.ready || !localDocumentState.fileName || nextKey === positionKey || !localDocumentState.dirty) return
  const stored = await documentDatabase.documents.get('current')
  if (!stored || stored.generation !== expectedGeneration || stored.positionKey !== positionKey) throw new Error('无法安全切换文稿，请先另存为。')
  await documentDatabase.documents.put({ ...stored, id: 'draft:' + positionKey })
}

const restoreDraft = async (stored: StoredDocument, resetHistory: boolean) => {
  const restored = normalizeLocalDocument(stored.document)
  if (stored.nativeFileBound === undefined && stored.fileName && !stored.outputBinding && !stored.filePath) {
    restored.title = stored.fileName.replace(/\.json$/i, '') || restored.title
  }
  const saved = stored.positionKey && await documentDatabase.positions.get(stored.positionKey)
  const position = saved && localDocumentState.restoreView ? restorePosition(saved.position, restored.slides) : undefined
  const index = localDocumentState.restoreView ? position?.page.index ?? stored.slideIndex : 0
  await applyDocument(restored, index, resetHistory, position)
  documentSession++
  clearConflict()
  positionKey = stored.positionKey || nanoid()
  cleanDigest = stored.cleanDigest
  const diskRevision = stored.nativeFileRevision ?? stored.outputBinding?.revision
  const currentDigest = await digest(stored.document)
  // A pre-2.7 autosave may lack the content baseline. Only exact equality
  // with the last JSON bytes proves that such a draft is clean.
  if (!cleanDigest && diskRevision && currentDigest && await getNativeFileRevision(JSON.stringify(stored.document, null, 2)) === diskRevision) {
    cleanDigest = currentDigest
  }
  localDocumentState.dirty = !cleanDigest || currentDigest !== cleanDigest
  localDocumentState.lastSavedAt = stored.updatedAt
  localDocumentState.fileName = stored.fileName || ''
  localDocumentState.filePath = stored.filePath || ''
  localDocumentState.fileSavedAt = stored.fileSavedAt || 0
  outputBinding = stored.outputBinding ? { ...stored.outputBinding } : undefined
  fileHandle = stored.fileHandle
  nativeFileRevision = typeof stored.nativeFileRevision === 'string' && /^[a-f0-9]{64}$/.test(stored.nativeFileRevision) ? stored.nativeFileRevision : undefined
  localDocumentState.nativeFileBound = !!fileHandle
  localDocumentState.needsSaveTarget = (!!fileHandle && !nativeFileRevision) || (!fileHandle && !!stored.fileName && !outputBinding &&
    stored.nativeFileBound !== false && !!pickerWindow.showSaveFilePicker)
}

const resumeDraft = async (key: string, opened: OpenedFile, incoming: LocalDocument) => {
  if (!opened.revision) return false
  if (key === positionKey) {
    if (!localDocumentState.dirty) return false
  }
  else {
    const draft = await documentDatabase.documents.get('draft:' + key)
    if (!draft) return false
    if (draft.fileHandle && (!opened.handle || (draft.fileHandle !== opened.handle && !await opened.handle.isSameEntry?.(draft.fileHandle).catch(() => false)))) return false
    await archiveDraft(key)
    await restoreDraft(draft, true)
    if (draft.fileHandle) fileHandle = opened.handle
    scheduleLocalSave()
    await flushLocalDocument()
    await documentDatabase.documents.delete('draft:' + key)
  }
  // A fallback File has no reusable read permission. If the match was
  // based on the filename and slide IDs, only explicit adoption may bind it.
  if (opened.revision !== (nativeFileRevision ?? outputBinding?.revision) || !fileHandle) {
    showConflict({ picked: opened, revision: opened.revision, document: incoming, modified: opened.file.lastModified })
  }
  return true
}

const readDiskVersion = async (knownRevision?: string): Promise<DiskVersion | null> => {
  let source
  if (fileHandle && nativeFileRevision) {
    if (fileHandle.queryPermission && await fileHandle.queryPermission({ mode: 'read' }) !== 'granted') throw new Error('无法读取本地文稿。')
    const file = await fileHandle.getFile()
    const revision = await getNativeFileRevision(file)
    if (revision === (knownRevision ?? nativeFileRevision)) return null
    source = { contents: await file.text(), revision, modified: file.lastModified }
  }
  else if (outputBinding) source = await readOutputFile(knownRevision ? { ...outputBinding, revision: knownRevision } : outputBinding)
  if (!source) return null
  const document = normalizeLocalDocument(source.contents)
  if (fileHandle) document.title = fileHandle.name.replace(/\.json$/i, '') || document.title
  return { document, modified: source.modified, revision: source.revision }
}

const showConflict = (disk: DiskVersion) => {
  const slides = useSlidesStore().slides
  conflictVersion = disk
  localDocumentState.conflict = {
    localTime: localDocumentState.lastSavedAt, diskTime: disk.modified,
    localCount: slides.length, diskCount: disk.document.slides.length,
    changes: comparePages(slides, disk.document.slides),
  }
  localDocumentState.conflictVisible = true
}

const adoptVersion = async (disk: DiskVersion) => {
  const view = captureView()
  const target = view && localDocumentState.restoreView ? restorePosition(view, disk.document.slides) : undefined
  await applyDocument(disk.document, target?.page.index, localDocumentState.ready, target)
  documentSession++
  if (disk.picked) {
    fileHandle = disk.picked.handle
    outputBinding = undefined
    localDocumentState.fileName = disk.picked.file.name
    localDocumentState.filePath = ''
    localDocumentState.nativeFileBound = !!fileHandle
    localDocumentState.needsSaveTarget = false
  }
  if (fileHandle || disk.picked) nativeFileRevision = disk.revision
  else if (outputBinding) outputBinding = { ...outputBinding, revision: disk.revision }
  cleanDigest = await digest(getLocalDocument())
  localDocumentState.dirty = false
  localDocumentState.fileSavedAt = disk.modified
  clearConflict()
  if (localDocumentState.ready) {
    scheduleLocalSave()
    await flushLocalDocument()
  }
}

const checkDisk = async () => {
  if (presenting || applyingDocument || conflictVersion?.picked || (!fileHandle && !outputBinding)) return false
  const start = revision
  localDocumentState.checking = true
  try {
    const disk = await readDiskVersion()
    localDocumentState.reconnect = false
    if (!disk) {
      clearConflict()
      return false
    }
    if (presenting || conflictVersion?.revision === disk.revision) return false
    // Recheck after I/O, including edits performed while the file was read.
    const previous = activeView
    const sameDeck = !previous || relatedSlides(previous.order, disk.document.slides) ||
      resolveAnchor(previous.page, disk.document.slides, previous.order).matched
    if (localDocumentState.dirty || localDocumentState.pending || start !== revision || !sameDeck ||
      (localDocumentState.ready && (useMainStore().disableHotkeys || document.activeElement?.matches('input, textarea, [contenteditable=true]')))) {
      showConflict(disk)
      return false
    }
    await adoptVersion(disk)
    return true
  }
  catch {
    // Missing access, a partially written file or invalid JSON must not discard
    // the last valid draft or advance the revision used by Save.
    localDocumentState.reconnect = true
    return false
  }
  finally {
    localDocumentState.checking = false
  }
}

export const refreshLocalDocument = () => enqueueDocumentOperation(checkDisk)

export const reconnectLocalDocument = async () => {
  if (fileHandle?.requestPermission && await fileHandle.requestPermission({ mode: 'read' }) !== 'granted') return
  await refreshLocalDocument()
}

export const dismissConflict = () => {
  localDocumentState.conflictVisible = false
}

export const discardDraftAndOpenDisk = () => {
  // Only discard the draft the user saw, for the disk revision they reviewed.
  const disk = conflictVersion
  const atClick = revision
  return enqueueDocumentOperation(async () => {
    if (!disk || disk !== conflictVersion) return
    await beforeReplacement()
    let live = disk
    if (disk.picked?.handle) {
      const file = await disk.picked.handle.getFile()
      const current = await getNativeFileRevision(file)
      if (current !== disk.revision) {
        const incoming = normalizeLocalDocument(await file.text())
        incoming.title = file.name.replace(/\.json$/i, '') || incoming.title
        live = { picked: { ...disk.picked, file, revision: current }, document: incoming, modified: file.lastModified, revision: current }
      }
    }
    else if (!disk.picked) live = await readDiskVersion(disk.revision) ?? disk
    if (live.revision !== disk.revision || atClick !== revision) {
      showConflict(live)
      return
    }
    await adoptVersion(live)
  })
}

// Backups already made in 2.7.0 remain downloadable until the user clears them.
export const downloadDraftBackup = async () => {
  const saved = await documentDatabase.documents.get('backup')
  if (!saved) return
  saveAs(new Blob([JSON.stringify(saved.document, null, 2)], { type: 'application/json;charset=utf-8' }),
    (saved.fileName || 'Keytist').replace(/\.json$/i, '') + '-draft.json')
}

const observeEditor = () => {
  const store = useSlidesStore()
  store.$subscribe(mutation => {
    if (applyingDocument || !localDocumentState.ready || isMeasuringText()) return
    const moved = store.slideIndex !== observedIndex
    observedIndex = store.slideIndex
    if (moved && mutation?.type === 'direct') {
      rememberView()
      return
    }
    if (!programmatic && !preview && !presenting && store.currentSlide) {
      lastEdited = anchorAt(store.slides, store.slideIndex)
      localDocumentState.lastEditedId = lastEdited.id
      rememberView()
    }
    localDocumentState.dirty = true
    scheduleLocalSave()
  }, { detached: true, flush: 'sync' })
  const interactive = (event: Event) => {
    if (presenting || localDocumentState.conflictVisible) return
    // Closing, saving and switching tabs are not a handoff from API preview.
    if (event instanceof KeyboardEvent && (event.ctrlKey || event.metaKey || event.altKey || event.key === 'Meta' || event.key === 'Control')) return
    if (preview && (event.target as HTMLElement)?.closest?.('.studio-header')) return
    preview = false
    rememberView()
  }
  for (const event of ['pointerdown', 'pointerup', 'keydown', 'wheel']) document.addEventListener(event, interactive, true)
  document.addEventListener('scroll', event => {
    if ((event.target as HTMLElement)?.classList?.contains('thumbnail-list')) rememberView()
  }, true)
  window.addEventListener('keynote-local:assets-changed', () => {
    if (!applyingDocument) localDocumentState.dirty = true
    scheduleLocalSave()
  })
  const suspend = () => {
    void flushView()
    if (localDocumentState.pending) void flushLocalDocument().catch(() => undefined)
  }
  let timer: ReturnType<typeof setTimeout>
  const resume = () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (document.visibilityState === 'visible' && !localDocumentState.checking) void refreshLocalDocument()
    }, 150)
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') suspend()
    else resume()
  })
  window.addEventListener('pagehide', suspend)
  window.addEventListener('beforeunload', suspend)
  window.addEventListener('focus', resume)
}

export const initializeLocalDocument = async (createStarter: () => Promise<StarterDocument>) => {
  if (initialized) return
  // Discover the loopback server before a later Save click needs a native picker.
  void preloadOutputConfiguration().then(config => {
    localDocumentState.outputDirectory = config?.outputDirectory || ''
  }).catch(() => undefined)
  const starter = await createStarter()
  starterTheme = clone(starter.theme)
  let stored: StoredDocument | undefined
  let restoreError = ''
  let adopted = false
  try {
    stored = await documentDatabase.documents.get('current')
    expectedGeneration = stored?.generation
    localDocumentState.hasBackup = !!await documentDatabase.documents.where('id').equals('backup').count()
    if (stored) {
      await restoreDraft(stored, false)
      localDocumentState.restored = true
      adopted = await checkDisk()
    }
  }
  catch (error) {
    restoreError = `未能恢复上次文稿：${error instanceof Error ? error.message : '本地存储不可用'}。请打开已保存的 JSON 文件。`
    stored = undefined
  }
  if (!stored) {
    const document = normalizeLocalDocument({
      title: starter.title,
      width: starter.viewportSize,
      height: starter.viewportSize * starter.viewportRatio,
      theme: starter.theme,
      slides: starter.slides,
      embeddedFonts: [],
    })
    await applyDocument(document, starter.slideIndex, false)
  }
  initialized = true
  localDocumentState.ready = true
  localDocumentState.error = restoreError
  observeEditor()
  window.addEventListener('keydown', event => {
    if (localDocumentState.switching) {
      event.preventDefault()
      event.stopImmediatePropagation()
      return
    }
    if (localDocumentState.conflictVisible) {
      if ((event.metaKey || event.ctrlKey) && ['o', 's'].includes(event.key.toLowerCase())) event.preventDefault()
      return
    }
    if (!event.metaKey && !event.ctrlKey) return
    const key = event.key.toLowerCase()
    if (key !== 's' && key !== 'o') return
    event.preventDefault()
    event.stopPropagation()
    if (key === 'o') window.dispatchEvent(new Event('keynote-local:open'))
    else window.dispatchEvent(new CustomEvent('keynote-local:save', { detail: { saveAs: event.shiftKey } }))
  }, true)
  installAgentApi()
  if (!restoreError && (!stored?.positionKey || adopted)) await flushLocalDocument().catch(() => undefined)
}
