/* eslint-env node, es2022 */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { constants, accessSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { LocalFileError, MAX_FILE_BYTES, readBody } from './local-files.mjs'

export function findBrowser() {
  const mac = ['Google Chrome', 'Chromium', 'Microsoft Edge'].flatMap(name =>
    ['/Applications', join(homedir(), 'Applications')].map(dir => join(dir, name + '.app', 'Contents/MacOS', name)))
  const windows = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]
    .filter(Boolean).flatMap(dir => [join(dir, 'Google/Chrome/Application/chrome.exe'), join(dir, 'Microsoft/Edge/Application/msedge.exe')])
  const linux = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium']
  return (process.platform === 'darwin' ? mac : process.platform === 'win32' ? windows : linux).find(file => {
    try {
      accessSync(file, constants.X_OK); return true
    }
    catch {
      return false
    }
  })
}

// The installed runtime has no node_modules. Use Chromium's private pipe, with
// no listening debug port, no shell and no connection to the user's browser.
async function launch(executable) {
  const directory = await mkdtemp(join(tmpdir(), 'keytist-pdf-'))
  const child = spawn(executable, [
    '--headless', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-sync', '--disable-background-networking', '--disable-component-update',
    '--remote-debugging-pipe', '--user-data-dir=' + directory, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true })
  let id = 0, buffer = '', stopped = false
  const requests = new Map()
  const failed = () => {
    stopped = true
    for (const task of requests.values()) task.reject(new Error('PDF renderer closed'))
    requests.clear()
  }
  child.on('error', failed)
  child.stdio[3].on('error', failed)
  child.stdio[4].on('error', failed)
  const closed = new Promise(resolve => child.once('close', () => {
    failed()
    rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => {}).finally(resolve)
  }))
  child.stdio[4].setEncoding('utf8')
  child.stdio[4].on('data', data => {
    const messages = (buffer + data).split('\0')
    buffer = messages.pop()
    for (const raw of messages) {
      let result
      try {
        result = JSON.parse(raw)
      }
      catch {
        failed(); return
      }
      const task = requests.get(result.id)
      if (!task) continue
      requests.delete(result.id)
      if (result.error) task.reject(new Error('PDF command failed'))
      else task.resolve(result.result)
    }
  })
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (stopped) return reject(new Error('PDF renderer unavailable'))
    requests.set(++id, { resolve, reject })
    child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0')
  })
  const close = () => {
    if (!stopped) send('Browser.close').catch(() => {})
    const kill = setTimeout(() => child.kill('SIGKILL'), 3000)
    return closed.finally(() => clearTimeout(kill))
  }
  return { send, close }
}

// No URL, JavaScript, browser flags or destination paths are accepted. The
// editor has already embedded all assets in this one static print sheet.
const policy = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'"
async function renderSheet(browser, markup) {
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' })
  try {
    const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true })
    const command = (method, params) => browser.send(method, params, sessionId)
    await command('Network.enable')
    await command('Network.setBlockedURLs', { urls: ['http://*', 'https://*', 'file://*', 'ftp://*'] })
    await command('Emulation.setEmulatedMedia', { media: 'print' })
    const { frameTree } = await command('Page.getFrameTree')
    await command('Page.setDocumentContent', {
      frameId: frameTree.frame.id,
      html: `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">${markup}`,
    })
    const ready = await command('Runtime.evaluate', {
      expression: `(async () => {
        void document.body.offsetHeight
        await document.fonts.ready
        for (const img of document.images) {
          if (!img.complete) await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject })
          if (!img.naturalWidth || !img.naturalHeight) return false
        }
        return !Array.from(document.fonts).some(font => font.status === 'error')
      })()`,
      awaitPromise: true, returnByValue: true,
    })
    if (ready.result.value !== true) throw new Error('Incomplete print assets')
    const { data } = await command('Page.printToPDF', {
      printBackground: true, preferCSSPageSize: true, displayHeaderFooter: false,
      marginTop: 0, marginRight: 0, marginBottom: 0, marginLeft: 0,
      generateTaggedPDF: false,
    })
    return Buffer.from(data, 'base64')
  }
  finally {
    await browser.send('Target.closeTarget', { targetId })
  }
}

export function createPdfRenderer(executable = findBrowser(), start = launch) {
  let browser, idle
  const close = async () => {
    clearTimeout(idle)
    const previous = browser
    browser = undefined
    if (previous) await previous.close()
  }
  const render = async (req, res) => {
    if (!executable) throw new LocalFileError(503, '未找到 Chrome，请使用打印。', 'NO_CHROME')
    if (req.headers['content-type']?.split(';')[0] !== 'text/html') throw new LocalFileError(400, '无效的打印页面。', 'INVALID_PAGE')
    clearTimeout(idle)
    const controller = new AbortController()
    const cancel = () => controller.abort()
    res.once('close', cancel)
    const timer = setTimeout(cancel, 60000)
    try {
      const body = await readBody(req, MAX_FILE_BYTES)
      if (!body.length) throw new LocalFileError(400, '无效的打印页面。', 'INVALID_PAGE')
      controller.signal.throwIfAborted()
      browser ||= await start(executable)
      controller.signal.throwIfAborted()
      const bytes = await Promise.race([
        renderSheet(browser, body.toString('utf8')),
        once(controller.signal, 'abort').then(() => {
          throw new Error('Cancelled')
        }),
      ])
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': bytes.length, 'Cache-Control': 'no-store' })
      res.end(bytes)
      // Adjacent sheets reuse Chrome, but never a page or its decoded images.
      idle = setTimeout(() => close(), 12000)
      idle.unref()
    }
    catch (error) {
      await close()
      if (error instanceof LocalFileError) throw error
      throw new LocalFileError(502, '本机 PDF 页面渲染失败。', 'PDF_RENDER_FAILED')
    }
    finally {
      clearTimeout(timer)
      res.off('close', cancel)
    }
  }
  // A cancelled browser request returns before Chrome has released its tab.
  // Allow one successor to wait for teardown without buffering its upload.
  let tail = Promise.resolve()
  let queued = 0
  const handle = async (req, res) => {
    if (queued >= 2) throw new LocalFileError(409, '正在导出另一份 PDF。', 'PDF_BUSY')
    queued++
    const result = tail.then(() => {
      if (!res.destroyed && !req.aborted) return render(req, res)
    })
    tail = result.catch(() => {})
    try {
      await result
    }
    finally {
      queued--
    }
  }
  return { supported: !!executable, handle, close }
}
