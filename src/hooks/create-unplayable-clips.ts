import { createSignal } from 'solid-js'
import type { UnplayableItem } from '@daw-browser/audio-engine/portable-clip-projector'

// The clips the last playback left out, by id, with the reason the timeline shows on each. A playback that prepares
// replaces the whole list, so a clip that plays again loses its mark.
export const createUnplayableClips = () => {
  const [reasons, setReasons] = createSignal<ReadonlyMap<string, string>>(new Map())

  return {
    reasonOf: (clipId: string) => reasons().get(clipId),
    report: (items: readonly UnplayableItem[]) => { setReasons(new Map(items.map(({ id, reason }) => [id, reason]))) },
  }
}
