import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, PDFString, type PDFObject } from 'pdf-lib'
import { t } from '@/i18n'

// Resolve ICC profiles and alpha masks first. This lets images referencing
// identical profiles share a stream, without mixing masks or font subsets.
const shareResources = async (pdf: PDFDocument, first: number, seen: Map<string, PDFRef>) => {
  const context = pdf.context
  const aliases = new Map<PDFRef, PDFRef>()
  const objects: [PDFRef, PDFObject][] = []
  for (let i = first; i <= context.largestObjectNumber; i++) {
    const ref = PDFRef.of(i)
    const object = context.lookup(ref)
    if (object) objects.push([ref, object])
  }

  const rewrite = (object: PDFObject): PDFObject => {
    if (object instanceof PDFRef) return aliases.get(object) || object
    if (object instanceof PDFRawStream) rewrite(object.dict)
    if (object instanceof PDFDict) {
      for (const [name, value] of object.entries()) object.set(name, rewrite(value))
    }
    if (object instanceof PDFArray) {
      object.asArray().forEach((value, index) => object.set(index, rewrite(value)))
    }
    return object
  }
  for (const dependent of [false, true]) {
    for (const [ref, object] of objects) {
      if (!(object instanceof PDFRawStream)) continue
      const dict = object.dict
      if (dict.get(PDFName.of('Subtype')) !== PDFName.of('Image') && !dict.has(PDFName.of('Length1')) && !dict.has(PDFName.of('N'))) continue
      if (/\d+ \d+ R\b/.test(dict.toString()) !== dependent) continue
      // The object numbers are now in the destination PDF's namespace.
      if (dependent) rewrite(dict)
      const hash = await crypto.subtle.digest('SHA-256', new Uint8Array(object.getContents()))
      const key = dict.toString() + Array.from(new Uint8Array(hash)).join(',')
      const original = seen.get(key)
      if (original) aliases.set(ref, original)
      else seen.set(key, ref)
    }
  }
  if (!aliases.size) return
  for (const [, value] of objects) rewrite(value)
  for (const ref of aliases.keys()) context.delete(ref)
}

interface Navigation {
  width: number
  height: number
  margin: number
  perSheet: number
  links: { page: number; target: string | number; minX: number; minY: number; maxX: number; maxY: number }[]
}

// Chrome preserves inline anchors. Whole-element links live only in the deck,
// so resolve them after merging, when each selected sheet has a stable PDF ref.
function addLinks(pdf: PDFDocument, sheets: number[][], { width, height, margin, perSheet, links }: Navigation) {
  const locations = new Map<number, { index: number; slot: number }>()
  sheets.forEach((numbers, index) => numbers.forEach((n, slot) => locations.set(n, { index, slot })))
  const pages = pdf.getPages()
  const paperHeight = height * perSheet + 2 * margin
  const top = (index: number, slot: number, offset = 0) =>
    pages[index].getHeight() * (paperHeight - margin - slot * height - offset) / paperHeight

  for (const link of links) {
    const location = locations.get(link.page)
    if (!location) continue
    const { index, slot } = location
    const page = pages[index]
    const sx = page.getWidth() / (width + 2 * margin)
    const left = (margin + Math.max(0, link.minX)) * sx
    const right = (margin + Math.min(width, link.maxX)) * sx
    const bottom = top(index, slot, Math.min(height, link.maxY))
    const upper = top(index, slot, Math.max(0, link.minY))
    if (!(left < right && bottom < upper)) continue
    const annotation = pdf.context.obj({
      Type: 'Annot', Subtype: 'Link', Border: [0, 0, 0], Rect: [left, bottom, right, upper],
    })
    if (typeof link.target === 'number') {
      const dest = locations.get(link.target)
      if (!dest) continue
      annotation.set(PDFName.of('Dest'), pdf.context.obj([pages[dest.index].ref, 'XYZ', 0, top(dest.index, dest.slot), null]))
    }
    else {
      let url: URL
      try {
        url = new URL(link.target)
      }
      catch {
        continue
      }
      if (url.protocol !== 'https:' && url.protocol !== 'http:') continue
      const uri = PDFString.of(url.href.replace(/[\\()]/g, '\\$&'))
      annotation.set(PDFName.of('A'), pdf.context.obj({ S: 'URI', URI: uri }))
    }
    page.node.addAnnot(pdf.context.register(annotation))
  }
}

interface NativePdfJob {
  token: string
  title: string
  sheets: number[][]
  navigation?: Navigation
  signal: AbortSignal
  prepare: (numbers: number[]) => Promise<string>
  progress: (value: string) => void
}

async function renderSheet({ token, signal, progress, prepare, sheets }: NativePdfJob, index: number) {
  const numbers = sheets[index]
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted()
    progress(t(attempt ? '正在重试 PDF 第 {page} 页…' : '正在生成 PDF {0}/{1}…', { page: index + 1, 0: index + 1, 1: sheets.length }))
    let retryable = true
    try {
      const body = await prepare(numbers)
      signal.throwIfAborted()
      const response = await fetch('/api/local/pdf', {
        method: 'POST', signal, body,
        headers: { 'X-SlideStudio-Token': token, 'Content-Type': 'text/html; charset=utf-8' },
      })
      if (!response.ok) {
        retryable = response.status >= 500
        const message = (await response.json().catch(() => ({}))).error
        throw new Error(t(message || '本机 PDF 页面渲染失败。'))
      }
      const part = await PDFDocument.load(await response.arrayBuffer())
      if (part.getPageCount() !== 1) {
        retryable = false
        throw new Error(t('页面尺寸与预期不符，请检查版式。'))
      }
      return part
    }
    catch (error) {
      signal.throwIfAborted()
      if (!attempt && retryable) continue
      throw new Error(t('幻灯片 {pages} 导出失败，{error}', {
        pages: numbers.join('、'), error: error instanceof Error ? error.message : t('本机 PDF 页面渲染失败。'),
      }))
    }
  }
}

export async function createNativePdf(job: NativePdfJob) {
  if (!job.sheets.length) throw new Error(t('请选择有效的幻灯片范围。'))
  const pdf = await PDFDocument.create()
  pdf.setTitle(job.title)
  pdf.setProducer('Keytist')
  const resources = new Map<string, PDFRef>()
  for (const index of job.sheets.keys()) {
    const sheet = await renderSheet(job, index)
    job.signal.throwIfAborted()
    const start = pdf.context.largestObjectNumber + 1
    const [page] = await pdf.copyPages(sheet, [0])
    pdf.addPage(page)
    await shareResources(pdf, start, resources)
  }
  job.signal.throwIfAborted()
  job.progress(t('正在合并 PDF…'))
  if (job.navigation?.links.length) addLinks(pdf, job.sheets, job.navigation)
  const bytes = await pdf.save()
  job.signal.throwIfAborted()
  return new Blob([new Uint8Array(bytes)], { type: 'application/pdf' })
}
