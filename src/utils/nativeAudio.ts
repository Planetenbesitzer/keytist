import type { Slide } from '@/types/slides'

export const MAX_AUDIO_BYTES = 50 * 1024 * 1024
const audioMime: Record<string, string> = {
  mp3: 'audio/mpeg', wav: 'audio/wav', wave: 'audio/wav', m4a: 'audio/mp4', mp4: 'audio/mp4',
  aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg',
  webm: 'audio/webm', weba: 'audio/webm', flac: 'audio/flac', aif: 'audio/aiff', aiff: 'audio/aiff',
  wma: 'audio/x-ms-wma', mid: 'audio/midi', midi: 'audio/midi',
}

export const getAudioExtension = (source: string, extension?: string): string | undefined => {
  if (extension) return extension.toLowerCase()
  const mime = source.match(/^data:([^;,]+)/i)?.[1].toLowerCase()
  if (mime === 'audio/x-wav' || mime === 'audio/wave') return 'wav'
  return mime ? Object.keys(audioMime).find(key => audioMime[key] === mime) : source.match(/\.([a-zA-Z0-9]+)(?:[?#]|$)/)?.[1].toLowerCase()
}

/** Encode before insertion: autosave/undo/JSON then all retain the actual bytes. */
export const readAudioFile = async (file: Blob & { name?: string }, extension?: string): Promise<{ src: string; ext?: string }> => {
  if (!file.size) throw new Error('音频文件为空，请选择其他文件。')
  if (file.size > MAX_AUDIO_BYTES) throw new Error('单个音频不能超过 50 MiB，请压缩后重新导入。')
  const ext = (extension || file.name?.split('.').pop() || '').toLowerCase()
  const mime = file.type.split(';')[0].toLowerCase()
  // Some container-based PPTX audio is labelled as video by the parser.
  const audioContainer = (mime === 'video/ogg' && ['ogg', 'oga', 'opus'].includes(ext)) || (mime === 'video/mp4' && ext === 'm4a') || (mime === 'video/webm' && ext === 'weba')
  const type = mime.startsWith('audio/') ? mime : (!mime || mime === 'application/octet-stream' || audioContainer) ? audioMime[ext] : undefined
  if (!type) throw new Error('请选择音频文件（例如 MP3、WAV、M4A 或 OGG）。')
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await file.arrayBuffer())
  }
  catch {
    throw new Error('无法读取音频文件，请重新选择文件。')
  }
  const chunks: string[] = []
  // Divisible by three, so only the last chunk receives base64 padding.
  for (let offset = 0; offset < bytes.length; offset += 24576) chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + 24576))))
  const inferred = ext && audioMime[ext] ? ext : Object.keys(audioMime).find(key => audioMime[key] === type)
  return { src: `data:${type};base64,${chunks.join('')}`, ext: inferred }
}

export const normalizeAudioElement = (element: Record<string, unknown>) => {
  if (typeof element.src !== 'string' || !element.src.trim()) throw new Error(`音频 ${element.id} 缺少有效的声音来源，请重新导入。`)
  element.src = element.src.trim()
  for (const key of ['autoplay', 'loop']) {
    if (element[key] === undefined) element[key] = false
    else if (typeof element[key] !== 'boolean') throw new Error(`音频 ${element.id} 的 ${key} 必须为布尔值。`)
  }
  if (element.ext !== undefined && typeof element.ext !== 'string') throw new Error(`音频 ${element.id} 的 ext 必须为字符串。`)
  const ext = getAudioExtension(element.src as string, element.ext as string | undefined)
  if (ext) element.ext = ext
}

/** Operates on a detached save snapshot; never changes the editor or old file. */
export const embedAudioSources = async (document: { slides: Slide[] }): Promise<void> => {
  const pending = new Map<string, Promise<{ src: string; ext?: string }>>()
  for (const slide of document.slides) {
    for (const element of slide.elements) {
      if (element.type !== 'audio') continue
      normalizeAudioElement(element as unknown as Record<string, unknown>)
      if (!element.src.startsWith('blob:')) continue
      const source = element.src
      let embedded = pending.get(source)
      if (!embedded) {
        const extension = element.ext
        embedded = (async () => {
          let response: Response
          try {
            response = await fetch(source, { signal: AbortSignal.timeout(15000) })
            if (!response.ok) throw new Error('Unavailable source')
          }
          catch {
            throw new Error('本地音频临时地址已失效，未保存文稿。请重新导入原音频文件后再保存。')
          }
          return readAudioFile(await response.blob(), extension)
        })()
        pending.set(source, embedded)
      }
      const audio = await embedded
      element.src = audio.src
      if (!element.ext && audio.ext) element.ext = audio.ext
    }
  }
}
