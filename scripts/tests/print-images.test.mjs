/* eslint-env node, es2022 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const source = await readFile(new URL('../../src/utils/print.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source + '\nexport { preparePrintImages }', {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText

// Substitute only the SVG rasterizer. The print frame owns the images and
// throws exceptions from a different realm than the editor.
const fixture = (createImageBitmap, render) => {
  const exports = {}
  const imports = {
    '@/utils/localFonts': {},
    '@/utils/pptxImage': { normalizeSvgForPptx: value => value, wrapSvgViewport: value => value },
    '@/i18n': { t: (text, values) => text.replace(/\{(\w+)\}/g, (_, key) => values[key]) },
  }
  class DOMParser {
    parseFromString() {
      return { documentElement: { setAttribute() {} } }
    }
  }
  class XMLSerializer {
    serializeToString() {
      return '<svg/>'
    }
  }
  new Function('require', 'exports', 'createImageBitmap', 'DOMParser', 'XMLSerializer', compiled)(
    name => imports[name], exports, createImageBitmap, DOMParser, XMLSerializer,
  )
  return images => {
    const slide = { dataset: { printPage: '22' }, querySelectorAll: () => images }
    for (const image of images) image.closest = () => slide
    return exports.preparePrintImages({
      images,
      defaultView: { getComputedStyle: () => ({ width: '100px', height: '50px' }) },
      createElement: tag => tag === 'img' ? image() : { getContext: () => ({ drawImage() {} }), toDataURL: render },
    })
  }
}

const image = () => ({
  src: 'data:image/png;base64,AAAA', complete: true, naturalWidth: 100, naturalHeight: 50,
  decode: () => Promise.resolve(), removeAttribute() {},
})
const encodingError = runInNewContext("new Error('The source image cannot be decoded.')")

test('print prepares one SVG at a time and waits for each replacement PNG to load before decoding', async () => {
  const events = []
  const prepare = fixture(undefined, () => {
    events.push('convert')
    return 'data:image/png;base64,BBBB'
  })
  const images = [image(), image(), image()]
  for (const item of images.slice(1)) {
    let src = 'data:image/svg+xml;base64,PHN2Zy8+'
    Object.defineProperty(item, 'src', {
      get: () => src,
      set(value) {
        src = value
        item.complete = false
      },
    })
    item.addEventListener = (event, notify) => {
      if (event !== 'load') return
      setImmediate(() => {
        item.complete = true
        events.push('load')
        notify()
      })
    }
    item.decode = () => {
      assert.ok(item.complete)
      if (src.startsWith('data:image/png')) events.push('decode')
      return Promise.resolve()
    }
  }
  await prepare(images)
  assert.deepEqual(events, ['convert', 'load', 'decode', 'convert', 'load', 'decode'])
  assert.equal(images[0].src, 'data:image/png;base64,AAAA')
})

test('print accepts a failed decode only after verifying the bitmap and releasing it', async () => {
  let released = 0
  const prepare = fixture(() => Promise.resolve({ close() {
    released++
  } }))
  await prepare([{ ...image(), decode: () => Promise.reject(encodingError) }])
  assert.equal(released, 1)
})

test('a damaged print image stops export and identifies the original page even for a single slide', async () => {
  const prepare = fixture(() => Promise.reject(encodingError))
  for (const bad of [{ naturalWidth: 0 }, { decode: () => Promise.reject(encodingError) }]) {
    await assert.rejects(prepare([image(), { ...image(), ...bad }]), /第 22 页图片 2：图片载入失败/)
  }
})
