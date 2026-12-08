/* eslint-env node, es2022 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const source = await readFile(new URL('../../src/utils/nativeAudio.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText
const load = (fetchAudio = fetch) => {
  const exports = {}
  new Function('exports', 'fetch', compiled)(exports, fetchAudio)
  return exports
}
const { readAudioFile, normalizeAudioElement, MAX_AUDIO_BYTES } = load()

// Valid mono PCM WAV; its size crosses base64 chunk boundaries and needs padding.
const wav = Buffer.alloc(44 + 13000 * 2)
wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8)
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28)
wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40)
for (let index = 0; index < 13000; index++) wav.writeInt16LE(Math.round(Math.sin(index * Math.PI / 9) * 12000), 44 + index * 2)
const audio = src => ({ id: 'audio', type: 'audio', src, autoplay: true, loop: false, ext: 'wav' })
const bytesAt = async src => Buffer.from(await (await fetch(src)).arrayBuffer())

test('local audio retains every byte after JSON serialization without depending on an object URL', async () => {
  const encoded = await readAudioFile(new File([wav], 'recording.wav', { type: 'audio/wav' }))
  assert.match(encoded.src, /^data:audio\/wav;base64,/)
  assert.equal(encoded.ext, 'wav')
  const reopened = JSON.parse(JSON.stringify({ slides: [{ elements: [audio(encoded.src)] }] }))
  assert.deepEqual(await bytesAt(reopened.slides[0].elements[0].src), wav)
})

test('a file without a reported MIME type uses its recognized extension', async () => {
  for (const type of ['', 'application/octet-stream']) {
    const encoded = await readAudioFile(new File([wav], 'recording.WAV', { type }))
    assert.equal(encoded.ext, 'wav')
    assert.match(encoded.src, /^data:audio\/wav;base64,/)
    assert.deepEqual(await bytesAt(encoded.src), wav)
  }
})

test('empty, oversized, unreadable and non-audio uploads fail before producing a source', async () => {
  await assert.rejects(readAudioFile(new File([], 'empty.wav', { type: 'audio/wav' })), /为空/)
  await assert.rejects(readAudioFile({ size: MAX_AUDIO_BYTES + 1, type: 'audio/wav', name: 'large.wav', arrayBuffer: () => assert.fail('Oversized audio must not be read') }), /50 MiB/)
  const unreadable = new File([wav], 'unreadable.wav', { type: 'audio/wav' })
  unreadable.arrayBuffer = () => Promise.reject(new Error('I/O failure'))
  await assert.rejects(readAudioFile(unreadable), /无法读取音频/)
  await assert.rejects(readAudioFile(new File([wav], 'not-audio.png', { type: 'image/png' })), /请选择音频文件/)
  await assert.rejects(readAudioFile(new File([wav], 'unknown.bin')), /请选择音频文件/)
  for (const type of ['image/png', 'video/ogg', 'video/mp4', 'video/webm']) {
    await assert.rejects(readAudioFile(new Blob([wav], { type })), /请选择音频文件/, `${type} requires an explicit audio format`)
  }
})

test('PPTX OGG audio labelled video/ogg is embedded using its declared audio extension', async () => {
  const bytes = Buffer.from('OggS\x00\x02PPTX audio byte preservation fixture')
  const url = URL.createObjectURL(new Blob([bytes], { type: 'video/ogg' }))
  const document = { slides: [{ elements: [{ ...audio(url), ext: 'ogg' }] }] }
  try {
    await load().embedAudioSources(document)
    URL.revokeObjectURL(url)
    const reopened = JSON.parse(JSON.stringify(document)).slides[0].elements[0]
    assert.equal(reopened.ext, 'ogg')
    assert.match(reopened.src, /^data:audio\/ogg;base64,/)
    assert.deepEqual(await bytesAt(reopened.src), bytes)
  }
  finally {
    URL.revokeObjectURL(url)
  }
})

test('audio schema supplies safe legacy defaults while rejecting malformed playback settings', () => {
  const element = { id: 'legacy', src: ' data:audio/wav;base64,AAAA ' }
  normalizeAudioElement(element)
  assert.deepEqual(element, { id: 'legacy', src: 'data:audio/wav;base64,AAAA', autoplay: false, loop: false, ext: 'wav' })
  for (const src of ['', '  ', null, 17]) assert.throws(() => normalizeAudioElement({ id: 'bad', src }), /声音来源/)
  for (const key of ['autoplay', 'loop']) {
    for (const value of ['true', 1, null]) assert.throws(() => normalizeAudioElement({ ...audio('https://example.test/tone.wav'), [key]: value }), /布尔值/)
  }
  assert.throws(() => normalizeAudioElement({ ...audio('https://example.test/tone.wav'), ext: 1 }), /ext/)
})

test('a detached save embeds each live blob once and leaves remote and embedded audio alone', async () => {
  const url = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }))
  const remote = 'https://example.test/tone.wav', embedded = (await readAudioFile(new File([wav], 'tone.wav', { type: 'audio/wav' }))).src
  const fetches = []
  const { embedAudioSources } = load((input, options) => {
    fetches.push(input); return fetch(input, options)
  })
  const original = { title: 'Unchanged document', slides: [{ elements: [audio(url), { ...audio(url), id: 'duplicate' }, { ...audio(remote), id: 'remote' }, { ...audio(embedded), id: 'embedded' }, { id: 'video', type: 'video', src: url }] }] }
  const saved = JSON.parse(JSON.stringify(original))
  try {
    await embedAudioSources(saved)
    assert.deepEqual(fetches, [url])
    assert.equal(original.slides[0].elements[0].src, url, 'The source document is untouched')
    assert.equal(saved.title, original.title)
    assert.equal(saved.slides[0].elements[0].src, saved.slides[0].elements[1].src)
    assert.equal(saved.slides[0].elements[2].src, remote)
    assert.equal(saved.slides[0].elements[3].src, embedded)
    assert.equal(saved.slides[0].elements[4].src, url, 'This change does not alter video persistence')
    URL.revokeObjectURL(url)
    assert.deepEqual(await bytesAt(saved.slides[0].elements[0].src), wav)
  }
  finally {
    URL.revokeObjectURL(url)
  }
})

test('expired blob audio cannot silently become a successful empty or broken save', async () => {
  const url = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }))
  URL.revokeObjectURL(url)
  const document = { slides: [{ elements: [audio(url)] }] }
  await assert.rejects(load().embedAudioSources(document), /临时地址已失效.*重新导入/)
  assert.equal(document.slides[0].elements[0].src, url)
})
