/* eslint-env node */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'

test('a static stream read failure leaves the server and JSON saves available', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'keytist-stream-test-'))
  let child = null
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'close')
      child.kill('SIGTERM')
      await closed
    }
    await fs.rm(directory, { recursive: true, force: true })
  })
  await fs.mkdir(path.join(directory, 'scripts'))
  await fs.mkdir(path.join(directory, 'dist'))
  for (const name of ['serve.mjs', 'pdf-renderer.mjs', 'local-files.mjs']) await fs.copyFile(new URL(`../${name}`, import.meta.url), path.join(directory, 'scripts', name))
  await fs.writeFile(path.join(directory, 'scripts/font-catalog.mjs'), 'export const generateLocalFontCatalog = async () => ({ warnings: [] })')
  await fs.writeFile(path.join(directory, 'dist/index.html'), '<title>Keytist</title>')
  await fs.writeFile(path.join(directory, 'dist/unreadable.dat'), 'stat succeeds')
  await fs.writeFile(path.join(directory, 'dist/interrupted.dat'), 'stat succeeds')
  const preload = path.join(directory, 'inject-read-failure.mjs')
  await fs.writeFile(preload, `import fs from 'node:fs'; import { Readable } from 'node:stream';
const original = fs.createReadStream;
fs.createReadStream = (filename, ...args) => {
  if (!/(?:unreadable|interrupted)\\.dat$/.test(String(filename))) return original(filename, ...args);
  let started = false;
  return new Readable({ read() {
    if (started) return; started = true;
    if (String(filename).endsWith('interrupted.dat')) this.push('partial content');
    setImmediate(() => this.destroy(Object.assign(new Error('Simulated disk read failure'), { code: 'EIO' })));
  } });
};`)
  child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, 'scripts/serve.mjs'], {
    cwd: directory,
    env: { ...process.env, STUDIO_PORT: '0', STUDIO_OUTPUT_DIR: path.join(directory, 'output'), STUDIO_SETTINGS_DIR: path.join(directory, 'settings') },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let errors = ''
  child.stderr.on('data', chunk => errors += chunk)
  const origin = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Isolated server did not start')), 10000)
    child.once('error', error => {
      clearTimeout(timeout); reject(error)
    })
    child.once('exit', code => {
      clearTimeout(timeout); reject(new Error(`Server exited ${code}: ${errors}`))
    })
    let output = ''
    child.stdout.on('data', chunk => {
      output += chunk
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+/)
      if (match) {
        clearTimeout(timeout); resolve(match[0])
      }
    })
  })
  const failed = await fetch(`${origin}/unreadable.dat`)
  assert.equal(failed.status, 500)
  assert.equal(await failed.text(), 'Unable to read resource')
  // Once headers/body have been sent, the failure closes that response only.
  await assert.rejects(async () => {
    const response = await fetch(`${origin}/interrupted.dat`)
    await response.text()
  })
  assert.equal(child.exitCode, null)
  assert.equal((await fetch(origin)).status, 200)
  const config = await (await fetch(`${origin}/api/local/config`)).json()
  const body = '{"title":"after resource failure","slides":[]}'
  const saved = await fetch(`${origin}/api/local/files?name=after-error.json`, { method: 'POST', headers: { 'X-SlideStudio-Token': config.token }, body })
  assert.equal(saved.status, 200)
  assert.equal(await fs.readFile((await saved.json()).path, 'utf8'), body)
  assert.equal(errors, '')
})
