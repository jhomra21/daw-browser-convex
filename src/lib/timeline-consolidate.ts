import { consolidateMidiClips } from '@daw-browser/timeline-core/consolidate-midi'
import { MAX_MIDI_PERFORMANCE_EVENTS, type ClipCreateSnapshot } from '@daw-browser/shared'
import type { Track } from '@daw-browser/timeline-core/types'
import type { RuntimeClip, RuntimeTrack } from '~/lib/timeline-runtime-types'
import type { TimelineRangeSelection } from '~/lib/timeline-range-selection'
import { buildTrimmedClipCreateSnapshot } from '~/lib/timeline-section-edit'
import { getTrackHistoryRef } from '~/lib/undo/refs'

export type PlannedMidiConsolidation = {
  trackId: Track['id']
  trackRef: string
  // Deleted once the creates exist.
  sources: RuntimeClip[]
  // The merged clip first, then what a time range leaves of the sources outside it.
  creates: ClipCreateSnapshot[]
}

// A reason means the command is refused; an empty plan without one means there is nothing to merge.
export type MidiConsolidatePlan = { plan: PlannedMidiConsolidation[]; reason?: string }

const refuse = (reason: string): MidiConsolidatePlan => ({ plan: [], reason })

const overlapsRange = (clip: RuntimeClip, range: TimelineRangeSelection) => (
  clip.startSec < range.endSec && clip.startSec + clip.duration > range.startSec
)

const eventCount = (midi: NonNullable<RuntimeClip['midi']>) => (
  midi.notes.length + (midi.cc?.length ?? 0) + (midi.pitchBends?.length ?? 0) + (midi.channelPressure?.length ?? 0) + (midi.polyPressure?.length ?? 0)
)

// Like Live: a time selection merges what lies inside it on its tracks, else the selected clips merge per track.
export const planMidiConsolidate = (input: {
  tracks: readonly RuntimeTrack[]
  bpm: number
  canEditClip: (clipId: string) => boolean
  selectedClipIds: ReadonlySet<string>
  range: TimelineRangeSelection | null
}): MidiConsolidatePlan => {
  const { range } = input

  const picked = input.tracks.flatMap((track) => {
    const clips = track.clips.filter((clip) => (
      (range ? range.trackIds.includes(track.id) && overlapsRange(clip, range) : input.selectedClipIds.has(clip.id)) && input.canEditClip(clip.id)
    ))

    return clips.length > 0 ? [{ track, clips }] : []
  })

  if (picked.some(({ clips }) => clips.some((clip) => !clip.midi))) return refuse('Consolidate of audio clips is not available yet')
  // One clip is only worth merging when the range cuts it, which trims it and keeps its outside parts.
  const mergeable = picked.filter(({ clips }) => clips.length > 1 || (range !== null && clips.some((clip) => clip.startSec < range.startSec || clip.startSec + clip.duration > range.endSec)))

  if (mergeable.some(({ track }) => track.freeze)) return refuse('Consolidate creates a new clip, which a frozen track does not allow. Unfreeze the track first.')

  const plan = mergeable.flatMap(({ track, clips }): PlannedMidiConsolidation[] => {
    const sources = clips.toSorted((left, right) => left.startSec - right.startSec)

    const merged = consolidateMidiClips({
      bpm: input.bpm,
      range: range ?? undefined,
      clips: sources.flatMap((clip) => clip.midi ? [{ ...clip, midi: clip.midi }] : []),
    })

    const [first] = sources

    if (!merged || !first) return []

    const remnants = range
      ? sources.flatMap((clip) => [
        { startSec: clip.startSec, endSec: Math.min(range.startSec, clip.startSec + clip.duration) },
        { startSec: Math.max(range.endSec, clip.startSec), endSec: clip.startSec + clip.duration },
      ].flatMap((part) => part.endSec - part.startSec > 1e-6 ? [buildTrimmedClipCreateSnapshot(clip, { ...part, bpm: input.bpm })] : []))
      : []

    return [{
      trackId: track.id,
      trackRef: getTrackHistoryRef(track),
      sources,
      creates: [{ startSec: merged.startSec, duration: merged.duration, name: first.name, color: first.color, midi: merged.midi }, ...remnants],
    }]
  })

  if (plan.some(({ creates }) => creates[0]?.midi && eventCount(creates[0].midi) > MAX_MIDI_PERFORMANCE_EVENTS)) {
    return refuse(`The merged clip would hold more than ${MAX_MIDI_PERFORMANCE_EVENTS} MIDI events`)
  }

  return { plan }
}
