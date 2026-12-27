<template>
  <dialog ref="dialog" aria-labelledby="conflict-title" aria-describedby="conflict-help" @cancel.prevent="!busy && dismissConflict()" @keydown.stop>
    <template v-if="state.conflict">
      <h2 id="conflict-title">{{ t('发现两个文稿版本') }}</h2>
      <p class="filename">{{ state.fileName }}</p>
      <div class="versions">
        <div v-for="item in versions" :key="item.name">
          <strong>{{ item.name }}</strong>
          <span>{{ t('共 {0} 页', { 0: item.count }) }}</span>
          <time v-if="item.time">{{ new Date(item.time).toLocaleString(language) }}</time>
        </div>
      </div>
      <p id="conflict-help">{{ t('打开新版会丢弃当前草稿，无法撤销。另存为会将草稿保存为独立文件，保留磁盘上的新版。') }}</p>
      <details>
        <summary>{{ t('查看差异') }}</summary>
        <p v-for="row in differences" :key="row.name">{{ row.name }}&emsp;{{ row.pages.join(', ') }}</p>
        <p v-if="state.conflict.changes.reordered">{{ t('页面顺序已改变') }}</p>
        <p v-if="!differences.length && !state.conflict.changes.reordered">{{ t('幻灯片内容一致，文件格式或文稿设置可能不同。') }}</p>
      </details>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <footer>
        <button class="discard" :disabled="busy" @click="resolve('discard')">{{ t('打开新版并丢弃草稿') }}</button>
        <button autofocus class="primary" :disabled="busy" @click="resolve('save')">{{ t('将当前文件另存为…') }}</button>
      </footer>
    </template>
  </dialog>
</template>

<script lang="ts" setup>
import { computed, ref, onMounted, useTemplateRef } from 'vue'
import { t, language } from '@/i18n'
import { discardDraftAndOpenDisk, dismissConflict, saveLocalDocumentFile, localDocumentState as state } from '@/services/localDocument'
import message from '@/utils/message'

const dialog = useTemplateRef<HTMLDialogElement>('dialog')
const error = ref('')
const busy = ref(false)
const versions = computed(() => [
  { name: t('本机草稿'), count: state.conflict?.localCount, time: state.conflict?.localTime },
  { name: t('磁盘版本'), count: state.conflict?.diskCount, time: state.conflict?.diskTime },
])
const differences = computed(() => [
  { name: t('新增（磁盘页码）'), pages: state.conflict?.changes.added || [] },
  { name: t('删除（草稿页码）'), pages: state.conflict?.changes.removed || [] },
  { name: t('修改（磁盘页码）'), pages: state.conflict?.changes.changed || [] },
].filter(row => row.pages.length))

onMounted(() => dialog.value?.showModal())
const resolve = async (action: 'save' | 'discard') => {
  if (busy.value) return
  error.value = ''
  busy.value = true
  try {
    if (action === 'discard') {
      await discardDraftAndOpenDisk()
      if (state.conflictVisible) error.value = t('文件再次发生变化，请核对后重试。')
      return
    }
    const result = await saveLocalDocumentFile({ saveAs: true })
    if (result.method === 'download') message.info(t('已请求下载副本，请在浏览器中确认下载完成。'))
    else message.success(t('已另存为 {0}', { 0: result.method === 'server' ? result.path : result.fileName }))
  }
  catch (cause) {
    if (cause instanceof Error && cause.name === 'AbortError') return
    if (action === 'discard') error.value = t('无法打开新版，已保留当前草稿。')
    else error.value = cause instanceof Error && !(cause instanceof DOMException) ? t(cause.message) : t('另存为失败，已保留当前草稿。')
  }
  finally {
    busy.value = false
  }
}
</script>

<style lang="scss" scoped>
dialog {
  border: 0;
  border-radius: 16px;
  padding: 26px;
  color: #202124;
  width: min(460px, calc(100vw - 64px));
  max-height: 85vh;
  margin: auto;
  font-size: 14px;
  box-shadow: 0 18px 72px #0003;
}
dialog::backdrop { background: #18203440; }
h2 { margin: 0; font-size: 20px; letter-spacing: -.3px; }
p { color: #606671; line-height: 1.6; margin: 10px 0; overflow-wrap: anywhere; }
.filename { margin-top: 3px; }
.versions { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin: 18px 0 14px; }
.versions div { background: #f4f6f9; border-radius: 10px; padding: 13px 15px; display: grid; gap: 6px; }
time { font-size: 12px; color: #636972; }
summary { cursor: pointer; color: #056acc; }
details { max-height: 22vh; overflow: auto; }
footer { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 10px; margin-top: 24px; }
button { padding: 9px 14px; font-size: 13px; cursor: pointer; color: #252a30; background: #eef0f4; border: 0; border-radius: 8px; }
.discard { color: #ac3029; }
.discard:hover { background: #fcebea; }
.primary { background: #066fd7; color: white; }
.primary:hover { background: #005dbd; }
button:focus-visible { outline: 2px solid #066fd7; outline-offset: 3px; }
@media (max-width: 480px) { footer button { width: 100%; } }
button:disabled { opacity: .6; cursor: wait; }
.error { color: #ae342d; }
</style>
