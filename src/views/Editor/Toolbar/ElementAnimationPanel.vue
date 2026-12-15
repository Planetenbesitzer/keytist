<template>
  <div class="element-animation-panel">
    <div v-if="multiple">
      <Button class="element-animation-btn" @click="addTimeline">
        <i-icon-park-outline:effects /> {{ t('从左到右逐步显示') }}
      </Button>
      <p class="wipe-hint">{{ t('同时播放的图文和箭头将从左到右依次显现。') }}</p>
    </div>
    <div class="element-animation" v-else-if="handleElement">
      <Popover
        trigger="click"
        v-model:value="animationPoolVisible"
        @update:value="visible => handlePopoverVisibleChange(visible)"
        style="width: 100%;"
      >
        <template #content>
          <Tabs
            :tabs="tabs"
            v-model:value="activeTab"
            :tabsStyle="{ marginBottom: '20px' }"
            :tabStyle="{ width: '33.333%' }"
            spaceAround
          />
          <template v-for="key in animationTypes">
            <div :class="['animation-pool', key]" :key="key" v-if="activeTab === key">
              <div class="pool-type" :key="effect.name" v-for="effect in animations[key]">
                <div class="type-title">{{t(effect.name)}}：</div>
                <div class="pool-item-wrapper">
                  <div
                    class="pool-item"
                    v-for="item in effect.children" :key="item.name"
                    @mouseenter="hoverPreviewAnimation = item.value"
                    @mouseleave="hoverPreviewAnimation = ''"
                    @click="addAnimation(key, item.value)"
                  >
                    <div
                      class="animation-box"
                      :class="[
                        `${ANIMATION_CLASS_PREFIX}animated`,
                        `${ANIMATION_CLASS_PREFIX}fast`,
                        hoverPreviewAnimation === item.value && `${ANIMATION_CLASS_PREFIX}${item.value}`,
                      ]"
                    >{{t(item.name)}}</div>
                  </div>
                </div>
              </div>
              <div class="mask" v-if="!popoverMaskHide"></div>
            </div>
          </template>
        </template>
        <Button class="element-animation-btn" @click="handleAnimationId = ''">
          <i-icon-park-outline:effects /> {{ t("添加动画") }}
        </Button>
      </Popover>
    </div>

    <div class="tip" v-else><i-icon-park-outline:click style="margin-right: 5px;" /> {{ t("选中画布中的元素添加动画") }}</div>

    <Divider />

    <Draggable
      class="animation-sequence"
      :modelValue="animationSequence"
      :animation="200"
      :scroll="true"
      :scrollSensitivity="50"
      handle=".sequence-content"
      itemKey="id"
      @end="handleDragEnd"
    >
      <template #item="{ element }">
        <div class="sequence-item" :class="[element.type, { 'active': handleElement?.id === element.elId }]" @click="selectElement(element.elId)">
          <div class="sequence-content">
            <div class="index">{{element.index}}</div>
            <div class="text">「{{t(element.elType)}}」{{t(element.animationEffect)}}</div>
            <div class="handler">
              <i-icon-park-outline:play-one class="handler-btn" v-tooltip="t('预览')" @click.stop="previewOne(element)" />
              <i-icon-park-outline:close-small class="handler-btn" v-tooltip="t('删除')" @click.stop="deleteAnimation(element.id)" />
            </div>
          </div>

          <div class="configs" v-if="!multiple && handleElementAnimation[0]?.elId === element.elId">
            <Divider :margin="16" />

            <div class="config-item">
              <div style="width: 35%;">{{ t("持续时长：") }}</div>
              <NumberInput
                :min="500"
                :max="3000"
                :step="500"
                :value="element.duration"
                @update:value="value => updateElementAnimationDuration(element.id, value)"
                style="width: 65%;"
              />
            </div>
            <div class="config-item">
              <div style="width: 35%;">{{ t("触发方式：") }}</div>
              <Select
                :value="element.trigger"
                @update:value="value => updateElementAnimationTrigger(element.id, value as AnimationTrigger)"
                style="width: 65%;"
                :options="[
                  { label: '主动触发', value: 'click' },
                  { label: '与上一动画同时', value: 'meantime' },
                  { label: '上一动画之后', value: 'auto' },
                ]"
              />
            </div>
            <div class="config-item">
              <Button style="width: 100%;" @click="openAnimationPool(element.id)"><i-icon-park-outline:switch /> {{ t("更换动画") }}</Button>
            </div>
          </div>
        </div>
      </template>
    </Draggable>

    <template v-if="animationSequence.length >= 2">
      <Divider />
      <Button @click="runAllAnimation()">
        <i-icon-park-outline:pause v-if="animateIn" /><i-icon-park-outline:play-one v-else /> {{ animateIn ? t("停止预览") : t("预览全部")}}
      </Button>
    </template>
  </div>
</template>

<script lang="ts" setup>
import { t } from '@/i18n'
import { computed, ref, watch, onBeforeUnmount } from 'vue'
import { nanoid } from 'nanoid'
import { storeToRefs } from 'pinia'
import { useMainStore, useSlidesStore } from '@/store'
import type { AnimationTrigger, AnimationType, PPTAnimation } from '@/types/slides'
import { startWipe, type PlaybackAnimation } from '@/utils/slideAnimations'
import {
  ENTER_ANIMATIONS,
  EXIT_ANIMATIONS,
  ATTENTION_ANIMATIONS,
  ANIMATION_DEFAULT_DURATION,
  ANIMATION_DEFAULT_TRIGGER,
  ANIMATION_CLASS_PREFIX,
} from '@/configs/animation'
import { ELEMENT_TYPE_ZH } from '@/configs/element'
import useHistorySnapshot from '@/hooks/useHistorySnapshot'
import useSelectElement from '@/hooks/useSelectElement'

import Tabs from '@/components/Tabs.vue'
import Divider from '@/components/Divider.vue'
import Button from '@/components/Button.vue'
import Draggable from 'vuedraggable'
import NumberInput from '@/components/NumberInput.vue'
import Select from '@/components/Select.vue'
import Popover from '@/components/Popover.vue'

const animationEffects: Record<string, string> = {}
for (const effect of ENTER_ANIMATIONS) {
  for (const animation of effect.children) {
    animationEffects[animation.value] = animation.name
  }
}
for (const effect of EXIT_ANIMATIONS) {
  for (const animation of effect.children) {
    animationEffects[animation.value] = animation.name
  }
}
for (const effect of ATTENTION_ANIMATIONS) {
  for (const animation of effect.children) {
    animationEffects[animation.value] = animation.name
  }
}

interface TabItem {
  key: AnimationType
  label: string
  color: string,
}

const animationTypes: AnimationType[] = ['in', 'out', 'attention']

const slidesStore = useSlidesStore()
const { handleElement, handleElementId, activeElementIdList, activeGroupElementId } = storeToRefs(useMainStore())
const multiple = computed(() => activeElementIdList.value.length > 1 && !activeGroupElementId.value)
const { currentSlide, formatedAnimations, currentSlideAnimations } = storeToRefs(slidesStore)

const tabs: TabItem[] = [
  { key: 'in', label: '入场', color: '#68a490' },
  { key: 'out', label: '退场', color: '#d86344' },
  { key: 'attention', label: '强调', color: '#e8b76a' },
]
const activeTab = ref('in')
const animateIn = ref(false)
watch(() => handleElementId.value, () => {
  animationPoolVisible.value = false
})

const hoverPreviewAnimation = ref('')
const animationPoolVisible = ref(false)

const { addHistorySnapshot } = useHistorySnapshot()
const { selectElement } = useSelectElement()

// 当前页面的动画列表
const animationSequence = computed(() => {
  const animationSequence = []
  for (let i = 0; i < formatedAnimations.value.length; i++) {
    const item = formatedAnimations.value[i]
    for (let j = 0; j < item.animations.length; j++) {
      const animation = item.animations[j]
      const el = currentSlide.value.elements.find(el => el.id === animation.elId)
      if (!el) continue

      const elType = ELEMENT_TYPE_ZH[el.type]
      const animationEffect = animationEffects[animation.effect]
      animationSequence.push({
        ...animation,
        index: j === 0 ? i + 1 : '',
        elType,
        animationEffect,
      })
    }
  }
  return animationSequence
})

// 当前选中元素的入场动画信息
const handleElementAnimation = computed(() => {
  const animations = currentSlideAnimations.value
  const animation = animations.filter(item => item.elId === handleElementId.value)
  return animation || []
})

// 删除元素动画
const deleteAnimation = (id: string) => {
  const animations = currentSlideAnimations.value.filter(item => item.id !== id)
  slidesStore.updateSlide({ animations })
  addHistorySnapshot()
}

// 拖拽修改动画顺序后同步数据
const handleDragEnd = (eventData: { newIndex: number; oldIndex: number }) => {
  const { newIndex, oldIndex } = eventData
  if (newIndex === undefined || oldIndex === undefined || newIndex === oldIndex) return

  const animations: PPTAnimation[] = JSON.parse(JSON.stringify(currentSlideAnimations.value))
  const animation = animations[oldIndex]
  animations.splice(oldIndex, 1)
  animations.splice(newIndex, 0, animation)

  slidesStore.updateSlide({ animations })
  addHistorySnapshot()
}

const previewTarget = (id: string) => document.getElementById('editable-element-' + id)?.firstElementChild as HTMLElement | null
const previewCleanups = new Set<() => void>()
let previewVersion = 0
const stopPreview = () => {
  previewVersion++
  for (const cleanup of previewCleanups) cleanup()
  previewCleanups.clear()
  animateIn.value = false
}
onBeforeUnmount(stopPreview)
watch(() => currentSlide.value?.id, stopPreview)

const runAnimation = async ({ elId, effect, duration, wipe }: Pick<PlaybackAnimation, 'elId' | 'effect' | 'duration' | 'wipe'>) => {
  const target = previewTarget(elId)
  if (!target) return
  const name = ANIMATION_CLASS_PREFIX + effect
  const animated = ANIMATION_CLASS_PREFIX + 'animated'
  target.style.setProperty('--animate-duration', duration + 'ms')
  const clearWipe = wipe && startWipe(target, wipe, duration)
  target.classList.add(animated, name)
  const cleanup = () => {
    target.classList.remove(animated, name)
    target.style.removeProperty('--animate-duration')
    clearWipe?.()
  }
  previewCleanups.add(cleanup)
  const playing = target.getAnimations().find(item => item instanceof CSSAnimation && item.animationName === effect)
  await playing?.finished.catch(() => {})
  if (previewCleanups.delete(cleanup)) cleanup()
}

const previewOne = (item: PPTAnimation) => {
  stopPreview()
  const group = formatedAnimations.value.find(group => group.animations.some(animation => animation.id === item.id))
  if (group && item.effect === 'wipeRight') {
    for (const animation of group.animations) if (animation.wipe) runAnimation(animation)
  }
  else runAnimation(item)
}

const runAllAnimation = async () => {
  if (animateIn.value) return stopPreview()
  stopPreview()
  const version = previewVersion
  animateIn.value = true
  const seen = new Set<string>()
  for (const item of animationSequence.value) {
    const target = previewTarget(item.elId)
    if (!target || seen.has(item.elId)) continue
    seen.add(item.elId)
    const visibility = target.style.visibility
    previewCleanups.add(() => target.style.visibility = visibility)
    if (item.type === 'in') target.style.visibility = 'hidden'
  }
  for (const group of formatedAnimations.value) {
    await Promise.all(group.animations.map(async item => {
      const target = previewTarget(item.elId)
      if (!target) return
      target.style.visibility = 'visible'
      await runAnimation(item)
      if (version === previewVersion && item.type === 'out') target.style.visibility = 'hidden'
    }))
    if (version !== previewVersion) return
  }
  stopPreview()
}

const addTimeline = () => {
  const items = activeElementIdList.value.map((elId, index): PPTAnimation => ({
    id: nanoid(10), elId, type: 'in', effect: 'wipeRight',
    duration: ANIMATION_DEFAULT_DURATION, trigger: index ? 'meantime' : 'click',
  }))
  slidesStore.updateSlide({ animations: [...currentSlideAnimations.value, ...items] })
  addHistorySnapshot()
  previewOne(items[0])
}

// 修改元素动画持续时间
const updateElementAnimationDuration = (id: string, duration: number) => {
  if (duration < 100 || duration > 5000) return

  const group = formatedAnimations.value.find(group => group.animations.some(item => item.id === id && item.wipe))
  const linked = new Set(group?.animations.filter(item => item.wipe).map(item => item.id))
  const animations = currentSlideAnimations.value.map(item => {
    if (item.id === id || linked.has(item.id)) return { ...item, duration }
    return item
  })
  slidesStore.updateSlide({ animations })
  addHistorySnapshot()
}

// 修改触发方式
const updateElementAnimationTrigger = (id: string, trigger: AnimationTrigger) => {
  const animations = currentSlideAnimations.value.map(item => {
    if (item.id === id) return { ...item, trigger }
    return item
  })
  slidesStore.updateSlide({ animations })
  addHistorySnapshot()
}

// 修改元素动画，并执行一次预览
const updateElementAnimation = (type: AnimationType, effect: string) => {
  const animations = currentSlideAnimations.value.map(item => {
    if (item.id === handleAnimationId.value) return { ...item, type, effect }
    return item
  })
  slidesStore.updateSlide({ animations })
  animationPoolVisible.value = false
  addHistorySnapshot()

  const animationItem = animations.find(item => item.id === handleAnimationId.value)
  if (animationItem) previewOne(animationItem)
}

const handleAnimationId = ref('')
// 添加元素动画，并执行一次预览
const addAnimation = (type: AnimationType, effect: string) => {
  if (handleAnimationId.value) {
    updateElementAnimation(type, effect)
    return
  }

  const animations: PPTAnimation[] = JSON.parse(JSON.stringify(currentSlideAnimations.value))
  animations.push({
    id: nanoid(10),
    elId: handleElementId.value,
    type,
    effect,
    duration: ANIMATION_DEFAULT_DURATION,
    trigger: ANIMATION_DEFAULT_TRIGGER,
  })
  slidesStore.updateSlide({ animations })
  animationPoolVisible.value = false
  addHistorySnapshot()

  previewOne(animations[animations.length - 1])
}

// 动画选择面板打开600ms后再移除遮罩层，否则打开面板后迅速滑入鼠标预览会导致抖动
const popoverMaskHide = ref(false)
const handlePopoverVisibleChange = (visible: boolean) => {
  if (visible) {
    setTimeout(() => popoverMaskHide.value = true, 600)
  }
  else popoverMaskHide.value = false
}

const openAnimationPool = (elementId: string) => {
  animationPoolVisible.value = true
  handleAnimationId.value = elementId
  handlePopoverVisibleChange(true)
}

const animations = {
  in: ENTER_ANIMATIONS,
  out: EXIT_ANIMATIONS,
  attention: ATTENTION_ANIMATIONS,
}
</script>

<style lang="scss" scoped>
$inColor: #68a490;
$outColor: #d86344;
$attentionColor: #e8b76a;

.element-animation-panel {
  height: 100%;
  display: flex;
  flex-direction: column;
}
.element-animation {
  height: 32px;
  display: flex;
  align-items: center;
}
.element-animation-btn {
  width: 100%;
}
.wipe-hint {
  color: #64666c;
  font-size: 12px;
  margin-top: 8px;
  line-height: 1.5;
}
.config-item {
  display: flex;
  align-items: center;

  & + .config-item {
    margin-top: 5px;
  }
}
.tip {
  height: 32px;
  display: flex;
  justify-content: center;
  align-items: center;
  font-style: italic;
}
.animation-pool {
  width: 400px;
  height: 500px;
  overflow-y: auto;
  overflow-x: hidden;
  font-size: 12px;
  margin-right: -10px;
  padding-right: 5px;
  position: relative;

  .mask {
    @include absolute-0();
  }

  &.in .type-title {
    border-left-color: $inColor;
    background-color: rgba($color: $inColor, $alpha: .15);
  }
  &.out .type-title {
    border-left-color: $outColor;
    background-color: rgba($color: $outColor, $alpha: .15);
  }
  &.attention .type-title {
    border-left-color: $attentionColor;
    background-color: rgba($color: $attentionColor, $alpha: .15);
  }
}
.pool-type:not(:last-child) {
  margin-bottom: 5px;
}
.type-title {
  width: 100%;
  font-size: 13px;
  margin-bottom: 10px;
  border-left: 4px solid #aaa;
  background-color: #eee;
  padding: 4px 0 4px 10px;
}
.pool-item-wrapper {
  @include flex-grid-layout();
}
.pool-item {
  @include flex-grid-layout-children(4, 24%);

  margin-bottom: 5px;
  height: 40px;
  line-height: 40px;
  text-align: center;
  cursor: pointer;
}
.animation-box {
  background-color: $lightGray;
  border-radius: $borderRadius;
}

.animation-sequence {
  flex: 1;
  padding-right: 12px;
  margin-right: -12px;

  @include overflow-overlay();
}
.sequence-item {
  border: 1px solid $borderColor;
  padding: 8px;
  border-radius: $borderRadius;
  margin-bottom: 8px;
  transition: all .5s;

  &.in.active {
    border-color: $inColor;
  }
  &.out.active {
    border-color: $outColor;
  }
  &.attention.active {
    border-color: $attentionColor;
  }
  &.active {
    height: auto;
  }

  .sequence-content {
    display: flex;
    align-items: center;
    cursor: grab;

    &:active {
      cursor: grabbing;
    }

    .index {
      flex: 1;
    }
    .text {
      flex: 6;
    }
    .handler {
      flex: 2;
      font-size: 15px;
      text-align: right;
    }
    .handler-btn {
      margin-left: 8px;
      cursor: pointer;
    }
  }
}
</style>
