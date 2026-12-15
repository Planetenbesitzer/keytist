/* eslint-env node */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { once } from 'node:events'

test('shutdown waits for an active slow save and repeated signals cannot truncate it', { timeout: 15000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'keytist-shutdown-test-'))
  const project = path.join(directory, 'project')
  await fs.mkdir(path.join(project, 'scripts'), { recursive: true })
  await fs.mkdir(path.join(project, 'dist'))
  await fs.writeFile(path.join(project, 'dist/index.html'), '<!doctype html><title>Keytist isolated shutdown</title>')
  for (const name of ['serve.mjs', 'pdf-renderer.mjs', 'local-files.mjs', 'font-catalog.mjs']) await fs.copyFile(new URL(`../${name}`, import.meta.url), path.join(project, 'scripts', name))
  const child = spawn(process.execPath, ['scripts/serve.mjs'], {
    cwd: project,
    env: { ...process.env, STUDIO_PORT: '0', STUDIO_OUTPUT_DIR: path.join(directory, 'output'), STUDIO_SETTINGS_DIR: path.join(directory, 'settings') },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const exited = once(child, 'exit')
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
    await fs.rm(directory, { recursive: true, force: true })
  })
  const origin = await new Promise((resolve, reject) => {
    let output = ''
    child.once('error', reject)
    child.stdout.on('data', bytes => {
      output += bytes
      const match = output.match(/http:\/\/127\.0\.0\.1:(\d+)/)
      if (match) resolve(match[0])
    })
    child.stderr.on('data', () => {})
    child.once('exit', code => reject(new Error(`Isolated server exited before startup (${code})`)))
  })
  const config = await (await fetch(`${origin}/api/local/config`)).json()
  const body = '{"message":"saved through shutdown"}'
  let request
  let continuing
  const response = new Promise((resolve, reject) => {
    request = http.request(`${origin}/api/local/files?name=shutdown.json`, {
      method: 'POST', headers: { Expect: '100-continue', 'Content-Length': Buffer.byteLength(body), 'X-SlideStudio-Token': config.token },
    }, res => {
      let data = ''
      res.setEncoding('utf8')
      res.on('data', chunk => {
        data += chunk
      })
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }))
      res.on('error', reject)
    })
    request.on('error', reject)
    continuing = once(request, 'continue')
    request.flushHeaders()
  })
  await continuing // The server has accepted this request before shutdown.
  request.write(body.slice(0, 12))
  child.kill('SIGTERM')
  await new Promise(resolve => setTimeout(resolve, 40))
  child.kill('SIGINT')
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(child.exitCode, null)
  assert.equal(child.signalCode, null)
  request.end(body.slice(12))
  const result = await response
  assert.equal(result.status, 200)
  assert.equal(await fs.readFile(result.body.path, 'utf8'), body)
  assert.deepEqual(await exited, [0, null])
  assert.deepEqual(await fs.readdir(path.join(directory, 'output')), ['shutdown.json'])
})
