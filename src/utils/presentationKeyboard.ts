export type PresentationKeyboardMode = 'screen' | 'viewer'

/** Shared by the player and its sandboxed pages; keep this function self-contained. */
export const presentationKey = (event: KeyboardEvent, mode: PresentationKeyboardMode): string | undefined => {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return
  const keys = mode === 'screen'
    ? ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', ' ', 'Enter', 'Escape']
    : ['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', ' ', 'Home', 'End']
  if (!keys.includes(event.key)) return
  // Page keys remain a way to change slides while a control owns the arrow keys.
  if (event.key === 'PageUp' || event.key === 'PageDown' || event.key === 'Escape') return event.key
  const target = event.composedPath().find(item => item instanceof Element) as HTMLElement | undefined
  if (target?.isContentEditable || target?.closest('input,textarea,select,video,audio,[contenteditable]:not([contenteditable="false"]),[role="slider"],[role="spinbutton"],[role="textbox"],[role="combobox"],[role="listbox"],[role="menu"],[role="tree"],[role="grid"],[role="tablist"]')) return
  if ((event.key === ' ' || event.key === 'Enter') && target?.closest('button,[role="button"],[role="checkbox"],[role="radio"],a[href],summary')) return
  return event.key
}

/** Only the playback copy gains a bridge; the saved HTML source is untouched. */
export const withPresentationKeyboard = (source: string, token: string, mode: PresentationKeyboardMode, keyFilterSource: string): string => {
  // Pass the filter explicitly so serializing this function survives minification.
  const script = `(()=>{const keyFor=${keyFilterSource};window.addEventListener('keydown',event=>{const key=keyFor(event,${JSON.stringify(mode)});if(!key)return;event.preventDefault();parent.postMessage({studioSlideKey:${JSON.stringify(token)},key},'*')})})()`
  return source + `<script>${script}<${'/'}script>`
}
