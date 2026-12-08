import type { Slide } from '@/types/slides'

export const MAX_VIDEO_BYTES = 50 * 1024 * 1024
const videoMime: Record<string, string> = {
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', ogg: 'video/ogg',
  mov: 'video/quicktime', avi: 'video/x-msvideo', wmv: 'video/x-ms-wmv', mpeg: 'video/mpeg', mpg: 'video/mpeg',
}

export const getVideoExtension = (source: string, extension?: string): string | undefined => {
  if (extension) return extension.toLowerCase()
  const mime = source.match(/^data:([^;,]+)/i)?.[1].toLowerCase()
  return mime ? Object.keys(videoMime).find(key => videoMime[key] === mime) : source.match(/\.([a-zA-Z0-9]+)(?:[?#]|$)/)?.[1].toLowerCase()
}

/** Store bytes before insertion so JSON and browser recovery survive reloads. */
export const readVideoFile = async (file: Blob & { name?: string }, extension?: string): Promise<{ src: string; ext?: string }> => {
  if (!file.size) throw new Error('视频文件为空，请选择其他文件。')
  if (file.size > MAX_VIDEO_BYTES) throw new Error('单个视频不能超过 50 MiB，请压缩后重新导入。')
  const ext = (extension || file.name?.split('.').pop() || '').toLowerCase()
  const mime = file.type.split(';')[0].toLowerCase()
  const type = mime.startsWith('video/') ? mime : (!mime || mime === 'application/octet-stream') ? videoMime[ext] : undefined
  if (!type) throw new Error('请选择视频文件（例如 MP4、WebM 或 MOV）。')
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await file.arrayBuffer())
  }
  catch {
    throw new Error('无法读取视频文件，请重新选择文件。')
  }
  const chunks: string[] = []
  for (let offset = 0; offset < bytes.length; offset += 24576) chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + 24576))))
  const inferred = ext && videoMime[ext] ? ext : Object.keys(videoMime).find(key => videoMime[key] === type)
  return { src: `data:${type};base64,${chunks.join('')}`, ext: inferred }
}

export const normalizeVideoElement = (element: Record<string, unknown>) => {
  if (typeof element.src !== 'string' || !element.src.trim()) throw new Error(`视频 ${element.id} 缺少有效的视频来源，请重新导入。`)
  element.src = element.src.trim()
  if (element.autoplay === undefined) element.autoplay = false
  else if (typeof element.autoplay !== 'boolean') throw new Error(`视频 ${element.id} 的 autoplay 必须为布尔值。`)
  if (element.ext !== undefined && typeof element.ext !== 'string') throw new Error(`视频 ${element.id} 的 ext 必须为字符串。`)
  const ext = getVideoExtension(element.src as string, element.ext as string | undefined)
  if (ext) element.ext = ext
}

/** Convert legacy live object URLs on a detached snapshot, or reject the save. */
export const embedVideoSources = async (document: { slides: Slide[] }): Promise<void> => {
  const pending = new Map<string, Promise<{ src: string; ext?: string }>>()
  for (const slide of document.slides) {
    for (const element of slide.elements) {
      if (element.type !== 'video') continue
      normalizeVideoElement(element as unknown as Record<string, unknown>)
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
            throw new Error('本地视频临时地址已失效，未保存文稿。请重新导入原视频文件后再保存。')
          }
          return readVideoFile(await response.blob(), extension)
        })()
        pending.set(source, embedded)
      }
      const video = await embedded
      element.src = video.src
      if (!element.ext && video.ext) element.ext = video.ext
    }
  }
}
