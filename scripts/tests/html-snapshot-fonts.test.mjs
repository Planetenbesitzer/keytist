/* eslint-env node, es2022 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { build } from 'esbuild'

const compiled = await build({ entryPoints: ['src/utils/htmlSnapshotFonts.ts'], absWorkingDir: fileURLToPath(new URL('../../', import.meta.url)), bundle: true, write: false, platform: 'node', format: 'esm' })
const { embedHtmlSnapshotExtraFonts } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`)
const face = (family, source) => ({ type: 5, style: { fontFamily: family }, cssText: `@font-face{font-family:${family};src:url("${source}");font-weight:400}` })
const element = (family = 'sans-serif', children = [], extra = {}) => ({
  localName: 'div', namespaceURI: 'http://www.w3.org/1999/xhtml', children,
  computed: { fontFamily: family, display: 'block' }, ...extra,
})
const svg = (family, children = []) => element(family, children, { localName: 'text', namespaceURI: 'http://www.w3.org/2000/svg' })
const fixture = (children, sheets = []) => {
  const root = element('sans-serif', children)
  root.ownerDocument = {
    baseURI: 'https://example.test/deck/index.html', styleSheets: sheets,
    defaultView: { getComputedStyle: node => node.computed, matchMedia: value => ({ matches: value !== 'print' }), CSS: { supports: value => value !== '(unsupported: true)' } },
  }
  return root
}

test('SVG-only and quoted-comma font families retain their embedded font faces', async () => {
  const regular = face('HtmlOnly', 'data:font/woff2;base64,AAAA')
  const math = face('"Math, Special"', 'data:font/woff2;base64,AQID')
  const hidden = svg('HiddenFont'); hidden.computed.display = 'none'
  const root = fixture([element('HtmlOnly'), svg('"Math, Special", serif'), hidden], [{ cssRules: [regular, math, face('HiddenFont', 'data:font/woff2;base64,AA==')] }])
  const css = await embedHtmlSnapshotExtraFonts(root)
  assert.match(css, /Math, Special/)
  assert.match(css, /data:font\/woff2;base64,AQID/)
  assert.doesNotMatch(css, /HtmlOnly|HiddenFont/)
})

test('open shadow trees include adopted and local stylesheets without changing the live tree', async () => {
  const adopted = { cssRules: [face('ShadowFont', 'data:font/woff2;base64,AQID')] }
  const local = { cssRules: [face('LocalFont', 'data:font/woff2;base64,BAUG')] }
  const host = element()
  host.shadowRoot = { adoptedStyleSheets: [adopted], children: [element('ShadowFont'), svg('LocalFont')], querySelectorAll: () => [{ sheet: local }] }
  const root = fixture([host])
  const before = JSON.stringify(root)
  const css = await embedHtmlSnapshotExtraFonts(root)
  assert.match(css, /ShadowFont/)
  assert.match(css, /LocalFont/)
  assert.equal(JSON.stringify(root), before)
})

test('active nested and imported rules resolve font URLs against their own stylesheet and deduplicate fetches', async t => {
  const previousFetch = globalThis.fetch, calls = []
  globalThis.fetch = (url, options) => {
    calls.push(url)
    assert.equal(options.signal instanceof AbortSignal, true)
    return Promise.resolve(new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'font/woff2' } }))
  }
  t.after(() => {
    globalThis.fetch = previousFetch
  })
  const imported = { href: 'https://example.test/fonts/fonts.css', cssRules: [face('SvgFont', './font.woff2')] }
  const root = fixture([svg('SvgFont')], [{ cssRules: [
    { type: 3, styleSheet: imported },
    { type: 4, conditionText: 'screen', cssRules: [face('SvgFont', 'https://example.test/fonts/font.woff2')] },
    { type: 4, conditionText: 'print', cssRules: [face('SvgFont', 'bad-print.woff2')] },
    { type: 12, conditionText: '(unsupported: true)', cssRules: [face('SvgFont', 'bad-supports.woff2')] },
  ] }])
  const css = await embedHtmlSnapshotExtraFonts(root)
  assert.deepEqual(calls, ['https://example.test/fonts/font.woff2'])
  assert.equal((css.match(/data:font\/woff2;base64,AQID/g) || []).length, 2)
  assert.doesNotMatch(css, /https?:|bad-print|bad-supports/)
})

test('inaccessible font CSS and failed or empty font responses fail explicitly', async t => {
  const locked = { get cssRules() {
    throw new Error('SecurityError')
  } }
  await assert.rejects(embedHtmlSnapshotExtraFonts(fixture([svg('SvgFont')], [locked])), /字体样式无法读取/)
  const previousFetch = globalThis.fetch
  t.after(() => {
    globalThis.fetch = previousFetch
  })
  const root = fixture([svg('SvgFont')], [{ cssRules: [face('SvgFont', './font.woff2')] }])
  for (const response of [new Response('', { status: 404 }), new Response(new Uint8Array())]) {
    globalThis.fetch = () => Promise.resolve(response)
    await assert.rejects(embedHtmlSnapshotExtraFonts(root), /字体素材.*无法|字体素材为空/)
  }
})

test('font downloads have a finite deadline and reject oversized streaming data', async t => {
  const previousFetch = globalThis.fetch, previousSetTimeout = globalThis.setTimeout
  t.after(() => {
    globalThis.fetch = previousFetch; globalThis.setTimeout = previousSetTimeout
  })
  const root = fixture([svg('SvgFont')], [{ cssRules: [face('SvgFont', './font.woff2')] }])
  globalThis.setTimeout = (callback, delay) => {
    assert.equal(delay, 15000)
    return previousSetTimeout(callback, 1)
  }
  globalThis.fetch = (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
  await assert.rejects(embedHtmlSnapshotExtraFonts(root), /读取超时/)
  globalThis.setTimeout = previousSetTimeout
  globalThis.fetch = () => Promise.resolve(new Response(new ReadableStream({ start(controller) {
    const chunk = new Uint8Array(1024 * 1024)
    for (let index = 0; index < 65; index++) controller.enqueue(chunk)
    controller.close()
  } })))
  await assert.rejects(embedHtmlSnapshotExtraFonts(root), /超过 64 MiB/)
})

test('the helper is independently serializable for opaque-origin previews', async () => {
  const standalone = new Function(`return (${embedHtmlSnapshotExtraFonts.toString()})`)()
  const root = fixture([svg('SvgFont')], [{ cssRules: [face('SvgFont', 'data:font/woff2;base64,AQID')] }])
  assert.equal(await standalone(root), await embedHtmlSnapshotExtraFonts(root))
})

test('the actual injected PDF bridge hands SVG-only font data to its renderer', async t => {
  const require = createRequire(import.meta.url)
  const bridge = await build({
    entryPoints: ['src/utils/htmlPdfSnapshot.ts'], absWorkingDir: fileURLToPath(new URL('../../', import.meta.url)), bundle: true, write: false, platform: 'node', format: 'esm',
    plugins: [{ name: 'raw-font-test-library', setup(builder) {
      builder.onResolve({ filter: /html-to-image\/dist\/html-to-image\.js\?raw$/ }, () => ({ path: require.resolve('html-to-image/dist/html-to-image.js'), namespace: 'raw-library' }))
      builder.onLoad({ filter: /.*/, namespace: 'raw-library' }, async args => ({ contents: `export default ${JSON.stringify(await readFile(args.path, 'utf8'))}`, loader: 'js' }))
    } }],
  })
  const { buildHtmlPdfSnapshotSource } = await import(`data:text/javascript;base64,${Buffer.from(bridge.outputFiles[0].text).toString('base64')}`)
  let injected = ''
  const previousParser = globalThis.DOMParser
  globalThis.DOMParser = class {
    parseFromString() {
      return { createElement: () => ({ textContent: '' }), head: { appendChild: script => {
        injected = script.textContent
      } }, documentElement: { outerHTML: '<html/>' } }
    }
  }
  t.after(() => {
    if (previousParser === undefined) delete globalThis.DOMParser
    else globalThis.DOMParser = previousParser
  })
  buildHtmlPdfSnapshotSource('<svg><text>Scientific label</text></svg>', 'font-test')
  class Element {
    constructor(name, family, children = []) {
      this.localName = name; this.fontFamily = family; this.children = children
      this.namespaceURI = name === 'text' ? 'http://www.w3.org/2000/svg' : 'http://www.w3.org/1999/xhtml'
    }
    querySelectorAll() {
      return this.children
    }
  }
  const child = new Element('text', 'SvgOnlyFont'), root = new Element('html', 'sans-serif', [child])
  child.parentElement = root
  const listeners = [], replies = [], receivedFonts = []
  const context = {
    parent: { postMessage: data => replies.push(data) }, addEventListener: (_name, callback) => listeners.push(callback),
    document: { documentElement: root, fonts: { ready: Promise.resolve() }, querySelectorAll: () => [], styleSheets: [{ cssRules: [face('SvgOnlyFont', 'data:font/woff2;base64,AQID')] }] },
    getComputedStyle: node => ({ display: 'block', fontFamily: node.fontFamily, getPropertyValue: name => name === 'font-family' ? node.fontFamily : '' }),
    requestAnimationFrame: callback => callback(), setTimeout, clearTimeout, AbortController,
    innerWidth: 1, innerHeight: 1, Element,
    HTMLIFrameElement: class {}, HTMLObjectElement: class {}, HTMLEmbedElement: class {}, HTMLCanvasElement: class {}, HTMLImageElement: class {}, SVGImageElement: class {},
  }
  context.window = context
  root.ownerDocument = context.document; child.ownerDocument = context.document
  Object.assign(context.document, { defaultView: context, URL: 'about:srcdoc', baseURI: 'about:srcdoc' })
  let library
  Object.defineProperty(context, 'htmlToImage', { configurable: true, set: value => {
    library = value
  }, get: () => library && new Proxy(library, { get(target, key) {
    if (key === 'getFontEmbedCSS') return () => Promise.resolve('')
    if (key === 'toSvg') {
      return (_node, options) => {
        receivedFonts.push(options.fontEmbedCSS)
        return Promise.reject(new Error('Stop after font handoff'))
      }
    }
    return target[key]
  } }) })
  vm.runInNewContext(injected, context)
  await listeners[0]({ source: context.parent, data: { type: 'keytist:html-pdf-snapshot:request', token: 'font-test', requestId: 'svg-font', width: 1, height: 1, pixelRatio: 1 } })
  assert.equal(receivedFonts.length, 1)
  assert.match(receivedFonts[0], /SvgOnlyFont/)
  assert.match(receivedFonts[0], /data:font\/woff2;base64,AQID/)
  assert.equal(typeof replies[0].error, 'string')
})
