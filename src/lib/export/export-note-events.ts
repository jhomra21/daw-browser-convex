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
export const compileExportSchedule = (input: ExportScheduleInput) => compilePortableFrameSchedule({
  revision: 1,
  transportEpoch: 1,
  sampleRateHz: input.sampleRateHz,
  bpm: input.bpm,
  timeOrigin: { timelineSec: input.startSec, frame: 0 },
  rangeEndSec: input.endSec,
  tracks: input.tracks,
  automationEnvelopes: input.automationEnvelopes,
  instruments: instrumentIdentities(input.fx.trackFx),
  arpeggiators: new Map(Object.entries(input.fx.trackFx ?? {}).map(([trackId, entry]) => [trackId, entry.arp])),
  stableNoteIds: true,
  eventRangeStartSec: input.startSec,
  noteScheduleStartSec: input.startSec,
})

export const compileExportNoteEvents = (input: Omit<ExportScheduleInput, 'automationEnvelopes'>) => (
  compileExportSchedule({ ...input, automationEnvelopes: [] }).events.filter(
    (event): event is InstrumentScheduleEvent => (
      event.type === 'note-on' || event.type === 'note-off' || event.type === 'instrument-expression'
    ),
  )
)
