<template>
  <div class="export-pptx-dialog">
    <div class="thumbnails-view">
      <div class="thumbnails" ref="imageThumbnailsRef">
        <ThumbnailSlide
          class="export-thumbnail"
          v-for="slide in renderSlides"
          :key="slide.id"
          :slide="slide"
          :size="1600"
        />
      </div>
    </div>
    <div class="configs">
      <div class="row">
        <div class="title">{{ t('导出范围：') }}</div>
        <RadioGroup
          class="config-item"
          v-model:value="rangeType"
        >
          <RadioButton style="width: 33.33%;" value="all">{{ t('全部') }}</RadioButton>
          <RadioButton style="width: 33.33%;" value="current">{{ t('当前页') }}</RadioButton>
          <RadioButton style="width: 33.33%;" value="custom">{{ t('自定义') }}</RadioButton>
        </RadioGroup>
      </div>
      <div class="row">
        <div class="title">{{ t('导出模式：') }}</div>
        <RadioGroup
          class="config-item"
          v-model:value="exportMode"
        >
          <RadioButton style="width: 50%;" value="standard">{{ t('标准版') }}</RadioButton>
          <RadioButton style="width: 50%;" value="image">{{ t('纯图版') }}</RadioButton>
        </RadioGroup>
      </div>
      <div class="row" style="margin-bottom: 32px" v-if="rangeType === 'custom'">
        <div class="title" :data-range="`(${range[0]} ~ ${range[1]})`">{{ t('自定义范围：') }}</div>
        <Slider
          class="config-item"
          range
          :min="1"
          :max="slides.length"
          :step="1"
          v-model:value="range"
        />
      </div>

      <template v-if="exportMode === 'standard'">
        <div class="row">
          <div class="title">{{ t('忽略音频/视频：') }}</div>
          <div class="config-item">
            <Switch v-model:value="ignoreMedia" v-tooltip="t('导出时默认忽略音视频，若您的幻灯片中存在音视频元素，且希望将其导出到PPTX文件中，可选择关闭「忽略音视频」选项，但要注意这将会大幅增加导出用时。')" />
          </div>
        </div>
        <div class="row">
          <div class="title">{{ t('覆盖默认母版：') }}</div>
          <div class="config-item">
            <Switch v-model:value="masterOverwrite" />
          </div>
        </div>

        <div class="tip" v-if="!ignoreMedia">
          {{ t('提示：1. 支持导出格式：avi、mp4、mov、wmv、mp3、wav；2. 跨域资源无法导出。') }}
        </div>
      </template>
      <div class="tip">{{ exportMode === 'standard'
        ? t('标准版保留可编辑的文字和图片。播放设备缺少原字体时，字形和间距可能变化。')
        : t('纯图版将每页保存为一张图片，可固定版式，文字和图片无法单独编辑。') }}</div>
      <div class="html-omission" v-if="htmlOmissions.embeddedPageCount" role="status">
        <p>{{ t('PPTX 会省略 {count} 页中的嵌入网页和交互内容，保留原生文字、图片、形状、公式及原有页序。', { count: htmlOmissions.embeddedPageCount }) }}</p>
        <p v-if="htmlOmissions.webOnlyPageCount">{{ t('其中 {count} 页只有网页内容，将保留背景、页码和空白占位。完整内容请使用 HTML 导出。', { count: htmlOmissions.webOnlyPageCount }) }}</p>
      </div>
    </div>
    <div class="btns">
      <Button class="btn export" type="primary" @click="execExport()"><i-icon-park-outline:download /> {{ t('导出 PPTX') }}</Button>
      <Button class="btn close" @click="emit('close')">{{ t('关闭') }}</Button>
    </div>

    <FullscreenSpin :loading="exporting" :tip="progress || t('正在导出...')" />
  </div>
</template>

<script lang="ts" setup>
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef } from 'vue'
import { storeToRefs } from 'pinia'
import { useSlidesStore } from '@/store'
import useExport from '@/hooks/useExport'
import { prepareStaticPptxSlides, getPptxHtmlOmissions } from '@/utils/pptxStaticSlides'
import { t } from '@/i18n'

import ThumbnailSlide from '@/views/components/ThumbnailSlide/index.vue'
import FullscreenSpin from '@/components/FullscreenSpin.vue'
import Switch from '@/components/Switch.vue'
import Slider from '@/components/Slider.vue'
import Button from '@/components/Button.vue'
import RadioButton from '@/components/RadioButton.vue'
import RadioGroup from '@/components/RadioGroup.vue'

const emit = defineEmits<{
  (event: 'close'): void
}>()

const { slides, slideIndex } = storeToRefs(useSlidesStore())

const { exportPPTX, exportImagePPTX, exporting } = useExport()

const imageThumbnailsRef = useTemplateRef<HTMLElement>('imageThumbnailsRef')
const rangeType = ref<'all' | 'current' | 'custom'>('all')
const exportMode = ref<'standard' | 'image'>('standard')
const range = ref<[number, number]>([1, slides.value.length])
const masterOverwrite = ref(true)
const ignoreMedia = ref(true)

const selectedPages = computed(() => {
  if (rangeType.value === 'current') return [slideIndex.value + 1]
  const pages = slides.value.map((_, i) => i + 1)
  if (rangeType.value === 'all') return pages
  const [min, max] = range.value
  return pages.filter(n => n >= min && n <= max)
})
const selectedSlides = computed(() => selectedPages.value.map(n => slides.value[n - 1]))
const htmlOmissions = computed(() => getPptxHtmlOmissions(selectedSlides.value))
const renderPage = ref(0)
const renderSlides = computed(() => renderPage.value ? prepareStaticPptxSlides([slides.value[renderPage.value - 1]]) : [])
const progress = ref('')
const controller = new AbortController()
onBeforeUnmount(() => controller.abort())

const execExport = async () => {
  if (exporting.value) return
  if (exportMode.value === 'standard') {
    await exportPPTX(selectedSlides.value, masterOverwrite.value, ignoreMedia.value, selectedPages.value)
    return
  }
  const pages = selectedPages.value
  let position = 0
  try {
    await exportImagePPTX(pages, async page => {
      renderPage.value = page
      progress.value = t('正在生成 PPTX {0}/{1}…', { 0: ++position, 1: pages.length })
      await nextTick()
      const node = imageThumbnailsRef.value?.querySelector<HTMLElement>('.export-thumbnail')
      if (!node) throw new Error(t('导出图片失败'))
      return node
    }, controller.signal)
  }
  finally {
    renderPage.value = 0
    progress.value = ''
  }
}
</script>

<style lang="scss" scoped>
.export-pptx-dialog {
  height: 100%;
  display: flex;
  justify-content: center;
  align-items: center;
  flex-direction: column;
  position: relative;
  overflow: hidden;
}
.thumbnails-view {
  @include absolute-0();

  &::after {
    content: '';
    background-color: #fff;
    @include absolute-0();
  }
}
.configs {
  width: min(420px, calc(100% - 40px));
  height: calc(100% - 80px);
  display: flex;
  flex-direction: column;
  justify-content: center;
  z-index: 1;
  overflow: auto;
  padding: 12px 0;

  .row {
    display: flex;
    justify-content: center;
    align-items: center;
    margin-bottom: 25px;
  }

  .title {
    width: 140px;
    flex-shrink: 0;
    position: relative;

    &::after {
      content: attr(data-range);
      position: absolute;
      top: 20px;
      left: 0;
    }
  }
  .config-item {
    flex: 1;
  }

  .tip {
    font-size: 12px;
    color: #666;
    line-height: 1.8;
    margin-bottom: 8px;
    flex-shrink: 0;
  }
  .html-omission {
    padding: 10px 12px;
    border: 1px solid #e8cf97;
    border-radius: 8px;
    background: #fff9ed;
    color: #735321;
    font-size: 12px;
    line-height: 1.6;

    p + p { margin-top: 6px; }
  }
}
.btns {
  width: 300px;
  height: 80px;
  display: flex;
  justify-content: center;
  align-items: center;
  z-index: 1;

  .export {
    flex: 1;
  }
  .close {
    width: 100px;
    margin-left: 10px;
  }
}
</style>
