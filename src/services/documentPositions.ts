import type { Slide } from '@/types/slides'

export interface Viewport {
  zoom: number
  x: number
  y: number
}
export interface SlideAnchor {
  id: string
  index: number
  words: string[]
  layout: string
  next?: string
  previous?: string
}
export interface EditorPosition {
  order: string[]
  page: SlideAnchor
  edited?: SlideAnchor
  selected: string[]
  viewport?: Viewport
  thumbnailOffset?: number
}
export interface PositionRecord {
  key: string
  updatedAt: number
  fileName: string
  fileKey?: string
  handle?: { isSameEntry?: (other: unknown) => Promise<boolean> }
  position: EditorPosition
}

// Small, local matching hints. Never store full HTML, equations, thumbnails,
// or media in a position. A match grants no file or save permissions.
const fingerprint = (value: string) => {
  let result = 2166136261
  for (let i = 0; i < value.length; i++) result = Math.imul(result ^ value.charCodeAt(i), 16777619)
  return (result >>> 0).toString(36)
}
const hints = (slide: Slide) => {
  const words = new Set<string>()
  const text = (value: string) => {
    const plain = value.slice(0, 12000).replace(/<span[^>]*data-latex="([^"]*)"[^>]*>/gi, ' $1 ').replace(/<[^>]*>/g, ' ').trim().toLowerCase()
    for (const word of plain.match(/[\u3400-\u9fff]|[\p{L}\p{N}_]+|[=∫∑±+]/gu) || []) {
      words.add(fingerprint(word))
      if (words.size >= 96) break
    }
  }
  if (slide.html) text(slide.html.source.slice(0, 32000).replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' '))
  const layout: string[] = []
  for (const el of slide.elements) {
    if (el.type === 'text' && el.autoPageNumber) continue
    layout.push([el.type, el.left, el.top, el.width].map(x => typeof x === 'number' ? Math.round(x / 10) : x).join(','))
    if (words.size >= 96) continue
    if (el.type === 'text') text(el.content)
    if (el.type === 'shape' && el.text) text(el.text.content)
    if (el.type === 'latex') text(el.latex)
    if (el.type === 'table') for (const cell of el.data.flat()) text(cell.text)
    if (el.type === 'image') {
      const mid = Math.floor(el.src.length / 2)
      words.add(fingerprint(el.src.slice(mid, mid + 128) + el.src.slice(-128)))
    }
  }
  return { words: [...words], layout: fingerprint(layout.sort().join('|')) }
}

export const anchorAt = (slides: Slide[], index: number): SlideAnchor => ({
  id: slides[index].id, index,
  previous: slides[index - 1]?.id, next: slides[index + 1]?.id,
  ...hints(slides[index]),
})

export const relatedSlides = (order: string[], slides: Slide[]) => {
  const ids = new Set(order)
  const count = slides.reduce((n, slide) => n + Number(ids.has(slide.id)), 0)
  return count >= Math.max(1, Math.ceil(Math.min(slides.length, order.length) * 0.6))
}

export const resolveAnchor = (target: SlideAnchor, slides: Slide[], order: string[]) => {
  const index = slides.findIndex(slide => slide.id === target.id)
  if (index >= 0) return { index, matched: true }
  // A shared template is insufficient. Require a unique content match, and
  // treat duplicates and short generic titles conservatively.
  let best = 0, second = 0, bestIndex = -1
  if (target.words.length) {
    const tokens = new Set(target.words)
    slides.forEach((slide, i) => {
      const { words, layout } = hints(slide)
      const shared = words.filter(word => tokens.has(word)).length
      if (!shared || (shared < 3 && (target.layout !== layout || shared !== Math.max(words.length, tokens.size)))) return
      const score = 2 * shared / (words.length + tokens.size) * 0.9 + Number(layout === target.layout) * 0.1
      if (score > best) {
        second = best
        best = score
        bestIndex = i
      }
      else second = Math.max(second, score)
    })
  }
  if (best >= 0.78 && best - second > 0.12) return { index: bestIndex, matched: true }
  for (const id of [target.next, target.previous]) {
    const neighbor = slides.findIndex(slide => slide.id === id)
    if (neighbor >= 0) return { index: neighbor, matched: false }
  }
  // A different deck may have replaced the original file in place.
  const known = new Set(order)
  return { index: slides.some(s => known.has(s.id)) ? Math.min(target.index, slides.length - 1) : 0, matched: false }
}

export const restorePosition = (position: EditorPosition, slides: Slide[]) => {
  const { index, matched } = resolveAnchor(position.page, slides, position.order)
  const edited = position.edited && resolveAnchor(position.edited, slides, position.order)
  return {
    order: slides.map(s => s.id), page: anchorAt(slides, index),
    edited: edited?.matched ? anchorAt(slides, edited.index) : undefined,
    selected: matched ? position.selected.filter(id => slides[index].elements.some(el => el.id === id && !el.lock && !(el.type === 'text' && el.autoPageNumber?.hidden))) : [],
    viewport: matched ? position.viewport : undefined,
    thumbnailOffset: position.thumbnailOffset,
  }
}

export const findPosition = async (records: PositionRecord[], fileName: string, slides: Slide[], handle?: PositionRecord['handle']) => {
  if (handle) {
    const preferred = records.filter(record => record.fileName === fileName)
    for (const record of [...preferred, ...records.filter(item => item.fileName !== fileName)]) {
      if (!record.handle) continue
      if (record.handle === handle) return record
      try {
        if (await handle.isSameEntry?.(record.handle)) return record
      }
      catch { /* Revoked or unavailable handles do not prove identity. */ }
    }
  }
  // A basename alone is never a match. A negative native identity check
  // takes precedence even when two copies share every slide ID.
  const possible = records.filter(record => !record.handle && record.fileName === fileName && relatedSlides(record.position.order, slides))
  return possible.length === 1 ? possible[0] : undefined
}

// TextElement's ResizeObserver fits one axis after mounting. Visiting a
// slide can therefore change its measured bounds without an author edit.
let measuring = false
export const isMeasuringText = () => measuring
export const measureTextBox = (update: () => void) => {
  measuring = true
  try {
    update()
  }
  finally {
    measuring = false
  }
}

export const authoredSlide = (slide: Slide) => ({
  ...slide,
  elements: slide.elements.map(el => el.type === 'text' && !el.fixedHeight ?
    { ...el, [el.vertical ? 'width' : 'height']: undefined } : el),
})

export const comparePages = (local: Slide[], disk: Slide[]) => {
  const previous = new Map(local.map((s, i) => [s.id, i]))
  const incoming = new Set(disk.map(s => s.id))
  const added: number[] = [], removed: number[] = [], changed: number[] = []
  local.forEach((s, i) => {
    if (!incoming.has(s.id)) removed.push(i + 1)
  })
  disk.forEach((s, i) => {
    const old = previous.get(s.id)
    if (old === undefined) added.push(i + 1)
    else if (JSON.stringify(authoredSlide(s)) !== JSON.stringify(authoredSlide(local[old]))) changed.push(i + 1)
  })
  const reordered = disk.filter(s => previous.has(s.id)).some((s, i, list) => i > 0 && previous.get(s.id)! < previous.get(list[i - 1].id)!)
  return { added, removed, changed, reordered }
}

// Canvas and thumbnails mount after startup and remount after playback.
// Read their current coordinates only when an actual editor interaction ends.
type Surface<T> = { read: () => T | undefined; apply: (value?: T) => void }
const surface = <T>() => {
  let current: Surface<T> | undefined, pending: T | undefined
  return {
    bind(adapter: Surface<T>) {
      current = adapter
      adapter.apply(pending)
      return () => {
        if (current === adapter) current = undefined
      }
    },
    read: () => current?.read() ?? pending,
    restore(value?: T) {
      pending = value
      current?.apply(value)
    },
  }
}
export const canvasView = surface<Viewport>()
export const thumbnailView = surface<number>()
