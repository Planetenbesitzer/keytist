<template>
  <div class="media-input">
    <Tabs
      :tabs="tabs"
      v-model:value="type"
      :tabsStyle="{ marginBottom: '15px' }"
    />

    <template v-if="type === 'video'">
      <Input v-model:value="videoSrc" :placeholder="t('请输入视频地址，e.g. https://xxx.mp4')"></Input>
      <div class="btns">
        <FileInput v-if="!readingVideo" accept="video/*" @change="files => uploadVideo(files)">
          <Button><i-icon-park-outline:upload /> {{ t("上传本地视频") }}</Button>
        </FileInput>
        <span v-else role="status">{{ t('正在读取视频…') }}</span>
        <div class="group">
          <Button @click="closeInput()" style="margin-right: 10px;">{{ t("取消") }}</Button>
          <Button type="primary" :disabled="readingVideo" @click="insertVideo()">{{ t("确认") }}</Button>
        </div>
      </div>
      <p class="audio-note">{{ t('本地视频随文稿保存，单个文件不超过 50 MiB。') }}</p>
    </template>

    <template v-if="type === 'audio'">
      <Input v-model:value="audioSrc" :placeholder="t('请输入音频地址，e.g. https://xxx.mp3')"></Input>
      <div class="btns">
        <FileInput v-if="!readingAudio" accept="audio/*" @change="files => uploadAudio(files)">
          <Button><i-icon-park-outline:upload /> {{ t("上传本地音频") }}</Button>
        </FileInput>
        <span v-else role="status">{{ t('正在读取音频…') }}</span>
        <div class="group">
          <Button @click="closeInput()" style="margin-right: 10px;">{{ t("取消") }}</Button>
          <Button type="primary" :disabled="readingAudio" @click="insertAudio()">{{ t("确认") }}</Button>
        </div>
      </div>
      <p class="audio-note">{{ t('本地音频随文稿保存，单个文件不超过 50 MiB。') }}</p>
    </template>
  </div>
</template>

<script lang="ts" setup>
import { t } from '@/i18n'
import { onBeforeUnmount, ref } from 'vue'
import message from '@/utils/message'
import { readAudioFile } from '@/utils/nativeAudio'
import { readVideoFile } from '@/utils/nativeVideo'
import { useSlidesStore } from '@/store'
import Tabs from '@/components/Tabs.vue'
import Input from '@/components/Input.vue'
import Button from '@/components/Button.vue'
import FileInput from '@/components/FileInput.vue'

type TypeKey = 'video' | 'audio'
interface TabItem {
  key: TypeKey
  label: string
}

const emit = defineEmits<{
  (event: 'insertVideo', payload: { src: string, ext?: string }): void
  (event: 'insertAudio', payload: { src: string, ext?: string }): void
  (event: 'close'): void
}>()

const type = ref<TypeKey>('video')

const videoSrc = ref('')
const audioSrc = ref('')
const readingAudio = ref(false)
const readingVideo = ref(false)
let audioReadRequest = 0
let videoReadRequest = 0
let mounted = true
onBeforeUnmount(() => {
  mounted = false
})

const closeInput = () => {
  audioReadRequest++
  videoReadRequest++
  readingAudio.value = false
  readingVideo.value = false
  emit('close')
}

const tabs: TabItem[] = [
  { key: 'video', label: '视频' },
  { key: 'audio', label: '音频' },
]

const insertVideo = () => {
  if (!videoSrc.value) return message.error('请先输入正确的视频地址')
  emit('insertVideo', { src: videoSrc.value })
}

const insertAudio = () => {
  if (!audioSrc.value) return message.error('请先输入正确的音频地址')
  emit('insertAudio', { src: audioSrc.value })
}

const uploadVideo = async (files: FileList) => {
  const file = files[0]
  if (!file || readingVideo.value) return
  const targetSlide = useSlidesStore().currentSlide
  const request = ++videoReadRequest
  readingVideo.value = true
  try {
    const video = await readVideoFile(file)
    if (!mounted || request !== videoReadRequest) return
    if (useSlidesStore().currentSlide !== targetSlide) throw new Error('页面已切换，请在目标页面重新插入视频。')
    emit('insertVideo', video)
  }
  catch (error) {
    if (mounted && request === videoReadRequest) message.error(error instanceof Error ? error.message : '无法读取视频文件，请重新选择文件。')
  }
  finally {
    if (request === videoReadRequest) readingVideo.value = false
  }
}

const uploadAudio = async (files: FileList) => {
  const file = files[0]
  if (!file || readingAudio.value) return
  const targetSlide = useSlidesStore().currentSlide
  const request = ++audioReadRequest
  readingAudio.value = true
  try {
    const audio = await readAudioFile(file)
    if (!mounted || request !== audioReadRequest) return
    if (useSlidesStore().currentSlide !== targetSlide) throw new Error('页面已切换，请在目标页面重新插入音频。')
    emit('insertAudio', audio)
  }
  catch (error) {
    if (mounted && request === audioReadRequest) message.error(error instanceof Error ? error.message : '无法读取音频文件，请重新选择文件。')
  }
  finally {
    if (request === audioReadRequest) readingAudio.value = false
  }
}
</script>

<style lang="scss" scoped>
.media-input {
  width: 480px;
}
.audio-note { margin: 12px 0 0; color: #73737b; font-size: 12px; }
.btns {
  margin-top: 10px;
  display: flex;
  justify-content: space-between;
}
</style>
