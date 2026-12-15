/* eslint-env node, es2022 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib'
import ts from 'typescript'

async function load(name, fetch) {
  const source = await readFile(new URL('../../src/utils/' + name + '.ts', import.meta.url), 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText
  const require = createRequire(import.meta.url)
  const t = (key, values) => key.replace(/\{(\w+)\}/g, (_, name) => values[name])
  const exports = {}
  new Function('require', 'exports', 'fetch', compiled)(key => key === '@/i18n' ? { t } : require(key), exports, fetch)
  return exports
}

const { paperSheets } = await load('pdfSheets')

test('range, handout slots and incomplete last sheet preserve source numbering', () => {
  assert.deepEqual(paperSheets(22, 22, 1), [[22]])
  assert.deepEqual(paperSheets(3, 7, 3), [[3, 4, 5], [6, 7]])
  assert.equal(paperSheets(1, 201, 2).length, 101)
  for (const range of [[0, 1, 1], [3, 2, 1], [1, 8.5, 1], [1, 3, 4], [1, 3, 0]]) {
    assert.deepEqual(paperSheets(...range), [])
  }
})

const fixture = async (width, count = 1) => {
  const source = await PDFDocument.create()
  const image = await source.embedPng('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFgAI/xcXHkgAAAABJRU5ErkJggg==')
  for (let i = 0; i < count; i++) {
    const page = source.addPage([width, 100])
    page.drawImage(image, { x: 50, y: 10, width: 12, height: 12 })
    page.drawText('sheet ' + width, { size: 10, y: 50 })
  }
  return source.save()
}
const job = () => ({
  title: 'Native PDF', signal: new AbortController().signal, token: 'test',
  sheets: [[3, 4], [5, 6], [7]], progress: () => {}, prepare: pages => Promise.resolve(pages.join(',')),
})

test('the real merger retries only a transiently failed sheet, shares images and preserves text resources', async () => {
  const attempts = []
  const { createNativePdf } = await load('nativePdf', async (url, request) => {
    assert.equal(url, '/api/local/pdf')
    assert.equal(request.headers['X-SlideStudio-Token'], 'test')
    attempts.push(request.body)
    if (attempts.length === 2) return new Response('', { status: 502 })
    return new Response(await fixture(100 + Number(request.body[0])))
  })
  const result = await createNativePdf(job())
  const restored = await PDFDocument.load(await result.arrayBuffer())
  assert.equal(restored.getTitle(), 'Native PDF')
  assert.deepEqual(attempts, ['3,4', '5,6', '5,6', '7'])
  assert.deepEqual(restored.getPages().map(page => page.getWidth()), [103, 105, 107])
  const images = restored.context.enumerateIndirectObjects().filter(([, obj]) =>
    obj instanceof PDFRawStream && obj.dict.get(PDFName.of('Subtype')) === PDFName.of('Image'))
  assert.equal(images.length, 1)
  for (const page of restored.getPages()) {
    const resources = page.node.Resources()
    assert.equal(resources.lookup(PDFName.of('Font')).keys().length, 1)
    const xobjects = resources.lookup(PDFName.of('XObject'))
    assert.equal(xobjects.get(xobjects.keys()[0]), images[0][0])
  }
})

test('cancellation and invalid sheet counts never produce partial output', async () => {
  const abort = new AbortController()
  let calls = 0
  const { createNativePdf } = await load('nativePdf', async () => {
    calls++
    return new Response(await fixture(100, 2))
  })
  await assert.rejects(createNativePdf(job()), /3、4.*页面尺寸/)
  assert.equal(calls, 1)
  await assert.rejects(createNativePdf({ ...job(), signal: abort.signal, prepare: () => abort.abort() }), { name: 'AbortError' })
  assert.equal(calls, 1)
})

test('invalid token is not retried and an unreadable item reports its original page', async () => {
  let calls = 0
  const { createNativePdf } = await load('nativePdf', () => {
    calls++
    return Response.json({ error: 'Invalid token' }, { status: 403 })
  })
  await assert.rejects(createNativePdf(job()), /3、4.*Invalid token/)
  assert.equal(calls, 1)
  await assert.rejects(createNativePdf({ ...job(), prepare: () => {
    throw new Error('第 4 页图片 2')
  } }), /第 4 页图片 2/)
  assert.equal(calls, 1)
})

test('element links target the exported slot and clip to the printed slide within the margins', async () => {
  const { createNativePdf } = await load('nativePdf', async () => new Response(await fixture(100)))
  const area = { page: 4, minX: -2, maxX: 12, minY: 3, maxY: 50 }
  const url = 'https://example.org/paper(1)?x=1&y=2'
  const links = [
    { ...area, target: 6 }, { ...area, target: 1 }, { ...area, target: 7 },
    { ...area, target: url }, { ...area, target: 'javascript:alert(1)' },
    { ...area, target: 'bad url' }, { ...area, minY: 41, target: url },
  ]
  const result = await createNativePdf({ ...job(), navigation: { width: 80, height: 40, margin: 10, perSheet: 2, links } })
  const [first, second, last] = (await PDFDocument.load(await result.arrayBuffer())).getPages()
  const annotations = first.node.Annots()
  assert.equal(annotations.size(), 3)
  const field = (index, key) => annotations.lookup(index).lookup(PDFName.of(key))
  assert.deepEqual(field(0, 'Rect').asArray().map(x => x.asNumber()), [10, 10, 22, 47])
  assert.equal(field(0, 'Dest').get(0), second.ref)
  assert.equal(field(0, 'Dest').get(3).asNumber(), 50)
  assert.equal(field(1, 'Dest').get(0), last.ref)
  assert.equal(field(1, 'Dest').get(3).asNumber(), 90)
  assert.equal(field(2, 'A').lookup(PDFName.of('URI')).decodeText(), url)
})
