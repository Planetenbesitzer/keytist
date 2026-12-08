<template>
  <div 
    class="screen-slide"
    :style="{
      width: viewportSize + 'px',
      height: viewportSize * viewportRatio + 'px',
      transform: `scale(${scale})`,
    }"
  >
    <div class="background" :style="{ ...backgroundStyle }"></div>
    <HtmlSlide v-if="slide.html" :key="slide.id" :source="slide.html.source" :sourceWidth="slide.html.width" :sourceHeight="slide.html.height"
      :left="slide.html.left" :top="slide.html.top" :scale="slide.html.scale" :width="viewportSize" :height="viewportSize * viewportRatio" interactive
      :keyboardNavigation="!isAudienceMode" :keyboardActive="keyboardActive" :playbackActive="keyboardActive" @presentation-key="forwardPresentationKey" />
    <ScreenElement
      v-for="(element, index) in slide.elements"
      :key="element.id"
      :elementInfo="element"
      :elementIndex="index + 1"
      :animationIndex="animationIndex"
      :turnSlideToId="turnSlideToId"
      :manualExitFullscreen="manualExitFullscreen"
    />
  </div>
</template>

<script lang="ts" setup>
import { computed, provide } from 'vue'
import { storeToRefs } from 'pinia'
import { useSlidesStore } from '@/store'
import type { Slide } from '@/types/slides'
import { injectKeySlideId } from '@/types/injectKey'
import useSlideBackgroundStyle from '@/hooks/useSlideBackgroundStyle'

import ScreenElement from './ScreenElement.vue'
import HtmlSlide from '@/components/HtmlSlide.vue'

const props = defineProps<{
  slide: Slide
  scale: number
  animationIndex: number
  turnSlideToId: (id: string) => void
  manualExitFullscreen: () => void
}>()

const { viewportRatio, viewportSize, slides, slideIndex } = storeToRefs(useSlidesStore())
const isAudienceMode = new URLSearchParams(window.location.search).get('mode') === 'audience'
const keyboardActive = computed(() => slides.value[slideIndex.value]?.id === props.slide.id)
const forwardPresentationKey = (key: string) => {
  if (!isAudienceMode && keyboardActive.value) document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
}

const background = computed(() => props.slide.background)
const { backgroundStyle } = useSlideBackgroundStyle(background)

const slideId = computed(() => props.slide.id)
provide(injectKeySlideId, slideId)
</script>

<style lang="scss" scoped>
.screen-slide {
  position: absolute;
  top: 0;
  left: 0;
  transform-origin: 0 0;
  overflow: hidden;
}
.background {
  width: 100%;
  height: 100%;
  background-position: center;
  position: absolute;
}
</style>
