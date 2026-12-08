/* eslint-env node, es2022 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const source = await readFile(new URL('../../src/utils/nativeVideo.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText
const load = (fetchVideo = fetch) => {
  const exports = {}
  new Function('exports', 'fetch', compiled)(exports, fetchVideo)
  return exports
}
const { readVideoFile, normalizeVideoElement, MAX_VIDEO_BYTES } = load()
const bytes = Buffer.from('video byte preservation fixture '.repeat(1025))
const video = src => ({ id: 'video', type: 'video', src, autoplay: false, ext: 'mp4' })
const bytesAt = async src => Buffer.from(await (await fetch(src)).arrayBuffer())

test('uploaded video preserves every byte through JSON with no object URL dependency', async () => {
  for (const type of ['video/mp4', '', 'application/octet-stream']) {
    const encoded = await readVideoFile(new File([bytes], 'recording.MP4', { type }))
    assert.match(encoded.src, /^data:video\/mp4;base64,/)
    assert.equal(encoded.ext, 'mp4')
    const reopened = JSON.parse(JSON.stringify({ slides: [{ elements: [video(encoded.src)] }] }))
    assert.deepEqual(await bytesAt(reopened.slides[0].elements[0].src), bytes)
  }
})

test('empty, oversized, unreadable and non-video files fail before insertion', async () => {
  await assert.rejects(readVideoFile(new File([], 'empty.mp4', { type: 'video/mp4' })), /为空/)
  await assert.rejects(readVideoFile({ size: MAX_VIDEO_BYTES + 1, type: 'video/mp4', name: 'large.mp4', arrayBuffer: () => assert.fail('Oversized video must not be read') }), /50 MiB/)
  const unreadable = new File([bytes], 'unreadable.mp4', { type: 'video/mp4' })
  unreadable.arrayBuffer = () => Promise.reject(new Error('I/O failure'))
  await assert.rejects(readVideoFile(unreadable), /无法读取视频/)
  for (const type of ['audio/mp4', 'image/png', 'text/html']) await assert.rejects(readVideoFile(new File([bytes], 'wrong.mp4', { type })), /请选择视频文件/)
  await assert.rejects(readVideoFile(new File([bytes], 'unknown.bin')), /请选择视频文件/)
})

test('video schema supplies safe autoplay defaults and rejects malformed playback fields', () => {
  const element = { id: 'legacy', src: ' data:video/webm;base64,AAAA ' }
  normalizeVideoElement(element)
  assert.deepEqual(element, { id: 'legacy', src: 'data:video/webm;base64,AAAA', autoplay: false, ext: 'webm' })
  for (const src of ['', ' ', null, 17]) assert.throws(() => normalizeVideoElement({ id: 'bad', src }), /视频来源/)
  for (const autoplay of ['true', 1, null]) assert.throws(() => normalizeVideoElement({ ...video('https://example.test/movie.mp4'), autoplay }), /布尔值/)
  assert.throws(() => normalizeVideoElement({ ...video('https://example.test/movie.mp4'), ext: 1 }), /ext/)
})

test('a detached snapshot embeds duplicate live videos once and survives revocation', async () => {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }))
  const remote = 'https://example.test/movie.mp4', fetches = []
  const { embedVideoSources } = load((input, options) => {
    fetches.push(input); return fetch(input, options)
  })
  const original = { slides: [{ elements: [video(url), { ...video(url), id: 'duplicate' }, { ...video(remote), id: 'remote' }] }] }
  const saved = JSON.parse(JSON.stringify(original))
  try {
    await embedVideoSources(saved)
    assert.deepEqual(fetches, [url])
    assert.equal(original.slides[0].elements[0].src, url)
    assert.equal(saved.slides[0].elements[0].src, saved.slides[0].elements[1].src)
    assert.equal(saved.slides[0].elements[2].src, remote)
    URL.revokeObjectURL(url)
    assert.deepEqual(await bytesAt(saved.slides[0].elements[0].src), bytes)
  }
  finally {
    URL.revokeObjectURL(url)
  }
})

test('expired video rejects persistence instead of saving an unusable URL', async () => {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }))
  URL.revokeObjectURL(url)
  const document = { slides: [{ elements: [video(url)] }] }
  await assert.rejects(load().embedVideoSources(document), /临时地址已失效.*重新导入/)
  assert.equal(document.slides[0].elements[0].src, url)
})
