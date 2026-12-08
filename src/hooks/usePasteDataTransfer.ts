import { getImageDataURL } from '@/utils/image'
import { readAudioFile } from '@/utils/nativeAudio'
import { readVideoFile } from '@/utils/nativeVideo'
import { useSlidesStore } from '@/store'
import message from '@/utils/message'
import useCreateElement from './useCreateElement'
import useImport from './useImport'

export default () => {
  const { createImageElement, createVideoElement, createAudioElement } = useCreateElement()
  const { importSpecificFile, importPPTXFile } = useImport()

  const pasteDataTransfer = (dataTransfer: DataTransfer) => {
    const dataItems = dataTransfer.items
    const dataTransferFirstItem = dataItems[0]

    // 检查事件对象中是否存在有效文件，存在则插入对应数据，否则可继续检查是否存在文字
    let isFile = false

    for (const item of dataItems) {
      if (item.kind === 'file') {
        if (item.type.indexOf('image') !== -1) {
          const imageFile = item.getAsFile()
          if (imageFile) {
            getImageDataURL(imageFile).then(dataURL => createImageElement(dataURL))
            isFile = true
          }
        }
        else if (item.type.indexOf('video') !== -1) {
          const videoFile = item.getAsFile()
          if (videoFile) {
            const targetSlide = useSlidesStore().currentSlide
            void readVideoFile(videoFile).then(video => {
              if (useSlidesStore().currentSlide !== targetSlide) throw new Error('页面已切换，请在目标页面重新插入视频。')
              createVideoElement(video.src, video.ext)
            }).catch(error => message.error(error instanceof Error ? error.message : '无法读取视频文件，请重新选择文件。'))
            isFile = true
          }
        }
        else if (item.type.indexOf('audio') !== -1) {
          const audioFile = item.getAsFile()
          if (audioFile) {
            const targetSlide = useSlidesStore().currentSlide
            void readAudioFile(audioFile).then(audio => {
              if (useSlidesStore().currentSlide !== targetSlide) throw new Error('页面已切换，请在目标页面重新插入音频。')
              createAudioElement(audio.src, audio.ext)
            }).catch(error => message.error(error instanceof Error ? error.message : '无法读取音频文件，请重新选择文件。'))
            isFile = true
          }
        }
      }
    }

    if (!isFile && dataTransferFirstItem && dataTransferFirstItem.kind === 'file') {
      if (!isFile && dataTransferFirstItem.type === 'application/vnd.openxmlformats-officedocument.presentationml.presentation') {
        const pptxFile = dataTransferFirstItem.getAsFile()
        if (pptxFile) {
          importPPTXFile([pptxFile])
          isFile = true
        }
      }
      else if (!isFile) {
        const unknownFile = dataTransferFirstItem.getAsFile()

        if (unknownFile && unknownFile.name) {
          const ext = unknownFile.name.split('.').pop() || ''

          if (ext === 'pptist') {
            importSpecificFile([unknownFile])
            isFile = true
          }
        }
      }
    }

    return { isFile, dataTransferFirstItem }
  }

  return {
    pasteDataTransfer,
  }
}
