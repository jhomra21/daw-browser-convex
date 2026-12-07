import { DEFAULT_BPM } from '@daw-browser/timeline-core/project-defaults'
import { onCleanup, type Accessor } from 'solid-js'

import type { convexApi, convexClient } from '~/lib/convex'
import { persistClipTimingAndAudioWarp } from '~/lib/clip-mutations'
import { calculateAudioLeftResizeTiming } from '~/lib/audio-left-resize-timing'
import { audioWarpEqual, isLocalId } from '@daw-browser/shared'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import { buildClipTimingHistoryEntry } from '~/lib/undo/builders'
import { quantizeSecToGrid } from '~/lib/timeline-utils'
import { isKeyboardEventOwnedByOverlay } from '~/lib/keyboard-event-target'
import type { Track } from '@daw-browser/timeline-core/types'
import { clipFadesEqual, transformClipFadesForDuration, type ClipFades } from '@daw-browser/timeline-core/clip-fades'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import type { HistoryEntry } from '~/lib/undo/types'
import type { TrackEdit } from './useTimelineHistory'

import type { TimelineSelectionController } from '~/lib/timeline-selection'

const MIN_CLIP_SEC = 0.05

type ResizeState = {
  trackId: Track['id']
  clipId: string
  edge: 'left' | 'right'
}

type ClipResizeOptions = {
  tracks: Accessor<RuntimeTrack[]>
  draftClipTiming?: (clipId: string) => Partial<RuntimeTrack['clips'][number]> | undefined
  setDraftClipTiming: (clipId: string, patch: { startSec?: number; duration?: number; leftPadSec?: number; bufferOffsetSec?: number; audioWarp?: RuntimeTrack['clips'][number]['audioWarp']; fades?: ClipFades; midiOffsetBeats?: number } | null) => void
  commitClipTiming: (clipId: string, patch: { startSec: number; duration: number; leftPadSec?: number; bufferOffsetSec?: number; audioWarp?: RuntimeTrack['clips'][number]['audioWarp']; fades?: ClipFades; midiOffsetBeats?: number }) => void
  canWriteClip: (clipId: string) => boolean
  canEditClip?: (clipId: string) => boolean
  selection: TimelineSelectionController
  convexClient: typeof convexClient
  convexApi: typeof convexApi
  userId: Accessor<string | undefined>
  getScrollElement: () => HTMLDivElement | undefined
  bpm: Accessor<number>
  gridEnabled: Accessor<boolean>
  gridDenominator: Accessor<number>
  pixelsPerSecond: Accessor<number>
  visibleStartSec?: Accessor<number>
  rescheduleChangedClips: (clipIds: string[]) => void
  projectId: Accessor<string | undefined>
  historyPush: (entry: HistoryEntry, mergeKey?: string, mergeWindowMs?: number) => void
  trackEdit: TrackEdit
}

type ClipResizeHandlers = {
  onClipResizeStart: (trackId: Track['id'], clipId: string, edge: 'left' | 'right', event: PointerEvent) => void
  isResizing: () => boolean
}

export function useClipResize(options: ClipResizeOptions): ClipResizeHandlers {
  const {
    tracks,
    setDraftClipTiming,
    commitClipTiming,
    canWriteClip,
    canEditClip,
    selection,
    convexClient,
    convexApi,
    userId,
    getScrollElement,
  } = options

  let clipResizing = false
  let resizing: ResizeState | null = null
  let resizeOrigStart = 0
  let resizeOrigDuration = 0
  let resizeOrigPad = 0
  let resizeFixedLeft = 0
  let resizeFixedRight = 0
  let resizeOrigBufferOffset = 0
  let resizeOrigAudioWarp: RuntimeTrack['clips'][number]['audioWarp']
  let resizeOrigMidiOffsetBeats = 0
  let resizeOrigFades: ClipFades | undefined
  let resizeBaselineAudioClip: RuntimeTrack['clips'][number] | null = null
  let resizeTrackIndex = -1
  let resizeClip: RuntimeTrack['clips'][number] | null = null
  let resizeClipArraySnapshot: RuntimeTrack['clips'] | null = null
  let resizePreviousClipEnd = 0
  let resizeNextClipStart = Number.POSITIVE_INFINITY
  let activeResizePointerId: number | null = null
  let activeResizeCaptureTarget: HTMLElement | null = null

  const removeResizeListeners = () => {
    window.removeEventListener('pointermove', onResizePointerMove)
    window.removeEventListener('pointerup', onResizePointerUp, { capture: true })
    window.removeEventListener('pointercancel', onResizePointerCancel, { capture: true })
    window.removeEventListener('keydown', onResizeKeyDown, { capture: true })
    window.removeEventListener('blur', cancelResize)

    if (activeResizeCaptureTarget && activeResizePointerId !== null) {
      activeResizeCaptureTarget.removeEventListener('lostpointercapture', onResizePointerCancel)

      try {
        if (activeResizeCaptureTarget.hasPointerCapture(activeResizePointerId)) {
          activeResizeCaptureTarget.releasePointerCapture(activeResizePointerId)
        }
      } catch {}
    }

    activeResizePointerId = null
    activeResizeCaptureTarget = null
  }

  const onClipResizeStart = (trackId: Track['id'], clipId: string, edge: 'left' | 'right', event: PointerEvent) => {
    event.preventDefault()
    event.stopPropagation()
    const currentTracks = tracks()
    const track = currentTracks.find(t => t.id === trackId)
    const clip = track?.clips.find(c => c.id === clipId)

    if (!track || !clip) return

    if (canEditClip && !canEditClip(clipId)) return

    if (!canWriteClip(clipId)) return

    clipResizing = true
    resizing = { trackId, clipId, edge }
    resizeOrigStart = clip.startSec
    resizeOrigDuration = clip.duration
    resizeOrigPad = clip.leftPadSec ?? 0
    resizeFixedLeft = clip.startSec
    resizeFixedRight = clip.startSec + clip.duration
    resizeOrigBufferOffset = clip.bufferOffsetSec ?? 0
    resizeOrigAudioWarp = clip.audioWarp
    resizeOrigMidiOffsetBeats = clip.midiOffsetBeats ?? 0
    resizeOrigFades = clip.fades
    resizeBaselineAudioClip = { ...clip }
    resizeTrackIndex = currentTracks.indexOf(track)
    resizeClip = clip
    resizeClipArraySnapshot = track.clips
    resizePreviousClipEnd = 0
    resizeNextClipStart = Number.POSITIVE_INFINITY

    for (const other of track.clips) {
      if (other.id === clip.id) continue
      const end = other.startSec + other.duration

      if (end <= resizeOrigStart && end > resizePreviousClipEnd) {
        resizePreviousClipEnd = end
      }

      if (other.startSec >= resizeOrigStart && other.startSec < resizeNextClipStart) {
        resizeNextClipStart = other.startSec
      }
    }

    selection.selectPrimaryClip({ trackId, clipId })

    if (event.currentTarget instanceof HTMLElement) {
      activeResizePointerId = event.pointerId
      activeResizeCaptureTarget = event.currentTarget

      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {}

      event.currentTarget.addEventListener('lostpointercapture', onResizePointerCancel)
    }

    window.addEventListener('pointermove', onResizePointerMove)
    window.addEventListener('pointerup', onResizePointerUp, { capture: true })
    window.addEventListener('pointercancel', onResizePointerCancel, { capture: true })
    window.addEventListener('keydown', onResizeKeyDown, { capture: true })
    window.addEventListener('blur', cancelResize)
  }

  const isForeignResizePointer = (event: PointerEvent) => (
    activeResizePointerId !== null && event.pointerId !== activeResizePointerId
  )

  const readResizeTrack = (trackId: Track['id'], currentTracks: RuntimeTrack[]) => {
    const indexedTrack = currentTracks[resizeTrackIndex]

    if (indexedTrack?.id === trackId) {
      return indexedTrack
    }

    const trackIndex = currentTracks.findIndex((track) => track.id === trackId)
    resizeTrackIndex = trackIndex

    return trackIndex >= 0 ? currentTracks[trackIndex] ?? null : null
  }

  const cancelResize = () => {
    const active = resizing
    clipResizing = false
    resizing = null
    resizeBaselineAudioClip = null
    resizeTrackIndex = -1
    resizeClip = null
    resizeClipArraySnapshot = null
    removeResizeListeners()

    if (active) setDraftClipTiming(active.clipId, null)
  }

  const onResizePointerCancel = (event: PointerEvent) => {
    if (!isForeignResizePointer(event)) cancelResize()
  }

  const onResizeKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return

    if (isKeyboardEventOwnedByOverlay(event)) return
    event.preventDefault()
    event.stopPropagation()
    cancelResize()
  }

  const onResizePointerMove = (event: PointerEvent) => {
    if (isForeignResizePointer(event)) return

    if (!clipResizing || !resizing) return
    const scroll = getScrollElement()

    if (!scroll) return

    const activeResize = resizing
    const currentTracks = tracks()
    const track = readResizeTrack(activeResize.trackId, currentTracks)

    if (!track) {
      cancelResize()

      return
    }

    if (track.clips !== resizeClipArraySnapshot) {
      resizeClip = track.clips.find((candidate) => candidate.id === activeResize.clipId) ?? null
      resizeClipArraySnapshot = track.clips
      resizePreviousClipEnd = 0
      resizeNextClipStart = Number.POSITIVE_INFINITY

      if (resizeClip) {
        for (const other of track.clips) {
          if (other.id === resizeClip.id) continue
          const end = other.startSec + other.duration

          if (end <= resizeOrigStart && end > resizePreviousClipEnd) {
            resizePreviousClipEnd = end
          }

          if (other.startSec >= resizeOrigStart && other.startSec < resizeNextClipStart) {
            resizeNextClipStart = other.startSec
          }
        }
      }
    }

    const clip = resizeClip

    if (!clip) {
      cancelResize()

      return
    }

    const rect = scroll.getBoundingClientRect()
    const x = event.clientX - rect.left
    const pointerSec = Math.max(0, (options.visibleStartSec?.() ?? 0) + x / options.pixelsPerSecond())

    if (resizing.edge === 'left') {
      const right = resizeFixedRight
      const maxStartByLen = right - MIN_CLIP_SEC
      const neighborEnd = resizePreviousClipEnd
      const minStartBound = Math.max(0, neighborEnd + 0.0001)
      const maxStartBound = maxStartByLen

      let newStart: number

      if (options.gridEnabled()) {
        const dist = Math.max(0, right - pointerSec)
        let snapped = quantizeSecToGrid(dist, options.bpm(), options.gridDenominator(), 'round')

        if (snapped < MIN_CLIP_SEC) snapped = MIN_CLIP_SEC
        newStart = right - snapped

        if (newStart < minStartBound) {
          const maxDist = Math.max(0, right - minStartBound)
          const maxSnapped = quantizeSecToGrid(maxDist, options.bpm(), options.gridDenominator(), 'floor')
          newStart = right - Math.max(MIN_CLIP_SEC, maxSnapped)
        }

        if (newStart > maxStartBound) {
          const minDist = Math.max(0, right - maxStartBound)
          const minSnapped = quantizeSecToGrid(minDist, options.bpm(), options.gridDenominator(), 'ceil')
          newStart = right - Math.max(MIN_CLIP_SEC, minSnapped)
        }

        const step = (60 / Math.max(1e-6, options.bpm() || 0)) * (4 / Math.max(1, options.gridDenominator() || 4))

        if (Number.isFinite(neighborEnd) && newStart > neighborEnd) {
          const delta = newStart - neighborEnd

          if (delta <= step + 1e-7) newStart = neighborEnd
        }
      } else {
        newStart = Math.max(minStartBound, Math.min(pointerSec, maxStartBound))
      }

      const newDuration = Math.max(MIN_CLIP_SEC, right - newStart)
      const isMidi = !!clip.midi

      if (isMidi) {
        const spb = 60 / Math.max(1, options.bpm() || DEFAULT_BPM)
        const deltaSec = newStart - resizeOrigStart
        const deltaBeats = deltaSec / spb
        const base = Math.max(0, resizeOrigMidiOffsetBeats)
        const nextMidiOffset = Math.max(0, base + deltaBeats)
        setDraftClipTiming(clip.id, {
          startSec: newStart,
          duration: newDuration,
          midiOffsetBeats: nextMidiOffset,
        })
      } else {
        const windowDuration = resizeFixedRight - resizeFixedLeft
        const fallbackBufferDur = Math.max(0, windowDuration - resizeOrigPad)
        const bufferDur = clip.buffer?.duration ?? clip.sourceDurationSec ?? fallbackBufferDur

        const timing = calculateAudioLeftResizeTiming({
          baselineClip: resizeBaselineAudioClip ?? clip,
          fixedRightSec: resizeFixedRight,
          newStartSec: newStart,
          bufferDurationSec: bufferDur,
          projectBpm: options.bpm(),
        })

        setDraftClipTiming(clip.id, {
          startSec: timing.startSec,
          duration: newDuration,
          leftPadSec: timing.leftPadSec,
          bufferOffsetSec: timing.bufferOffsetSec,
          audioWarp: timing.audioWarp,
          fades: resizeOrigFades ? transformClipFadesForDuration(
              resizeOrigFades,
              resizeOrigDuration,
              newDuration,
              Math.max(0, newStart - resizeOrigStart),
            ) : undefined,
        })
      }
    } else {
      const left = resizeFixedLeft
      const minRightByLen = left + MIN_CLIP_SEC
      const neighborStart = resizeNextClipStart

      let newRight: number

      if (options.gridEnabled()) {
        const dist = Math.max(0, pointerSec - left)
        let snapped = quantizeSecToGrid(dist, options.bpm(), options.gridDenominator(), 'round')

        if (snapped < MIN_CLIP_SEC) snapped = MIN_CLIP_SEC
        newRight = left + snapped
        const maxRight = Number.isFinite(neighborStart) ? Math.min(neighborStart - 0.0001, Infinity) : Infinity

        if (newRight > maxRight) {
          const maxDist = Math.max(0, maxRight - left)
          const maxSnapped = quantizeSecToGrid(maxDist, options.bpm(), options.gridDenominator(), 'floor')
          newRight = left + Math.max(MIN_CLIP_SEC, maxSnapped)
        }

        if (newRight < minRightByLen) {
          const minDist = Math.max(0, minRightByLen - left)
          const minSnapped = quantizeSecToGrid(minDist, options.bpm(), options.gridDenominator(), 'ceil')
          newRight = left + Math.max(MIN_CLIP_SEC, minSnapped)
        }

        if (Number.isFinite(neighborStart) && newRight < neighborStart) {
          const step = (60 / Math.max(1e-6, options.bpm() || 0)) * (4 / Math.max(1, options.gridDenominator() || 4))
          const delta = neighborStart - newRight

          if (delta <= step + 1e-7) newRight = neighborStart
        }
      } else {
        newRight = Math.max(pointerSec, minRightByLen)

        if (Number.isFinite(neighborStart)) newRight = Math.min(newRight, neighborStart - 0.0001)
      }

      const newDuration = Math.max(MIN_CLIP_SEC, newRight - left)

      setDraftClipTiming(clip.id, {
        duration: newDuration,
        fades: resizeOrigFades ? transformClipFadesForDuration(resizeOrigFades, resizeOrigDuration, newDuration) : undefined,
      })
    }
  }

  const onResizePointerUp = (event: PointerEvent) => {
    if (isForeignResizePointer(event)) return

    if (!clipResizing || !resizing) {
      clipResizing = false
      resizing = null
      removeResizeListeners()

      return
    }

    const active = resizing
    const currentTracks = tracks()
    const track = readResizeTrack(active.trackId, currentTracks)
    const currentClip = track?.clips.find((candidate) => candidate.id === active.clipId)

    if (!track || !currentClip) {
      cancelResize()

      return
    }

    if (track.clips !== resizeClipArraySnapshot) {
      resizeClip = currentClip
      resizeClipArraySnapshot = track.clips
    }

    const clip = { ...currentClip, ...options.draftClipTiming?.(active.clipId) }

    clipResizing = false
    resizing = null
    resizeBaselineAudioClip = null
    resizeTrackIndex = -1
    resizeClip = null
    resizeClipArraySnapshot = null
    removeResizeListeners()

    if (clip) {
      setDraftClipTiming(clip.id, null)
      const rid = options.projectId()
      // The write and its undo entry name the tempo the seconds were made at, even if the project tempo moves while the write is in flight.
      const basisTempoBpm = options.bpm()

      const from = {
        startSec: resizeOrigStart,
        duration: resizeOrigDuration,
        leftPadSec: resizeOrigPad,
        bufferOffsetSec: resizeOrigBufferOffset,
        audioWarp: resizeOrigAudioWarp,
        midiOffsetBeats: resizeOrigMidiOffsetBeats,
        fades: resizeOrigFades,
      }

      const to = {
        startSec: clip.startSec,
        duration: clip.duration,
        leftPadSec: clip.leftPadSec,
        bufferOffsetSec: clip.bufferOffsetSec,
        audioWarp: clip.audioWarp,
        midiOffsetBeats: clip.midiOffsetBeats,
        fades: clip.fades,
      }

      const timingEpsilon = 1e-6

      const timingMatches = (target: typeof to, current: typeof to) => (
        Math.abs((target.startSec ?? 0) - (current.startSec ?? 0)) < timingEpsilon &&
        Math.abs((target.duration ?? 0) - (current.duration ?? 0)) < timingEpsilon &&
        Math.abs((target.leftPadSec ?? 0) - (current.leftPadSec ?? 0)) < timingEpsilon &&
        Math.abs((target.bufferOffsetSec ?? 0) - (current.bufferOffsetSec ?? 0)) < timingEpsilon &&
        audioWarpEqual(target.audioWarp, current.audioWarp) &&
        Math.abs((target.midiOffsetBeats ?? 0) - (current.midiOffsetBeats ?? 0)) < timingEpsilon
        && clipFadesEqual(target.fades, current.fades, target.duration)
      )

      const sameTiming = timingMatches(from, to)

      const pushHistory = () => {
        if (rid) {
          options.historyPush(buildClipTimingHistoryEntry({ projectId: rid, clip, from, to, basisTempoBpm }))
        }
      }

      const rollbackTiming = () => {
        const currentClip = tracks()
          .flatMap((track) => track.clips)
          .find((current) => current.id === clip.id)

        if (
          options.projectId() !== rid ||
          !currentClip ||
          !timingMatches(to, {
            startSec: currentClip.startSec,
            duration: currentClip.duration,
            leftPadSec: currentClip.leftPadSec,
            bufferOffsetSec: currentClip.bufferOffsetSec,
            audioWarp: currentClip.audioWarp,
            midiOffsetBeats: currentClip.midiOffsetBeats,
            fades: currentClip.fades,
          })
        ) {
          return
        }

        commitClipTiming(clip.id, {
          startSec: from.startSec,
          duration: from.duration,
          leftPadSec: from.leftPadSec,
          bufferOffsetSec: from.bufferOffsetSec,
          audioWarp: from.audioWarp,
          midiOffsetBeats: from.midiOffsetBeats,
          fades: from.fades,
        })
        options.rescheduleChangedClips([clip.id])
      }

      if (sameTiming) {
        return
      }

      commitClipTiming(clip.id, {
        startSec: clip.startSec,
        duration: clip.duration,
        leftPadSec: clip.leftPadSec,
        bufferOffsetSec: clip.bufferOffsetSec,
        audioWarp: clip.audioWarp,
        fades: clip.fades,
        midiOffsetBeats: clip.midiOffsetBeats,
      })
      options.rescheduleChangedClips([clip.id])

      if (rid && isLocalId('project', rid)) {
        void options.trackEdit(createLocalTimelineRepository(rid).updateClip({
          clipId: clip.id,
          startSec: clip.startSec,
          duration: clip.duration,
          leftPadSec: clip.leftPadSec ?? 0,
          bufferOffsetSec: clip.bufferOffsetSec ?? 0,
          audioWarp: clip.audioWarp,
          midiOffsetBeats: clip.midiOffsetBeats ?? 0,
          fades: clip.fades,
        }).then(() => {
          pushHistory()
        }).catch(rollbackTiming))
      } else {
        const uid = userId()

        if (uid) {
          void options.trackEdit(persistClipTimingAndAudioWarp(convexClient, convexApi, {
            clipId: clip.id,
            startSec: clip.startSec,
            duration: clip.duration,
            basisTempoBpm,
            leftPadSec: clip.leftPadSec ?? 0,
            bufferOffsetSec: clip.bufferOffsetSec ?? 0,
            midiOffsetBeats: clip.midiOffsetBeats ?? 0,
            audioWarp: clip.audioWarp,
            fades: clip.fades,
          }).then((applied) => {
            if (applied) {
              pushHistory()

              return
            }

            rollbackTiming()
          }).catch(rollbackTiming))
        } else {
          rollbackTiming()
        }
      }
    }
  }

  onCleanup(() => {
    clipResizing = false
    resizing = null
    resizeBaselineAudioClip = null
    resizeTrackIndex = -1
    resizeClip = null
    resizeClipArraySnapshot = null
    resizeOrigFades = undefined
    removeResizeListeners()
  })

  return {
    onClipResizeStart,
    isResizing: () => clipResizing,
  }
}
