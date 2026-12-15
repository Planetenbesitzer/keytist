import type { AnimationGroup, startWipe } from './slideAnimations'

/** Serialized into the standalone viewer. Keep all dependencies explicit. */
export const createViewerAnimations = (
  section: HTMLElement, groups: AnimationGroup[], wipe: typeof startWipe, updateControls: () => void,
) => {
  const nodes = new Map<string, HTMLElement>()
  for (const wrapper of Array.from(section.querySelectorAll<HTMLElement>('[data-build-id]'))) {
    nodes.set(wrapper.dataset.buildId!, wrapper)
  }
  let position = 0, generation = 0, playing = false
  const cleanups = new Set<() => void>()
  const stop = () => {
    generation++
    for (const cleanup of cleanups) cleanup()
    cleanups.clear()
    playing = false
  }
  const render = () => {
    const visible = new Map<string, boolean>()
    groups.forEach((group, index) => {
      for (const { elId, type } of group.animations) {
        if (!visible.has(elId)) visible.set(elId, type !== 'in')
        if (index < position && type !== 'attention') visible.set(elId, type === 'in')
      }
    })
    for (const [id, node] of nodes) node.style.display = visible.get(id) === false ? 'none' : ''
    updateControls()
  }
  const run = async () => {
    const group = groups[position]
    if (!group || playing) return
    const version = ++generation
    playing = true
    position++
    await Promise.all(group.animations.map(async item => {
      const wrapper = nodes.get(item.elId)
      const target = wrapper?.firstElementChild as HTMLElement | null
      if (!wrapper || !target) return
      wrapper.style.display = ''
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
      const clearWipe = item.wipe && wipe(target, item.wipe, item.duration)
      target.style.animationName = item.effect
      target.style.animationDuration = item.duration + 'ms'
      target.style.animationTimingFunction = item.wipe ? 'linear' : 'ease'
      target.style.animationFillMode = 'both'
      const cleanup = () => {
        target.style.animation = 'none'
        clearWipe?.()
      }
      cleanups.add(cleanup)
      const animation = target.getAnimations().find(a => a instanceof CSSAnimation && a.animationName === item.effect)
      await animation?.finished.catch(() => {})
      if (version !== generation) return
      cleanup()
      cleanups.delete(cleanup)
      if (item.type === 'out') wrapper.style.display = 'none'
    }))
    if (version !== generation) return
    playing = false
    render()
    if (group.autoNext) run()
  }
  return {
    get hasNext() {
      return playing || position < groups.length
    },
    get hasPrevious() {
      return position > 0
    },
    enter(backwards: boolean) {
      stop()
      position = backwards ? groups.length : 0
      render()
      if (!backwards && groups[0]?.animations.every(item => item.trigger !== 'click')) run()
    },
    step(direction: number) {
      if (direction > 0 && this.hasNext) {
        run()
        updateControls()
        return true
      }
      if (direction < 0 && this.hasPrevious) {
        stop()
        position--
        render()
        return true
      }
      return false
    },
    // Print every object and restore the previous build on return.
    suspend() {
      stop()
      for (const node of nodes.values()) node.style.display = ''
    },
    render,
  }
}
