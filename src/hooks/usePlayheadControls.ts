import { type Accessor, onCleanup } from 'solid-js'

import type { AudioEngine } from '@daw-browser/audio-engine/audio-engine'
import type { PreparedStretchArtifactRepository } from '@daw-browser/audio-engine/prepared-stretch-store'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import { useTimelinePlayback } from './useTimelinePlayback'
import type { LivePlaybackCompileContext, LivePlaybackSnapshotCompilation, LivePlaybackTransport } from '~/lib/live-playback-snapshot'
import type { AudioPcmSourceResolver } from '~/lib/audio-pcm-source-resolver'
import type { SampledInstrumentRegionBudget } from '~/lib/sampled-instrument-region-budget'
import type { NativeInstrumentPreparation } from '~/lib/desktop/native-instrument-budget-policy'
import type { NativePlaybackFault } from '~/lib/desktop/native-playback-controller'
import type { PlaybackAcceptanceObserver } from '~/lib/desktop/acceptance-observer'

type Options = {
  audioEngine: AudioEngine
  tracks: Accessor<RuntimeTrack[]>
  bpm?: Accessor<number>
  resolveAudioSource?: AudioPcmSourceResolver
  loopEnabled?: Accessor<boolean>
  loopStartSec?: Accessor<number>
  loopEndSec?: Accessor<number>
  pixelsPerSecond: Accessor<number>
  visibleStartSec?: Accessor<number>
  preflightPlayback?: () => Promise<boolean>
  requiresNativeAudio?: boolean
  nativePlayback?: {
    enabled: Accessor<boolean>
    projectId?: Accessor<string>
    projectGeneration?: Accessor<number>
    outputDeviceId?: Accessor<string>
    isRecording?: Accessor<boolean>
    keepLatencyNodeIds?: Accessor<ReadonlySet<string>>
    playbackInputs?: Accessor<object>
    getDesiredProcessorState?: NonNullable<Parameters<typeof useTimelinePlayback>[2]>["getDesiredProcessorState"]
    getProcessorTarget?: NonNullable<Parameters<typeof useTimelinePlayback>[2]>["getProcessorTarget"]
    compileSnapshot: (transport: LivePlaybackTransport, context?: LivePlaybackCompileContext) => Promise<LivePlaybackSnapshotCompilation>
    captureNativeVstStates?: (capture: { projectId: string; instanceIds: readonly string[] }) => Promise<void>
    reportFault?: (fault: NativePlaybackFault, options?: { retainPlayback: true }) => void
    instrumentBudget?: SampledInstrumentRegionBudget
    onInstrumentPreparation?: (trackIds: readonly string[], status: NativeInstrumentPreparation) => void
    createPreparedStretchRepository?: () => PreparedStretchArtifactRepository
    acceptance?: PlaybackAcceptanceObserver
  }
  portableBrowserPlayback?: {
    projectGeneration?: Accessor<number>
    compileSnapshot: (transport: LivePlaybackTransport, context?: LivePlaybackCompileContext) => Promise<LivePlaybackSnapshotCompilation>
    reportFault?: (message: string) => void
    createPreparedStretchRepository?: () => PreparedStretchArtifactRepository
  }
}

export function usePlayheadControls({ audioEngine, tracks, bpm, resolveAudioSource, loopEnabled, loopStartSec, loopEndSec, pixelsPerSecond, visibleStartSec, preflightPlayback, requiresNativeAudio, nativePlayback, portableBrowserPlayback }: Options) {
  const playback = useTimelinePlayback(audioEngine, {
    bpm,
    loopEnabled,
    loopStartSec,
    loopEndSec,
    getTracks: tracks,
    preflightPlayback,
  }, nativePlayback ? { ...nativePlayback, requiresNativeAudio, resolveAudioSource } : undefined, portableBrowserPlayback ? { ...portableBrowserPlayback, resolveAudioSource } : undefined)

  let scrollEl: HTMLDivElement | undefined
  let scrubbing = false
  let scrubListenersActive = false

  const setScrollElement = (el?: HTMLDivElement) => {
    scrollEl = el
  }

  const stopScrub = () => {
    if (!scrubbing) return
    scrubbing = false
    scrubListenersActive = false
    window.removeEventListener('pointermove', onScrubMove)
    window.removeEventListener('pointerup', onScrubEnd)
    window.removeEventListener('pointercancel', onScrubEnd)
  }

  const onScrubMove = (event: PointerEvent) => {
    moveScrub(event.clientX)
  }

  const moveScrub = (clientX: number) => {
    if (!scrubbing || !scrollEl) return
    const rect = scrollEl.getBoundingClientRect()
    const sec = Math.max(0, (visibleStartSec?.() ?? 0) + (clientX - rect.left) / pixelsPerSecond())
    playback.setPlayhead(sec, tracks())
  }

  const onScrubEnd = () => {
    stopScrub()
  }

  const startScrub = (clientX: number, options?: { listen?: boolean }) => {
    if (!scrollEl) return
    const rect = scrollEl.getBoundingClientRect()
    const sec = Math.max(0, (visibleStartSec?.() ?? 0) + (clientX - rect.left) / pixelsPerSecond())
    playback.setPlayhead(sec, tracks())
    scrubbing = true

    if (options?.listen === false || scrubListenersActive) return
    scrubListenersActive = true
    window.addEventListener('pointermove', onScrubMove)
    window.addEventListener('pointerup', onScrubEnd)
    window.addEventListener('pointercancel', onScrubEnd)
  }

  const requestPlay = async () => {
    await playback.handlePlay(tracks())
  }

  onCleanup(() => {
    stopScrub()
  })

  return {
    ...playback,
    requestPlay,
    startScrub,
    moveScrub,
    stopScrub,
    setScrollElement,
  }
}
