import { createDeviceTapHub } from "@daw-browser/audio-engine/device-tap"
import type { PortablePlaybackState } from "~/lib/portable-playback-state"
import type { PortableSession } from "~/lib/portable-paged-sources"

// The device tap of the browser renderer: the measured track is chosen on whichever session renders now, and that
// session's blocks go to the subscribers.
export const createPlaybackDeviceTap = (playback: PortablePlaybackState) => {
  const hub = createDeviceTapHub((nodeId) => playback.active?.selectDeviceTapNode?.(nodeId))
  let unsubscribe: (() => void) | undefined

  return {
    subscribeChain: hub.subscribeChain,
    subscribeActivity: hub.subscribeActivity,
    // Call after `playback.active` changed: the new session measures the subscribed track, and the old one's levels are gone.
    attach: (session: PortableSession | undefined) => {
      unsubscribe?.()
      unsubscribe = session?.onDeviceTap?.(hub.push)
      hub.reset()
    },
  }
}

export type PlaybackDeviceTap = ReturnType<typeof createPlaybackDeviceTap>
