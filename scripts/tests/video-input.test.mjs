/* eslint-env node */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const source = await readFile(new URL('../../src/views/Editor/CanvasTool/MediaInput.vue', import.meta.url), 'utf8')
const script = source.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1]
const compiled = ts.transpileModule(script, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
const createInput = () => {
  const events = [], errors = [], unmount = []
  const store = { currentSlide: { id: 'target' } }
  let resolve, reject
  const read = new Promise((yes, no) => {
    resolve = yes; reject = no
  })
  const dependencies = {
    vue: { ref: value => ({ value }), onBeforeUnmount: callback => unmount.push(callback) },
    '@/utils/message': { default: { error: error => errors.push(error) } },
    '@/utils/nativeAudio': { readAudioFile: () => assert.fail('Video fixture must not read audio') },
    '@/utils/nativeVideo': { readVideoFile: () => read },
    '@/store': { useSlidesStore: () => store },
  }
  const state = new Function('require', 'exports', 'defineEmits', compiled + '\nreturn { uploadVideo, closeInput, readingVideo };')(
    id => {
      assert.ok(id in dependencies, id); return dependencies[id]
    }, {}, () => (...event) => events.push(event),
  )
  return { state, events, errors, store, resolve, reject, unmount: () => unmount.forEach(callback => callback()) }
}

test('video insertion waits for embedded bytes and clears the loading state', async () => {
  const input = createInput()
  const reading = input.state.uploadVideo([{}])
  assert.equal(input.state.readingVideo.value, true)
  assert.deepEqual(input.events, [])
  const video = { src: 'data:video/mp4;base64,AAAA', ext: 'mp4' }
  input.resolve(video)
  await reading
  assert.deepEqual(input.events, [['insertVideo', video]])
  assert.equal(input.state.readingVideo.value, false)
})

test('cancel or unmount while reading video prevents a delayed insertion', async () => {
  for (const action of ['cancel', 'unmount']) {
    const input = createInput()
    const reading = input.state.uploadVideo([{}])
    if (action === 'cancel') input.state.closeInput()
    else input.unmount()
    input.resolve({ src: 'data:video/mp4;base64,AAAA', ext: 'mp4' })
    await reading
    assert.equal(input.events.some(([event]) => event === 'insertVideo'), false)
    assert.deepEqual(input.errors, [])
  }
})

test('switching slides while video bytes load cannot insert into the new slide', async () => {
  const input = createInput()
  const reading = input.state.uploadVideo([{}])
  input.store.currentSlide = { id: 'different-document' }
  input.resolve({ src: 'data:video/mp4;base64,AAAA', ext: 'mp4' })
  await reading
  assert.deepEqual(input.events, [])
  assert.match(input.errors[0], /页面已切换/)
  assert.equal(input.state.readingVideo.value, false)
})

test('video reading failure is reported without inserting or leaving a busy control', async () => {
  const input = createInput()
  const reading = input.state.uploadVideo([{}])
  input.reject(new Error('单个视频不能超过 50 MiB'))
  await reading
  assert.deepEqual(input.events, [])
  assert.match(input.errors[0], /50 MiB/)
  assert.equal(input.state.readingVideo.value, false)
})
