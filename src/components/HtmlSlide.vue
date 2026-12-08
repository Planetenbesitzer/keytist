<template>
  <div class="html-slide" :data-ready="ready ? 'true' : 'false'"
    :style="{ width: `${width}px`, height: `${height}px`, transform: placementTransform, pointerEvents: interactive ? 'auto' : 'none' }">
    <iframe ref="frameElement" :width="virtualWidth" :height="virtualHeight" :style="iframeStyle" sandbox="allow-scripts allow-forms"
      :title="t('HTML 幻灯片')" referrerpolicy="no-referrer" :tabindex="interactive ? 0 : -1"
      :allow="playbackActive === undefined ? undefined : 'autoplay'"
      :aria-hidden="!interactive" :data-ready="ready ? 'true' : 'false'" @load="handleLoad" />
  </div>
</template>

<script setup lang="ts">
import { t } from '@/i18n'
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { getHtmlPlacementTransform } from '@/utils/htmlPlacement'
import { presentationKey, withPresentationKeyboard } from '@/utils/presentationKeyboard'

const props = withDefaults(defineProps<{ source: string; width: number; height: number; sourceWidth?: number; sourceHeight?: number; left?: number; top?: number; scale?: number; interactive?: boolean; keyboardNavigation?: boolean; keyboardActive?: boolean; playbackActive?: boolean }>(), { interactive: false, keyboardNavigation: false, keyboardActive: true, playbackActive: undefined })
const emit = defineEmits<{ (event: 'presentation-key', key: string): void }>()
const placementTransform = computed(() => getHtmlPlacementTransform(props))
const virtualWidth = computed(() => props.sourceWidth ?? props.width)
const virtualHeight = computed(() => props.sourceHeight ?? props.height)
const iframeStyle = computed(() => {
  const scale = Math.min(props.width / virtualWidth.value, props.height / virtualHeight.value)
  return { width: `${virtualWidth.value}px`, height: `${virtualHeight.value}px`, left: `${(props.width - virtualWidth.value * scale) / 2}px`, top: `${(props.height - virtualHeight.value * scale) / 2}px`, transform: `scale(${scale})` }
})
const ready = ref(false)
const hasKeyboardBridge = computed(() => props.interactive && props.keyboardNavigation)
// Probe a trusted blank document before loading the playback copy, avoiding a
// first-navigation innerWidth=0 race. The stored user source stays unchanged.
const frameElement = ref<HTMLIFrameElement>()
let playbackSource = ''
let navigationToken = ''
let mounted = false
let frame = 0
let focusFrame = 0
let loadGeneration = 0
let cleanupProbe: (() => void) | undefined
let lastParentFocus: HTMLElement | undefined
let lastPlaybackActive: boolean | undefined
const notifyPlayback = (active: boolean, force = false) => {
  // Only presentation instances opt in. Editor, thumbnail and PDF instances
  // never grant autoplay or announce an active playback lifecycle.
  if (props.playbackActive === undefined || (!force && active === lastPlaybackActive)) return
  lastPlaybackActive = active
  frameElement.value?.contentWindow?.postMessage({ type: 'keytist:playback', active }, '*')
}
const rememberParentFocus = (event?: FocusEvent) => {
  const target = event?.target ?? document.activeElement
  if (target instanceof HTMLElement && target !== frameElement.value && target !== document.body && target !== document.documentElement) lastParentFocus = target
}
const guardFocus = () => {
  if (!mounted || props.interactive || document.activeElement !== frameElement.value) return
  frameElement.value?.blur()
  if (lastParentFocus?.isConnected) lastParentFocus.focus({ preventScroll: true })
}
const checkFrameFocus = () => {
  cancelAnimationFrame(focusFrame)
  focusFrame = requestAnimationFrame(guardFocus)
}
const receivePresentationKey = (event: MessageEvent) => {
  if (event.source === frameElement.value?.contentWindow && event.data?.type === 'keytist:playback-ready') {
    notifyPlayback(props.playbackActive === true, true)
    return
  }
  if (!props.interactive || !props.keyboardNavigation || !props.keyboardActive || !ready.value || event.source !== frameElement.value?.contentWindow || event.data?.studioSlideKey !== navigationToken) return
  if (typeof event.data.key !== 'string') return
  const key = presentationKey(new KeyboardEvent('keydown', { key: event.data.key }), 'screen')
  if (key) emit('presentation-key', key)
}
const loadSource = async () => {
  const generation = ++loadGeneration
  if (ready.value) notifyPlayback(false)
  lastPlaybackActive = undefined
  ready.value = false
  cleanupProbe?.()
  cancelAnimationFrame(frame)
  if (!mounted) return
  await nextTick()
  const target = frameElement.value
  if (!mounted || generation !== loadGeneration || !target) return
  const width = Math.round(virtualWidth.value), height = Math.round(virtualHeight.value)
  const token = crypto.randomUUID()
  navigationToken = token
  playbackSource = hasKeyboardBridge.value ? withPresentationKeyboard(props.source, token, 'screen', presentationKey.toString()) : props.source
  const cleanup = () => {
    window.removeEventListener('message', receiveViewport)
    if (cleanupProbe === cleanup) cleanupProbe = undefined
  }
  const receiveViewport = (event: MessageEvent) => {
    if (event.source !== target.contentWindow || event.data?.studioViewport !== token || event.data.width !== width || event.data.height !== height) return
    cleanup()
    if (mounted && generation === loadGeneration) target.srcdoc = playbackSource
  }
  cleanupProbe = cleanup
  window.addEventListener('message', receiveViewport)
  const probe = `(()=>{const check=()=>{if(innerWidth===${width}&&innerHeight===${height})parent.postMessage({studioViewport:${JSON.stringify(token)},width:innerWidth,height:innerHeight},'*');else setTimeout(check,16)};check()})()`
  target.srcdoc = `<!doctype html><html><head><meta charset="utf-8"></head><body><script>${probe}<${'/'}script></body></html>`
}
const handleLoad = () => {
  if (frameElement.value?.srcdoc !== playbackSource) return
  const generation = loadGeneration
  // A srcdoc load can precede activation of its transformed compositor surface.
  // Two paint opportunities make readiness useful for clicks and export too.
  frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => {
      if (mounted && generation === loadGeneration && frameElement.value?.srcdoc === playbackSource) {
        ready.value = true
        notifyPlayback(props.playbackActive === true)
      }
    })
  })
}
// Disabling interaction while freezing must preserve the live preview state.
// Reload only when the actual source, viewport or injected bridge changes.
watch([() => props.source, hasKeyboardBridge, virtualWidth, virtualHeight], loadSource)
watch(() => props.playbackActive, active => {
  if (ready.value) notifyPlayback(active === true)
})
watch(() => props.keyboardActive, (enabled, wasEnabled) => {
  // Adjacent slides stay mounted for transitions. Do not leave keyboard focus
  // inside the previous slide after a forwarded key changes the current page.
  if (props.keyboardNavigation && wasEnabled && !enabled && document.activeElement === frameElement.value) frameElement.value?.blur()
})
onMounted(() => {
  mounted = true
  rememberParentFocus()
  document.addEventListener('focusin', rememberParentFocus, true)
  window.addEventListener('blur', checkFrameFocus)
  window.addEventListener('message', receivePresentationKey)
  frameElement.value?.addEventListener('focus', checkFrameFocus)
  void loadSource()
})
onBeforeUnmount(() => {
  notifyPlayback(false)
  mounted = false
  cancelAnimationFrame(frame)
  cancelAnimationFrame(focusFrame)
  cleanupProbe?.()
  document.removeEventListener('focusin', rememberParentFocus, true)
  window.removeEventListener('blur', checkFrameFocus)
  window.removeEventListener('message', receivePresentationKey)
  frameElement.value?.removeEventListener('focus', checkFrameFocus)
})
</script>

<style scoped>
.html-slide { position: absolute; top: 0; left: 0; overflow: hidden; z-index: 0; transform-origin: 0 0; }
iframe { display: block; position: absolute; border: 0; transform-origin: 0 0; }
</style>
