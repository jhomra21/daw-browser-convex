import {
  compileMidiMappingSourceIndex,
  midiMappingInputRatio,
  type MidiMappingNoteEvent,
  type MidiMappingSourceEvent,
  type ProjectMidiMapping,
} from '@daw-browser/shared'
import type { LiveProcessorControl, LiveProcessorControlRequest, LiveProcessorParameterValue } from '~/lib/live-processor-control'
import type { MidiInputEvent } from '~/lib/midi/midi-input'
import { resolveMappedParameter, sweptValue, toggledValue, type MappedParameter } from '~/lib/midi/project-midi-mapping-target'

type ProjectMidiMappingRouterOptions = {
  control: () => Pick<LiveProcessorControl, 'preview'> | undefined
}

type ResolvedMapping = ProjectMidiMapping & { parameter: MappedParameter }

type PendingValue = LiveProcessorParameterValue & { instanceId: string }

const sourceEventOf = (event: MidiInputEvent): MidiMappingSourceEvent | MidiMappingNoteEvent | undefined => {
  switch (event.kind) {
    case 'control-change': return { kind: 'cc', controller: event.controller, channel: event.channel, value: event.value }
    case 'pitch-bend': return { kind: 'pitch-bend', channel: event.channel, value: event.value }
    case 'channel-pressure': return { kind: 'channel-pressure', channel: event.channel, value: event.pressure }
    case 'poly-pressure': return { kind: 'poly-pressure', channel: event.channel, pitch: event.note, value: event.pressure }
    // Only a sounding note-on is a trigger: a note-on at velocity 0 is a note-off.
    case 'note-on': return event.velocity > 0 ? { kind: 'note', channel: event.channel, pitch: event.note } : undefined
    case 'note-off': return undefined
  }
}

// One request per instance: a processor or instrument declares at most 24 parameter targets, so a request stays far inside
// the session's 256-event live queue, and requests are sent one at a time.
const requestsOf = (batch: readonly PendingValue[]): LiveProcessorControlRequest[] => (
  [...Map.groupBy(batch, (entry) => entry.instanceId)].map(([instanceId, entries]) => ({
    instanceId,
    values: entries.map(({ parameterId, value }) => ({ parameterId, value })),
  }))
)

// Matches incoming MIDI against the project's mappings and moves the mapped parameters on the live parameter path.
// A mapping whose target the browser engine cannot move does nothing.
export const createProjectMidiMappingRouter = (options: ProjectMidiMappingRouterOptions) => {
  let index = compileMidiMappingSourceIndex<ResolvedMapping>([])
  // Mapping IDs whose note toggle is at Max; a mapping is at Min until its first note-on.
  const high = new Set<string>()
  // The newest value per target parameter. Values arriving while a request is in flight replace each other here, so a burst
  // costs one request after the one in flight and the session's live queue never holds more than one request.
  const pending = new Map<string, PendingValue>()
  let delivering = false

  const deliver = async () => {
    if (delivering) return
    delivering = true

    try {
      while (pending.size > 0) {
        const batch = [...pending.values()]
        pending.clear()
        const control = options.control()

        if (!control) continue

        for (const request of requestsOf(batch)) {
          try {
            await control.preview(request)
          } catch (error) {
            console.error('[midi-mapping] a mapped parameter could not be delivered', error)
          }
        }
      }
    } finally {
      delivering = false
    }
  }

  const queue = (instanceId: string, parameterId: string, value: number) => {
    const key = `${instanceId}\u0000${parameterId}`
    // Reinserting keeps the order of distinct targets the order their newest values arrived in.
    pending.delete(key)
    pending.set(key, { instanceId, parameterId, value })
  }

  const clearToggles = () => high.clear()

  return {
    // Replacing the set ends every note toggle: a toggle belongs to the mapping it was counted for.
    setMappings: (mappings: readonly ProjectMidiMapping[]) => {
      clearToggles()
      index = compileMidiMappingSourceIndex(mappings.flatMap((mapping) => {
        const parameter = resolveMappedParameter(mapping.target)

        return parameter ? [{ ...mapping, parameter }] : []
      }))
    },
    receive: (event: MidiInputEvent) => {
      const source = sourceEventOf(event)

      if (!source) return

      for (const mapping of index.match(source)) {
        if (source.kind === 'note') {
          const next = !high.has(mapping.id)

          if (next) high.add(mapping.id)
          else high.delete(mapping.id)
          queue(mapping.parameter.instanceId, mapping.parameter.parameterId, toggledValue(mapping, mapping.parameter, next))
        } else {
          queue(mapping.parameter.instanceId, mapping.parameter.parameterId, sweptValue(mapping, mapping.parameter, midiMappingInputRatio(source)))
        }
      }

      void deliver()
    },
    clearToggles,
  }
}
