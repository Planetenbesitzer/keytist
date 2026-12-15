/* eslint-env node, es2020 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { build } from 'esbuild'
import ts from 'typescript'
import tinycolor from 'tinycolor2'
import PptxGenJS from 'pptxgenjs'
import JSZip from 'jszip'

const root = fileURLToPath(new URL('../../', import.meta.url))
const loadUtility = async relative => {
  const bundled = await build({ entryPoints: [path.join(root, relative)], bundle: true, write: false, platform: 'node', format: 'cjs' })
  const module = { exports: {} }
  new Function('require', 'module', 'exports', bundled.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports)
  return module.exports
}
const { prepareStaticPptxSlides, getPptxHtmlOmissions } = await loadUtility('src/utils/pptxStaticSlides.ts')
const { toAST } = await loadUtility('src/utils/htmlParser/index.ts')
const { decodeTextEntities, preserveTextLines, pptxFontFace } = await loadUtility('src/utils/pptxText.ts')
const { toPoints } = await loadUtility('src/utils/svgPathParser.ts')
const { getAudioExtension } = await loadUtility('src/utils/nativeAudio.ts')
const { getVideoExtension } = await loadUtility('src/utils/nativeVideo.ts')
const { embedMediaSources } = await loadUtility('src/utils/nativeMedia.ts')
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aT5kAAAAASUVORK5CYII='
const text = (id, content, extra = {}) => ({
  id, type: 'text', left: 40, top: 30, width: 400, height: 60, rotate: 0,
  content: `<p>${content}</p>`, defaultFontName: 'Arial', defaultColor: '#234e63', ...extra,
})
const html = { source: '<!doctype html><script>throw Error("DO_NOT_EXECUTE_OR_EXPORT")</script><p>WEB_ONLY_CONTENT</p>', width: 1000, height: 563 }
const deepFreeze = value => {
  Object.freeze(value)
  for (const item of Object.values(value)) if (item && typeof item === 'object' && !Object.isFrozen(item)) deepFreeze(item)
  return value
}

test('raster PPTX snapshot drops only embedded HTML without changing native content or source document', () => {
  const slides = deepFreeze([
    { id: 'native', elements: [text('one', 'Native slide')], background: { type: 'solid', color: '#f0f0f0' } },
    { id: 'mixed', html, elements: [text('overlay', 'Native overlay')], remark: '<p>Speaker notes</p>' },
    { id: 'web-only', html, elements: [] },
  ])
  const before = JSON.stringify(slides)
  const rendered = prepareStaticPptxSlides(slides)
  assert.deepEqual(rendered.map(slide => slide.id), ['native', 'mixed', 'web-only'])
  assert.equal(rendered.some(slide => Object.hasOwn(slide, 'html')), false)
  for (const [index, slide] of rendered.entries()) {
    assert.equal(slide.elements, slides[index].elements)
    assert.equal(slide.background, slides[index].background)
    assert.equal(slide.remark, slides[index].remark)
  }
  assert.equal(JSON.stringify(slides), before)
})

test('PPTX omission notice counts only the selected webpages and identifies blank placeholders with page numbers', () => {
  const slides = [
    { id: 'mixed', html, elements: [text('overlay', 'Keep me')] },
    { id: 'empty', html, elements: [] },
    { id: 'numbered', html, elements: [text('number', '3', { autoPageNumber: { start: 1, format: 'number', hideOnFirst: true, hidden: false } })] },
    { id: 'native', elements: [] },
  ]
  assert.deepEqual(getPptxHtmlOmissions(slides), { embeddedPageCount: 3, webOnlyPageCount: 2 })
  assert.deepEqual(getPptxHtmlOmissions([slides[0]]), { embeddedPageCount: 1, webOnlyPageCount: 0 })
  assert.deepEqual(getPptxHtmlOmissions([slides[3]]), { embeddedPageCount: 0, webOnlyPageCount: 0 })
})

const createPptxWriter = async (width = 1000) => {
  const source = await fs.readFile(path.join(root, 'src/hooks/useExport.ts'), 'utf8')
  const ast = ts.createSourceFile('useExport.ts', source, ts.ScriptTarget.Latest, true)
  const variable = name => {
    let declaration
    const visit = node => {
      if (ts.isVariableDeclaration(node) && node.name.getText(ast) === name) declaration = node
      ts.forEachChild(node, visit)
    }
    visit(ast)
    assert.ok(declaration, `Missing production export helper ${name}`)
    return `const ${declaration.getText(ast)};`
  }
  const moduleSource = `
    const viewportSize = { value: ${width} }, viewportRatio = { value: 0.5625 };
    const ratioPx2Inch = { value: viewportSize.value / 10 }, ratioPx2Pt = { value: ratioPx2Inch.value / 72 }, defaultFontSize = 16;
    ${['setPPTXLayout', 'formatColor', 'formatHTML', 'formatPoints', 'isBase64Image', 'isSVGImage', 'buildPPTX'].map(variable).join('\n')}
    return buildPPTX;
  `
  const compiled = ts.transpileModule(moduleSource, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const imageSources = []
  const writer = new Function('pptxgen', 'tinycolor', 'toAST', 'toPoints', 'getAudioExtension', 'getVideoExtension', 'embedMediaSources', 'decodeTextEntities', 'preserveTextLines', 'pptxFontFace', 'preparePptxImageSource', 'preparePptxImageShadow', 'preparePptxInlineMathText', compiled)(
    PptxGenJS, tinycolor, toAST, toPoints, getAudioExtension, getVideoExtension, embedMediaSources, decodeTextEntities, preserveTextLines, pptxFontFace,
    source => {
      imageSources.push(source); return Promise.resolve(source)
    },
    () => Promise.resolve(null),
    element => Promise.resolve(element.id === 'equation' ? { dataUrl: png, left: 40, top: 130, width: 150, height: 50, rotate: 0 } : null),
  )
  return { writer, imageSources }
}

test('PPTX preserves crop percentages and visible bounds independently of the canvas width', async () => {
  for (const width of [800, 1000, 1280, 1600, 1920]) {
    const { writer } = await createPptxWriter(width)
    const element = { id: 'image', type: 'image', left: width / 8, top: width / 16, width: width / 4, height: width / 8, rotate: 0, src: png }
    const slides = deepFreeze([{ id: 'test', elements: [
      { ...element, clip: { range: [[20, 10], [80, 90]], shape: 'rect' } },
      { ...element, id: 'full', clip: { range: [[0, 0], [100, 100]], shape: 'rect' } },
      { ...element, id: 'strip', clip: { range: [[45, 85], [46, 86]], shape: 'rect' } },
    ] }])
    const pptx = await writer(slides, false, true)
    const zip = await JSZip.loadAsync(await pptx.write({ outputType: 'nodebuffer' }))
    const page = await zip.file('ppt/slides/slide1.xml').async('string')
    assert.match(page, /<a:srcRect l="20000" r="20000" t="10000" b="10000"/)
    assert.match(page, /<a:srcRect l="0" r="0" t="0" b="0"/)
    assert.match(page, /<a:srcRect l="45000" r="54000" t="85000" b="14000"/)
    assert.equal((page.match(/<a:off x="1143000" y="571500"\/>\s*<a:ext cx="2286000" cy="1143000"\/>/g) || []).length, 3)
  }
})

test('PPTX exports the installed family name for each bundled typeface', async () => {
  const { fonts } = JSON.parse(await fs.readFile(path.join(root, 'src/configs/bundledFontMetadata.json'), 'utf8'))
  for (const { key, family } of fonts) assert.equal(pptxFontFace(key), family)
})

test('PPTX keeps measured wraps across styled runs separate from paragraph breaks', async () => {
  // The first run wraps internally, then the bold span begins on its own line.
  const tops = [[0, 0, 0, 20, 20], [40, 40], [60]]
  let top, removed = false
  const previous = globalThis.document
  globalThis.document = {
    fonts: { ready: Promise.resolve() },
    body: { appendChild() {} },
    createElement: () => ({ style: {}, appendChild() {}, setAttribute() {}, remove() {
      removed = true
    } }),
    createTextNode: data => ({ data, length: data.length, tops: tops.shift() }),
    createRange: () => ({
      setStart(node, offset) {
        top = node.tops[offset]
      },
      setEnd() {},
      getBoundingClientRect: () => ({ top, bottom: top + 16, height: 16 }),
    }),
  }
  try {
    const box = { w: 2, fontSize: 12, lineSpacingMultiple: 1 }
    const runs = await preserveTextLines([
      { text: 'abcde', options: {} }, { text: 'fg', options: { bold: true, breakLine: true } }, { text: 'h', options: {} },
    ], box, 2)
    assert.deepEqual(runs.map(run => run.text), ['abc', 'de', 'fg', 'h'])
    assert.deepEqual(runs.map(run => run.options.softBreakBefore), [false, true, true, false])
    assert.equal(runs[2].options.bold, true)
    assert.equal(runs[2].options.breakLine, true)
    assert.equal(box.wrap, false)
    assert.equal(removed, true)
  }
  finally {
    if (previous === undefined) delete globalThis.document
    else globalThis.document = previous
  }
})

test('editable PPTX text keeps valid font names, fractional sizes, line height and fixed frames', async () => {
  const { writer } = await createPptxWriter(1600)
  const slides = deepFreeze([{ id: 'test', elements: [
    text('label', '<span style="font-family:&quot;Times New Roman&quot;,serif;font-size:62.5px;font-weight:600;">A &amp; B</span>'),
    text('other', 'More', { defaultFontName: 'A & B, sans-serif' }),
  ] }])
  const pptx = await writer(slides, false, true)
  const zip = await JSZip.loadAsync(await pptx.write({ outputType: 'nodebuffer' }))
  const page = await zip.file('ppt/slides/slide1.xml').async('string')
  assert.match(page, /typeface="Times New Roman"/)
  assert.match(page, /typeface="A &amp; B"/)
  assert.match(page, /sz="2813" b="1"/)
  assert.match(page, /<a:spcPts val="4219"/)
  assert.match(page, /<a:t>A &amp; B<\/a:t>/)
  assert.doesNotMatch(page, /<a:spAutoFit|&quot"|sans-serif/)
})

test('production PPTX writer keeps mixed-page native text, pictures, equations, shapes and blank page order', async () => {
  const { writer, imageSources } = await createPptxWriter()
  const slides = deepFreeze([
    { id: 'cover', elements: [text('cover-text', 'COVER')] },
    { id: 'mixed', html, background: { type: 'solid', color: '#aabbcc' }, elements: [
      text('overlay', 'NATIVE_OVERLAY'), text('equation', 'Formula raster fixture'),
      { id: 'image', type: 'image', left: 500, top: 40, width: 100, height: 100, rotate: 0, src: png },
      { id: 'shape', type: 'shape', left: 700, top: 40, width: 100, height: 100, rotate: 0, viewBox: [100, 100], path: 'M 0 0 L 100 0 L 100 100 L 0 100 Z', fill: '#ff0000' },
    ] },
    { id: 'blank-web', html, background: { type: 'solid', color: '#112233' }, elements: [] },
    { id: 'last', elements: [text('last-text', 'LAST_PAGE'), text('number', '4', { autoPageNumber: { hidden: false } })] },
  ])
  const before = JSON.stringify(slides)
  const pptx = await writer(slides, false, true)
  const zip = await JSZip.loadAsync(await pptx.write({ outputType: 'nodebuffer' }))
  const pagePaths = Object.keys(zip.files).filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name))
  assert.equal(pagePaths.length, 4)
  const pages = await Promise.all([1, 2, 3, 4].map(index => zip.file(`ppt/slides/slide${index}.xml`).async('string')))
  assert.match(pages[0], /<a:t>COVER<\/a:t>/)
  assert.match(pages[1], /<a:t>NATIVE_OVERLAY<\/a:t>/)
  assert.equal((pages[1].match(/<p:pic>/g) || []).length, 2, 'native image and rendered inline equation remain')
  assert.match(pages[1], /<a:custGeom>/)
  assert.match(pages[1], /aabbcc/i)
  assert.equal(pages[2].includes('<p:pic>'), false)
  assert.equal(pages[2].includes('<a:t>'), false)
  assert.match(pages[2], /112233/)
  assert.match(pages[3], /<a:t>LAST_PAGE<\/a:t>/)
  assert.match(pages[3], /<a:t>4<\/a:t>/)
  for (const page of pages) assert.equal(/WEB_ONLY_CONTENT|DO_NOT_EXECUTE_OR_EXPORT/.test(page), false)
  assert.deepEqual(imageSources, [png])
  assert.equal(JSON.stringify(slides), before)
})

test('production PPTX writer embeds WAV bytes without an ext field and excludes them when ignoreMedia is set', async () => {
  // A short, valid mono PCM WAV; no file or live presentation is needed.
  const wav = Buffer.alloc(44 + 16)
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28)
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(16, 40)
  for (let index = 0; index < 8; index++) wav.writeInt16LE(index % 2 ? -1000 : 1000, 44 + index * 2)
  const slides = deepFreeze([{ id: 'audio-slide', elements: [
    text('caption', 'AUDIO_SLIDE'),
    { id: 'sound', type: 'audio', left: 50, top: 100, width: 80, height: 80, rotate: 0, src: `data:audio/wav;base64,${wav.toString('base64')}`, autoplay: false, loop: false },
  ] }])
  const before = JSON.stringify(slides)
  const { writer } = await createPptxWriter()
  for (const ignoreMedia of [false, true]) {
    const pptx = await writer(slides, false, ignoreMedia)
    const zip = await JSZip.loadAsync(await pptx.write({ outputType: 'nodebuffer' }))
    const sounds = Object.keys(zip.files).filter(name => /^ppt\/media\/.*\.wav$/.test(name))
    assert.equal(sounds.length, ignoreMedia ? 0 : 1)
    const page = await zip.file('ppt/slides/slide1.xml').async('string')
    assert.match(page, /<a:t>AUDIO_SLIDE<\/a:t>/)
    assert.equal(page.includes('<p14:media '), !ignoreMedia)
    const relationships = await zip.file('ppt/slides/_rels/slide1.xml.rels').async('string')
    assert.equal(relationships.includes('/relationships/audio'), !ignoreMedia)
    if (!ignoreMedia) {
      assert.ok(relationships.includes(`Target="../media/${path.basename(sounds[0])}"`))
      assert.deepEqual(await zip.file(sounds[0]).async('nodebuffer'), wav)
    }
  }
  assert.equal(JSON.stringify(slides), before)
})

test('production PPTX writer embeds legacy video bytes and leaves the source slides unchanged', async () => {
  const bytes = Buffer.from('MP4 media byte preservation fixture')
  const url = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }))
  const slides = deepFreeze([{ id: 'video-slide', elements: [
    { id: 'movie', type: 'video', left: 50, top: 100, width: 200, height: 100, rotate: 0, src: url, autoplay: false },
  ] }])
  const { writer } = await createPptxWriter()
  try {
    const pptx = await writer(slides, false, false)
    URL.revokeObjectURL(url)
    const zip = await JSZip.loadAsync(await pptx.write({ outputType: 'nodebuffer' }))
    const movies = Object.keys(zip.files).filter(name => /^ppt\/media\/.*\.mp4$/.test(name))
    assert.equal(movies.length, 1)
    assert.deepEqual(await zip.file(movies[0]).async('nodebuffer'), bytes)
    assert.equal(slides[0].elements[0].src, url)
    await assert.rejects(writer(slides, false, false), /视频临时地址已失效/)
    await writer(slides, false, true)
  }
  finally {
    URL.revokeObjectURL(url)
  }
})

test('partial PPTX uses selected slide positions and escapes query strings exactly once', async () => {
  const { writer } = await createPptxWriter(1600)
  const image = { type: 'image', left: 0, top: 0, width: 40, height: 40, rotate: 0, src: png }
  const slides = deepFreeze([
    { id: 'second', elements: [{ ...image, id: 'next', link: { type: 'slide', target: 'fourth' } }] },
    { id: 'third', elements: [{ ...image, id: 'outside', link: { type: 'slide', target: 'first' } }] },
    { id: 'fourth', elements: [{ ...image, id: 'web', link: { type: 'web', target: 'https://example.org/?a=1&b=2' } }] },
  ])
  const pptx = await writer(slides, false, true, [2, 3, 4])
  const zip = await JSZip.loadAsync(await pptx.write({ outputType: 'nodebuffer' }))
  const rels = n => zip.file(`ppt/slides/_rels/slide${n}.xml.rels`).async('string')
  assert.match(await rels(1), /Target="slide3.xml"/)
  assert.doesNotMatch(await rels(2), /Target="slide\d+\.xml"/)
  assert.match(await rels(3), /Target="https:\/\/example.org\/\?a=1&amp;b=2"/)
})
