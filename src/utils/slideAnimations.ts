import type { PPTAnimation, Slide } from '@/types/slides'

export interface PlaybackAnimation extends PPTAnimation {
  wipe?: { start: number; end: number; arrowLength?: number }
}
export interface AnimationGroup {
  animations: PlaybackAnimation[]
  autoNext: boolean
}

/** Resolve triggers without changing the slide. Simultaneous wipes use a
 * single moving edge in slide coordinates, including the gaps between labels. */
export const groupSlideAnimations = (slide: Slide | undefined): AnimationGroup[] => {
  if (!slide?.animations?.length) return []
  const elements = new Map(slide.elements.map(el => [el.id, el]))
  const groups: AnimationGroup[] = []
  for (const animation of slide.animations) {
    if (!elements.has(animation.elId)) continue
    const last = groups[groups.length - 1]
    if (last && animation.trigger === 'meantime') {
      last.animations = last.animations.filter(item => item.elId !== animation.elId)
      last.animations.push(animation)
    }
    else {
      if (last && animation.trigger === 'auto') last.autoNext = true
      groups.push({ animations: [animation], autoNext: false })
    }
  }
  for (const group of groups) {
    const wipes = group.animations.filter(item => item.effect === 'wipeRight')
    if (!wipes.length) continue
    let left = Infinity, right = -Infinity
    for (const item of wipes) {
      const el = elements.get(item.elId)!
      const width = el.type === 'line' ? Math.max(el.start[0], el.end[0]) : el.width
      left = Math.min(left, el.left)
      right = Math.max(right, el.left + width)
    }
    group.animations = group.animations.map(item => {
      if (item.effect !== 'wipeRight') return item
      const el = elements.get(item.elId)!
      const arrowLength = el.type === 'line' && !el.points[0] && el.points[1] === 'arrow' &&
        !el.broken && !el.broken2 && !el.curve && !el.cubic && el.start[1] === el.end[1] && el.start[0] === 0
        ? el.end[0] : undefined
      return { ...item, duration: wipes[0].duration, wipe: { start: left - el.left, end: right - el.left, arrowLength } }
    })
  }
  return groups
}

/** Shared by the editor, presentation and standalone HTML. The transparent
 * marker path can move independently of the actual line and its dash pattern. */
export const startWipe = (target: HTMLElement, wipe: NonNullable<PlaybackAnimation['wipe']>, duration: number) => {
  const { start, end, arrowLength } = wipe
  target.style.setProperty('--wipe-start', start + 'px')
  target.style.setProperty('--wipe-end', end + 'px')
  let tip: Animation | undefined
  if (arrowLength && end > start && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const marker = target.querySelector('path[marker-end]')
    const speed = duration / (end - start)
    tip = marker?.animate([
      { transform: 'translateX(' + -arrowLength + 'px)', opacity: 0, offset: 0 },
      { transform: 'translateX(' + -arrowLength + 'px)', opacity: 1, offset: 0.001 },
      { transform: 'translateX(0)', opacity: 1 },
    ], { duration: arrowLength * speed, delay: -start * speed, fill: 'backwards' })
  }
  return () => {
    tip?.cancel()
    target.style.removeProperty('--wipe-start')
    target.style.removeProperty('--wipe-end')
  }
}
