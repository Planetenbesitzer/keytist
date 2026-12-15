import { getEmbeddedFonts, type EmbeddedFont } from '@/utils/localFonts'
import { normalizeSvgForPptx, wrapSvgViewport } from '@/utils/pptxImage'
import { t } from '@/i18n'

export interface PageSize {
  width: number
  height: number
  margin: number
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]!))

const cssString = (value: string) => JSON.stringify(value).replace(/</g, '\\3c ')

const createIframe = ({ width, height }: PageSize) => {
  const iframe = document.createElement('iframe')
  // A real viewport is needed for SVGs and responsive layout before printing.
  // Keep the frame rendered, rather than display:none or a zero-sized viewport.
  iframe.style.cssText = `position:absolute;left:-100000px;top:0;width:${width}px;height:${height}px;border:0;pointer-events:none;`
  iframe.title = '打印预览'
  iframe.setAttribute('sandbox', 'allow-same-origin allow-modals')
  iframe.setAttribute('aria-hidden', 'true')
  iframe.dataset.slideStudioPrint = 'true'
  return iframe
}

const printMarkup = (printNode: HTMLElement, size: PageSize, fonts: EmbeddedFont[]) => {
  const content = printNode.cloneNode(true) as HTMLElement
  content.querySelectorAll('.base-element-video, .base-element-audio').forEach(element => element.remove())
  const rules: string[] = []
  for (const sheet of document.styleSheets) {
    // Inaccessible cross-origin sheets must not prevent a local document export.
    try {
      for (const rule of sheet.cssRules) {
        // A copied stylesheet loses its original URL as the base for font files.
        if (rule instanceof CSSFontFaceRule && sheet.href) {
          rules.push(rule.cssText.replace(/url\("([^"]+)"\)/g, (_, url) => `url(${cssString(new URL(url, sheet.href!).href)})`))
        }
        else rules.push(rule.cssText)
      }
    }
    catch { /* Local and embedded fonts are included separately below. */ }
  }
  // FontFace objects added to the editor's document.fonts are not inherited by
  // a new document. Recreate those faces from the portable document assets.
  const fontRules = fonts.map(font =>
    `@font-face{font-family:${cssString(font.family)};src:url(${cssString(font.dataUrl)});font-display:block;}`,
  ).join('\n')
  const { width, height, margin } = size
  return `<!DOCTYPE html>
<html><head>
<meta charset="utf-8">
<base href="${escapeHtml(document.baseURI)}">
<title>${escapeHtml(document.title)}</title>
<style>
${rules.join('\n')}
${fontRules}
/* Editor viewport rules must never become the print page's containing block. */
html, body {
  position: static !important;
  inset: auto !important;
  display: block !important;
  width: ${width}px !important;
  min-width: 0 !important;
  max-width: none !important;
  height: auto !important;
  min-height: 0 !important;
  max-height: none !important;
  overflow: visible !important;
  margin: 0 !important;
  padding: 0 !important;
  transform: none !important;
  contain: none !important;
}
html, body, body * {
  -webkit-print-color-adjust: exact !important;
  print-color-adjust: exact !important;
}
body { background: transparent !important; }
.thumbnail-slide {
  display: block !important;
  position: relative !important;
  break-inside: avoid !important;
  page-break-inside: avoid !important;
  break-after: auto !important;
  page-break-after: auto !important;
}
.thumbnail-slide.break-page:not(:last-child) {
  break-after: page !important;
  page-break-after: always !important;
}
@page {
  size: ${width + 2 * margin}px ${height + 2 * margin}px;
  margin: ${margin}px;
}
</style></head><body>${content.innerHTML}</body></html>`
}

const withTimeout = async <T>(operation: Promise<T>, message: string, signal?: AbortSignal): Promise<T> => {
  signal?.throwIfAborted()
  let timer: ReturnType<typeof setTimeout> | undefined
  let cancel: (() => void) | undefined
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        cancel = () => reject(signal?.reason)
        signal?.addEventListener('abort', cancel, { once: true })
        timer = setTimeout(() => reject(new Error(message)), 30000)
      }),
    ])
  }
  finally {
    clearTimeout(timer)
    if (cancel) signal?.removeEventListener('abort', cancel)
  }
}

const waitForImage = async (image: HTMLImageElement) => {
  // After replacing an SVG, wait for the new PNG to load before asking
  // Chromium to decode it. The previous image may still be displayed.
  if (!image.complete) {
    await new Promise<void>((resolve, reject) => {
      image.addEventListener('load', () => resolve(), { once: true })
      image.addEventListener('error', () => reject(new Error('图片载入失败')), { once: true })
    })
  }
  if (!image.naturalWidth || !image.naturalHeight) throw new Error('图片载入失败')
  if (typeof image.decode !== 'function') return
  try {
    await image.decode()
  }
  catch {
    // A loaded bitmap can still be rejected by decode() under load. Require
    // actual decoded pixels before printing, even when dimensions are known.
    if (typeof createImageBitmap !== 'function') throw new Error('图片载入失败')
    const bitmap = await createImageBitmap(image)
    bitmap.close()
  }
}

interface ImageAsset { image: HTMLImageElement; svg?: string }
interface ImageSize { width: number; height: number }

const readSvgSource = async (source: string, url = source) => {
  if (/^data:image\/svg\+xml(?:;|,)/i.test(source)) return normalizeSvgForPptx(source)
  if (/\.svg(?:[?#]|$)/i.test(source) || source.startsWith('blob:')) {
    const response = await fetch(url)
    if (!response.ok) throw new Error('无法读取打印图片，请检查文稿素材后重试')
    const blob = await response.blob()
    if (/svg/i.test(blob.type) || /\.svg(?:[?#]|$)/i.test(source)) return normalizeSvgForPptx(await blob.text())
  }
}

const loadAsset = async (doc: Document, source: string): Promise<ImageAsset> => {
  if (!source) throw new Error('图片填充缺少素材，无法导出')
  const image = doc.createElement('img')
  image.src = source
  try {
    await waitForImage(image)
  }
  catch {
    throw new Error('背景或图片填充载入失败，请检查文稿素材后重试')
  }
  return { image, svg: await readSvgSource(source, image.src) }
}

const pngPreview = async (doc: Document, markup: string, sample: ImageSize): Promise<string> => {
  const density = Math.min(2, 4096 / Math.max(sample.width, sample.height))
  const parsed = new DOMParser().parseFromString(markup, 'image/svg+xml')
  const root = parsed.documentElement
  root.setAttribute('width', String(Math.max(1, Math.ceil(sample.width * density))))
  root.setAttribute('height', String(Math.max(1, Math.ceil(sample.height * density))))
  // Sampling density may differ along x/y for objectBoundingBox patterns.
  root.setAttribute('preserveAspectRatio', 'none')
  const preview = doc.createElement('img')
  preview.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(root))}`
  try {
    await waitForImage(preview)
  }
  catch {
    throw new Error('无法生成背景或图片填充的打印预览')
  }
  const canvas = doc.createElement('canvas')
  canvas.width = preview.naturalWidth
  canvas.height = preview.naturalHeight
  const context = canvas.getContext('2d')
  if (!context) throw new Error('无法准备打印图片，请重试')
  context.drawImage(preview, 0, 0)
  try {
    return canvas.toDataURL('image/png')
  }
  catch {
    throw new Error('图片素材不允许生成打印预览，请改用本地图片后重试')
  }
  finally {
    canvas.width = canvas.height = 0
  }
}

const wrappedMarkup = (svg: string, viewport: ImageSize) => {
  const source = wrapSvgViewport(svg, viewport)
  return new TextDecoder().decode(Uint8Array.from(atob(source.slice(source.indexOf(',') + 1)), char => char.charCodeAt(0)))
}

const portableSource = async (src: string, signal?: AbortSignal) => {
  if (src.startsWith('data:')) return src
  const response = await fetch(src, { signal })
  if (!response.ok) throw new Error('无法读取打印图片，请检查文稿素材后重试')
  const bytes = await response.blob()
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(new Error('图片载入失败'))
    reader.readAsDataURL(bytes)
  })
}

const preparePrintImages = async (doc: Document, signal?: AbortSignal) => {
  // Reuse the frame's loaded images. Converting several large SVGs at once
  // can make Chrome reject otherwise valid PNGs on image-heavy slides.
  for (const image of Array.from(doc.images)) {
    signal?.throwIfAborted()
    try {
      await waitForImage(image)
      const source = image.currentSrc || image.src
      const svg = await readSvgSource(source)
      if (!svg) {
        if (signal && !source.startsWith('data:')) {
          image.removeAttribute('srcset')
          image.src = await portableSource(source, signal)
          await waitForImage(image)
        }
        continue
      }
      // Preserve SVG gradients and the original uncropped viewport. Native
      // text, inline math and shapes stay vector.
      const style = doc.defaultView!.getComputedStyle(image)
      const width = parseFloat(style.width) || image.width
      const height = parseFloat(style.height) || image.height
      const preview = await pngPreview(doc, wrappedMarkup(svg, { width, height }), { width, height })
      image.removeAttribute('srcset')
      image.src = preview
      await waitForImage(image)
    }
    catch (error) {
      const slide = image.closest<HTMLElement>('[data-print-page]')
      // Exceptions from the print iframe belong to a different JS realm.
      const reason = error instanceof Error ? t(error.message) : t('图片载入失败')
      if (!slide) throw new Error(reason)
      throw new Error(t('第 {page} 页图片 {label}：{error}', {
        page: slide.dataset.printPage,
        label: Array.from(slide.querySelectorAll('img')).indexOf(image) + 1,
        error: reason,
      }))
    }
  }
}

const cssLayers = (value: string): string[] => {
  const layers: string[] = []
  let start = 0, depth = 0, quote = ''
  for (let i = 0; i < value.length; i++) {
    const char = value[i]
    if (char === '\\') {
      i++; continue
    }
    if (quote) {
      if (char === quote) quote = ''; continue
    }
    if (char === '"' || char === "'") quote = char
    else if (char === '(') depth++
    else if (char === ')') depth--
    else if (char === ',' && !depth) {
      layers.push(value.slice(start, i).trim()); start = i + 1
    }
  }
  layers.push(value.slice(start).trim())
  return layers
}

const backgroundTile = (size: string, box: ImageSize, image: HTMLImageElement): ImageSize => {
  const ratio = image.naturalWidth / image.naturalHeight
  if (size === 'cover' || size === 'contain') {
    const scale = Math[size === 'cover' ? 'max' : 'min'](box.width / image.naturalWidth, box.height / image.naturalHeight)
    return { width: image.naturalWidth * scale, height: image.naturalHeight * scale }
  }
  const [x = 'auto', y = 'auto'] = size.split(/\s+/)
  const dimension = (value: string, reference: number) => value === 'auto' ? 0 : parseFloat(value) * (value.endsWith('%') ? reference / 100 : 1)
  let width = dimension(x, box.width), height = dimension(y, box.height)
  width ||= height ? height * ratio : image.naturalWidth
  height ||= width / ratio
  return { width, height }
}

const prepareBackgroundImages = async (doc: Document, signal?: AbortSignal) => {
  for (const element of Array.from(doc.body.querySelectorAll<HTMLElement>('*'))) {
    signal?.throwIfAborted()
    const style = doc.defaultView!.getComputedStyle(element)
    if (!style.backgroundImage.includes('url(')) continue
    const layers = cssLayers(style.backgroundImage)
    const sizes = cssLayers(style.backgroundSize)
    const rect = element.getBoundingClientRect()
    const box = { width: element.clientWidth || rect.width, height: element.clientHeight || rect.height }
    const prepared: string[] = []
    for (const [index, layer] of layers.entries()) {
      const matches = [...layer.matchAll(/url\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^)]*))\s*\)/g)]
      let result = layer
      for (const match of matches) {
        const source = (match[1] ?? match[2] ?? match[3]).replace(/\\([0-9a-f]{1,6})\s?|\\(.)/gi, (_, hex, char) => hex ? String.fromCodePoint(parseInt(hex, 16)) : char)
        const asset = await loadAsset(doc, source)
        if (!asset.svg) {
          if (signal) result = result.replace(match[0], `url(${cssString(await portableSource(source, signal))})`)
          continue
        }
        const tile = backgroundTile(sizes[index % sizes.length], box, asset.image)
        const sourcePng = await pngPreview(doc, wrappedMarkup(asset.svg, tile), tile)
        const preview = await loadAsset(doc, sourcePng)
        // The resolution descriptor preserves auto/repeat tile size despite a
        // higher-resolution PNG. Cover, contain, position and repeat stay intact.
        result = result.replace(match[0], `image-set(url(${cssString(sourcePng)}) ${preview.image.naturalWidth / tile.width}x)`)
      }
      prepared.push(result)
    }
    element.style.backgroundImage = prepared.join(', ')
  }
}

const prepareSvgImageFills = async (doc: Document, signal?: AbortSignal) => {
  for (const image of Array.from(doc.querySelectorAll<SVGImageElement>('svg image'))) {
    signal?.throwIfAborted()
    const source = image.getAttribute('href') || image.getAttributeNS('http://www.w3.org/1999/xlink', 'href') || ''
    const asset = await loadAsset(doc, source)
    if (!asset.svg) {
      if (signal) {
        image.setAttribute('href', await portableSource(source, signal))
        image.removeAttributeNS('http://www.w3.org/1999/xlink', 'href')
      }
      continue
    }
    const width = image.width.baseVal.value, height = image.height.baseVal.value
    const samplingElement = image.closest('pattern') ? image.ownerSVGElement : image
    if (!samplingElement) throw new Error('图片填充缺少有效的图形视口')
    const bounds = samplingElement.getBoundingClientRect()
    const sample = { width: bounds.width || width, height: bounds.height || height }
    if (!(width > 0 && height > 0 && sample.width > 0 && sample.height > 0)) throw new Error('图片填充没有有效的打印视口')
    const markup = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}"><image width="${width}" height="${height}" preserveAspectRatio="${escapeHtml(image.getAttribute('preserveAspectRatio') || 'xMidYMid meet')}" href="${escapeHtml(asset.svg)}"/></svg>`
    const preview = await pngPreview(doc, markup, sample)
    await loadAsset(doc, preview)
    image.setAttribute('href', preview)
    image.removeAttributeNS('http://www.w3.org/1999/xlink', 'href')
    // Fit is already baked in the material preview, including SVG-source fit.
    // The shape's original vector path, clip and objectBoundingBox transform stay.
    image.setAttribute('preserveAspectRatio', 'none')
  }
}

const prepareFrame = async (printNode: HTMLElement, size: PageSize, signal?: AbortSignal) => {
  signal?.throwIfAborted()
  if (![size.width, size.height].every(value => Number.isFinite(value) && value > 0) || !Number.isFinite(size.margin) || size.margin < 0) {
    throw new Error('打印页面尺寸无效')
  }
  const iframe = createIframe(size)
  const fonts = getEmbeddedFonts()
  const cleanup = () => iframe.remove()
  try {
    // Register before starting the navigation; cached assets can load immediately.
    const loaded = new Promise<void>((resolve, reject) => {
      iframe.addEventListener('load', () => resolve(), { once: true })
      iframe.addEventListener('error', () => reject(new Error('无法准备打印页面')), { once: true })
    })
    iframe.srcdoc = printMarkup(printNode, size, fonts)
    document.body.appendChild(iframe)
    await withTimeout(loaded, '打印页面载入超时，请重试', signal)
    const doc = iframe.contentDocument
    const target = iframe.contentWindow
    if (!doc || !target) throw new Error('无法打开打印页面')
    // Flush initial layout so fonts referenced by slide text begin loading.
    void doc.body.offsetHeight
    await withTimeout(Promise.all([
      (async () => {
        if (!signal) await Promise.all(fonts.map(font => doc.fonts.load(`16px ${cssString(font.family)}`)))
        await doc.fonts.ready
      })(),
      (async () => {
        await preparePrintImages(doc, signal)
        await prepareBackgroundImages(doc, signal)
        await prepareSvgImageFills(doc, signal)
      })(),
    ]), '字体或图片载入超时，请确认文稿素材后重试', signal)
    void doc.body.offsetHeight
    return { doc, target, cleanup }
  }
  catch (error) {
    cleanup()
    throw error instanceof Error ? error : new Error('打印准备失败，请重试')
  }
}

/** Serialize one prepared sheet, including only the fonts it actually used. */
export async function preparePdfSheet(node: HTMLElement, size: PageSize, signal: AbortSignal, fontCache: Map<string, string>) {
  const { doc, cleanup } = await prepareFrame(node, size, signal)
  try {
    const families = new Set(Array.from(doc.fonts).filter(face => face.status === 'loaded').map(face => face.family.replace(/["']/g, '')))
    const rules: string[] = []
    for (const sheet of doc.styleSheets) {
      for (const rule of sheet.cssRules) {
        if (!(rule instanceof doc.defaultView!.CSSFontFaceRule)) {
          rules.push(rule.cssText)
          continue
        }
        if (!families.has(rule.style.fontFamily.replace(/["']/g, ''))) continue
        let css = rule.cssText
        for (const [, url] of css.matchAll(/url\("([^"]+)"\)/g)) {
          if (url.startsWith('data:')) continue
          if (!fontCache.has(url)) fontCache.set(url, await portableSource(url, signal))
          css = css.replace(url, fontCache.get(url)!)
        }
        rules.push(css)
      }
    }
    return `<style>${rules.join('\n').replace(/<\/style/gi, '<\\/style')}</style></head><body>${doc.body.innerHTML}</body></html>`
  }
  finally {
    cleanup()
  }
}

/** Keep native printing available on static deployments and without Chromium. */
export const print = async (node: HTMLElement, size: PageSize): Promise<void> => {
  const { target, cleanup } = await prepareFrame(node, size)
  const timer = setTimeout(cleanup, 5 * 60 * 1000)
  const done = () => {
    clearTimeout(timer); cleanup()
  }
  try {
    target.addEventListener('afterprint', done, { once: true })
    target.focus()
    target.print()
  }
  catch (error) {
    done(); throw error
  }
}
