import type { Slide } from '@/types/slides'
import { embedAudioSources } from './nativeAudio'
import { embedVideoSources } from './nativeVideo'

/** Complete media conversion before any detached save snapshot is committed. */
export const embedMediaSources = async (document: { slides: Slide[] }): Promise<void> => {
  await embedAudioSources(document)
  await embedVideoSources(document)
}
