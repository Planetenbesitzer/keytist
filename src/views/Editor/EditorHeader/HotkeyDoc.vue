<template>
  <div class="hotkey-doc">
    <div class="search">
      <input v-model="query" type="search" autofocus :aria-label="t('搜索快捷键')" :placeholder="t('搜索操作或按键，例如移动、Shift')" @keydown.stop />
    </div>
    <p class="intro">{{ IS_MAC ? t("Mac 快捷键使用 ⌘ Command、⌥ Option 和 ⇧ Shift。") : t("Ctrl 对应 Mac 上的 Command，Alt 对应 Option。") }} {{ t("公式和对象操作采用熟悉的 Keynote 组合。") }}</p>
    <p v-if="!matches.length" role="status">{{ t("没有匹配的快捷键") }}</p>
    <template v-for="item in matches" :key="item.type">
      <div class="title">{{t(item.type)}}</div>
      <div class="hotkey-item" v-for="hotkey in item.children" :key="hotkey.label + hotkey.value">
        <template v-if="hotkey.value">
          <div class="label">{{t(hotkey.label)}}</div>
          <div class="value">{{hotkey.value}}</div>
        </template>
        <div class="row" v-else>{{t(hotkey.label)}}</div>
      </div>
    </template>
  </div>
</template>

<script lang="ts" setup>
import { computed, ref } from 'vue'
import { t } from '@/i18n'
import { searchHotkeys, IS_MAC } from '@/configs/hotkey'

const query = ref('')
const matches = computed(() => searchHotkeys(query.value, t))
</script>

<style lang="scss" scoped>
.hotkey-doc {
  height: 100%;
  overflow: auto;
  font-size: 12px;
  margin: 0 -15px;
  padding: 0 15px 15px;
}
.search {
  position: sticky;
  top: 0;
  background: #fff;
  padding: 4px 0 12px;
  z-index: 1;

  input {
    width: 100%;
    padding: 8px 10px;
    border: 1px solid $borderColor;
    border-radius: 7px;
    font-size: 13px;
    outline-color: $themeColor;
  }
}
.title {
  font-size: 14px;
  font-weight: 700;
  border-bottom: 1px solid #e5e5e5;
  padding: 25px 0 5px 0;

  &:first-child {
    padding-top: 0;
  }
}
.intro { color: #7c818b; line-height: 1.7; margin: 0 0 12px; }
.hotkey-item {
  border-bottom: 1px solid #e5e5e5;
  padding: 15px 0 5px 0;
  display: flex;
  align-items: center;
}
.label {
  flex: 1;
  line-height: 1.45;
}
.value { margin-left: 14px; white-space: nowrap; font-size: 11px; color: #656973; }
</style>
