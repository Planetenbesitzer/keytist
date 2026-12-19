<template>
  <dialog ref="dialog" aria-labelledby="conflict-title" @cancel.prevent="!busy && keepDraft()" @keydown.stop>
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
      <p>{{ t('继续编辑会保留当前草稿。打开磁盘版本前，Keytist 会在此浏览器保留最近一份冲突草稿，可从更多菜单下载。') }}</p>
      <details>
        <summary>{{ t('查看差异') }}</summary>
        <p v-for="row in differences" :key="row.name">{{ row.name }}&emsp;{{ row.pages.join(', ') }}</p>
        <p v-if="state.conflict.changes.reordered">{{ t('页面顺序已改变') }}</p>
        <p v-if="!differences.length && !state.conflict.changes.reordered">{{ t('幻灯片内容一致，文件格式或文稿设置可能不同。') }}</p>
      </details>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <footer>
        <button :disabled="busy" @click="load">{{ t('保留草稿副本并打开新版') }}</button>
        <button autofocus class="primary" :disabled="busy" @click="keepDraft">{{ t('继续编辑草稿') }}</button>
      </footer>
    </template>
  </dialog>
</template>

<script lang="ts" setup>
import { computed, ref, onMounted, useTemplateRef } from 'vue'
import { t, language } from '@/i18n'
import { keepDraft, loadDiskWithBackup, localDocumentState as state } from '@/services/localDocument'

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
const load = async () => {
  error.value = ''
  busy.value = true
  try {
    await loadDiskWithBackup()
    if (state.conflictVisible) error.value = t('文件再次发生变化，请核对后重试。')
  }
  catch {
    error.value = t('无法备份或读取新版，已保留当前草稿。')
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
.primary { background: #066fd7; color: white; }
button:disabled { opacity: .6; cursor: wait; }
.error { color: #ae342d; }
</style>
