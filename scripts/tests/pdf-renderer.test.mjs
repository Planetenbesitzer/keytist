/* eslint-env node, es2022 */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import http from 'node:http'
import test from 'node:test'
import { createLocalFilesHandler, sendJson } from '../local-files.mjs'
import { createPdfRenderer } from '../pdf-renderer.mjs'

const setup = async (t, renderer) => {
  const store = { token: 'local-test', authenticate: value => value === 'local-test' }
  const handler = createLocalFilesHandler(store, () => server.address().port, renderer)
  const server = http.createServer(async (req, res) => {
    try {
      await handler(req, res, new URL(req.url, 'http://localhost'))
    }
    catch (error) {
      req.resume()
      sendJson(res, error.status || 500, { code: error.code })
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.close()
    await renderer.close()
  })
  const base = `http://127.0.0.1:${server.address().port}/api/local/`
  const request = (headers = {}, body = '<body>Example</body>', signal) => fetch(base + 'pdf', {
    method: 'POST', body, signal, headers: { 'Content-Type': 'text/html', 'X-SlideStudio-Token': store.token, ...headers },
  })
  return { request, config: await (await fetch(base + 'config')).json() }
}

test('PDF is local, authenticated and optional; invalid requests never launch a renderer', async t => {
  let started = false
  const api = await setup(t, createPdfRenderer('fixture', () => {
    started = true
  }))
  assert.equal(api.config.pdfSupported, true)
  assert.equal((await api.request({ Origin: 'https://example.com' })).status, 403)
  assert.equal((await api.request({ 'X-SlideStudio-Token': 'wrong' })).status, 403)
  assert.equal((await api.request({ 'Content-Type': 'application/json' })).status, 400)
  assert.equal((await api.request({}, '')).status, 400)
  assert.equal(started, false)
  const fallback = await setup(t, createPdfRenderer(null))
  assert.equal(fallback.config.pdfSupported, false)
  assert.equal((await fallback.request()).status, 503)
})

test('Chrome is reused but every sheet is isolated and released, including failed jobs', async t => {
  let launched = 0, closed = 0, tabs = 0, releases = 0, fail = false
  const pages = []
  const api = await setup(t, createPdfRenderer('fixture', () => {
    launched++
    return {
      close: () => closed++,
      send(method, params) {
        if (method === 'Target.createTarget') {
          assert.equal(params.url, 'about:blank')
          return { targetId: String(++tabs) }
        }
        if (method === 'Target.attachToTarget') return { sessionId: params.targetId }
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'local' } } }
        if (method === 'Page.setDocumentContent') pages.push(params.html)
        if (method === 'Runtime.evaluate') return { result: { value: !fail } }
        if (method === 'Page.printToPDF') {
          assert.equal(params.preferCSSPageSize, true)
          assert.equal(params.printBackground, true)
          return { data: Buffer.from('%PDF-1.7').toString('base64') }
        }
        if (method === 'Target.closeTarget') releases++
        return {}
      },
    }
  }))
  for (const content of ['first', 'second']) {
    const res = await api.request({}, content)
    assert.equal(res.headers.get('content-type'), 'application/pdf')
    assert.equal(await res.text(), '%PDF-1.7')
  }
  assert.equal(launched, 1)
  assert.match(pages[0], /script-src 'none'.*first$/)
  assert.doesNotMatch(pages[1], /first/)
  assert.equal(tabs, 2)
  assert.equal(releases, tabs)
  fail = true
  assert.equal((await api.request()).status, 502)
  assert.equal(closed, 1)
  fail = false
  assert.equal((await api.request()).status, 200)
  assert.equal(launched, 2)
  assert.equal(releases, tabs)
})

test('immediate restart waits for teardown of a cancelled page and never opens two pages at once', { timeout: 6000 }, async t => {
  let started, release
  const first = new Promise(resolve => started = resolve)
  const teardown = new Promise(resolve => release = resolve)
  t.after(() => release())
  let launches = 0
  const renderer = createPdfRenderer('fixture', () => {
    launches++
    return {
      close: () => teardown,
      send(method) {
        if (method === 'Target.createTarget') {
          if (launches === 1) {
            started()
            return new Promise(() => {})
          }
          return { targetId: 'next' }
        }
        if (method === 'Target.attachToTarget') return { sessionId: 'test' }
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'next' } } }
        if (method === 'Runtime.evaluate') return { result: { value: true } }
        if (method === 'Page.printToPDF') return { data: Buffer.from('page').toString('base64') }
      },
    }
  })
  const api = await setup(t, renderer)
  const controller = new AbortController()
  const previous = api.request({}, 'first', controller.signal)
  await first
  controller.abort()
  await assert.rejects(previous, { name: 'AbortError' })
  const next = api.request()
  const extra = api.request()
  const firstResult = await Promise.race([next, extra])
  release()
  assert.equal(firstResult.status, 409)
  const accepted = (await Promise.all([next, extra])).find(response => response.status === 200)
  assert.equal(await accepted.text(), 'page')
  assert.equal(launches, 2)
})
