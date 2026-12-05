import type { ExportFx } from '@daw-browser/audio-engine/export-mixdown'
import type { InstrumentScheduleEvent } from '@daw-browser/audio-engine/portable-frame-scheduling'
import type { AutomationEnvelope } from '@daw-browser/shared'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import { instrumentIdentities } from '@daw-browser/audio-engine/instrument-automation'
import { compilePortableFrameSchedule } from '~/lib/portable-frame-schedule'

type ExportScheduleInput = {
  tracks: readonly RuntimeTrack[]
  fx: ExportFx
  automationEnvelopes: readonly AutomationEnvelope[]
  bpm: number
  sampleRateHz: number
  startSec: number
  endSec: number
}

/**
 * The one frame schedule every export engine renders: the playback compile, with a track's arpeggiator expanding its
 * clips exactly as playback does. Frame 0 is the export range start; graph latency is never added.
 */
export const compileExportSchedule = (input: ExportScheduleInput) => {
  const instruments = instrumentIdentities(input.fx.trackFx)

  return compilePortableFrameSchedule({
    revision: 1,
    transportEpoch: 1,
    sampleRateHz: input.sampleRateHz,
    bpm: input.bpm,
    timeOrigin: { timelineSec: input.startSec, frame: 0 },
    rangeEndSec: input.endSec,
    tracks: input.tracks,
    automationEnvelopes: input.automationEnvelopes,
    instruments,
    noteTrackIds: new Set(instruments.keys()),
    arpeggiators: new Map(Object.entries(input.fx.trackFx ?? {}).map(([trackId, entry]) => [trackId, entry.arp])),
    stableNoteIds: true,
    eventRangeStartSec: input.startSec,
    noteScheduleStartSec: input.startSec,
  })
}

const isInstrumentEvent = (event: { type: string }): event is InstrumentScheduleEvent => (
  event.type === 'note-on' || event.type === 'note-off' || event.type === 'instrument-expression'
)

/**
 * The instrument events of the range. The schedule stops at the range end, so a note that ends there loses its
 * note-off and rings through the tail. `tailSec` compiles past the end, and the events that start at or after the
 * end are dropped again: only the releases of notes that began inside the range are kept.
 */
export const compileExportNoteEvents = (input: Omit<ExportScheduleInput, 'automationEnvelopes'> & { tailSec?: number }) => {
  const { tailSec = 0, ...range } = input
  const events = compileExportSchedule({ ...range, endSec: range.endSec + tailSec, automationEnvelopes: [] }).events.filter(isInstrumentEvent)

  if (tailSec <= 0) return events

  const endFrame = Math.round(range.endSec * range.sampleRateHz)
  const startedInRange = new Set(events.flatMap((event) => event.type === 'note-on' && event.frame < endFrame ? [event.noteId] : []))

  return events.filter((event) => (
    event.type === 'note-off' ? startedInRange.has(event.noteId) : event.frame < endFrame
  ))
}
