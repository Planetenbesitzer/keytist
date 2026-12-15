<template>
  <PdfSnapshotExport v-if="snapshotMode" @standard="snapshotMode = false" @close="emit('close')" />
  <div v-else class="export-pdf-dialog">
    <div class="pdf-layout">
      <section class="preview">
        <div class="paper-area" ref="paperArea">
          <div v-if="sheets.length" class="paper" :style="paperStyle">
            <ThumbnailSlide v-for="n in sheets[preview]" :key="slides[n - 1].id" :slide="slides[n - 1]" :size="previewWidth" />
          </div>
        </div>
        <div class="page-controls">
          <button type="button" :aria-label="t('上一页')" :disabled="preview === 0" @click="preview--">‹</button>
          <span>{{ sheets.length ? preview + 1 : 0 }} / {{ sheets.length }}</span>
          <button type="button" :aria-label="t('下一页')" :disabled="preview + 1 >= sheets.length" @click="preview++">›</button>
        </div>
      </section>
      <fieldset class="pdf-controls" :disabled="exporting">
        <div class="label">{{ t('导出范围：') }}</div>
        <div class="segments">
          <button v-for="item in ranges" :key="item.value" type="button" :aria-pressed="rangeType === item.value" @click="rangeType = item.value">{{ t(item.label) }}</button>
        </div>
        <div class="custom" v-if="rangeType === 'custom'">
          <input v-model.number="first" type="number" min="1" :max="slides.length" :aria-label="t('起始页')" />
          <span>–</span>
          <input v-model.number="last" type="number" min="1" :max="slides.length" :aria-label="t('最后一页')" />
        </div>
        <label class="row">{{ t('每页数量：') }}
          <select :value="perSheet" :disabled="rangeType === 'current'" @change="count = Number(($event.target as HTMLSelectElement).value)"><option v-for="n in [1, 2, 3]" :key="n" :value="n">{{ n }}</option></select>
        </label>
        <label class="row">{{ t('边缘留白：') }}<input type="checkbox" v-model="padding" /></label>
        <div class="mode">
          <div class="label">{{ t('导出模式：') }}</div>
          <strong>{{ t('标准 PDF') }}</strong>
          <p>{{ t('保留可选文字和矢量公式。') }}</p>
          <button class="switch-mode" type="button" @click="snapshotMode = true">{{ t('改用高清画面 PDF') }}</button>
        </div>
        <p v-if="!direct">{{ t('可在打印窗口中选择“另存为 PDF”。请勾选“背景图形”，边距选“默认”。') }}</p>
      </fieldset>
    </div>
    <div class="footer">
      <span class="error" role="alert" v-if="error || !sheets.length">{{ error || t('请选择有效的幻灯片范围。') }}</span>
      <span role="status" v-else>{{ progress || t('共 {0} 张幻灯片 · {1} 页 PDF', { 0: selected.length, 1: sheets.length }) }}</span>
      <Button v-if="exporting && downloading" @click="controller?.abort()">{{ t('取消导出') }}</Button>
      <template v-else>
        <Button :disabled="exporting" @click="emit('close')">{{ t('关闭') }}</Button>
        <Button :type="direct ? 'default' : 'primary'" :disabled="exporting || !sheets.length" @click="run(false)">{{ t(direct ? '打印' : '打印 / 导出 PDF') }}</Button>
        <Button v-if="direct" type="primary" data-testid="native-pdf-download" :disabled="exporting || !sheets.length" @click="run(true)">{{ t('导出 PDF') }}</Button>
      </template>
    </div>
    <!-- Only native printing needs all pages in the same document. -->
    <div v-if="stage.length" class="render-stage" ref="stageRoot" aria-hidden="true">
      <ThumbnailSlide v-for="(n, i) in stage" :key="slides[n - 1].id" :slide="slides[n - 1]"
        :size="1600" :data-print-page="n" :class="{ 'break-page': (i + 1) % perSheet === 0 }" />
    </div>
  </div>
</template>

<script lang="ts" setup>
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { saveAs } from 'file-saver'
import { useSlidesStore } from '@/store'
import { getSnapshotHistoryEpoch } from '@/store/snapshot'
import { preloadOutputConfiguration } from '@/services/outputFiles'
import { preparePdfSheet, print } from '@/utils/print'
import { getElementRange } from '@/utils/element'
import { paperSheets } from '@/utils/pdfSheets'
import { t } from '@/i18n'
import ThumbnailSlide from '@/views/components/ThumbnailSlide/index.vue'
import PdfSnapshotExport from './PdfSnapshotExport.vue'
import Button from '@/components/Button.vue'

const emit = defineEmits<{ (event: 'close'): void }>()
const { slides, slideIndex, title, viewportRatio, viewportSize } = storeToRefs(useSlidesStore())
const snapshotMode = ref(slides.value.some(slide => !!slide.html))
const epoch = getSnapshotHistoryEpoch()
const ranges = [
  { value: 'all', label: '全部' },
  { value: 'current', label: '当前页' },
  { value: 'custom', label: '指定' },
] as const
const rangeType = ref<typeof ranges[number]['value']>('all')
const first = ref(1)
const last = ref(slides.value.length)
const count = ref(1)
const padding = ref(true)
const perSheet = computed(() => rangeType.value === 'current' ? 1 : count.value)
const sheets = computed(() => {
  const current = slideIndex.value + 1
  if (rangeType.value === 'current') return [[current]]
  if (rangeType.value === 'all') return paperSheets(1, slides.value.length, perSheet.value)
  return last.value <= slides.value.length ? paperSheets(first.value, last.value, perSheet.value) : []
})
const selected = computed(() => sheets.value.flat())
const preview = ref(slideIndex.value)
const error = ref('')
watch(sheets, pages => {
  preview.value = Math.max(0, pages.findIndex(numbers => numbers.includes(slideIndex.value + 1)))
  error.value = ''
}, { flush: 'sync' })

const pageSize = computed(() => ({
  width: 1600, height: 1600 * viewportRatio.value * perSheet.value, margin: padding.value ? 50 : 0,
}))
const paperArea = useTemplateRef<HTMLElement>('paperArea')
const available = ref({ width: 320, height: 360 })
watch(paperArea, (el, _, onCleanup) => {
  if (!el) return
  const observer = new ResizeObserver(([{ contentRect }]) => {
    available.value = { width: contentRect.width, height: contentRect.height }
  })
  observer.observe(el)
  onCleanup(() => observer.disconnect())
})
const scale = computed(() => {
  const { width, height, margin } = pageSize.value
  return Math.min(available.value.width / (width + 2 * margin), available.value.height / (height + 2 * margin))
})
const previewWidth = computed(() => 1600 * scale.value)
const paperStyle = computed(() => ({
  width: previewWidth.value + 'px', height: pageSize.value.height * scale.value + 'px',
  padding: pageSize.value.margin * scale.value + 'px',
}))

const stage = ref<number[]>([])
const stageRoot = useTemplateRef<HTMLElement>('stageRoot')
const exporting = ref(false)
const downloading = ref(false)
const direct = ref(false)
const progress = ref('')
let controller: AbortController | undefined
preloadOutputConfiguration().then(config => direct.value = !!config?.pdfSupported).catch(() => {})
onBeforeUnmount(() => controller?.abort())

const pdfNavigation = () => {
  const width = viewportSize.value
  const destinations = new Map(slides.value.map((slide, index) => [slide.id, index + 1]))
  const links = selected.value.flatMap(page => slides.value[page - 1].elements.flatMap(el => {
    if (!el.link || (el.type === 'text' && el.autoPageNumber?.hidden)) return []
    const target = el.link.type === 'slide' ? destinations.get(el.link.target) : el.link.target
    return target ? [{ page, target, ...getElementRange(el) }] : []
  }))
  return {
    links, width, height: width * viewportRatio.value, perSheet: perSheet.value,
    margin: pageSize.value.margin * width / pageSize.value.width,
  }
}

const run = async (download: boolean) => {
  if (exporting.value || !sheets.value.length) return
  const task = new AbortController()
  controller = task
  const signal = task.signal
  error.value = ''
  exporting.value = true
  downloading.value = download
  const check = () => {
    signal.throwIfAborted()
    if (getSnapshotHistoryEpoch() !== epoch) throw new Error(t('文稿已切换，请重新打开 PDF 导出。'))
  }
  const mount = async (pages: number[]) => {
    check()
    stage.value = pages
    await nextTick()
    check()
    const root = stageRoot.value
    if (!root || root.children.length !== pages.length || root.querySelector('.html-slide')) throw new Error(t('无法准备打印页面'))
    return root
  }
  try {
    progress.value = t('正在准备字体、图片与打印页面…')
    if (!download) {
      await print(await mount(selected.value), pageSize.value)
      return
    }
    const config = await preloadOutputConfiguration()
    if (!config?.pdfSupported) throw new Error(t('未找到 Chrome，请使用打印。'))
    const fonts = new Map<string, string>()
    const { createNativePdf } = await import('@/utils/nativePdf')
    const blob = await createNativePdf({
      token: config.token, title: title.value, sheets: sheets.value, signal,
      navigation: pdfNavigation(),
      progress: value => progress.value = value,
      prepare: async pages => {
        try {
          return await preparePdfSheet(await mount(pages), pageSize.value, signal, fonts)
        }
        finally {
          stage.value = []
        }
      },
    })
    check()
    const filename = Array.from(title.value).map(c => c.charCodeAt(0) < 32 || /[<>:"/\\|?*]/.test(c) ? '_' : c).join('') || 'Presentation'
    saveAs(blob, `${filename}.pdf`)
  }
  catch (reason) {
    if (!signal.aborted) error.value = reason instanceof Error ? t(reason.message) : t('打印准备失败，请重试')
  }
  finally {
    stage.value = []
    progress.value = ''
    exporting.value = false
    controller = undefined
  }
}
</script>

<style lang="scss" scoped>
.export-pdf-dialog {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 310px;
  padding: 10px 12px 4px;
  box-sizing: border-box;
  gap: 18px;
}
.pdf-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 218px;
  gap: 24px;
  flex: 1;
  min-height: 0;
}
.preview {
  display: flex;
  flex-direction: column;
  background: $lightGray;
  border-radius: 10px;
  padding: 18px 14px 12px;
  min-height: 0;
}
.paper-area {
  display: flex;
  justify-content: center;
  align-items: center;
  min-height: 0;
  flex: 1;
}
.paper {
  background: white;
  box-sizing: content-box;
  box-shadow: 0 1px 5px #0002, 0 5px 20px #00000008;
  overflow: hidden;
  pointer-events: none;
  flex-shrink: 0;
}
.page-controls, .footer, .row, .custom, .segments {
  display: flex;
  align-items: center;
  gap: 10px;
}
.page-controls {
  justify-content: center;
  margin-top: 14px;
  font-variant-numeric: tabular-nums;
  span { min-width: 58px; text-align: center; }
  button {
    width: 30px;
    height: 30px;
    font-size: 20px;
    line-height: 1;
    border-radius: 50%;
    border: 1px solid $borderColor;
    background: white;
    cursor: pointer;
    &:disabled { opacity: .4; cursor: default; }
  }
}
.pdf-controls {
  border: 0;
  padding: 0 4px;
  overflow: auto;
  min-width: 0;
  min-height: 0;
  margin: 0;
  align-self: center;
  max-height: 100%;
  .label { margin-bottom: 10px; color: #6b6b71; }
  .segments {
    background: #ececf0;
    border-radius: 8px;
    padding: 3px;
    gap: 0;
    button {
      font: inherit;
      color: inherit;
      background: transparent;
      border: 0;
      border-radius: 6px;
      padding: 7px 2px;
      flex: 1;
      cursor: pointer;
      &[aria-pressed=true] { background: white; box-shadow: 0 1px 4px #0002; color: $themeColor; }
    }
  }
  .row { justify-content: space-between; margin-top: 20px; }
  .custom { margin-top: 10px; }
  input[type=number], select {
    width: 76px;
    flex: 1;
    min-width: 0;
    height: 32px;
    background: white;
    border-radius: 6px;
    border: 1px solid $borderColor;
    padding: 0 6px;
    color: inherit;
  }
  select { flex: 0 0 76px; }
  input[type=checkbox] { width: 17px; height: 17px; accent-color: $themeColor; }
  .mode { border-top: 1px solid $borderColor; margin-top: 24px; padding-top: 20px; }
  .switch-mode { background: none; color: $themeColor; font: inherit; border: 0; cursor: pointer; padding: 0; }
  p { margin: 6px 0 12px; color: #72727a; line-height: 1.6; }
}
.footer {
  border-top: 1px solid $borderColor;
  padding-top: 14px;
  span { flex: 1; color: #616169; }
  .error { color: #c13030; max-height: 4.5em; overflow: auto; line-height: 1.5; }
}
.render-stage { position: fixed; left: -100000px; top: 0; pointer-events: none; }
@media (max-height: 600px) {
  .pdf-controls { align-self: stretch; }
}
</style>
