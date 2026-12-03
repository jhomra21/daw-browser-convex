import type { ControlActionV1, ProjectSnapshotV2 } from '@daw-browser/control'
import {
  getAutomationParameterDescriptor,
  normalizeTrackInstrumentParams,
  parseGranularAutomationKey,
  parseInstrumentAutomationKey,
  parseSynthAutomationKey,
  processorHasParameter,
  type ProjectMidiMapping,
  type ProjectMidiMappingSource,
} from '@daw-browser/shared'
import type { MidiInputEvent } from './midi-input'

/** A control a mapping can drive: a track (or "master"), an optional processor instance, and the automation parameter ID. */
export type MapTarget = { targetKey: string; parameterId: string; effectInstanceId?: string }

/** Everything a mapping edit writes: the stored record with its target in control terms. */
type MappingEdit = Omit<ProjectMidiMapping, 'target'> & { target: MapTarget }

export type MappingRow = { mapping: ProjectMidiMapping; path: string; name: string; resolved: boolean }

type MappingDraft = Extract<ControlActionV1, { kind: 'midi.mapping.add' }>['mapping']

// The next message that can be a source: any controller message, or a note-on. Note-offs never learn.
export const learnedMappingSource = (event: MidiInputEvent): ProjectMidiMappingSource | undefined => {
  switch (event.kind) {
    case 'control-change': return { kind: 'cc', controller: event.controller, channel: event.channel }
    case 'pitch-bend': return { kind: 'pitch-bend', channel: event.channel }
    case 'channel-pressure': return { kind: 'channel-pressure', channel: event.channel }
    case 'poly-pressure': return { kind: 'poly-pressure', pitch: event.note, channel: event.channel }
    case 'note-on': return { kind: 'note', pitch: event.note, channel: event.channel }
    case 'note-off': return undefined
  }
}

export const mappingSourceLabel = (source: ProjectMidiMappingSource) => {
  const channel = source.channel === undefined ? 'Any Ch' : `Ch ${source.channel}`

  switch (source.kind) {
    case 'cc': return `CC ${source.controller} · ${channel}`
    case 'pitch-bend': return `Pitch Bend · ${channel}`
    case 'channel-pressure': return `Pressure · ${channel}`
    case 'poly-pressure': return `Poly Pressure${source.pitch === undefined ? '' : ` ${source.pitch}`} · ${channel}`
    case 'note': return `Note ${source.pitch} · ${channel}`
  }
}

export const mappingEditOf = (mapping: ProjectMidiMapping): MappingEdit => ({
  ...mapping,
  target: {
    targetKey: 'trackId' in mapping.target ? mapping.target.trackId : 'master',
    parameterId: mapping.target.parameterId,
    effectInstanceId: mapping.target.processorInstanceId,
  },
})

export const mappingDraft = (edit: MappingEdit, snapshot: ProjectSnapshotV2): MappingDraft => {
  const { targetKey, parameterId, effectInstanceId } = edit.target
  const processor = snapshot.processors.find((entry) => effectInstanceId !== undefined && entry.instanceId === effectInstanceId)

  return {
    id: edit.id,
    source: edit.source,
    target: targetKey === 'master' ? { kind: 'master' } : { kind: 'track', track: { source: 'persisted', id: targetKey } },
    effect: processor === undefined ? undefined : { source: 'persisted', id: processor.id },
    parameterId,
    outputMin: edit.outputMin,
    outputMax: edit.outputMax,
  }
}

// A new mapping spans the parameter's full range until the user narrows or inverts it.
export const learnedMappingEdit = (id: string, source: ProjectMidiMappingSource, target: MapTarget): MappingEdit | undefined => {
  const descriptor = getAutomationParameterDescriptor(target.parameterId)

  return descriptor && { id, source, target, outputMin: descriptor.min, outputMax: descriptor.max }
}

const instrumentOnTrack = (snapshot: ProjectSnapshotV2, trackId: string, parameterId: string) => {
  const key = parseInstrumentAutomationKey(parameterId) ?? parseGranularAutomationKey(parameterId) ?? parseSynthAutomationKey(parameterId)

  return key === undefined || snapshot.processors.some((entry) => (
    'trackId' in entry.target
    && entry.target.trackId === trackId
    && entry.processor.kind === 'instrument'
    && normalizeTrackInstrumentParams(entry.processor.params)?.instanceId === key.instanceId
  ))
}

// A mapping whose track, processor or instrument is gone stays in the list, unresolved: its IDs are never re-pointed.
export const mappingRows = (snapshot: ProjectSnapshotV2): MappingRow[] => snapshot.midiMappings.map((mapping): MappingRow => {
  const { target } = mapping
  const track = 'trackId' in target ? snapshot.tracks.find((entry) => entry.id === target.trackId) : undefined
  const processor = snapshot.processors.find((entry) => target.processorInstanceId !== undefined && entry.instanceId === target.processorInstanceId)
  const descriptor = getAutomationParameterDescriptor(target.parameterId)

  const device = processor?.processor.kind === 'external-vst3'
    ? processor.processor.params.identity.name
    : processor && descriptor?.device

  const resolved = ('master' in target || track !== undefined)
    && (target.processorInstanceId === undefined
      ? 'master' in target || instrumentOnTrack(snapshot, track?.id ?? '', target.parameterId)
      : processor !== undefined && processorHasParameter(processor.processor, target.parameterId))

  return {
    mapping,
    path: [track?.name ?? ('master' in target ? 'Master' : 'Missing track'), device].filter(Boolean).join(' > '),
    name: descriptor?.label ?? target.parameterId,
    resolved,
  }
}).sort((left, right) => (
  left.path.localeCompare(right.path) || left.name.localeCompare(right.name) || left.mapping.id.localeCompare(right.mapping.id)
))
